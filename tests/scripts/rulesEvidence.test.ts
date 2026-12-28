/**
 * What `rules:evidence` accepts and refuses (Phase 12, A2-W2), with synthetic
 * files. The classifier's own cases are in rulesVerifyOutcome.test.ts; here it is
 * the way from the files to its input, and from its answer to a decision.
 */
import { describe, expect, it } from 'vitest'
import { assertAuthorized, assess, messageOf, type Assessment } from '../../scripts/rulesEvidence/assess'
import { EvidenceError, EXIT, EXIT_OF } from '../../scripts/rulesEvidence/contract'
import { parseRunApproval, parseRunRecord } from '../../scripts/rulesEvidence/inputs'
import { readTranscript } from '../../scripts/rulesEvidence/transcript'
import { VARIANTS, type Approval, type Variant } from '../../scripts/rulesVerify/contract'
import { approvalFile, CONFIG, ID, logFile, logLines, MESSAGE, MOVED, named, P0, reading, recordFile, RELEASE, RULES, sha, type LogOptions } from './fixtures/rulesEvidence'
import { PROJECT, TEXT } from './fixtures/rulesRepo'

const SECRET = 'SENTINEL-ya29.secret@example.invalid'
const source = (variant: Variant = 'R-new'): Approval =>
  ({ project: PROJECT, database: '(default)', variant, path: VARIANTS[variant], commit: 'a'.repeat(40), tree: 'b'.repeat(40), blob: 'c'.repeat(40) })

interface Case { variant?: Variant, approval?: Record<string, unknown>, record?: Record<string, unknown>, log?: LogOptions | string }

function run(c: Case = {}): Assessment {
  const variant = c.variant ?? 'R-new'
  const approval = parseRunApproval(JSON.stringify(approvalFile(source(variant), c.approval)))
  const record = parseRunRecord(JSON.stringify(recordFile(TEXT[variant], c.record)), PROJECT)
  assertAuthorized(approval, record)
  const approved = sha(TEXT[variant])
  const log = typeof c.log === 'string' ? c.log : logFile(c.log)
  return assess(approval, record, readTranscript(log, { project: PROJECT, approved, message: messageOf(approval) }), approved)
}

/** The code of the refusal. Its text must be fixed, whatever was in the files. */
function refusal(c: Case): string {
  try {
    run(c)
  } catch (error) {
    if (!(error instanceof EvidenceError)) throw error
    expect(`${error.message}${error.stack}`).not.toContain(SECRET)
    return error.code
  }
  return 'ACCEPTED'
}

/** The log with one change that has to have happened */
function changed(from: string | RegExp, to: string, o: LogOptions = {}): string {
  const log = logFile(o)
  const next = log.replace(from, () => to)
  expect(next).not.toBe(log)
  return next
}
const without = (part: string, o: LogOptions = {}) => {
  const lines = logLines(o)
  const kept = lines.filter(l => !l.includes(part))
  expect(kept.length).toBeLessThan(lines.length)
  return `${kept.join('\n')}\n`
}
/** Repeats the matching lines in place, with the times they had */
const twice = (part: string, o: LogOptions = {}) => {
  const lines = logLines(o)
  expect(lines.some(l => l.includes(part))).toBe(true)
  return `${lines.flatMap(l => l.includes(part) ? [l, l] : [l]).join('\n')}\n`
}
const PATCH = `PATCH ${RULES}/${RELEASE}`
const CREATE = `POST ${RULES}/projects/${PROJECT}/rulesets`

