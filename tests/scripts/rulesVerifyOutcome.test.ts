/**
 * N17: what a rules deploy did, cases A–J (Phase 12, F153), and the evidence it
 * takes to say so: C-numbers are CR-575-01 (chronology), P-numbers CR-575-02
 * (attribution), I-numbers CR-575-05 (identities), CE-numbers CR-575-06
 * (creation). Synthetic evidence only.
 */
import { describe, expect, it } from 'vitest'
import { contentSha256, gitBlobId } from '../../scripts/rulesVerify/content'
import { exitCodeOf } from '../../scripts/rulesVerify/contract'
import { classifyDeploy, propagationProblem, type ActivationRecord, type DeployEvidence, type ReleaseReading } from '../../scripts/rulesVerify/deployOutcome'
import { parseUtc } from '../../scripts/rulesVerify/utcTime'

const hash = (text: string) => contentSha256(Buffer.from(text))
const APPROVED = hash('approved')
const ER = hash('emergency')

const reading = (over: Partial<ReleaseReading>): ReleaseReading =>
  ({ rulesetId: 'old', updateTime: '2026-12-01T00:00:00Z', content: hash('old'), readAt: '2026-12-27T10:00:00Z', ...over })
const later = (r: ReleaseReading, over: Partial<ReleaseReading> = {}): ReleaseReading => ({ ...r, readAt: '2026-12-27T10:12:00Z', ...over })

const P0 = reading({})
/** The release this run made, one minute after it started */
const P1 = reading({ rulesetId: 'mine', updateTime: '2026-12-27T10:01:00Z', content: APPROVED, readAt: '2026-12-27T10:02:00Z' })

/** What the run's own release update answered */
const MINE: ActivationRecord = { rulesetId: 'mine', updateTime: P1.updateTime, actor: 'this-run' }

const evidence = (over: Partial<DeployEvidence> = {}): DeployEvidence => ({
  cli: 'succeeded', startedAt: '2026-12-27T10:00:30Z', endedAt: '2026-12-27T10:01:30Z', clockSynchronized: true,
  createdRulesetId: 'mine', activation: MINE, approved: APPROVED, emergency: [],
  before: P0, after: P1, settled: later(P1), functional: 'passed', functionalAt: '2026-12-27T10:13:00Z', ...over,
})
/** Nothing moved: P1 and P2 are P0 again, and there is no activation to have a record of */
const unmoved = (r: ReleaseReading) => ({ activation: null, before: r, after: { ...r, readAt: '2026-12-27T10:02:00Z' }, settled: later(r) })
const wrong = { ...P1, content: hash('wrong') }
/** The same content from a ruleset this run did not create */
const leftover = reading({ rulesetId: 'er', content: ER })
const foreign = { ...P1, rulesetId: 'theirs' }

describe('cases', () => {
  it.each<[string, Partial<DeployEvidence>, object]>([
    ['A: CLI succeeded, approved release', {}, { case: 'A', operation: 'succeeded', effective: 'approved', incident: false, chk05: 'PASS', next: 'next-gate' }],
    ['B: CLI failed, approved release', { cli: 'failed' }, { case: 'B', operation: 'failed', effective: 'approved', incident: true, chk05: 'PASS_WITH_INCIDENT', next: 'owner-decision' }],
    ['C: CLI failed, old release', { cli: 'failed', createdRulesetId: null, ...unmoved(P0) }, { case: 'C', operation: 'failed', effective: 'other', chk05: 'FAIL', next: 'stop' }],
    ['D (N29): CLI failed, approved rules were active before', { cli: 'failed', createdRulesetId: null, ...unmoved(reading({ content: APPROVED })) }, { case: 'D', operation: 'failed', effective: 'approved', incident: true, chk05: 'PASS_WITH_INCIDENT', next: 'owner-decision' }],
    ['E: CLI succeeded, other content', { after: wrong, settled: later(wrong) }, { case: 'E', operation: 'succeeded', effective: 'other', chk05: 'FAIL', next: 'stop' }],
    ['F (N16): ruleset created, release did not move', { cli: 'failed', ...unmoved(P0) }, { case: 'F', operation: 'failed', effective: 'other', chk05: 'FAIL', next: 'stop' }],
    ['G: after could not be read', { after: null, settled: null }, { case: 'G', effective: 'unknown', chk05: 'UNKNOWN', next: 'stop' }],
    ['G: before could not be read', { before: null }, { case: 'G', effective: 'unknown', chk05: 'UNKNOWN', next: 'stop' }],
    ['H (N19): changed while waiting', { settled: later(P1, { rulesetId: 'x', updateTime: '2026-12-27T10:05:00Z', content: hash('x') }) }, { case: 'H', effective: 'unknown', chk05: 'FAIL', next: 'stop' }],
    ['I (N20): emergency rules remain', { emergency: [ER], ...unmoved(leftover) }, { case: 'I', effective: 'other', chk05: 'FAIL', next: 'stop' }],
    ['J: another ruleset, same content', { activation: null, after: foreign, settled: later(foreign) }, { case: 'J', reason: 'RELEASE_NOT_FROM_RUN', chk05: 'FAIL', next: 'stop' }],
    ['J: moved before the CLI started', { createdRulesetId: null, activation: null, after: { ...P1, updateTime: '2026-12-27T10:00:29Z' }, settled: null }, { case: 'J', reason: 'RELEASE_NOT_FROM_RUN', chk05: 'FAIL', next: 'stop' }],
  ])('%s', (_, over, expected) => {
    expect(classifyDeploy(evidence(over))).toMatchObject(expected)
  })

  it('CLI succeeded but nothing moved and the content is wrong is E, not success', () => {
    expect(classifyDeploy(evidence({ createdRulesetId: null, ...unmoved(P0) }))).toMatchObject({ case: 'E', chk05: 'FAIL' })
  })
})

