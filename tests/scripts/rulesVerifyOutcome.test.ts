/** N17: what a rules deploy did, cases A–J (Phase 12, F153). Synthetic evidence only. */
import { describe, expect, it } from 'vitest'
import { contentSha256 } from '../../scripts/rulesVerify/content'
import { exitCodeOf } from '../../scripts/rulesVerify/contract'
import { classifyDeploy, propagationProblem, type DeployEvidence, type ReleaseReading } from '../../scripts/rulesVerify/deployOutcome'

const hash = (text: string) => contentSha256(Buffer.from(text))
const APPROVED = hash('approved')
const ER = hash('emergency')

const reading = (over: Partial<ReleaseReading>): ReleaseReading =>
  ({ rulesetId: 'old', updateTime: '2026-12-01T00:00:00Z', content: hash('old'), readAt: '2026-12-27T10:00:00Z', ...over })
const later = (r: ReleaseReading, over: Partial<ReleaseReading> = {}): ReleaseReading => ({ ...r, readAt: '2026-12-27T10:12:00Z', ...over })

const P0 = reading({})
/** The release this run made, one minute after it started */
const P1 = reading({ rulesetId: 'mine', updateTime: '2026-12-27T10:01:00Z', content: APPROVED, readAt: '2026-12-27T10:02:00Z' })

const evidence = (over: Partial<DeployEvidence> = {}): DeployEvidence => ({
  cli: 'succeeded', startedAt: '2026-12-27T10:00:30Z', endedAt: '2026-12-27T10:01:30Z', createdRulesetId: 'mine',
  approved: APPROVED, emergency: [], before: P0, after: P1, settled: later(P1), functional: 'passed', ...over,
})
/** Nothing moved: P1 and P2 are P0 again */
const unmoved = (r: ReleaseReading) => ({ before: r, after: { ...r, readAt: '2026-12-27T10:02:00Z' }, settled: later(r) })
const wrong = { ...P1, content: hash('wrong') }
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
    ['J: another ruleset, same content', { after: foreign, settled: later(foreign) }, { case: 'J', chk05: 'FAIL', next: 'stop' }],
    ['J: moved before the CLI started', { createdRulesetId: null, after: { ...P1, updateTime: '2026-12-27T10:00:29Z' }, settled: null }, { case: 'J', chk05: 'FAIL', next: 'stop' }],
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
    expect(classifyDeploy(evidence({ after: foreign, settled: later(P1) })).case).toBe('H')
  })
  it('somebody else\'s release comes before its content', () => {
    const other = { ...foreign, content: ER }
    expect(classifyDeploy(evidence({ emergency: [ER], after: other, settled: later(other) })).case).toBe('J')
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
    for (const over of [{ settled: null }, { settled: later(P1, { readAt: '2026-12-27T10:11:59Z' }) }, { settled: later(P1, { readAt: 'not a time' }) }, { functional: 'not-run' as const }]) {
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
  it.each([['ruleset', { rulesetId: 'x' }], ['updateTime', { updateTime: '2026-12-27T10:01:01Z' }], ['content', { content: ER }]])('N30: another %s is RELEASE_CHANGED, exit 6', (_, over) => {
    expect(propagationProblem(P1, later(P1, over))).toBe('RELEASE_CHANGED')
    expect(exitCodeOf('RELEASE_CHANGED')).toBe(6)
  })
})