describe('complete evidence', () => {
  it.each(['R-new', 'ER-1', 'ER-2'] as const)('%s, ruleset created: verified, and the owner decides', (variant) => {
    const r = run({ variant })
    expect(r).toMatchObject({ decision: 'owner-decision', problem: null, outcome: { case: 'A', chk05: 'PASS', attribution: 'verified', next: 'next-gate' } })
    expect(r.evidence.createdRulesetId).toBe(ID.created)
    expect(r.evidence.activation).toEqual({ rulesetId: ID.created, updateTime: MOVED, actor: 'this-run' })
  })

  it('a reused ruleset is activated, and not called created', () => {
    const at = (time: string) => reading(ID.reused, MOVED, TEXT['R-new'], time)
    const r = run({ log: { creation: 'skipped' }, record: { after: at('2030-01-01T10:02:00Z'), settled: at('2030-01-01T10:12:00Z') } })
    expect(r).toMatchObject({ decision: 'owner-decision', outcome: { case: 'A', attribution: 'verified' } })
    expect(r.evidence.createdRulesetId).toBeNull()
  })

  it('a valid no-op: the update answer is the release P0 saw', () => {
    const at = (time: string) => reading(ID.reused, P0.updateTime, TEXT['R-new'], time)
    const r = run({
      log: { creation: 'skipped', updateTime: P0.updateTime },
      record: { before: at(P0.readAt), after: at('2030-01-01T10:02:00Z'), settled: at('2030-01-01T10:12:00Z') },
    })
    expect(r).toMatchObject({ decision: 'owner-decision', outcome: { case: 'A', reason: 'ALREADY_ACTIVE', attribution: 'not-applicable' } })
    expect(r.evidence.activation).toBeNull()
  })

  it('the same ruleset with a new updateTime is an activation, not a no-op', () => {
    const at = (time: string, updated: string) => reading(ID.reused, updated, TEXT['R-new'], time)
    const r = run({ log: { creation: 'skipped' }, record: { before: at(P0.readAt, P0.updateTime), after: at('2030-01-01T10:02:00Z', MOVED), settled: at('2030-01-01T10:12:00Z', MOVED) } })
    expect(r).toMatchObject({ decision: 'owner-decision', outcome: { case: 'A', reason: null, attribution: 'verified' } })
  })

  it('the updateTime of P0 with another ruleset is not a no-op', () => {
    expect(refusal({ log: { creation: 'skipped', updateTime: P0.updateTime } })).toBe('ACTIVATION_NOT_FROM_REQUEST')
  })

  it('the create answer may carry the source, when it is the approved one', () => {
    expect(run({ log: { source: TEXT['R-new'] } }).decision).toBe('owner-decision')
    expect(refusal({ log: { source: `${TEXT['R-new']} ` } })).toBe('CREATED_SOURCE_MISMATCH')
  })

  it.each([
    ['P2 not read yet', { settled: null, functional: { result: 'not-run', checkedAt: null } }, 'PROPAGATION_INCOMPLETE'],
    ['functional check not made yet', { functional: { result: 'not-run', checkedAt: null } }, 'FUNCTIONAL_MISSING'],
    ['P2 one nanosecond early', { settled: reading(ID.created, MOVED, TEXT['R-new'], '2030-01-01T10:11:59.999999999Z') }, 'PROPAGATION_INCOMPLETE'],
    ['functional check too early', { functional: { result: 'passed', checkedAt: '2030-01-01T10:11:59.999999999Z' } }, 'FUNCTIONAL_TOO_EARLY'],
  ])('%s: complete the checks', (_, record, reason) => {
    expect(run({ record })).toMatchObject({ decision: 'complete-checks', outcome: { reason, chk05: 'PENDING' } })
  })

  it('no decision has exit code 0, and none is a permission', () => {
    expect(Object.keys(EXIT_OF).sort()).toEqual(['complete-checks', 'owner-decision', 'stop'])
    expect(Object.values(EXIT)).not.toContain(0)
    expect(new Set(Object.values(EXIT)).size).toBe(4)
  })
})

/** The files of a run whose release moved at this time, readings included */
const movedAt = (updateTime: string, log: LogOptions = {}, variant: Variant = 'R-new'): Case => {
  const id = log.id ?? (log.creation === 'skipped' ? ID.reused : ID.created)
  const { after, settled } = recordFile(TEXT[variant], {}, id, updateTime)
  return { variant, log: { ...log, updateTime }, record: { after, settled } }
}