describe('when several cases fit', () => {
  it('unreadable comes before everything', () => {
    expect(classifyDeploy(evidence({ before: null, settled: later(wrong) })).case).toBe('G')
  })
  it('a change while waiting comes before somebody else\'s release', () => {
    expect(classifyDeploy(evidence({ activation: null, after: foreign, settled: later(P1, { updateTime: '2026-12-27T10:05:00Z' }) })).case).toBe('H')
  })
  it('somebody else\'s release comes before its content', () => {
    const other = { ...foreign, content: ER }
    expect(classifyDeploy(evidence({ activation: null, emergency: [ER], after: other, settled: later(other) })).case).toBe('J')
  })
  it('emergency rules come before "created, not released"', () => {
    expect(classifyDeploy(evidence({ emergency: [ER], cli: 'failed', ...unmoved(leftover) })).case).toBe('I')
  })
})

describe('the operation and the state stay apart', () => {
  it.each(['failed', 'unknown'] as const)('a CLI that %s never becomes a success or a plain PASS', (cli) => {
    const outcomes = [evidence({ cli }), evidence({ cli, ...unmoved(reading({ content: APPROVED })) }), evidence({ cli, ...unmoved(P0) })].map(classifyDeploy)
    for (const outcome of outcomes) {
      expect(outcome.operation).toBe(cli)
      expect(outcome.incident).toBe(true)
      expect(['owner-decision', 'stop']).toContain(outcome.next)
    }
  })

  it('matching content alone is not enough: propagation and the functional check', () => {
    for (const over of [{ settled: null }, { settled: later(P1, { readAt: '2026-12-27T10:11:59Z' }) }, { functional: 'not-run' as const }, { functionalAt: null }]) {
      expect(classifyDeploy(evidence(over))).toMatchObject({ case: 'A', effective: 'pending', chk05: 'PENDING', next: 'complete-checks' })
    }
    expect(classifyDeploy(evidence({ functional: 'failed' }))).toMatchObject({ case: 'A', incident: true, chk05: 'FAIL', next: 'stop' })
  })
})

describe('N19, N30: P1 and P2', () => {
  it('must be the same release, ten minutes apart', () => {
    expect(propagationProblem(P1, later(P1))).toBeNull()
    expect(propagationProblem(P1, null)).toBe('PROPAGATION_INCOMPLETE')
    expect(propagationProblem(P1, { ...P1, readAt: '2026-12-27T10:11:59.999Z' })).toBe('PROPAGATION_INCOMPLETE')
  })
  it.each([['ruleset', { rulesetId: 'x', updateTime: '2026-12-27T10:05:00Z' }], ['updateTime', { updateTime: '2026-12-27T10:01:01Z' }], ['content', { content: ER }]])('N30: another %s is RELEASE_CHANGED, exit 6', (_, over) => {
    expect(propagationProblem(P1, later(P1, over))).toBe('RELEASE_CHANGED')
    expect(exitCodeOf('RELEASE_CHANGED')).toBe(6)
  })
})

/** Nothing here may let a release go on by itself, or call the rules approved */
const expectUnusable = (over: Partial<DeployEvidence>, reason: string) => {
  const outcome = classifyDeploy(evidence(over))
  expect(outcome).toMatchObject({ case: null, reason, operation: over.cli ?? 'succeeded', content: 'unknown', effective: 'unknown', incident: true, chk05: 'UNKNOWN', next: 'stop' })
}
const at = (time: string) => `2026-12-27T${time}Z`

