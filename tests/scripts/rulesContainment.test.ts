/**
 * What one deploy of the emergency rules means for containment (Phase 12, ER-EV-2). The rules part
 * comes from the real `rules:evidence` in a throwaway repository; everything else is synthetic, see
 * fixtures/rulesContainment.ts. Offline.
 */
import { spawnSync } from 'node:child_process'
import { linkSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { next, type ApiState } from '../../scripts/rulesContainment/state'
import { EVENTS, Stop } from '../../scripts/rulesContainment/contract'
import { runContainment } from '../../scripts/rulesContainment/run'
import type { Check, RoundEvent } from '../../scripts/rulesContainment/inputs'
import type { runEvidence } from '../../scripts/rulesEvidence/run'
import { ID, MOVED, reading } from './fixtures/rulesEvidence'
import type { RulesRepo } from './fixtures/rulesRepo'
import {
  assessCase, C1, check, CLOSE, CLOSED, closed, CLOSING, event, held, issue, LOST, notReady, NOW, on, OTHER, papersOf, PARTIAL, REOPENED, rulesRepo, rulesRun,
  SAFE, safe, SERVING, T, UNRESOLVED, type Case, type RulesRun,
} from './fixtures/rulesContainment'

let repo: RulesRepo
let good: RulesRun
beforeAll(() => {
  repo = rulesRepo()
  good = rulesRun(repo)
})
afterAll(() => repo.remove())

const FULL = 'full-candidate'
const PART = 'partial'
type Row = [name: string, want: string, c: Case]
const answer = (c: Case) => {
  const o = assessCase(c, good)
  return o.problem ?? o.containment
}
const table = (rows: Row[]) => it.each(rows)('%s: %s', (_, want, c) => {
  const o = assessCase(c, good)
  expect(o.problem ?? o.containment).toBe(want)
  expect(o.exit).toBe(want === FULL ? 10 : want === PART ? 13 : 12)
})
/** Open and proven safe, and then these checks as well */
const alsoChecked = (checks: Check[], over: Case['record'] = {}): Case => ({ record: { ...SAFE, checks: [C1, ...checks], ...over } })
const failed = (from: string, to: string, over: Partial<Check> = {}) => check('C2', from, to, 'failed', over)
const both = <K extends keyof typeof CLOSED.readings[number]>(over: Pick<typeof CLOSED.readings[number], K>) => ({ record: { readings: CLOSED.readings.map(x => ({ ...x, ...over })) } })
const first = (over: object): Case['issued'] => l => [{ ...l[0]!, ...over }, ...l.slice(1)]
/** Closed again after a loss, read closed at 10:20 */
const AGAIN = [event('10:18:00', 'close-started'), event('10:21:00', 'close-proven', 'R3')]
const R3 = closed('R3', '10:20:00')

describe('the deployment and the containment are two answers', () => {
  it('full: verified, closed before and after, and still the decision of the owner', () => {
    const o = assessCase({}, good)
    expect(o).toMatchObject({ exit: 10, decision: 'owner-decision', deployment: 'verified', containment: FULL, api: { beforeDeploy: 'closed', now: 'closed', closedBy: 'approved-operation' } })
    expect(o.limits).toEqual(expect.arrayContaining(['OWNER_DECIDES', 'RESULT_IS_NOT_AN_APPROVAL', 'NO_AGE_LIMIT']))
  })

  it('partial: the deploy is as verified, and the containment is not full', () => {
    expect(assessCase({ approval: PARTIAL, record: UNRESOLVED }, good)).toMatchObject({ exit: 13, decision: 'partial', deployment: 'verified', containment: PART, reason: 'PARTIAL_APPROVAL', approval: { scope: 'partial' } })
  })

  it('a partial result of a full approval does not change what was approved', () => {
    const o = assessCase({ record: { events: [...CLOSE, event('10:05:00', 'evidence-lost', null, notReady)] } }, good)
    expect(o).toMatchObject({ exit: 13, containment: PART, reason: 'API_LOST_AFTER_DEPLOY', approval: { scope: 'full' } })
  })

  it('a verified deploy stays visible when the containment stops', () => {
    expect(assessCase({ record: { events: [] } }, good)).toMatchObject({ exit: 12, deployment: 'verified', containment: 'not-shown', problem: 'API_NOT_PROVEN' })
  })

  it('a deploy that is not verified: nothing is weighed', () => {
    const other = rulesRun(repo, 'ER-2', { after: reading(ID.created, MOVED, 'other\n', T('10:02:00')), settled: null })
    const open = rulesRun(repo, 'ER-2', { functional: { result: 'not-run', checkedAt: null } })
    for (const run of [other, open]) expect(assessCase({ run }, good)).toMatchObject({ exit: 12, deployment: 'not-verified', containment: 'not-shown', problem: 'DEPLOYMENT_NOT_VERIFIED' })
  })

  it('ages are shown and refuse nothing: no limit is decided', () => {
    expect(assessCase({ record: SAFE }, good)).toMatchObject({ ages: { atDeploy: { reading: 3420, controls: 4260, held: 3480 }, now: { reading: 2760, controls: 7800, held: 2820 } } })
  })

  it('names a check that did not pass and carries no weight here', () => {
    const checks = [failed('10:15:00', '10:16:00', { check: 'other' })]
    for (const c of [{ record: { checks } }, { approval: PARTIAL, record: { ...UNRESOLVED, checks } }]) expect(assessCase(c, good)).toMatchObject({ notWeighed: [{ id: 'C2', result: 'failed' }] })
  })
})

describe('approval, scope and identity', () => {
  table([
    ['full, open and proven safe', FULL, { record: SAFE }],
    ['partial approval though the API was closed', 'PARTIAL_WITH_SAFE_API', { approval: PARTIAL }],
    ['full approval, API unresolved', 'FULL_WITHOUT_SAFE_API', { record: { ...UNRESOLVED, proposedEnd: 'full' } }],
    ['partial, proposed as full', 'PARTIAL_IS_NEVER_FULL', { approval: PARTIAL, record: { ...UNRESOLVED, proposedEnd: 'full' } }],
    ['operation and approval of different scopes', 'APPROVAL_TYPE_MISMATCH', { approval: { approval: PARTIAL.approval } }],
    ['the other way round', 'APPROVAL_TYPE_MISMATCH', { approval: { operation: PARTIAL.operation }, record: UNRESOLVED }],
    ['no operation', 'SCOPE_MISSING', { approval: { operation: undefined } }],
    ['an operation nobody knows', 'SCOPE_UNKNOWN', { approval: { operation: 'deploy ER-1' } }],
    ['the name of something every object has', 'SCOPE_UNKNOWN', { approval: { operation: 'constructor' } }],
    ['another incident', 'INCIDENT_MISMATCH', { approval: { incident: 'DEMO-2' } }],
    ['another round', 'INCIDENT_MISMATCH', { approval: { round: 2 } }],
    ['the list is of another round', 'INCIDENT_MISMATCH', { list: { round: 2 } }],
    ['another run', 'RUN_NOT_APPROVED', { approval: { run: 'run-b' } }],
    ['another attempt', 'RUN_NOT_APPROVED', { approval: { attempt: 2 } }],
    ['the record names another approval', 'RUN_NOT_APPROVED', { record: { approvalId: 'APPROVAL-9' } }],
    ['expired before the rules were settled', 'APPROVAL_NOT_IN_FORCE', { approval: { validUntil: T('10:11:59') } }],
    ['ends as the rules were settled', FULL, { approval: { validUntil: T('10:12:00') } }],
    ['written after the deploy', 'APPROVAL_NOT_IN_FORCE', { approval: { issuedAt: T('10:30:00') } }],
    ['used before', 'APPROVAL_USED_BEFORE', { used: u => [...u, { id: 'APPROVAL-1', operation: 'rules:ER-2:full', usedAt: T('10:01:00') }] }],
    ['written in an earlier step', 'STEP_CHANGED', { approval: { issuedAt: T('09:09:00') } }],
    ['for another step', 'STEP_CHANGED', { approval: { step: 'restore' } }],
    ['the path changed', 'STEP_CHANGED', { record: { path: 'path-2' } }],
    ['for another variant', 'VARIANT_MISMATCH', { approval: { variant: 'ER-1' } }],
    ['for another source', 'RULES_APPROVAL_NOT_BOUND', { approval: { sourceSha256: '0'.repeat(64) } }],
    ['for another commit', 'RULES_APPROVAL_NOT_BOUND', { approval: { commit: '0'.repeat(40) } }],
    ['for another rules approval', 'RULES_APPROVAL_NOT_BOUND', { approval: { rulesApprovalSha256: '0'.repeat(64) } }],
    ['changed after it was signed', 'APPROVAL_NOT_THE_SIGNED_ONE', { textAfterNote: x => { x.approval = x.approval.replace('12:00:00', '13:00:00') } }],
    ['the list changed after it was noted', 'APPROVALS_NOT_THE_NOTED_ONES', { textAfterNote: x => { x.approvals = x.approvals.replace('12:00:00', '13:00:00') } }],
    ['the register changed after the approval', 'TARGETS_NOT_THE_APPROVED_ONES', { text: x => { x.targets = x.targets.replace(SERVING, OTHER) } }],
    ['the register was written from what was read', 'TARGETS_WRITTEN_LATE', { targets: { issuedAt: T('09:15:00') } }],
    ['one revision for both', 'TARGETS_AMBIGUOUS', { targets: { serving: CLOSING } }],
    ['the register is of another project than the rules', 'PROJECT_MISMATCH', { targets: { project: 'demo-other' } }],
    ['the record names the log of another run', 'RULES_FILES_MISMATCH', { record: { transcriptSha256: '1'.repeat(64) } }],
    ['the record names another rules record', 'RULES_FILES_MISMATCH', { record: { rulesRecordSha256: '1'.repeat(64) } }],
    ['a ledger with one approval twice', 'LEDGER_INVALID', { used: u => [...u, ...u] }],
  ])

  it('ER-1 was deployed', () => expect(answer({ run: rulesRun(repo, 'ER-1') })).toBe('VARIANT_MISMATCH'))
  it('the rules record changed after it was judged', () => {
    expect(answer({ run: { ...good, rulesRecord: good.rulesRecord.replace('10:12:00', '10:13:00') } })).toBe('RULES_FILES_MISMATCH')
  })
})

describe('the form of the papers', () => {
  table([
    ['another schema', 'SCHEMA_UNKNOWN', { approval: { schema: 2 } }],
    ['null', 'SCHEMA_UNKNOWN', { text: x => { x.approval = 'null' } }],
    ['a field nobody knows', 'APPROVAL_INVALID', { approval: { note: 'x' } }],
    ['30 February', 'APPROVAL_INVALID', { approval: { validUntil: '2030-02-30T12:00:00Z' } }],
    ['a key written twice', 'RECORD_INVALID', { text: x => { x.record = x.record.replace('"proposedEnd"', '"apiAfter":null,"proposedEnd"') } }],
    ['an event nobody knows', 'RECORD_INVALID', { record: { events: [{ ...CLOSE[0], what: 'command-succeeded' }] } }],
    ['an event without an id', 'RECORD_INVALID', { record: { events: [{ ...CLOSE[0], id: undefined }] } }],
    ['an empty revision', 'RECORD_INVALID', both(on(''))],
    ['ten decimals', 'RECORD_INVALID', { record: { readings: [closed('R1', '09:04:00.0000000001')] } }],
    ['running, and yet it has an end', 'RECORD_INVALID', alsoChecked([check('C2', '10:15:00', '10:16:00', 'running')])],
    ['passed, and yet it has no end', 'RECORD_INVALID', alsoChecked([check('C2', '10:15:00', null, 'passed')])],
    ['a use of a kind nobody knows', 'RECORD_INVALID', { used: u => [...u, { id: 'X', operation: 'deploy ER-1', usedAt: T('10:20:00') }] }],
    ['a traffic approval of another kind', 'APPROVALS_INVALID', { issued: first({ approval: 'rules:ER-2:full' }) }],
  ])
})

describe('which server, revision and round', () => {
  table([
    ['another closing revision', 'PROOF_NOT_SHOWN', both(on('demo-closing-0'))],
    ['no traffic', 'PROOF_NOT_SHOWN', both({ traffic: [] })],
    ['99% of the traffic', 'PROOF_NOT_SHOWN', both({ traffic: [{ revision: CLOSING, percent: 99 }] })],
    ['traffic is split', 'PROOF_NOT_SHOWN', both({ traffic: [{ revision: CLOSING, percent: 90 }, { revision: SERVING, percent: 10 }] })],
    ['a second revision with 0%', 'PROOF_NOT_SHOWN', both({ traffic: [{ revision: CLOSING, percent: 100 }, { revision: OTHER, percent: 0 }] })],
    ['Hosting still answers', 'PROOF_NOT_SHOWN', both({ hosting: '200' })],
    ['the direct address still answers', 'PROOF_NOT_SHOWN', both({ direct: '200' })],
    ['the server does not answer at all', 'PROOF_NOT_SHOWN', both({ livez: 503 })],
    ['another serving revision', 'PROOF_NOT_SHOWN', { record: { ...SAFE, readings: SAFE.readings.map(x => ({ ...x, ...on(OTHER) })), checks: [{ ...C1, revision: OTHER }] } }],
    ['controls passed on another revision', 'PROOF_NOT_SHOWN', { record: { ...SAFE, checks: [{ ...C1, revision: OTHER }] } }],
    ['no controls check', 'PROOF_NOT_SHOWN', { record: { ...SAFE, checks: [], readings: SAFE.readings.map(x => ({ ...x, controls: null })) } }],
    ['a traffic check in place of the controls', 'PROOF_NOT_SHOWN', { record: { ...SAFE, checks: [{ ...C1, check: 'traffic' }] } }],
    ['controls finished after the reading', 'PROOF_NOT_SHOWN', { record: { ...SAFE, checks: [check('C1', '08:40:00', '09:04:30', 'passed')] } }],
    ['one held account was not read', 'PROOF_NOT_SHOWN', { record: { ...SAFE, readings: [{ ...SAFE.readings[0]!, held: held('09:03:00').slice(1) }, SAFE.readings[1]!] } }],
    ['the owner holds one more account', 'PROOF_NOT_SHOWN', { approval: { heldAccounts: ['H1', 'H2', 'H3'] }, record: SAFE }],
    ['a held account is unknown', 'PROOF_NOT_SHOWN', { record: { ...SAFE, readings: [safe('R1', '09:04:00', '09:03:00', { held: held('09:03:00', 'unknown') }), SAFE.readings[1]!] } }],
    ['no closing revision, and the serving one is safe', FULL, { targets: { closing: null }, record: { ...SAFE, events: [event('09:05:00', 'safe-proven', 'R1', notReady)] } }],
    ['no closing revision, and it is said to be ready', 'CLOSING_NOT_IN_TARGETS', { targets: { closing: null } }],
    ['another project', 'EVIDENCE_OF_ANOTHER_SERVER', both({ project: 'demo-other' })],
    ['another environment', 'EVIDENCE_OF_ANOTHER_SERVER', both({ environment: 'staging' })],
    ['another region', 'EVIDENCE_OF_ANOTHER_SERVER', both({ region: 'demo-region-2' })],
    ['another service', 'EVIDENCE_OF_ANOTHER_SERVER', both({ service: 'demo-embed' })],
    ['the list is of another service', 'EVIDENCE_OF_ANOTHER_SERVER', { list: { service: 'demo-embed' } }],
    ['a check of another service', 'EVIDENCE_OF_ANOTHER_SERVER', { record: { ...SAFE, checks: [{ ...C1, service: 'demo-embed' }] } }],
    ['readings of another incident', 'EVIDENCE_OF_ANOTHER_ROUND', both({ incident: 'DEMO-0' })],
    ['a check of another round', 'EVIDENCE_OF_ANOTHER_ROUND', { record: { ...SAFE, checks: [{ ...C1, round: 2 }] } }],
    ['an event of another round', 'EVIDENCE_OF_ANOTHER_ROUND', { record: { events: [CLOSE[0]!, CLOSE[1]!, { ...CLOSE[2]!, round: 2 }] } }],
    ['read before this round, labelled as this one', 'EVIDENCE_OF_ANOTHER_ROUND', { record: { readings: [...CLOSED.readings, closed('R0', '07:30:00')] } }],
  ])
})

describe('which evidence, and when', () => {
  table([
    ['read before it was found unsafe', 'PROOF_NOT_SHOWN', { record: { readings: [closed('R1', '08:30:00'), CLOSED.readings[1]!] } }],
    ['read at the moment the closing began', 'PROOF_NOT_SHOWN', { record: { readings: [closed('R1', '09:02:00'), CLOSED.readings[1]!] } }],
    ['read one nanosecond later', FULL, { record: { readings: [closed('R1', '09:02:00.000000001'), CLOSED.readings[1]!] } }],
    ['proven before it was read', 'PROOF_NOT_SHOWN', { record: { readings: [closed('R1', '09:06:00'), CLOSED.readings[1]!] } }],
    ['closed without an operation', 'CLOSE_WITHOUT_OPERATION', { record: { events: [CLOSE[0]!, CLOSE[2]!] } }],
    ['failed without an operation', 'CLOSE_WITHOUT_OPERATION', { approval: PARTIAL, record: { ...UNRESOLVED, events: [CLOSE[0]!, event('09:05:00', 'close-failed')] } }],
    ['proven without a reading', 'PROOF_WITHOUT_READING', { record: { events: [CLOSE[0]!, CLOSE[1]!, event('09:05:00', 'close-proven')] } }],
    ['proven by a reading that does not exist', 'PROOF_WITHOUT_READING', { record: { events: [CLOSE[0]!, CLOSE[1]!, event('09:05:00', 'close-proven', 'R9')] } }],
    ['no reading before the deploy is named', 'API_EVIDENCE_MISSING', { record: { apiBefore: null } }],
    ['the one named is of after the start', 'API_EVIDENCE_MISSING', { record: { readings: [...CLOSED.readings, closed('R3', '10:03:00')], apiBefore: 'R3' } }],
    ['not read again after the deploy', 'API_NOT_READ_AFTER_DEPLOY', { record: { apiAfter: null } }],
    ['read as the rules were settled, not after', 'API_NOT_READ_AFTER_DEPLOY', { record: { readings: [CLOSED.readings[0]!, closed('R2', '10:12:00')] } }],
    ['held accounts read only before the deploy', 'API_NOT_READ_AFTER_DEPLOY', { record: { ...SAFE, readings: [SAFE.readings[0]!, safe('R2', '10:14:00', '10:05:00')] } }],
    ['stale: lost and closed again, the old reading is named', 'API_NOT_READ_AFTER_DEPLOY', { record: { events: [...CLOSE, event('10:17:00', 'found-unsafe'), ...AGAIN], readings: [...CLOSED.readings, R3] } }],
    ['lost and closed again, the new reading is named', FULL, { record: { events: [...CLOSE, event('10:17:00', 'found-unsafe'), ...AGAIN], readings: [...CLOSED.readings, R3], apiAfter: 'R3' } }],
    ['lost after everything was read', 'API_MUST_CLOSE_FIRST', { record: { events: [...CLOSE, event('10:20:00', 'evidence-lost')] } }],
    ['lost one nanosecond before the deploy', 'API_MUST_CLOSE_FIRST', { record: { events: [...CLOSE, event('10:00:59.999999999', 'found-unsafe')] } }],
    ['lost, and read safe again', 'API_MUST_CLOSE_FIRST', { record: { ...SAFE, events: [event('08:30:00', 'evidence-lost'), ...SAFE.events] } }],
    ['lost with no way to close, and read safe again', 'FULL_WITHOUT_SAFE_API', { record: { ...SAFE, events: [...LOST, ...SAFE.events] } }],
    ['closing began and is not proven', 'API_NOT_PROVEN', { record: { events: CLOSE.slice(0, 2) } }],
    ['closing began after the deploy and is not proven', 'API_NOT_PROVEN', { record: { events: [...CLOSE, event('10:20:00', 'close-started')] } }],
    ['the owner declined to close', 'OWNER_DECLINED', { record: { ...UNRESOLVED, events: [CLOSE[0]!, event('09:05:00', 'owner-declined')] } }],
    ['the owner declined after the deploy', PART, { record: { events: [...CLOSE, event('10:20:00', 'evidence-lost'), event('10:22:00', 'owner-declined')] } }],
    ['events out of order', 'API_ORDER_AMBIGUOUS', { record: { events: [...CLOSE].reverse() } }],
    ['two events at one time', 'API_ORDER_AMBIGUOUS', { record: { events: [CLOSE[0]!, { ...CLOSE[1]!, at: CLOSE[0]!.at }, CLOSE[2]!] } }],
    ['safe while it is closed', 'API_EVENTS_INVALID', { record: { ...SAFE, events: [...REOPENED.events.slice(0, 2), ...SAFE.events], readings: REOPENED.readings } }],
    ['an event after the assessment', 'EVIDENCE_FROM_THE_FUTURE', { record: { events: [...CLOSE, event('11:00:01', 'evidence-lost')] } }],
    ['a reading after the assessment', 'EVIDENCE_FROM_THE_FUTURE', { record: { readings: [CLOSED.readings[0]!, closed('R2', '11:30:00')] } }],
    ['an approval used after the assessment', 'EVIDENCE_FROM_THE_FUTURE', { used: u => [...u, { id: 'X', operation: 'other:x', usedAt: T('11:30:00') }] }],
    ['two events with one id', 'IDS_NOT_UNIQUE', { record: { events: [CLOSE[0]!, CLOSE[1]!, { ...CLOSE[2]!, id: CLOSE[0]!.id }] } }],
    ['an event and a reading with one id', 'IDS_NOT_UNIQUE', { record: { events: [CLOSE[0]!, CLOSE[1]!, { ...CLOSE[2]!, id: 'R1' }] } }],
    ['a reading names a check that does not exist', 'REFERENCE_MISSING', { record: { ...SAFE, readings: [...SAFE.readings, safe('R3', '10:30:00', '10:29:00', { controls: 'C9' })] } }],
    ['a loss names nothing that exists', 'REFERENCE_MISSING', { record: { events: [...CLOSE, event('10:20:00', 'evidence-lost', 'C9')] } }],
    ['a failure names a reading', 'REFERENCE_MISSING', { approval: PARTIAL, record: { ...UNRESOLVED, events: [CLOSE[0]!, CLOSE[1]!, event('09:05:00', 'close-failed', 'R1')], readings: [closed('R1', '09:04:00')] } }],
    ['a loss names a reading of later', 'LOSS_BEFORE_ITS_EVIDENCE', { record: { events: [...CLOSE, event('10:17:00', 'found-unsafe', 'R3'), ...AGAIN], readings: [...CLOSED.readings, R3], apiAfter: 'R3' } }],
    ['a loss names a check that is still running', 'LOSS_BEFORE_ITS_EVIDENCE', alsoChecked([check('C2', '10:15:00', null, 'running')], { events: [...SAFE.events, event('10:17:00', 'found-unsafe', 'C2')] })],
  ])
})

describe('a check that did not pass', () => {
  const lossOf = (t: string, ref: string | null, ready = true) => event(t, 'found-unsafe', ref, { closingReady: ready })
  const two = [failed('10:14:30', '10:15:00'), check('C3', '10:15:30', '10:16:00', 'unknown')]
  const recovered = (losses: RoundEvent[], checks = two) => alsoChecked(checks, { events: [...SAFE.events, ...losses, ...AGAIN], readings: [...SAFE.readings, R3], apiAfter: 'R3' })
  table([
    ['failed after the last reading, and no event', 'CHECK_UNEXPLAINED', alsoChecked([failed('10:15:00', '10:16:00')])],
    ['failed before the first proof, and no event', 'CHECK_UNEXPLAINED', alsoChecked([failed('08:55:00', '08:56:00')])],
    ['failed before the deploy, written down during it', 'CHECK_UNEXPLAINED', alsoChecked([failed('09:58:00', '09:59:00')], { events: [...SAFE.events, lossOf('10:02:00', 'C2', false)] })],
    ['unknown after one that passed', 'CHECK_UNEXPLAINED', alsoChecked([check('C2', '10:15:00', '10:16:00', 'unknown')])],
    ['unknown before the first proof: the older one proves nothing', 'PROOF_NOT_SHOWN', alsoChecked([check('C2', '08:55:00', '08:56:00', 'unknown')])],
    ['unknown, and then it passed', FULL, { record: { ...SAFE, checks: [check('C2', '08:20:00', '08:30:00', 'unknown'), C1] } }],
    ['the event names another check', 'CHECK_UNEXPLAINED', alsoChecked([failed('10:15:00', '10:16:00')], { events: [...SAFE.events, lossOf('10:17:00', 'C1')] })],
    ['the event names nothing', 'CHECK_UNEXPLAINED', alsoChecked([failed('10:15:00', '10:16:00')], { events: [...SAFE.events, lossOf('10:17:00', null)] })],
    ['written down, a closing revision is ready', 'API_MUST_CLOSE_FIRST', alsoChecked([failed('10:15:00', '10:16:00')], { events: [...SAFE.events, lossOf('10:17:00', 'C2')] })],
    ['written down, none is ready', PART, alsoChecked([failed('10:15:00', '10:16:00')], { events: [...SAFE.events, lossOf('10:17:00', 'C2', false)] })],
    ['written down, closed again', FULL, recovered([lossOf('10:17:00', 'C2')], [two[0]!])],
    ['two did not pass, one is named', 'CHECK_UNEXPLAINED', recovered([lossOf('10:17:00', 'C3')])],
    ['two did not pass, one is named twice', 'CHECK_UNEXPLAINED', recovered([lossOf('10:17:00', 'C2'), lossOf('10:17:01', 'C2')])],
    ['two did not pass, something else is named between', 'CHECK_UNEXPLAINED', recovered([lossOf('10:17:00', 'C2'), lossOf('10:17:01', 'R2'), lossOf('10:17:02', 'C3')])],
    ['two did not pass, both are named', FULL, recovered([lossOf('10:17:00', 'C3'), lossOf('10:17:01', 'C2')])],
    ['one named, and the record ends', 'CHECK_UNEXPLAINED', alsoChecked(two, { events: [...SAFE.events, lossOf('10:17:00', 'C2', false)] })],
    ['still running', 'CHECK_NOT_FINISHED', alsoChecked([check('C2', '10:58:00', null, 'running')])],
    ['still running, and the API is closed', FULL, { record: { checks: [check('C2', '10:58:00', null, 'running')] } }],
    ['ends before it began', 'CHECK_TIMES_INVALID', alsoChecked([failed('08:30:00', '08:29:00', { revision: OTHER })])],
    ['of a revision without traffic', FULL, alsoChecked([failed('10:15:00', '10:16:00', { revision: OTHER })])],
    ['of the serving revision while the API is closed', FULL, { record: { checks: [failed('09:30:00', '09:31:00')] } }],
    ['the traffic check of the closing revision, after the proof', 'CHECK_UNEXPLAINED', { record: { checks: [failed('10:15:00', '10:16:00', { check: 'traffic', revision: CLOSING })] } }],
    ['the traffic check of the closing revision, while closing', FULL, { record: { checks: [failed('09:02:10', '09:03:00', { check: 'traffic', revision: CLOSING })] } }],
    ['the traffic check of the serving revision', 'CHECK_UNEXPLAINED', alsoChecked([failed('10:15:00', '10:16:00', { check: 'traffic' })])],
    ['the rules check, after they were settled', 'RULES_CHECK_CONTRADICTS', { record: { checks: [failed('10:13:00', '10:14:00', { check: 'rules' })] } }],
    ['the rules check, while they were spreading', FULL, { record: { checks: [failed('10:03:00', '10:04:00', { check: 'rules' })] } }],
    ['the source check of this approval', 'SOURCE_CHECK_CONTRADICTS', { record: { checks: [failed('09:50:00', '09:51:00', { check: 'source' })] } }],
    ['the source check of before this approval', FULL, { record: { checks: [failed('08:50:00', '08:51:00', { check: 'source' })] } }],
  ])
})

describe('who allowed an operation on the traffic', () => {
  const PRE = [event('09:05:00', 'close-proven', 'R1')]
  const reopening = (over: object): Case => ({ record: REOPENED, issued: l => [l[0], { ...l[1]!, ...over }] })
  table([
    ['nothing issued and nothing used', 'CLOSING_NOT_APPROVED', { issued: () => [], used: () => [] }],
    ['the operator lists one the owner did not issue', 'CLOSING_NOT_APPROVED', { issued: () => [] }],
    ['issued, and its use is not written down', 'APPROVAL_USE_NOT_RECORDED', { used: () => [] }],
    ['the approval to open was used to close', 'CLOSING_NOT_APPROVED', { issued: first({ approval: 'traffic:serving', revision: SERVING }) }],
    ['the approval to close was used to open', 'REOPENING_NOT_APPROVED', reopening({ approval: 'traffic:closing', revision: CLOSING })],
    ['of another incident', 'OPERATION_OF_ANOTHER_ROUND', { issued: first({ incident: 'DEMO-0' }) }],
    ['of another round', 'OPERATION_OF_ANOTHER_ROUND', { issued: first({ round: 2 }) }],
    ['of another step', 'OPERATION_OUT_OF_SCOPE', { issued: first({ step: 'restore' }) }],
    ['of another path', 'OPERATION_OUT_OF_SCOPE', { issued: first({ path: 'path-2' }) }],
    ['for another revision', 'OPERATION_ON_ANOTHER_TARGET', { issued: first({ revision: OTHER }) }],
    ['ended one nanosecond before', 'OPERATION_WITHOUT_APPROVAL_IN_FORCE', { issued: first({ validUntil: T('09:01:59.999999999') }) }],
    ['ends at the moment of the operation', FULL, { issued: first({ validUntil: T('09:02:00') }) }],
    ['issued at the moment of the operation', 'OPERATION_WITHOUT_APPROVAL_IN_FORCE', { issued: first({ issuedAt: T('09:02:00') }) }],
    ['issued before this round', 'OPERATION_WITHOUT_APPROVAL_IN_FORCE', { issued: first({ issuedAt: T('07:59:00') }) }],
    ['issued in the step before', 'OPERATION_APPROVAL_OF_EARLIER_STEP', { record: { events: [...CLOSE, event('10:17:00', 'found-unsafe'), ...AGAIN], readings: [...CLOSED.readings, R3], apiAfter: 'R3' }, issued: l => [l[0], { ...l[1]!, issuedAt: T('09:09:00') }] }],
    ['an event that says it belongs to another step', 'EVENT_IN_ANOTHER_STEP', { record: { events: [...CLOSE, event('10:20:00', 'evidence-lost', null, { step: 'before' })] } }],
    ['one approval for two closings', 'OPERATION_APPROVAL_REUSED', {
      record: { events: [event('09:00:00', 'found-unsafe'), event('09:02:00', 'close-started', 'M'), CLOSE[2]!, event('09:06:00', 'found-unsafe'), event('09:07:00', 'close-started', 'M'), event('09:09:00', 'close-proven', 'R3')], readings: [...CLOSED.readings, closed('R3', '09:08:00')], apiBefore: 'R3' },
      issued: l => l.slice(0, 1), used: u => u.slice(0, 1),
    }],
    ['two approvals with one id', 'APPROVALS_LIST_INVALID', { issued: l => [...l, { ...l[0]!, approval: 'traffic:serving', revision: SERVING }] }],
    ['the approval of the deploy is in the list', 'APPROVALS_LIST_INVALID', { issued: l => [...l, { ...l[0]!, id: 'APPROVAL-1' }] }],
    ['used at another moment', 'APPROVAL_USE_NOT_RECORDED', { used: u => [{ ...u[0]!, usedAt: T('09:01:00') }] }],
    ['used for something else', 'APPROVAL_USE_NOT_RECORDED', { used: u => [{ ...u[0]!, operation: 'traffic:serving' }] }],
    ['used, and no event says what for', 'APPROVAL_USED_WITHOUT_EVENT', { record: SAFE, issued: () => [issue(CLOSE[1]!, { id: 'M' })], used: () => [{ id: 'M', operation: 'other:x', usedAt: T('09:02:00') }] }],
    ['issued and never used', FULL, { record: SAFE, issued: () => [issue(CLOSE[1]!, { id: 'M' })] }],
    ['the traffic was moved, and nobody listed or wrote it', 'TRAFFIC_MOVED_WITHOUT_EVENT', { used: u => [...u, { id: 'X', operation: 'traffic:serving', usedAt: T('10:20:00') }] }],
    ['the traffic was moved before this round', FULL, { used: u => [...u, { id: 'X', operation: 'traffic:serving', usedAt: T('07:20:00') }] }],
    ['other rules were deployed after these', 'RULES_OPERATION_SINCE', { used: u => [...u, { id: 'X', operation: 'rules:R-new', usedAt: T('10:20:00') }] }],
    ['other rules were deployed before these', FULL, { used: u => [...u, { id: 'X', operation: 'rules:ER-1', usedAt: T('09:20:00') }] }],
    ['closed before the round: no approval of this round', FULL, { record: { events: PRE } }],
    ['said to be closed before, and read open in the round', 'CLOSE_WITHOUT_OPERATION', { record: { events: PRE, readings: [safe('R0', '08:30:00', '08:29:00', { controls: null }), ...CLOSED.readings] } }],
    ['said to be closed before, and controls passed in the round', 'CLOSE_WITHOUT_OPERATION', { record: { events: PRE, checks: [C1] } }],
    ['said to be closed before, and a traffic check saw it open', 'CLOSE_WITHOUT_OPERATION', { record: { events: PRE, checks: [check('C2', '08:30:00', '08:31:00', 'passed', { check: 'traffic' })] } }],
  ])
})

describe('opened again', () => {
  const during = event('10:20:00', 'reopen-started')
  table([
    ['before the deploy, approved, controls checked again', FULL, { record: REOPENED }],
    ['the approval does not say that the API opens', 'OPENING_NOT_ACKNOWLEDGED', { record: REOPENED, issued: l => [l[0], { ...l[1]!, acknowledgesOpen: false }] }],
    ['the controls were checked before it', 'PROOF_NOT_SHOWN', { record: { ...REOPENED, checks: [C1] } }],
    ['the controls check began at that moment', 'PROOF_NOT_SHOWN', { record: { ...REOPENED, checks: [check('C1', '09:00:00', '09:02:00', 'passed')] } }],
    ['after the deploy began, full', 'API_REOPENED_IN_THIS_STEP', { record: { events: [...CLOSE, during] } }],
    ['after the deploy began, and lost', 'API_REOPENED_IN_THIS_STEP', { record: { events: [...CLOSE, during, event('10:25:00', 'evidence-lost', null, notReady)] } }],
    ['after the deploy began, partial', 'API_REOPENED_IN_THIS_STEP', { approval: PARTIAL, record: { ...UNRESOLVED, events: [...LOST, during] } }],
    ['at the moment the deploy began, partial', 'API_REOPENED_IN_THIS_STEP', { approval: PARTIAL, record: { ...UNRESOLVED, events: [...LOST, event('10:01:00', 'reopen-started')] } }],
    ['before the deploy, while unresolved', 'API_REOPENED_WHILE_UNRESOLVED', { approval: PARTIAL, record: { ...UNRESOLVED, events: [...LOST, event('09:30:00', 'reopen-started')] } }],
    ['a held account came on while it was closed', 'ACCOUNT_REOPENED', {
      record: { ...REOPENED, readings: [...REOPENED.readings, closed('R3', '08:54:00', { held: held('08:54:00') }), closed('R4', '08:56:00', { held: held('08:56:00', 'enabled') }), closed('R5', '08:58:00', { held: held('08:58:00') })] },
    }],
  ])
})

describe('a reading that says otherwise, and no event', () => {
  const odd = (id: string, t: string, over = {}) => safe(id, t, t, { controls: null, ...over })
  const shut = { ...UNRESOLVED, events: [...LOST, event('09:20:00', 'close-started'), event('09:25:00', 'close-proven', 'R3')], readings: [closed('R3', '09:24:00')] }
  table([
    ['closed, and then it was open', 'READING_UNEXPLAINED', { record: { readings: [...CLOSED.readings, odd('R3', '10:30:00')] } }],
    ['safe, and then on another revision', 'READING_UNEXPLAINED', { record: { ...SAFE, readings: [...SAFE.readings, odd('R3', '09:40:00', on(OTHER))] } }],
    ['safe, and then a held account was on', 'READING_UNEXPLAINED', { record: { ...SAFE, readings: [...SAFE.readings, safe('R3', '09:30:00', '09:29:00', { held: held('09:29:00', 'enabled') })] } }],
    ['safe, and then it held an account the owner does not', 'READING_UNEXPLAINED', { record: { ...SAFE, readings: [...SAFE.readings, safe('R3', '10:30:00', '10:29:00', { held: [...held('10:29:00'), { account: 'H3', state: 'disabled', readAt: T('10:29:00') }] })] } }],
    ['between the reading and its event', 'READING_UNEXPLAINED', { record: { ...SAFE, readings: [...SAFE.readings, closed('R3', '09:04:30')] } }],
    ['closed, and a traffic check passed on the serving revision', 'READING_UNEXPLAINED', { record: { checks: [check('C2', '10:19:00', '10:20:00', 'passed', { check: 'traffic' })] } }],
    ['closed, and a traffic check passed on the closing one', FULL, { record: { checks: [check('C2', '10:19:00', '10:20:00', 'passed', { check: 'traffic', revision: CLOSING })] } }],
    ['closed, and controls passed at an address of their own', FULL, { record: { checks: [check('C2', '10:19:00', '10:20:00', 'passed')] } }],
    ['partial, closed and then open', 'READING_UNEXPLAINED', { approval: PARTIAL, record: { ...shut, readings: [...shut.readings, odd('R4', '10:20:00')] } }],
    ['partial, the same, and a loss names it', PART, { approval: PARTIAL, record: { ...shut, events: [...shut.events, event('10:21:00', 'evidence-lost', 'R4', notReady)], readings: [...shut.readings, odd('R4', '10:20:00')] } }],
    ['partial, the same, and the loss names another', 'READING_UNEXPLAINED', { approval: PARTIAL, record: { ...shut, events: [...shut.events, event('10:21:00', 'evidence-lost', 'R3', notReady)], readings: [...shut.readings, odd('R4', '10:20:00')] } }],
    ['a loss about something else does not explain that it was open', 'READING_UNEXPLAINED', { record: { events: [...CLOSE, event('10:15:00', 'evidence-lost'), ...AGAIN], readings: [...CLOSED.readings, odd('R4', '10:16:00'), R3], apiAfter: 'R3' } }],
    ['never proven, on a revision nobody approved', 'READING_UNEXPLAINED', { approval: PARTIAL, record: { ...UNRESOLVED, readings: [odd('R3', '08:55:00', on(OTHER))] } }],
    ['never proven, the same, and the loss names it', PART, { approval: PARTIAL, record: { ...UNRESOLVED, events: [event('09:00:00', 'found-unsafe', 'R3', notReady)], readings: [odd('R3', '08:55:00', on(OTHER))] } }],
    ['closed in this round, then safe without an approval to open', 'MOVE_WITHOUT_OPERATION', { record: { ...SAFE, readings: [...SAFE.readings, closed('R3', '08:30:00')] } }],
    ['a held account was still on after the controls passed', 'PROOF_NOT_SHOWN', { record: { ...SAFE, readings: [...SAFE.readings, safe('R3', '08:55:00', '08:54:00', { held: held('08:54:00', 'enabled'), controls: null })] } }],
    ['a held account was on before the controls passed', FULL, { record: { ...SAFE, readings: [...SAFE.readings, safe('R3', '08:35:00', '08:34:00', { held: held('08:34:00', 'enabled'), controls: null })] } }],
    ['a held account was off, came on, and is off again', 'READING_UNEXPLAINED', { record: { ...SAFE, readings: [...SAFE.readings, odd('R3', '08:30:00'), odd('R4', '08:35:00', { held: held('08:34:00', 'enabled') })] } }],
    ['a held account is on while the API is opened again', 'READING_UNEXPLAINED', { record: { ...REOPENED, checks: [check('C1', '09:02:40', '09:02:50', 'passed')], readings: [...REOPENED.readings, odd('R3', '09:02:30', { held: held('09:02:20', 'enabled') })] } }],
  ])
})

describe('rules, not examples', () => {
  it('no order of events leaves unresolved or declined, or reads a loss away', () => {
    const kinds = EVENTS.flatMap(what => [{ what, closingReady: true }, { what, closingReady: false }])
    const wrong: string[] = []
    let orders = 0
    const walk = (s: ApiState, lost: boolean, closing: boolean, depth: number) => {
      if (depth === 4) { orders++; return }
      for (const e of kinds) {
        let to: ApiState
        try { to = next(s, e) } catch (error) {
          expect(error).toBeInstanceOf(Stop)
          continue
        }
        const loses = e.what === 'evidence-lost' || e.what === 'found-unsafe'
        const isLost = loses || (lost && !(e.what === 'close-proven' && to === 'closed'))
        const isClosing = !loses && (closing || e.what === 'close-started')
        if ((s === 'unresolved' || s === 'declined') && to !== s) wrong.push(`${s} ${e.what}`)
        if (isLost && to === 'safe') wrong.push(`safe after a loss: ${s} ${e.what}`)
        if (lost && to === 'closed' && !closing) wrong.push(`closed by itself: ${s} ${e.what}`)
        walk(to, isLost, isClosing, depth + 1)
      }
    }
    walk('unread', false, false, 0)
    expect(wrong).toEqual([])
    expect(orders).toBeGreaterThan(10_000)
  })

  it('every list of losses for up to three checks: full only when each check has its own', () => {
    const wrong: string[] = []
    for (let n = 1; n <= 3; n++) {
      const ids = ['C2', 'C3', 'C4'].slice(0, n)
      const checks = ids.map((id, i) => check(id, '10:14:30', `10:15:0${i}`, i === 1 ? 'unknown' : 'failed'))
      const lists: (string | null)[][] = [[]]
      for (const list of lists) if (list.length < n + 1) for (const x of [...ids, null, 'R2']) lists.push([...list, x])
      for (const list of lists) {
        const c = alsoChecked(checks, { events: [...SAFE.events, ...list.map((x, i) => event(`10:17:0${i}`, 'found-unsafe', x)), ...AGAIN], readings: [...SAFE.readings, R3], apiAfter: 'R3' })
        const named = new Set(list.slice(0, n)).size === n && list.slice(0, n).every(x => x !== null && ids.includes(x))
        if ((answer(c) === FULL) !== named) wrong.push(`${n}: ${list.join()}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('a check that did not pass, at any minute of the round, never leaves the answer full', () => {
    const wrong: string[] = []
    for (const result of ['failed', 'unknown'] as const) for (let m = 1; m < 180; m++) {
      const t = new Date(Date.parse(T('08:00:00')) + m * 60_000).toISOString().slice(11, 19)
      // The one harmless place: unknown, and over before the check that is relied on began
      const harmless = result === 'unknown' && t < '08:40:00'
      if ((answer(alsoChecked([check('C2', '08:00:00', t, result)])) === FULL) !== harmless) wrong.push(`${result} ${t}`)
    }
    expect(wrong).toEqual([])
  })

  it('opened at any minute from the start of the deploy: never full and never partial', () => {
    const wrong: string[] = []
    for (let m = 1; m < 58; m++) {
      const z = (s: number) => new Date(Date.parse(T('10:00:00')) + (m * 60 + s) * 1000).toISOString().slice(11, 19)
      for (const end of [[], [event(z(1), 'evidence-lost', null, notReady)], [event(z(1), 'close-started'), event(z(2), 'close-failed')]]) for (const partial of [false, true]) {
        const list = [event(z(0), 'reopen-started'), ...end]
        const c: Case = partial ? { approval: PARTIAL, record: { ...UNRESOLVED, events: [...LOST, ...list] } } : { record: { events: [...CLOSE, ...list] } }
        if ([FULL, PART].includes(answer(c))) wrong.push(`${z(0)} ${end.length} ${partial}`)
      }
    }
    expect(wrong).toEqual([])
  })

  it('checks and readings have no order', () => {
    for (const record of [CLOSED, SAFE, REOPENED]) expect(answer({ record: { ...record, readings: [...record.readings].reverse(), checks: [...record.checks].reverse() } })).toBe(FULL)
  })

  it('every field of an approval for the traffic counts', () => {
    const fields = { id: 'X', approval: 'traffic:serving', incident: 'X', round: 9, step: 'X', path: 'X', revision: 'X', issuedAt: T('09:02:00'), validUntil: T('09:01:00') }
    for (const [key, value] of Object.entries(fields)) expect(answer({ issued: first({ [key]: value }) }), key).not.toBe(FULL)
  })
})

describe('the command', () => {
  let dir: string
  let runs = 0
  const files = (c: Case = {}) => {
    dir = join(repo.base, `papers-${++runs}`)
    mkdirSync(dir)
    const p = papersOf(c, good)
    for (const name of ['targets', 'approval', 'approvals', 'record'] as const) writeFileSync(join(dir, name), p[name])
    return {
      '--approval-sha256': p.approvalSha256, '--approvals-sha256': p.approvalsSha256, '--targets': join(dir, 'targets'), '--approval': join(dir, 'approval'), '--approvals': join(dir, 'approvals'), '--record': join(dir, 'record'),
      '--rules-approval': good.names[0], '--rules-record': good.names[1], '--transcript': good.names[2],
    }
  }
  const command = (flags: Record<string, string>, env: NodeJS.ProcessEnv = {}, tool?: typeof runEvidence) => {
    const { exit, out } = runContainment(Object.entries(flags).flat(), repo.root, env, NOW, tool)
    return { exit, ...JSON.parse(out) as { problem: string | null, containment?: string } }
  }

  it('full: 10, partial: 13, and never 0', () => {
    expect(command(files())).toMatchObject({ exit: 10, problem: null, containment: FULL })
    expect(command(files({ approval: PARTIAL, record: UNRESOLVED }))).toMatchObject({ exit: 13, problem: null, containment: PART })
  })

  it('refuses arguments that are missing, doubled, unknown or not a hash', () => {
    const f = files()
    const { '--approvals': _, ...missing } = f
    for (const x of [missing, { ...f, '--extra': 'x' }, { ...f, '--approval-sha256': 'x' }, { ...f, '--record': '--targets' }]) expect(command(x)).toMatchObject({ exit: 2, problem: 'ARGUMENTS_INVALID' })
    // As many as there have to be, and one of them unknown or empty
    for (const x of [{ ...missing, '--extra': 'x' }, { ...f, '--record': '' }]) expect(command(x)).toMatchObject({ exit: 2, problem: 'ARGUMENTS_INVALID' })
    expect(runContainment([...Object.entries(f).flat(), '--record', 'x'], repo.root, {}, NOW).exit).toBe(2)
  })

  it('explains itself only when the arguments are wrong', () => {
    expect(runContainment([], repo.root, {}, NOW).err).toContain('Usage:')
    expect(runContainment(Object.entries(files()).flat(), repo.root, { CI: 'true' }, NOW).err).toBe('')
  })

  it('refuses in CI', () => {
    for (const env of [{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) expect(command(files(), env)).toMatchObject({ exit: 12, problem: 'CI_REFUSED' })
  })

  it('takes the hashes from the owner, not from the files', () => {
    expect(command({ ...files(), '--approval-sha256': '0'.repeat(64) })).toMatchObject({ exit: 12, problem: 'APPROVAL_NOT_THE_SIGNED_ONE' })
    expect(command({ ...files(), '--approvals-sha256': '0'.repeat(64) })).toMatchObject({ exit: 12, problem: 'APPROVALS_NOT_THE_NOTED_ONES' })
  })

  it('refuses a link, a missing, empty, large or broken file, one in the repository, and one file twice', () => {
    const f = files()
    const at = (x: string) => join(dir, x)
    symlinkSync(at('record'), at('link'))
    linkSync(at('approval'), at('hard'))
    writeFileSync(at('empty'), '')
    writeFileSync(at('large'), ' '.repeat(65 * 1024))
    writeFileSync(at('broken'), Buffer.from([0x22, 0xFF, 0x22]))
    const inside = join(repo.root, 'inside.json')
    writeFileSync(inside, readFileSync(at('record')))
    for (const x of [at('link'), at('none'), at('empty'), at('large'), at('broken'), dir, inside]) expect(command({ ...f, '--record': x }), x).toMatchObject({ exit: 12, problem: 'FILE_REFUSED' })
    rmSync(inside)
    expect(command({ ...f, '--record': at('hard') })).toMatchObject({ exit: 12, problem: 'SAME_FILE_TWICE' })
  })

  it('reads a file up to its limit, and a log far beyond that', () => {
    const f = files()
    const text = readFileSync(join(dir, 'record'), 'utf8')
    writeFileSync(join(dir, 'record'), text.padEnd(64 * 1024))
    expect(command(f)).toMatchObject({ exit: 10, containment: FULL })
    writeFileSync(join(dir, 'log'), readFileSync(good.names[2], 'utf8').padEnd(65 * 1024))
    expect(command({ ...f, '--transcript': join(dir, 'log') }).problem).not.toBe('FILE_REFUSED')
    // A mark before the text is part of the file, and no JSON
    writeFileSync(join(dir, 'record'), `\uFEFF${text}`)
    expect(command(f)).toMatchObject({ exit: 12, problem: 'RECORD_INVALID' })
  })

  it('stops when the log it read is not the one the rules tool saw', () => {
    const f = files()
    writeFileSync(join(dir, 'log'), `${readFileSync(good.names[2], 'utf8')}more\n`)
    const asBefore: typeof runEvidence = () => ({ exit: 10, out: JSON.stringify(good.rules.json), err: '' })
    expect(command({ ...f, '--transcript': join(dir, 'log') }, {}, asBefore)).toMatchObject({ exit: 12, problem: 'RULES_FILES_MISMATCH' })
  })

  it('stops when the rules tool saw another log, or does not answer, and repeats nothing it said', () => {
    const swapped: typeof runEvidence = () => ({ exit: 10, out: JSON.stringify({ ...good.rules.json, inputSha256: { ...good.rules.json.inputSha256, transcript: '0'.repeat(64) } }), err: '' })
    expect(command(files(), {}, swapped)).toMatchObject({ exit: 12, problem: 'RULES_FILES_MISMATCH' })
    const { out, err } = runContainment(Object.entries(files()).flat(), repo.root, {}, NOW, () => { throw new Error('SENTINEL') })
    expect(JSON.parse(out)).toEqual({ decision: 'stop', problem: 'RULES_EVIDENCE_FAILED' })
    expect(out + err).not.toContain('SENTINEL')
  })

  it('as a process: a code, an exit that is not 0, and no connection', () => {
    const root = resolve(import.meta.dirname, '../..')
    const flags = Object.entries(files()).flat()
    const connections = join(dir, 'connections')
    writeFileSync(connections, '')
    const run = (argv: string[]) => spawnSync(process.execPath, ['--import', resolve(import.meta.dirname, 'fixtures/loopbackOnly.mjs'), '--import', 'tsx', 'scripts/assess-containment.mjs', ...argv], {
      cwd: root, env: { PATH: process.env.PATH ?? '', HOME: dir, TMPDIR: dir, CONNECT_LOG: connections } as unknown as NodeJS.ProcessEnv, encoding: 'utf8', timeout: 60_000,
    })
    // This checkout does not hold the commit of the synthetic approval, so the deploy cannot be verified here
    const r = run(flags)
    expect({ status: r.status, ...JSON.parse(r.stdout) as object }).toMatchObject({ status: 12, decision: 'stop', problem: 'DEPLOYMENT_NOT_VERIFIED', deployment: 'not-verified' })
    expect(run([])).toMatchObject({ status: 2, stderr: expect.stringContaining('Usage:') as string })
    expect(readFileSync(connections, 'utf8')).toBe('')
  }, 60_000)

  it('has no network, process or credential in reach', () => {
    const root = resolve(import.meta.dirname, '../../scripts')
    const code = [...readdirSync(join(root, 'rulesContainment')).map(x => join('rulesContainment', x)), 'assess-containment.mjs'].map(x => readFileSync(join(root, x), 'utf8')).join('\n')
    const imports = [...code.matchAll(/from '([^']+)'/g)].map(m => m[1]!)
    expect(imports.filter(x => !x.startsWith('.') && !/^node:(?:crypto|fs|path)$/.test(x))).toEqual([])
    expect(code).not.toMatch(/fetch\(|GOOGLE_|child_process|import\(/)
  })

  it('says nowhere that an incident is contained, and prints no typed text', () => {
    const texts = [{}, { record: SAFE }, { approval: PARTIAL, record: UNRESOLVED }, { record: { path: 'SENTINEL' } }].map(c => JSON.stringify(assessCase(c, good)))
    for (const text of texts) expect(text).not.toMatch(/"contained"|\bGO\b|SENTINEL|H1|demo-serving/)
  })
})