describe('CR-577-01: the updateTime lies between the request and its answer', () => {
  // The answer is logged at 10:01:01.280Z. Both are inside the run, and P1 and P2 agree with them.
  it.each([
    ['a later second of the run', '2030-01-01T10:01:09Z'],
    ['1.2 seconds after the answer', '2030-01-01T10:01:02.500000001Z'],
  ])('%s: refused before anything is attributed', (_, time) => {
    expect(logLines({ updateTime: time }).find(l => l.includes(`<<< [apiv2][body] ${PATCH}`))).toMatch(/^\[debug\] \[2030-01-01T10:01:01\.280Z\]/)
    expect(refusal(movedAt(time))).toBe('ACTIVATION_AFTER_ANSWER')
  })

  const [early, late] = ['ACTIVATION_NOT_FROM_REQUEST', 'ACTIVATION_AFTER_ANSWER']
  const paths: [string, LogOptions, Variant][] = [['R-new', {}, 'R-new'], ['ER-1', {}, 'ER-1'], ['ER-2', {}, 'ER-2'], ['R-new, reused ruleset', { creation: 'skipped' }, 'R-new']]
  // A logged millisecond stands for all of it: from the request's first nanosecond to the last one of the answer's
  describe.each(paths)('%s', (_, log, variant) => {
    it.each([
      ['a nanosecond before the request', '2030-01-01T10:01:01.249999999Z', early],
      ['the request, to the millisecond', '2030-01-01T10:01:01.250Z', 'ACCEPTED'],
      ['inside', '2030-01-01T10:01:01.270000001Z', 'ACCEPTED'],
      ['the answer, to the millisecond', '2030-01-01T10:01:01.280Z', 'ACCEPTED'],
      ['the last nanosecond of the answer', '2030-01-01T10:01:01.280999999Z', 'ACCEPTED'],
      ['the next millisecond', '2030-01-01T10:01:01.281Z', late],
      ['before the last line of the log', '2030-01-01T10:01:01.285Z', late],
      ['before the recorded end', '2030-01-01T10:01:09.999999999Z', late],
    ])('%s', (_, time, expected) => {
      const c = movedAt(time, log, variant)
      expect(refusal(c)).toBe(expected)
      if (expected === 'ACCEPTED') expect(run(c)).toMatchObject({ decision: 'owner-decision', outcome: { attribution: 'verified' }, evidence: { activation: { updateTime: time, actor: 'this-run' } } })
    })
  })

  it.each([
    // The answer at 10:01:01.999Z, so its millisecond ends with the second
    ['last nanosecond of the second', '2030-01-01T10:01:01.719Z', '2030-01-01T10:01:01.999999999Z', 'ACCEPTED'],
    ['start of the next second', '2030-01-01T10:01:01.719Z', '2030-01-01T10:01:02Z', late],
    // The request at 10:01:01.985Z, the answer at 10:01:02.015Z
    ['before a request in the second before', '2030-01-01T10:01:01.735Z', '2030-01-01T10:01:01.984999999Z', early],
    ['the request in the second before', '2030-01-01T10:01:01.735Z', '2030-01-01T10:01:01.985Z', 'ACCEPTED'],
    ['the answer in the second after', '2030-01-01T10:01:01.735Z', '2030-01-01T10:01:02.015999999Z', 'ACCEPTED'],
    ['after an answer in the second after', '2030-01-01T10:01:01.735Z', '2030-01-01T10:01:02.016Z', late],
  ])('across a second: %s', (_, start, time, expected) => {
    expect(refusal(movedAt(time, { start }))).toBe(expected)
  })

  it('the checks still open, or a CLI that failed, do not let it through', () => {
    const outside = movedAt('2030-01-01T10:01:01.281Z')
    expect(refusal({ ...outside, record: { ...outside.record, settled: null, functional: { result: 'not-run', checkedAt: null } } })).toBe(late)
    const failed = movedAt('2030-01-01T10:01:01.281Z', { end: 'error' })
    expect(refusal({ ...failed, record: { ...failed.record, exitCode: 1 } })).toBe(late)
    const cut = movedAt('2030-01-01T10:01:01.281Z', { end: 'cut' })
    expect(refusal({ ...cut, record: { ...cut.record, exitCode: null } })).toBe(late)
  })

  it('a clock nobody checked: nothing is attributed, inside the limits or not', () => {
    expect(run({ record: { clockSynchronized: false } })).toMatchObject({ decision: 'stop', outcome: { reason: 'CLOCK_UNVERIFIED', attribution: 'unknown' } })
    const outside = movedAt('2030-01-01T10:01:09Z')
    expect(refusal({ ...outside, record: { ...outside.record, clockSynchronized: false } })).toBe(late)
  })

  it('the limit is the answer to this request, not that of another one', () => {
    // The same updateTime, with this answer 10 ms earlier than the log goes on
    const moved = changed(/\[2030-01-01T10:01:01\.280Z\] <<< \[apiv2\]\[body\] PATCH/, '[2030-01-01T10:01:01.270Z] <<< [apiv2][body] PATCH', { updateTime: '2030-01-01T10:01:01.271Z' })
    expect(refusal({ ...movedAt('2030-01-01T10:01:01.271Z'), log: moved })).toBe(late)
    // An answer that is not there gives no limit, and is not replaced by the end of the log
    expect(refusal({ ...movedAt('2030-01-01T10:01:09Z'), log: without(`<<< [apiv2][body] ${PATCH}`) })).toBe('ACTIVATION_UNKNOWN')
  })

  it('nothing moved: the release of P0 needs no place between the two', () => {
    const at = (updated: string, time: string) => reading(ID.reused, updated, TEXT['R-new'], time)
    const noop = (updated: string) => ({ log: { creation: 'skipped', updateTime: updated } as const, record: { before: at(updated, P0.readAt), after: at(updated, '2030-01-01T10:02:00Z'), settled: at(updated, '2030-01-01T10:12:00Z') } })
    const same = run(noop(P0.updateTime))
    expect(same).toMatchObject({ decision: 'owner-decision', outcome: { reason: 'ALREADY_ACTIVE', attribution: 'not-applicable' } })
    expect(same.evidence.activation).toBeNull()
    // P0 cannot have read a release from later in the run, whatever the answer says
    expect(run(noop('2030-01-01T10:01:09Z'))).toMatchObject({ decision: 'stop', outcome: { reason: 'CHRONOLOGY_IMPOSSIBLE' } })
    // One nanosecond off P0, and it is not the same release
    expect(refusal({ ...noop(P0.updateTime), log: { creation: 'skipped', updateTime: '2029-12-01T00:00:00.123456788Z' } })).toBe(early)
  })

  it.each([['no decimals', '01Z'], ['two', '01.28Z'], ['six', '01.280000Z']])('a log time with %s is not of this logger', (_, seconds) => {
    expect(refusal({ log: changed(/01\.280Z\] <<< \[apiv2\]\[body\] PATCH/, `${seconds}] <<< [apiv2][body] PATCH`) })).toBe('TRANSCRIPT_MALFORMED')
  })
})