describe('CR-575-01: chronology', () => {
  it('C01: both readings were made an hour before the CLI started', () => {
    // The evidence of the review, which gave case A, PASS and next-gate
    const release = { rulesetId: 'mine', updateTime: at('10:01:00'), content: APPROVED }
    expectUnusable({
      startedAt: at('10:00:00'), endedAt: at('10:02:00'), before: { ...P0, readAt: at('08:59:00') },
      after: { ...release, readAt: at('09:00:00') }, settled: { ...release, readAt: at('09:20:00') },
    }, 'CHRONOLOGY_IMPOSSIBLE')
  })

  it.each<[string, Partial<DeployEvidence>]>([
    ['C02: P0 after the CLI started', { before: { ...P0, readAt: at('10:00:31') } }],
    ['C03: the CLI ended before it started', { endedAt: at('10:00:29') }],
    ['C04: P1 before the CLI ended', { endedAt: at('10:02:01') }],
    ['C05: P2 before P1', { settled: { ...P1, readAt: at('10:01:59') } }],
    ['C06: P1 names an update later than its reading', { after: { ...P1, updateTime: at('10:02:00.000000001') }, settled: null }],
    ['C06: P0 names an update later than its reading', { before: { ...P0, updateTime: at('10:00:00.5') } }],
    ['C06: P2 names an update later than its reading', { settled: later(P1, { updateTime: at('10:12:01') }) }],
    ['the release moved at a time P0 had already read past', { after: { ...P1, updateTime: at('09:59:00') }, settled: null }],
  ])('%s', (_, over) => {
    expectUnusable(over, 'CHRONOLOGY_IMPOSSIBLE')
  })

  it.each<[string, Partial<DeployEvidence>]>([
    ['C07: startedAt', { startedAt: 'soon' }],
    ['C08: endedAt', { endedAt: '' }],
    ['C08: endedAt nobody saw', { cli: 'unknown', endedAt: null }],
    ['C09: P0', { before: { ...P0, readAt: '2026-12-27' } }],
    ['C09: P1', { after: { ...P1, readAt: '2026-12-27T10:02:00+07:00' } }],
    ['C09: P2', { settled: later(P1, { readAt: 'not a time' }) }],
    ['C09: an update time', { after: { ...P1, updateTime: 'yesterday' } }],
    ['C09: the functional check', { functionalAt: 'later' }],
    ['C09: the activation record', { activation: { ...MINE, updateTime: '' } }],
    ['C10: 30 February', { before: { ...P0, updateTime: '2026-02-30T00:00:00Z' } }],
  ])('%s is not a time', (_, over) => {
    expectUnusable(over, 'TIME_INVALID')
  })

  it('C11, C12: ten minutes exactly, and one nanosecond less', () => {
    expect(classifyDeploy(evidence({ settled: { ...P1, readAt: at('10:12:00') } }))).toMatchObject({ chk05: 'PASS' })
    expect(classifyDeploy(evidence({ settled: { ...P1, readAt: at('10:11:59.999999999') } })))
      .toMatchObject({ case: 'A', reason: 'PROPAGATION_INCOMPLETE', effective: 'pending', chk05: 'PENDING', next: 'complete-checks' })
  })

  it('C13: readings at the same moment as the step next to them are in order', () => {
    expect(classifyDeploy(evidence({ startedAt: P0.readAt, endedAt: P1.readAt }))).toMatchObject({ case: 'A', reason: null, attribution: 'verified', chk05: 'PASS', next: 'next-gate' })
  })

  it('C14: a missing reading never passes', () => {
    for (const over of [{ before: null }, { after: null }, { before: null, after: null, settled: null }]) {
      expect(classifyDeploy(evidence(over))).toMatchObject({ case: 'G', reason: 'READING_MISSING', effective: 'unknown', chk05: 'UNKNOWN', next: 'stop' })
    }
    expect(classifyDeploy(evidence({ settled: null }))).toMatchObject({ reason: 'PROPAGATION_INCOMPLETE', next: 'complete-checks' })
  })

  it('C15: a clock that was not checked', () => {
    expectUnusable({ clockSynchronized: false }, 'CLOCK_UNVERIFIED')
  })

  it('a functional check made before the rules had settled does not count', () => {
    for (const functionalAt of [at('09:00:00'), at('10:11:59.999')]) {
      expect(classifyDeploy(evidence({ functionalAt }))).toMatchObject({ case: 'A', reason: 'FUNCTIONAL_TOO_EARLY', chk05: 'PENDING', next: 'complete-checks' })
    }
  })

  it('reads UTC to the nanosecond, and nothing else', () => {
    expect(parseUtc('1970-01-01T00:00:01.5Z')).toBe(1_500_000_000n)
    expect(parseUtc('1970-01-01T00:00:00.000000001Z')).toBe(1n)
    expect(parseUtc('2024-02-29T00:00:00Z')).not.toBeNull()
    for (const value of ['2025-02-29T00:00:00Z', '2026-13-01T00:00:00Z', '2026-12-27T24:00:00Z', '2026-12-27T10:00:60Z', '2026-12-27T10:00:00', '2026-12-27T10:00:00.1234567890Z', ' 2026-12-27T10:00:00Z', 0, null, undefined]) {
      expect(parseUtc(value)).toBeNull()
    }
  })
})

