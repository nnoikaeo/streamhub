/**
 * N17: what a rules deploy did, cases A–J (Phase 12, F153), and the evidence it
 * takes to say so: C-numbers are CR-575-01 (chronology), P-numbers CR-575-02
 * (attribution). Synthetic evidence only.
 */
import { describe, expect, it } from 'vitest'
import { contentSha256 } from '../../scripts/rulesVerify/content'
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

it('every combination: next-gate takes a success, usable evidence, approved content and proof or a no-op', () => {
  const already = reading({ content: APPROVED })
  let passed = 0
  for (const cli of ['succeeded', 'failed', 'unknown'] as const)
    for (const clockSynchronized of [true, false])
      for (const createdRulesetId of ['mine', 'theirs', null])
        for (const activation of [null, MINE, { ...MINE, actor: 'other' as const }, { ...MINE, actor: 'unverified' as const }, { ...MINE, rulesetId: 'x' }])
          for (const [before, after] of [[P0, P1], [P0, wrong], [P0, { ...P0, readAt: P1.readAt }], [already, { ...already, readAt: P1.readAt }], [null, P1]] as const)
            for (const settled of [null, later(after), later(after, { readAt: at('09:00:00') })])
              for (const functional of ['passed', 'failed', 'not-run'] as const) {
                const outcome = classifyDeploy(evidence({ cli, clockSynchronized, createdRulesetId, activation, before, after, settled, functional }))
                expect(outcome.operation).toBe(cli)
                const proven = before === P0 && after === P1 && activation === MINE && createdRulesetId !== 'theirs'
                const noOp = before === already && activation === null && createdRulesetId === null
                const allowed = cli === 'succeeded' && clockSynchronized && functional === 'passed' && settled !== null && settled.readAt === at('10:12:00') && (proven || noOp)
                expect(outcome.next === 'next-gate').toBe(allowed)
                expect(outcome.chk05 === 'PASS').toBe(allowed)
                if (allowed) passed++
              }
  expect(passed).toBe(3)
})