describe('the CLI failed, or nobody saw how it ended', () => {
  it.each([
    ['failed after the activation', { exitCode: 1 }, { end: 'error' }],
    ['unknown after the activation, log cut', { exitCode: null }, { end: 'cut' }],
  ] as const)('%s: PASS_WITH_INCIDENT goes to the owner', (_, record, log) => {
    expect(run({ record, log })).toMatchObject({ decision: 'owner-decision', outcome: { case: 'B', chk05: 'PASS_WITH_INCIDENT', incident: true } })
  })

  const same = { before: P0, after: { ...P0, readAt: '2030-01-01T10:02:00Z' }, settled: { ...P0, readAt: '2030-01-01T10:12:00Z' }, exitCode: 1 }
  it.each([
    ['before any request', { creation: 'none', update: false, end: 'error' }, 'C'],
    ['after creating a ruleset, before the activation', { update: false, end: 'error' }, 'F'],
  ] as const)('failed %s: nothing moved, stop', (_, log, kind) => {
    const r = run({ record: same, log })
    expect(r).toMatchObject({ decision: 'stop', problem: 'CLASSIFIED_STOP', outcome: { case: kind } })
    expect(r.evidence.activation).toBeNull()
  })

  it('a refused create is an answer: no ruleset. A server error is not.', () => {
    const status = (code: string) => changed(`<<< [apiv2][status] ${CREATE} 200`, `<<< [apiv2][status] ${CREATE} ${code}`, { update: false, end: 'error' })
      .split('\n').filter(l => !l.includes('[rules] created ruleset')).join('\n')
    expect(run({ record: same, log: status('403') }).evidence.createdRulesetId).toBeNull()
    expect(refusal({ record: same, log: status('503') })).toBe('CREATION_UNKNOWN')
  })

  it.each([
    ['cut before the update', { exitCode: null }, logFile({ update: false, end: 'cut' }), 'TRANSCRIPT_INCOMPLETE'],
    ['cut, exit code 1', { exitCode: 1 }, logFile({ update: false, end: 'cut' }), 'TRANSCRIPT_INCOMPLETE'],
    ['cut, exit code 0', { exitCode: 0 }, logFile({ end: 'cut' }), 'TRANSCRIPT_INCOMPLETE'],
    ['last line unfinished', { exitCode: 0 }, logFile().slice(0, -1), 'TRANSCRIPT_INCOMPLETE'],
    ['exit code 0 and an error', { exitCode: 0 }, logFile({ end: 'error' }), 'TRANSCRIPT_CONTRADICTS_EXIT'],
    ['exit code 1 and a success', { exitCode: 1 }, logFile(), 'TRANSCRIPT_CONTRADICTS_EXIT'],
    ['success without any update', { exitCode: 0 }, logFile({ update: false }), 'ACTIVATION_UNKNOWN'],
    ['success without a word about the ruleset', { exitCode: 0 }, logFile({ creation: 'none' }), 'CREATION_UNKNOWN'],
  ])('%s: absent is not "none"', (_, record, log, code) => {
    expect(refusal({ record, log })).toBe(code)
  })

  it.each([
    ['a create nobody answered', without(`<<< [apiv2][body] ${CREATE}`, { update: false, end: 'error' }).split('\n').filter(l => !l.includes('[rules] created ruleset')).join('\n'), 'CREATION_UNKNOWN'],
    ['an update announced and not logged', without(PATCH, { end: 'error' }).split('\n').filter(l => !l.includes('updated release')).join('\n'), 'ACTIVATION_UNKNOWN'],
  ])('failed after %s: stop, not "none"', (_, log, code) => {
    expect(refusal({ record: same, log })).toBe(code)
  })

  it('an error in a log that says it completed: neither end is believed', () => {
    const log = changed('[info] === Deploying', '[error] Error: something\n[info] === Deploying')
    expect(refusal({ log })).toBe('TRANSCRIPT_INCOMPLETE')
    expect(refusal({ log, record: { exitCode: 1 } })).toBe('ACCEPTED')
  })

  it('an end time nobody knows is not filled in', () => {
    expect(run({ record: { endedAt: null } })).toMatchObject({ decision: 'stop', outcome: { case: null, reason: 'TIME_INVALID' } })
  })
})