describe('CR-575-02: attribution', () => {
  const unproven = { case: null, reason: 'ACTIVATION_UNPROVEN', content: 'match', attribution: 'unknown', chk05: 'UNKNOWN', incident: true }

  it('P01, P03, P11: the right content inside the run\'s window shows nothing about who put it there', () => {
    // The evidence of the review, which gave case A, PASS and next-gate
    expect(classifyDeploy(evidence({ createdRulesetId: null, activation: null }))).toEqual({
      ...unproven, operation: 'succeeded', effective: 'approved', next: 'owner-decision',
    })
  })

  it('a matching created ruleset is not a record of activating it', () => {
    expect(classifyDeploy(evidence({ activation: null }))).toMatchObject({ ...unproven, next: 'owner-decision' })
  })

  it('P13: a record that does not say who', () => {
    expect(classifyDeploy(evidence({ activation: { ...MINE, actor: 'unverified' } }))).toMatchObject({ ...unproven, next: 'owner-decision' })
  })

  it('unproven comes with its open checks first, and a failed one stops it', () => {
    expect(classifyDeploy(evidence({ activation: null, settled: null }))).toMatchObject({ ...unproven, effective: 'pending', next: 'complete-checks' })
    expect(classifyDeploy(evidence({ activation: null, functional: 'failed' }))).toMatchObject({ case: null, reason: 'FUNCTIONAL_FAILED', chk05: 'FAIL', next: 'stop' })
  })

  it.each<[string, Partial<DeployEvidence>]>([
    ['P02: another ruleset than the one this run created', { activation: null, after: foreign, settled: later(foreign) }],
    ['P09: somebody else\'s activation, by its record', { createdRulesetId: null, activation: { ...MINE, actor: 'other' } }],
    ['P10: this run\'s ruleset, activated again after the run ended', { activation: null, after: { ...P1, updateTime: at('10:01:31') }, settled: null }],
  ])('%s', (_, over) => {
    expect(classifyDeploy(evidence(over))).toMatchObject({ case: 'J', reason: 'RELEASE_NOT_FROM_RUN', content: 'match', attribution: 'inconsistent', effective: 'pending', chk05: 'FAIL', next: 'stop' })
  })

  it.each<[string, Partial<DeployEvidence>]>([
    ['the record names another ruleset', { activation: { ...MINE, rulesetId: 'x' } }],
    ['P10: the record names another update of the same ruleset', { activation: { ...MINE, updateTime: at('10:00:59') } }],
    ['the record names this run, the created ruleset does not', { createdRulesetId: 'x' }],
    ['a record of an activation, and a release that did not move', { ...unmoved(reading({ content: APPROVED })), activation: MINE }],
    ['a CLI that succeeded with a new ruleset, and a release that did not move', unmoved(reading({ content: APPROVED }))],
  ])('P12: %s', (_, over) => {
    expect(classifyDeploy(evidence(over))).toMatchObject({ case: null, reason: 'ACTIVATION_CONTRADICTS', content: 'match', attribution: 'inconsistent', effective: 'pending', chk05: 'UNKNOWN', next: 'stop' })
  })

  it('P12: readings that cannot both be true', () => {
    expectUnusable({ settled: later(P1, { content: ER }) }, 'READINGS_CONTRADICT')
    expectUnusable({ settled: later(P1, { rulesetId: 'x' }) }, 'READINGS_CONTRADICT')
  })

  it('P04, P06: verified, with a new ruleset or a reused one', () => {
    for (const createdRulesetId of ['mine', null]) {
      expect(classifyDeploy(evidence({ createdRulesetId }))).toEqual({
        case: 'A', reason: null, operation: 'succeeded', content: 'match', attribution: 'verified', effective: 'approved', incident: false, chk05: 'PASS', next: 'next-gate',
      })
    }
  })

  it('the same update time written with other precision is the same time', () => {
    expect(classifyDeploy(evidence({ activation: { ...MINE, updateTime: at('10:01:00.000') } }))).toMatchObject({ attribution: 'verified' })
  })

  it('P05: a no-op says the rules were there already', () => {
    expect(classifyDeploy(evidence({ createdRulesetId: null, ...unmoved(reading({ content: APPROVED })) })))
      .toMatchObject({ case: 'A', reason: 'ALREADY_ACTIVE', attribution: 'not-applicable', chk05: 'PASS', next: 'next-gate' })
  })

  it.each(['failed', 'unknown'] as const)('P07, P08: a CLI that %s, with and without proof', (cli) => {
    expect(classifyDeploy(evidence({ cli }))).toMatchObject({ case: 'B', operation: cli, attribution: 'verified', chk05: 'PASS_WITH_INCIDENT', next: 'owner-decision' })
    expect(classifyDeploy(evidence({ cli, activation: null }))).toMatchObject({ ...unproven, operation: cli, next: 'owner-decision' })
  })

  it('P14: proof does not rescue an impossible order', () => {
    expectUnusable({ endedAt: at('10:03:00') }, 'CHRONOLOGY_IMPOSSIBLE')
  })

  it('P15: verified, not settled', () => {
    expect(classifyDeploy(evidence({ settled: null }))).toMatchObject({ case: 'A', attribution: 'verified', effective: 'pending', chk05: 'PENDING', next: 'complete-checks' })
  })

  it('wrong content is reported as wrong, whoever activated it', () => {
    expect(classifyDeploy(evidence({ activation: null, after: wrong, settled: later(wrong) }))).toMatchObject({ case: 'E', attribution: 'unknown', chk05: 'FAIL', next: 'stop' })
  })
})