describe('creating is not activating', () => {
  it.each([
    ['no answer', without(`<<< [apiv2][body] ${PATCH}`), 'ACTIVATION_UNKNOWN'],
    ['no status', without(`<<< [apiv2][status] ${PATCH}`), 'TRANSCRIPT_MALFORMED'],
    ['answered 500', changed(`<<< [apiv2][status] ${PATCH} 200`, `<<< [apiv2][status] ${PATCH} 500`), 'ACTIVATION_UNKNOWN'],
    ['answered 403', changed(`<<< [apiv2][status] ${PATCH} 200`, `<<< [apiv2][status] ${PATCH} 403`), 'ACTIVATION_UNKNOWN'],
    ['no updateTime', logFile({ updateTime: null }), 'ACTIVATION_INCOMPLETE'],
    ['updateTime not a time', logFile({ updateTime: SECRET }), 'ACTIVATION_INCOMPLETE'],
    ['answer not JSON', changed(/(<<< \[apiv2\]\[body\] PATCH \S+) .*/, `<<< [apiv2][body] ${PATCH} ${SECRET}`), 'TRANSCRIPT_MALFORMED'],
    ['answer with a repeated key', changed('"createTime":"2029-01-01T00:00:00Z","updateTime"', '"updateTime":"2029-01-01T00:00:00Z","updateTime"'), 'TRANSCRIPT_MALFORMED'],
    ['answer for another ruleset', changed(`"rulesetName":"${named(ID.created)}","createTime"`, `"rulesetName":"${named('other')}","createTime"`), 'ACTIVATION_MISMATCH'],
    ['answer for a ruleset of another project', changed(`"rulesetName":"${named(ID.created)}","createTime"`, `"rulesetName":"projects/demo-other/rulesets/${ID.created}","createTime"`), 'ACTIVATION_INCOMPLETE'],
    ['answer for another database', changed(`<<< [apiv2][body] ${PATCH} {"name":"${RELEASE}"`, `<<< [apiv2][body] ${PATCH} {"name":"${RELEASE}/other"`), 'ACTIVATION_MISMATCH'],
    ['a request for another ruleset', changed(`{"release":{"name":"${RELEASE}","rulesetName":"${named(ID.created)}"`, `{"release":{"name":"${RELEASE}","rulesetName":"${named('other')}"`), 'ACTIVATION_MISMATCH'],
    ['a request for another database', changed(`{"release":{"name":"${RELEASE}"`, `{"release":{"name":"${RELEASE}/other"`), 'ACTIVATION_MISMATCH'],
    ['the CLI did not confirm it', without('[rules] updated release'), 'ACTIVATION_MISMATCH'],
    ['the CLI announced another ruleset', changed(`with ruleset ${named(ID.created)}`, `with ruleset ${named('other')}`), 'ACTIVATION_MISMATCH'],
    ['announced, never sent', without(PATCH).split('\n').filter(l => !l.includes('updated release')).join('\n'), 'ACTIVATION_UNKNOWN'],
  ])('update with %s: refused', (_, log, code) => {
    expect(refusal({ log })).toBe(code)
  })

  it.each([
    ['no answer', without(`<<< [apiv2][body] ${CREATE}`), 'CREATION_UNKNOWN'],
    ['no answer and no word of it', without(`<<< [apiv2][body] ${CREATE}`).split('\n').filter(l => !l.includes('[rules] created ruleset')).join('\n'), 'CREATION_UNKNOWN'],
    ['another id than the CLI names', changed(`[rules] created ruleset ${named(ID.created)}`, `[rules] created ruleset ${named('other')}`), 'CREATION_UNKNOWN'],
    ['the CLI names none', without('[rules] created ruleset'), 'CREATION_UNKNOWN'],
    ['both created and skipped', changed('[info] i  firestore: uploading rules firestore.rules... ', '[info] i  firestore: latest version of firestore.rules already up to date, skipping upload... '), 'TRANSCRIPT_MALFORMED'],
  ])('create with %s: never null by default', (_, log, code) => {
    expect(refusal({ log })).toBe(code)
  })

  it('the activated ruleset is not the created one', () => {
    const other = logFile().split('\n').map(l => l.includes(PATCH) || l.includes('[rules] releasing') ? l.replaceAll(ID.created, 'dddd-other') : l).join('\n')
    expect(refusal({ log: other })).toBe('ACTIVATION_MISMATCH')
  })

  it('created after the update: not a log of this CLI', () => {
    const lines = logLines()
    const [from, to] = [lines.findIndex(l => l.includes(CREATE)), lines.findIndex(l => l.includes('[rules] created ruleset'))]
    const block = lines.splice(from, to - from + 1)
    const end = lines.findIndex(l => l.includes('[rules] updated release'))
    lines.splice(end + 1, 0, ...block.map(l => l.replace(/\[2030[^\]]+\]/, '[2030-01-01T10:01:03.000Z]')))
    expect(refusal({ log: `${lines.join('\n')}\n` })).toBe('TRANSCRIPT_MALFORMED')
  })

  it('created with the id P0 had: contradiction', () => {
    const at = (time: string) => reading(ID.old, MOVED, TEXT['R-new'], time)
    const r = run({ log: { id: ID.old }, record: { before: reading(ID.old, P0.updateTime, TEXT['R-new'], P0.readAt), after: at('2030-01-01T10:02:00Z'), settled: at('2030-01-01T10:12:00Z') } })
    expect(r).toMatchObject({ decision: 'stop', outcome: { reason: 'CREATION_CONTRADICTS' } })
  })
})