/** A value the types forbid. Evidence is typed in by a person or read from a file, where types stop nothing. */
const raw = (value: unknown) => value as never

describe('CR-575-05: identities', () => {
  const NOT_A_RULESET_ID: [string, unknown][] = [
    ['empty', ''], ['only whitespace', ' \t'], ['a leading space', ' mine'], ['a trailing newline', 'mine\n'], ['a space inside', 'mi ne'],
    ['a slash', 'rulesets/mine'], ['a full resource name', 'projects/demo-local-check/rulesets/mine'], ['a dot', 'mi.ne'], ['a colon', 'mi:ne'], ['not ASCII', 'miné'],
    ['undefined', undefined], ['null', null], ['a number', 7], ['a boolean', true], ['an array', ['mine']], ['an object', { id: 'mine' }],
  ]
  const NOT_A_CONTENT_HASH: [string, unknown][] = [
    ['empty', ''], ['only whitespace', ' '.repeat(64)], ['a leading space', ` ${APPROVED}`], ['a trailing newline', `${APPROVED}\n`],
    ['truncated', APPROVED.slice(1)], ['too long', `${APPROVED}0`], ['not hexadecimal', `g${APPROVED.slice(1)}`], ['upper case', 'AB'.repeat(32)],
    ['a git blob id', gitBlobId(Buffer.from('approved'))], ['a prefix', `sha256:${APPROVED}`],
    ['undefined', undefined], ['null', null], ['a number', 7], ['a boolean', true], ['an array', [APPROVED]], ['an object', {}],
  ]
  const already = reading({ content: APPROVED })
  const noOp = { createdRulesetId: null, ...unmoved(already) }

  it('I09: the activation record, P1 and P2 agree on an empty id', () => {
    // The first evidence of the review, which gave case A, PASS and next-gate
    const nameless = { ...P1, rulesetId: '' }
    expectUnusable({ createdRulesetId: null, after: nameless, settled: later(nameless), activation: { ...MINE, rulesetId: '' } }, 'IDENTITY_INVALID')
  })

  it('I08: a no-op between three empty ids', () => {
    // The second evidence of the review, which gave ALREADY_ACTIVE, PASS and next-gate
    expectUnusable({ createdRulesetId: null, ...unmoved({ ...already, rulesetId: '' }) }, 'IDENTITY_INVALID')
  })

  describe.each(NOT_A_RULESET_ID)('I01–I07: a ruleset id that is %s', (_, value) => {
    it.each<[string, Partial<DeployEvidence>]>([
      ['I01: P0', { before: { ...P0, rulesetId: raw(value) } }],
      ['I02: P1', { after: { ...P1, rulesetId: raw(value) }, settled: null }],
      ['I03: P2', { settled: later(P1, { rulesetId: raw(value) }) }],
      ['I04: the activation record', { activation: { ...MINE, rulesetId: raw(value) } }],
      // null is the contract's own way to say that this run created none
      ...(value === null ? [] : [['I05: the created ruleset', { createdRulesetId: raw(value) }] as [string, Partial<DeployEvidence>]]),
      ['I08: a no-op', { createdRulesetId: null, ...unmoved({ ...already, rulesetId: raw(value) }) }],
      ['I09: an activation that agrees', { createdRulesetId: null, after: { ...P1, rulesetId: raw(value) }, settled: later(P1, { rulesetId: raw(value) }), activation: { ...MINE, rulesetId: raw(value) } }],
    ])('%s', (_, over) => {
      expectUnusable(over, 'IDENTITY_INVALID')
    })
  })

  describe.each(NOT_A_CONTENT_HASH)('I10: a content hash that is %s', (_, value) => {
    const content = raw(value)
    it.each<[string, Partial<DeployEvidence>]>([
      ['the approved one', { approved: content }],
      ['P0', { before: { ...P0, content } }],
      ['P1', { after: { ...P1, content }, settled: null }],
      ['P2', { settled: later(P1, { content }) }],
      ['an emergency one', { emergency: [ER, content] }],
      ['all that agree', { approved: content, after: { ...P1, content }, settled: later(P1, { content }) }],
      ['a no-op', { approved: content, createdRulesetId: null, ...unmoved({ ...already, content }) }],
    ])('%s', (_, over) => {
      expectUnusable(over, 'IDENTITY_INVALID')
    })
  })

  it.each<[string, unknown]>([['missing', undefined], ['null', null], ['one hash, not a list', ER], ['an object', { 0: ER }], ['a list with a hole', Array(1)]])('I10: an emergency list that is %s', (_, emergency) => {
    expectUnusable({ emergency: raw(emergency) }, 'IDENTITY_INVALID')
    expectUnusable({ ...noOp, emergency: raw(emergency) }, 'IDENTITY_INVALID')
  })

  it('rules cannot be approved and forbidden at once', () => {
    expectUnusable({ emergency: [ER, APPROVED] }, 'APPROVAL_CONTRADICTS')
    expectUnusable({ ...noOp, emergency: [APPROVED] }, 'APPROVAL_CONTRADICTS')
  })

  it.each<[string, unknown]>([['undefined', undefined], ['false', false], ['empty', ''], ['text', 'mine'], ['a list', [MINE]], ['without fields', {}]])('an activation or P2 that is %s is not null', (_, value) => {
    expectUnusable({ activation: raw(value) }, 'IDENTITY_INVALID')
    expectUnusable({ ...noOp, activation: raw(value) }, 'IDENTITY_INVALID')
    expectUnusable({ settled: raw(value) }, 'IDENTITY_INVALID')
  })

  it.each<[string, Partial<DeployEvidence>, string]>([
    ['the functional check', { functional: raw('PASSED') }, 'EVIDENCE_INVALID'],
    ['the functional check, missing', { functional: raw(undefined) }, 'EVIDENCE_INVALID'],
    ['the actor', { activation: { ...MINE, actor: raw('This-Run') } }, 'EVIDENCE_INVALID'],
    ['the actor, missing', { activation: { ...MINE, actor: raw(undefined) } }, 'EVIDENCE_INVALID'],
    ['the clock, as text that says no', { clockSynchronized: raw('false') }, 'CLOCK_UNVERIFIED'],
    ['the clock, as a number', { clockSynchronized: raw(1) }, 'CLOCK_UNVERIFIED'],
    ['the clock, missing', { clockSynchronized: raw(undefined) }, 'CLOCK_UNVERIFIED'],
  ])('a value outside the contract: %s', (_, over, reason) => {
    expectUnusable(over, reason)
  })

  it.each([undefined, null, '', 'Succeeded', 'token=secret', ['succeeded']])('a CLI result of %j is unknown, and is not repeated', (cli) => {
    const expected = { operation: 'unknown', content: 'unknown', attribution: 'unknown', effective: 'unknown', incident: true, chk05: 'UNKNOWN', next: 'stop' }
    expect(classifyDeploy(evidence({ cli: raw(cli) }))).toEqual({ ...expected, case: null, reason: 'EVIDENCE_INVALID' })
    expect(classifyDeploy(evidence({ cli: raw(cli), before: null }))).toEqual({ ...expected, case: 'G', reason: 'READING_MISSING' })
  })

  describe('which reason comes first', () => {
    const nameless = { ...P1, rulesetId: '' }
    it.each(['failed', 'unknown'] as const)('the operation stays what was seen: a CLI that %s', (cli) => {
      expectUnusable({ cli, after: nameless, settled: later(nameless) }, 'IDENTITY_INVALID')
    })
    it('a missing reading before an invalid one', () => {
      expect(classifyDeploy(evidence({ before: null, after: nameless }))).toMatchObject({ case: 'G', reason: 'READING_MISSING', next: 'stop' })
    })
    it('an invalid identity before times, contradictions, changes and failed checks', () => {
      expectUnusable({ after: nameless, startedAt: 'soon' }, 'IDENTITY_INVALID')
      expectUnusable({ settled: later(P1, { rulesetId: '', content: ER }) }, 'IDENTITY_INVALID')
      expectUnusable({ settled: later(P1, { rulesetId: '', updateTime: at('10:05:00') }) }, 'IDENTITY_INVALID')
      expectUnusable({ after: nameless, settled: null, functional: 'failed' }, 'IDENTITY_INVALID')
      expectUnusable({ after: nameless, settled: null, functional: 'not-run', functionalAt: null }, 'IDENTITY_INVALID')
    })
  })

  it('P1 and P2 without an identity have not been shown to be the same release', () => {
    for (const bad of [{ ...P1, rulesetId: '' }, { ...P1, content: raw('') }]) {
      expect(propagationProblem(bad, later(bad))).toBe('IDENTITY_INVALID')
      expect(propagationProblem(P1, later(bad))).toBe('IDENTITY_INVALID')
    }
  })

  it('I11: valid identities still pass, whatever form the id has', () => {
    const passed = { operation: 'succeeded', content: 'match', effective: 'approved', incident: false, chk05: 'PASS', next: 'next-gate' }
    for (const rulesetId of ['mine', '0f8fad5b-d9cb-469f-a165-70867728950e', 'a1B2_c3', 'f'.repeat(40)]) {
      const release = { ...P1, rulesetId }
      for (const createdRulesetId of [rulesetId, null]) {
        expect(classifyDeploy(evidence({ createdRulesetId, after: release, settled: later(release), activation: { ...MINE, rulesetId } })))
          .toEqual({ ...passed, case: 'A', reason: null, attribution: 'verified' })
      }
      expect(classifyDeploy(evidence({ createdRulesetId: null, ...unmoved({ ...already, rulesetId }) })))
        .toEqual({ ...passed, case: 'A', reason: 'ALREADY_ACTIVE', attribution: 'not-applicable' })
    }
  })

  it('I11: emergency rules can be the approved ones, with others listed as forbidden', () => {
    const release = { ...P1, content: ER }
    expect(classifyDeploy(evidence({ approved: ER, emergency: [hash('another emergency')], after: release, settled: later(release) }))).toMatchObject({ case: 'A', reason: null, chk05: 'PASS', next: 'next-gate' })
  })
})