describe('more than one thing happened', () => {
  it.each([
    ['update sent twice', twice(`>>> [apiv2][query] ${PATCH}`), 'REQUEST_DUPLICATE'],
    ['update answered twice', twice(`<<< [apiv2][body] ${PATCH}`), 'REQUEST_DUPLICATE'],
    ['create sent twice', twice(CREATE), 'REQUEST_DUPLICATE'],
    ['confirmed twice', twice('[rules] updated release'), 'ACTIVATION_MISMATCH'],
    ['retry after a lost connection', changed('[debug] ', `[debug] [2030-01-01T10:01:01.000Z] *** [apiv2] retrying ${RULES}/${RELEASE} without keep-alive after a premature close error\n[debug] `), 'REQUEST_RETRIED'],
    ['repeated after a 401', changed('[debug] ', '[debug] [2030-01-01T10:01:01.000Z] Got a 401 Unauthenticated error for a call that required authentication. Refreshing tokens.\n[debug] '), 'REQUEST_RETRIED'],
    ['the fallback to creating a release', changed('[rules] updated release', '[rules] ruleset update failed, attempting to create instead'), 'RELEASE_FALLBACK'],
    ['a release created', changed(new RegExp(`GET (${RULES}/projects/${PROJECT}/releases) \\[none\\]`), `POST ${RULES}/projects/${PROJECT}/releases [none]`), 'RELEASE_FALLBACK'],
    ['a ruleset deleted', changed(`GET ${RULES}/projects/${PROJECT}/releases [none]`, `DELETE ${RULES}/projects/${PROJECT}/rulesets/x [none]`), 'REQUEST_UNEXPECTED'],
    ['a database created', changed(`GET ${RULES}/projects/${PROJECT}/releases [none]`, `POST https://firestore.googleapis.com/v1/projects/${PROJECT}/databases [none]`), 'REQUEST_UNEXPECTED'],
    ['a write to another project', changed(`GET ${RULES}/projects/${PROJECT}/releases [none]`, `PATCH ${RULES}/projects/demo-other/releases/cloud.firestore [none]`), 'REQUEST_UNEXPECTED'],
    ['a write to a named database', changed(`GET ${RULES}/projects/${PROJECT}/releases [none]`, `PATCH ${RULES}/${RELEASE}/other [none]`), 'REQUEST_UNEXPECTED'],
    ['a second session in the file', logFile() + logFile(), 'TRANSCRIPT_SESSIONS'],
    ['an unknown request line', changed('>>> [apiv2][query]', '>>> [apiv3][query]'), 'TRANSCRIPT_MALFORMED'],
  ])('%s: refused', (_, log, code) => {
    expect(refusal({ log })).toBe(code)
  })
})

describe('another run, project or command', () => {
  it.each([
    ['another run', { message: 'REL-1-0001.run-b.1' }],
    ['another attempt', { message: 'REL-1-0001.run-a.2' }],
    ['another approval', { message: 'REL-1-0002.run-a.1' }],
    ['another project', { project: 'demo-other-project' }],
  ])('the log is of %s', (_, log) => {
    expect(refusal({ log })).toBe('TRANSCRIPT_COMMAND')
  })

  it.each([
    ['--force', `--debug --message ${MESSAGE}`, `--debug --force --message ${MESSAGE}`],
    ['a token', `--message ${MESSAGE}`, `--message ${MESSAGE} --token ${SECRET}`],
    ['a dry run', `--message ${MESSAGE}`, `--message ${MESSAGE} --dry-run`],
    ['more than rules', '--only firestore:rules', '--only firestore'],
    ['a relative config', CONFIG, 'firebase.json'],
    ['another config file', CONFIG, '/tmp/x/other.json'],
    ['no message', ` --message ${MESSAGE}`, ''],
  ])('the command has %s', (_, from, to) => {
    expect(refusal({ log: changed(from, to) })).toBe('TRANSCRIPT_COMMAND')
  })

  it.each([
    ['another CLI version', changed('15.39.0', '15.40.0'), 'TRANSCRIPT_VERSION'],
    ['no CLI version', without('CLI Version:'), 'TRANSCRIPT_VERSION'],
    ['no command', without('Command:'), 'TRANSCRIPT_SESSIONS'],
    ['environment overrides', changed('Platform:      linux', 'Env Overrides: FIREBASE_RULES_URL'), 'TRANSCRIPT_OVERRIDES'],
    ['a signed-in user', changed('Running auto auth', `> authorizing via signed-in user (${SECRET})`), 'CREDENTIAL_NOT_APPROVED'],
    ['a user as well', twice('Running auto auth').replace('Running auto auth', '> authorizing via FIREBASE_TOKEN environment variable'), 'CREDENTIAL_NOT_APPROVED'],
    ['no word about the credential', without('Running auto auth'), 'CREDENTIAL_NOT_APPROVED'],
    ['a line out of order', logLines().toSpliced(1, 2, logLines()[2]!, logLines()[1]!).join('\n') + '\n', 'TRANSCRIPT_TIME'],
    ['a debug line without a time', changed(/\[debug\] \[[^\]]+\] Platform/, '[debug] Platform'), 'TRANSCRIPT_MALFORMED'],
  ])('the log has %s', (_, log, code) => {
    expect(refusal({ log })).toBe(code)
  })

  it.each([
    ['the run', { run: 'run-b' }], ['the attempt', { attempt: 2 }], ['the approval', { approvalId: 'REL-1-0002' }],
  ])('the record is of another run: %s', (_, record) => {
    expect(refusal({ record })).toBe('RUN_NOT_APPROVED')
  })

  it.each([
    ['approval not yet valid', { approval: { validFrom: '2030-01-01T10:01:00.000000001Z' } }, 'APPROVAL_NOT_IN_FORCE'],
    ['approval over before the end', { approval: { validUntil: '2030-01-01T10:01:09.999999999Z' } }, 'APPROVAL_NOT_IN_FORCE'],
    ['approval over before the last log line, end unknown', { approval: { validUntil: '2030-01-01T10:01:00.500Z' }, record: { endedAt: null, exitCode: null } }, 'APPROVAL_NOT_IN_FORCE'],
    ['log before the start', { record: { startedAt: '2030-01-01T10:01:01.010000001Z' } }, 'TRANSCRIPT_TIME'],
    ['log after the end', { record: { endedAt: '2030-01-01T10:01:01.020Z' } }, 'TRANSCRIPT_TIME'],
  ])('%s, to the nanosecond', (_, c, code) => {
    expect(refusal(c)).toBe(code)
  })

  const ends = { approval: { validFrom: '2030-01-01T10:01:00Z', validUntil: '2030-01-01T10:01:10Z' } }
  it('the exact limits are inside', () => expect(run(ends).decision).toBe('owner-decision'))

  it.each([
    ['another setting', { setting: 'FIREBASE_TOKEN' }], ['two settings', { settingsPresent: 2 }], ['no setting', { settingsPresent: 0 }], ['another project', { project: 'demo-other-project' }],
  ])('credential: %s', (_, over) => {
    expect(refusal({ record: { credential: { setting: 'GOOGLE_APPLICATION_CREDENTIALS', settingsPresent: 1, project: PROJECT, ...over } } })).toBe('CREDENTIAL_NOT_APPROVED')
  })
})

describe('the freeze and the readings', () => {
  const freeze = { startedAt: '2030-01-01T09:30:00Z', confirmedAt: '2030-01-01T10:30:00Z', otherChanges: 0 }
  it.each([
    ['a change', { otherChanges: 1 }],
    ['starts after P0', { startedAt: '2030-01-01T10:00:00.000000001Z' }],
    ['confirmed before the functional check', { confirmedAt: '2030-01-01T10:12:59.999999999Z' }],
  ])('freeze: %s', (_, over) => {
    expect(refusal({ record: { freeze: { ...freeze, ...over } } })).toBe('FREEZE_BROKEN')
  })
  it('the freeze may start with P0 and end with the last check', () => {
    expect(run({ record: { freeze: { ...freeze, startedAt: P0.readAt, confirmedAt: '2030-01-01T10:13:00Z' } } }).decision).toBe('owner-decision')
  })

  it.each([['before'], ['after'], ['settled']])('%s of a named database is refused', (which) => {
    const file = recordFile(TEXT['R-new']) as Record<string, unknown>
    expect(refusal({ record: { [which]: { ...file[which] as object, releaseName: `${RELEASE}/other` } } })).toBe('RELEASE_NAME_MISMATCH')
  })

  const after = (id: string, time: string, text = TEXT['R-new']) => ({ after: reading(id, time, text, '2030-01-01T10:02:00Z'), settled: reading(id, time, text, '2030-01-01T10:12:00Z') })
  it.each([
    ['P0 missing', { before: null }, 'READING_MISSING'],
    ['P1 missing', { after: null }, 'READING_MISSING'],
    ['P1 has another updateTime, by one nanosecond', after(ID.created, '2030-01-01T10:01:01.270500002Z'), 'ACTIVATION_CONTRADICTS'],
    ['P1 has another ruleset with the approved content', after('other', MOVED), 'ACTIVATION_CONTRADICTS'],
    ['P1 has other content', after(ID.created, MOVED, 'other\n'), 'CONTENT_NOT_APPROVED'],
    ['emergency rules still active', after(ID.created, MOVED, TEXT['ER-2']), 'CONTENT_NOT_APPROVED'],
    ['the release changed before P2', { settled: reading('later', '2030-01-01T10:05:00Z', TEXT['R-new'], '2030-01-01T10:12:00Z') }, 'RELEASE_CHANGED'],
    ['the functional check failed', { functional: { result: 'failed', checkedAt: '2030-01-01T10:13:00Z' } }, 'FUNCTIONAL_FAILED'],
    ['the clock was not checked', { clockSynchronized: false }, 'CLOCK_UNVERIFIED'],
  ])('%s: stop', (_, record, reason) => {
    expect(run({ record })).toMatchObject({ decision: 'stop', problem: 'CLASSIFIED_STOP', outcome: { reason, next: 'stop' } })
  })

  it('an emergency hash equal to the approved one contradicts the approval', () => {
    expect(run({ approval: { emergency: [sha(TEXT['R-new'])] } })).toMatchObject({ decision: 'stop', outcome: { reason: 'APPROVAL_CONTRADICTS' } })
  })

  it('somebody else activated the same ruleset after P0, and the update changed nothing', () => {
    const theirs = '2030-01-01T10:00:30Z'
    const at = (time: string) => reading(ID.reused, theirs, TEXT['R-new'], time)
    expect(refusal({ log: { creation: 'skipped', updateTime: theirs }, record: { after: at('2030-01-01T10:02:00Z'), settled: at('2030-01-01T10:12:00Z') } })).toBe('ACTIVATION_NOT_FROM_REQUEST')
  })

  it('this run changed nothing, then somebody activated the same rules inside its time: not this run, though P1 matches', () => {
    const theirs = '2030-01-01T10:01:05Z'
    const at = (time: string, updated: string) => reading(ID.reused, updated, TEXT['R-new'], time)
    const r = run({ log: { creation: 'skipped', updateTime: P0.updateTime }, record: { before: at(P0.readAt, P0.updateTime), after: at('2030-01-01T10:02:00Z', theirs), settled: at('2030-01-01T10:12:00Z', theirs) } })
    expect(r).toMatchObject({ decision: 'stop', problem: 'ATTRIBUTION_UNPROVEN', outcome: { content: 'match', attribution: 'unknown', next: 'owner-decision' } })
  })
})