describe('CR-575-06: a ruleset cannot be older than the run that created it', () => {
  // Rulesets are immutable and their ids unique, so one that P0 saw active was not made by this run
  const already = reading({ rulesetId: 'x', content: APPROVED })
  /** The same ruleset, activated again by this run. Allowed, as long as nobody says the run created it. */
  const again = { ...already, updateTime: P1.updateTime, readAt: P1.readAt }
  const reactivated = { before: already, after: again, settled: later(again), activation: { ...MINE, rulesetId: 'x' } }
  const created = { createdRulesetId: 'x' }

  it('CE01: activated again, in evidence that is otherwise complete', () => {
    // The evidence of the review, which gave case A, PASS and next-gate
    expect(classifyDeploy(evidence({ ...reactivated, ...created }))).toEqual({
      case: null, reason: 'CREATION_CONTRADICTS', operation: 'succeeded', content: 'unknown', attribution: 'unknown', effective: 'unknown', incident: true, chk05: 'UNKNOWN', next: 'stop',
    })
  })

  it.each<[string, Partial<DeployEvidence>]>([
    ['CE02: nothing moved', { ...unmoved(already) }],
    ['CE03: the CLI failed', { ...reactivated, cli: 'failed' }],
    ['CE03: the CLI failed and nothing moved', { ...unmoved(already), cli: 'failed' }],
    ['CE04: nobody saw how the CLI ended', { ...reactivated, cli: 'unknown' }],
    ['CE04: the same, and nothing moved', { ...unmoved(already), cli: 'unknown' }],
    ['CE05: P1 is another ruleset', { before: already }],
    ['CE05: P1 is another ruleset with other content', { before: already, after: wrong, settled: null, activation: null }],
    ['CE06: no record of an activation', { ...reactivated, activation: null }],
    ['CE06: a record of somebody else\'s activation', { ...reactivated, activation: { ...MINE, rulesetId: 'x', actor: 'other' } }],
    ['CE12: emergency rules remain', { ...unmoved({ ...already, content: ER }), emergency: [ER] }],
    ['CE12: the functional check failed', { ...reactivated, functional: 'failed' }],
    ['CE12: not settled', { ...reactivated, settled: null }],
    ['CE12: changed while waiting', { ...reactivated, settled: later(P1, { updateTime: '2026-12-27T10:05:00Z' }) }],
  ])('%s', (_, over) => {
    expectUnusable({ ...over, ...created }, 'CREATION_CONTRADICTS')
  })

  const passed = { operation: 'succeeded', content: 'match', effective: 'approved', incident: false, chk05: 'PASS', next: 'next-gate' }
  it('CE07: the same activation, reported as a reuse', () => {
    expect(classifyDeploy(evidence({ ...reactivated, createdRulesetId: null }))).toEqual({ ...passed, case: 'A', reason: null, attribution: 'verified' })
  })
  it('CE08: a new ruleset, activated by this run', () => {
    expect(classifyDeploy(evidence({ before: already }))).toEqual({ ...passed, case: 'A', reason: null, attribution: 'verified' })
  })
  it('CE09: a no-op', () => {
    expect(classifyDeploy(evidence({ ...unmoved(already), createdRulesetId: null }))).toEqual({ ...passed, case: 'A', reason: 'ALREADY_ACTIVE', attribution: 'not-applicable' })
  })
  it('CE13: a ruleset that was created and never activated is still F, or D when the approved rules were there before', () => {
    expect(classifyDeploy(evidence({ cli: 'failed', ...unmoved(P0) }))).toMatchObject({ case: 'F', chk05: 'FAIL', next: 'stop' })
    expect(classifyDeploy(evidence({ cli: 'failed', ...unmoved(already) }))).toMatchObject({ case: 'D', chk05: 'PASS_WITH_INCIDENT', next: 'owner-decision' })
  })

  it('CE10: a missing reading comes first', () => {
    expect(classifyDeploy(evidence({ ...created, before: null }))).toMatchObject({ case: 'G', reason: 'READING_MISSING', chk05: 'UNKNOWN', next: 'stop' })
    expect(classifyDeploy(evidence({ ...created, before: already, after: null }))).toMatchObject({ case: 'G', reason: 'READING_MISSING', chk05: 'UNKNOWN', next: 'stop' })
  })
  it('CE11: two empty ids are no identity, not a contradiction', () => {
    expectUnusable({ createdRulesetId: '', before: { ...already, rulesetId: '' } }, 'IDENTITY_INVALID')
  })
  it.each<[string, Partial<DeployEvidence>, string]>([
    ['approved and forbidden', { emergency: [APPROVED] }, 'APPROVAL_CONTRADICTS'],
    ['a functional result that is not one', { functional: raw('PASSED') }, 'EVIDENCE_INVALID'],
    ['a time that is not one', { startedAt: 'soon' }, 'TIME_INVALID'],
    ['an unchecked clock', { clockSynchronized: false }, 'CLOCK_UNVERIFIED'],
    ['readings that contradict each other', { settled: later(again, { content: ER }) }, 'READINGS_CONTRADICT'],
    // P0 shows what was there before the run only when it was read before the run
    ['P0 read after the run started', { before: { ...already, readAt: '2026-12-27T10:00:31Z' } }, 'CHRONOLOGY_IMPOSSIBLE'],
  ])('CE12: %s comes first', (_, over, reason) => {
    expectUnusable({ ...reactivated, ...created, ...over }, reason)
  })
})