describe('the two files people write', () => {
  const approval = (over: Record<string, unknown>) => () => parseRunApproval(JSON.stringify(approvalFile(source(), over)))
  const record = (over: Record<string, unknown>) => () => parseRunRecord(JSON.stringify(recordFile(TEXT['R-new'], over)), PROJECT)
  const code = (f: () => unknown) => {
    try {
      f()
    } catch (error) {
      expect(String((error as Error).message)).not.toContain(SECRET)
      return (error as EvidenceError).code
    }
    return 'ACCEPTED'
  }

  it.each(Object.keys(approvalFile(source())))('approval without %s is refused', key => expect(code(approval({ [key]: undefined }))).toBe('APPROVAL_INVALID'))
  it.each(Object.keys(recordFile('')))('record without %s is refused', key => expect(code(record({ [key]: undefined }))).toBe('RECORD_INVALID'))

  it.each([
    ['another database', { database: 'other' }], ['no hash for the commit', { commit: 'HEAD' }], ['an unknown variant', { variant: 'R-old' }], ['an attempt of 0', { attempt: 0 }], ['an attempt as text', { attempt: '1' }],
    ['a free text id', { id: SECRET }], ['a malformed emergency hash', { emergency: ['x'] }], ['a repeated emergency hash', { emergency: [sha('a'), sha('a')] }], ['a time without a zone', { validFrom: '2030-01-01T09:00:00' }], ['a field nobody knows', { note: SECRET }],
  ])('approval with %s is refused', (_, over) => expect(code(approval(over))).toBe('APPROVAL_INVALID'))

  it.each([['normal', 'ER-1'], ['normal', 'ER-2'], ['emergency', 'R-new']] as const)('purpose %s does not cover %s', (purpose, variant) => {
    expect(code(() => parseRunApproval(JSON.stringify(approvalFile(source(variant), { purpose }))))).toBe('PURPOSE_MISMATCH')
  })

  it.each([
    ['an actor', { actor: 'this-run' }], ['an activation', { activation: { rulesetId: ID.created, updateTime: MOVED, actor: 'this-run' } }], ['a created ruleset', { createdRulesetId: ID.created }],
    ['a clock as text', { clockSynchronized: 'true' }], ['an exit code as text', { exitCode: '0' }], ['a day that does not exist', { startedAt: '2030-02-30T10:00:00Z' }], ['ten decimals', { startedAt: '2030-01-01T10:01:00.0000000001Z' }],
    ['a reading with an actor', { after: { ...reading(ID.created, MOVED, 'x', '2030-01-01T10:02:00Z'), actor: 'this-run' } }],
    ['a reading with a git blob id as content', { after: { ...reading(ID.created, MOVED, 'x', '2030-01-01T10:02:00Z'), contentSha256: 'a'.repeat(40) } }],
    ['a result without a time', { functional: { result: 'passed', checkedAt: null } }], ['a time without a result', { functional: { result: 'not-run', checkedAt: MOVED } }],
  ])('record with %s is refused', (_, over) => expect(code(record(over))).toBe('RECORD_INVALID'))

  it('a repeated key, a list or plain text is refused', () => {
    const file = JSON.stringify(recordFile(TEXT['R-new']))
    for (const text of [file.replace('{', '{"exitCode":1,'), `[${file}]`, 'null', SECRET, '']) expect(code(() => parseRunRecord(text, PROJECT))).toBe('RECORD_INVALID')
    expect(code(() => parseRunApproval(`[${file}]`))).toBe('APPROVAL_INVALID')
  })
})