it('every combination: next-gate takes a success, usable evidence, approved content and proof or a no-op', () => {
  const already = reading({ content: APPROVED })
  let passed = 0
  for (const cli of ['succeeded', 'failed', 'unknown'] as const)
    for (const clockSynchronized of [true, false])
      for (const createdRulesetId of ['mine', 'theirs', 'old', null])
        for (const activation of [null, MINE, { ...MINE, actor: 'other' as const }, { ...MINE, actor: 'unverified' as const }, { ...MINE, rulesetId: 'x' }])
          for (const [before, after] of [[P0, P1], [P0, wrong], [P0, { ...P0, readAt: P1.readAt }], [already, { ...already, readAt: P1.readAt }], [null, P1]] as const)
            for (const settled of [null, later(after), later(after, { readAt: at('09:00:00') })])
              for (const functional of ['passed', 'failed', 'not-run'] as const) {
                const outcome = classifyDeploy(evidence({ cli, clockSynchronized, createdRulesetId, activation, before, after, settled, functional }))
                expect(outcome.operation).toBe(cli)
                const proven = before === P0 && after === P1 && activation === MINE && (createdRulesetId === 'mine' || createdRulesetId === null)
                const noOp = before === already && activation === null && createdRulesetId === null
                const allowed = cli === 'succeeded' && clockSynchronized && functional === 'passed' && settled !== null && settled.readAt === at('10:12:00') && (proven || noOp)
                expect(outcome.next === 'next-gate').toBe(allowed)
                expect(outcome.chk05 === 'PASS').toBe(allowed)
                if (createdRulesetId === before?.rulesetId) expect(outcome).toMatchObject({ case: null, chk05: 'UNKNOWN', next: 'stop' })
                if (allowed) passed++
              }
  expect(passed).toBe(3)
})
