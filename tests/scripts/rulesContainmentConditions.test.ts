/**
 * Every condition of `rules:containment` by itself (Phase 12, ER-EV-2): each case here differs in one
 * thing from a round that is fine, and is there because a changed condition went unnoticed without it.
 * The rounds as a whole are in rulesContainment.test.ts. Synthetic and offline.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assessContainment } from '../../scripts/rulesContainment/assess'
import { EVENTS, STEP, Stop, type EventKind } from '../../scripts/rulesContainment/contract'
import type { Check, Reading, RoundEvent } from '../../scripts/rulesContainment/inputs'
import { next, type ApiState } from '../../scripts/rulesContainment/state'
import type { RulesRepo } from './fixtures/rulesRepo'
import {
  assessCase, C1, check, CLOSE, CLOSED, closed, CLOSING, event, held, LOST, notReady, NOW, on, OTHER, papersOf, PARTIAL, REOPENED, rulesRepo, rulesRun,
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
const table = (rows: Row[]) => it.each(rows)('%s: %s', (_, want, c) => expect(answer(c)).toBe(want))

const failed = (from: string, to: string, over: Partial<Check> = {}) => check('C2', from, to, 'failed', over)
const unknown = (from: string, to: string, over: Partial<Check> = {}) => check('C2', from, to, 'unknown', over)
const passed = (from: string, to: string, over: Partial<Check> = {}) => check('C2', from, to, 'passed', over)
/** Open and safe, or closed, and this as well */
const safeAnd = (readings: Reading[], checks: Check[] = [], over: object = {}): Case => ({ record: { ...SAFE, readings: [...SAFE.readings, ...readings], checks: [C1, ...checks], ...over } })
const closedAnd = (readings: Reading[], checks: Check[] = [], over: object = {}): Case => ({ record: { ...CLOSED, readings: [...CLOSED.readings, ...readings], checks, ...over } })
const reopenedAnd = (readings: Reading[], checks: Check[] = []): Case => ({ record: { ...REOPENED, readings: [...REOPENED.readings, ...readings], checks: [...REOPENED.checks, ...checks] } })
/** The first reading of the safe round, changed */
const firstSafe = (over: Partial<Reading>): Case => ({ record: { ...SAFE, readings: [{ ...SAFE.readings[0]!, ...over }, SAFE.readings[1]!] } })
/** On the serving revision, with nothing that proves it safe */
const open = (id: string, t: string, over: Partial<Reading> = {}) => safe(id, t, t, { controls: null, ...over })
const account = (name: string, state: 'disabled' | 'enabled' | 'unknown', t: string) => ({ account: name, state, readAt: T(t) })
/** Closed before the round began */
const PRE = [event('09:05:00', 'close-proven', 'R1')]
const AGAIN = [event('10:18:00', 'close-started'), event('10:21:00', 'close-proven', 'R3')]
const R3 = closed('R3', '10:20:00')
const traffic = (revision: string): Partial<Check> => ({ check: 'traffic', revision })
/** A partial round without a closing revision ready, in which these were read and written */
const partial = (readings: Reading[], events: RoundEvent[] = LOST): Case => ({ approval: PARTIAL, record: { ...UNRESOLVED, readings, events } })

describe('the state after every event', () => {
  // `null`: it cannot happen from here
  const row = (lost: ApiState | null, over: Partial<Record<EventKind, ApiState | null>>): Record<EventKind, ApiState | null> => ({
    'evidence-lost': lost, 'found-unsafe': lost, 'close-started': 'closing', 'close-proven': null, 'close-failed': null, 'reopen-started': null, 'safe-proven': 'safe', 'owner-declined': null, ...over,
  })
  const stays = (s: ApiState) => Object.fromEntries(EVENTS.map(e => [e, s])) as Record<EventKind, ApiState>
  const states: Record<ApiState, Record<EventKind, ApiState | null>> = {
    'unread': row('must-close', { 'close-proven': 'closed' }),
    'closing': row('must-close', { 'close-proven': 'closed', 'close-failed': 'unresolved', 'safe-proven': null }),
    'closed': row('must-close', { 'close-proven': 'closed', 'reopen-started': 'reopening', 'safe-proven': null }),
    'reopening': row('must-close', {}),
    'safe': row('must-close', {}),
    'must-close': row('must-close', { 'safe-proven': 'must-close', 'owner-declined': 'declined' }),
    'unresolved': stays('unresolved'),
    'declined': stays('declined'),
  }
  it.each(Object.keys(states) as ApiState[])('%s', (s) => {
    for (const what of EVENTS) for (const closingReady of [true, false]) {
      const loss = what === 'evidence-lost' || what === 'found-unsafe'
      const want = loss && !closingReady && s !== 'declined' ? 'unresolved' : states[s][what]
      let got: ApiState | null = null
      try { got = next(s, { what, closingReady }) } catch (error) { expect(error).toBeInstanceOf(Stop) }
      expect(got, `${what}, ready: ${closingReady}`).toBe(want)
    }
  })
})

describe('the form of every field', () => {
  const many = (n: number): Case['used'] => u => [...u, ...Array.from({ length: n - u.length }, (_, i) => ({ id: `X${i}`, operation: 'other:x', usedAt: T('08:10:00') }))]
  table([
    ['a number where text belongs', 'RECORD_INVALID', { record: { readings: [{ ...CLOSED.readings[0], hosting: 503 }] } }],
    ['a hash that is none', 'RECORD_INVALID', { record: { transcriptSha256: 'x' } }],
    ['a hash inside a list', 'RECORD_INVALID', { record: { transcriptSha256: ['a'.repeat(64)] } }],
    ['less than no traffic', 'RECORD_INVALID', { record: { readings: [closed('R1', '09:04:00', { traffic: [{ revision: CLOSING, percent: -1 }] })] } }],
    ['half a percent', 'RECORD_INVALID', { record: { readings: [closed('R1', '09:04:00', { traffic: [{ revision: CLOSING, percent: 99.5 }] })] } }],
    ['attempt 0', 'APPROVAL_INVALID', { approval: { attempt: 0 } }],
    ['attempt 1.5', 'APPROVAL_INVALID', { approval: { attempt: 1.5 } }],
    ['an operation inside a list', 'SCOPE_UNKNOWN', { approval: { operation: ['deploy ER-2'] } }],
    ['a use inside a list', 'RECORD_INVALID', { used: u => [...u, { id: 'X', operation: ['other:x'], usedAt: T('08:10:00') }] as never }],
    ['nothing where an event belongs', 'RECORD_INVALID', { text: x => { x.record = x.record.replace(/"events":\[.*?\],"readings"/, '"events":[null],"readings"') } }],
    ['something that only looks like a list', 'RECORD_INVALID', { record: { readings: [{ ...CLOSED.readings[0], held: { length: 0 } }] } }],
    ['200 items', FULL, { used: many(200) }],
    ['201 items', 'RECORD_INVALID', { used: many(201) }],
    ['a check nobody knows', 'RECORD_INVALID', { record: { checks: [{ ...failed('10:15:00', '10:16:00'), check: 'anything' }] } }],
  ])
})

describe('the deployment, in the words of rules:evidence', () => {
  const changed = (rules: { exit?: number, json?: object }) => ({ run: { ...good, rules: { exit: rules.exit ?? 10, json: { ...good.rules.json, ...rules.json } } } })
  it.each([
    ['another exit code', { exit: 12 }],
    ['another decision', { json: { decision: 'stop' } }],
    ['a problem', { json: { problem: 'X' } }],
    ['the rules check did not pass', { json: { classifier: { chk05: 'FAIL' } } }],
  ])('%s: not verified', (_, rules) => expect(assessCase(changed(rules), good)).toMatchObject({ exit: 12, deployment: 'not-verified', problem: 'DEPLOYMENT_NOT_VERIFIED' }))

  it.each(['approval', 'record'])('it judged another %s file', (name) => {
    expect(answer(changed({ json: { inputSha256: { ...good.rules.json.inputSha256, [name]: '1'.repeat(64) } } }))).toBe('RULES_FILES_MISMATCH')
  })

  it('no answer at all: a stop that says nothing of the reason', () => {
    const { rulesApproval, rulesRecord } = good
    expect(assessContainment({ ...papersOf({}, good), rulesApproval, rulesRecord, rules: { exit: 10, json: null as never }, now: NOW })).toMatchObject({ exit: 12, problem: 'UNEXPECTED' })
  })
})

describe('times that meet', () => {
  const LATE = { events: [event('09:45:00', 'close-proven', 'R1')], readings: [closed('R1', '09:40:00'), CLOSED.readings[1]!] }
  table([
    ['the controls check began with the round', FULL, { record: { ...SAFE, checks: [check('C1', '08:00:00', '08:50:00', 'passed')] } }],
    ['it began and ended at one moment', FULL, { record: { ...SAFE, checks: [check('C1', '08:50:00', '08:50:00', 'passed')] } }],
    ['it ended as the API was read', FULL, { record: { ...SAFE, checks: [check('C1', '08:40:00', '09:04:00', 'passed')] } }],
    ['the held accounts were read with the API', FULL, firstSafe({ held: held('09:04:00') })],
    ['the held accounts were read after it', 'ACCOUNT_TIMES_INVALID', firstSafe({ held: held('09:04:30') })],
    ['the held accounts were read as the rules were settled', 'API_NOT_READ_AFTER_DEPLOY', { record: { ...SAFE, readings: [SAFE.readings[0]!, safe('R2', '10:14:00', '10:12:00')] } }],
    ['written down as it was read', FULL, { record: { ...SAFE, events: [event('09:04:00', 'safe-proven', 'R1')] } }],
    ['read as the deploy began', 'API_EVIDENCE_MISSING', closedAnd([closed('R3', '10:01:00')], [], { apiBefore: 'R3' })],
    ['read at the moment of the assessment', FULL, { record: { readings: [CLOSED.readings[0]!, closed('R2', '11:00:00')] } }],
    ['a check that ends after the assessment', 'EVIDENCE_FROM_THE_FUTURE', closedAnd([], [passed('10:50:00', '11:30:00', { check: 'other' })])],
    ['failed as the deploy began, written down after', 'CHECK_UNEXPLAINED', safeAnd([], [failed('09:58:00', '10:01:00')], { events: [...SAFE.events, event('10:02:00', 'found-unsafe', 'C2', notReady)] })],
    ['a loss at the moment its check ended', FULL, safeAnd([R3], [failed('10:15:00', '10:17:00')], { events: [...SAFE.events, event('10:17:00', 'found-unsafe', 'C2'), ...AGAIN], apiAfter: 'R3' })],
    ['opened again as the deploy began', 'API_NOT_PROVEN', { record: { events: [...CLOSE, event('10:01:00', 'reopen-started')] } }],
    ['the register is newer than the approval, older than the readings', 'TARGETS_WRITTEN_LATE', { targets: { issuedAt: T('09:30:00') }, record: LATE }],
    ['the register is as old as the approval', FULL, { targets: { issuedAt: T('09:20:00') }, record: LATE }],
    ['the register is as old as the first reading', 'TARGETS_WRITTEN_LATE', { targets: { issuedAt: T('09:04:00') } }],
    ['the approval was written as the deploy began', FULL, { approval: { issuedAt: T('10:01:00') } }],
    ['the approval was written as the step began', FULL, { record: { stepEnteredAt: T('09:20:00') } }],
    ['the step began with the round', FULL, { record: { stepEnteredAt: T('08:00:00'), events: CLOSE.map(e => ({ ...e, step: STEP })) } }],
    ['the step began before the round', 'STEP_CHANGED', { record: { stepEnteredAt: T('07:30:00') } }],
    ['an event of the step before, as this one began', 'EVENT_IN_ANOTHER_STEP', { record: { events: [...CLOSE, event('09:10:00', 'close-proven', 'R1', { step: 'before' })] } }],
    ['the approval to close was issued as the round began', FULL, { issued: l => [{ ...l[0]!, issuedAt: T('08:00:00') }] }],
    ['the approval to close was issued as the step began', FULL, { record: { events: [...CLOSE, event('10:17:00', 'found-unsafe'), ...AGAIN], readings: [...CLOSED.readings, R3], apiAfter: 'R3' }, issued: l => [l[0], { ...l[1]!, issuedAt: T('09:10:00') }] }],
    ['closed as the step began, with an approval of the step before', 'OPERATION_APPROVAL_OF_EARLIER_STEP', { record: { events: [event('09:08:00', 'found-unsafe'), event('09:10:00', 'close-started'), event('09:12:00', 'close-proven', 'R1')], readings: [closed('R1', '09:11:00'), CLOSED.readings[1]!] } }],
    ['the traffic was moved as the round began', 'TRAFFIC_MOVED_WITHOUT_EVENT', { used: u => [...u, { id: 'X', operation: 'traffic:serving', usedAt: T('08:00:00') }] }],
    ['other rules were deployed as this deploy began', 'RULES_OPERATION_SINCE', { used: u => [...u, { id: 'X', operation: 'rules:ER-1', usedAt: T('10:01:00') }] }],
    ['the rules check failed as they were settled', FULL, closedAnd([], [failed('10:03:00', '10:12:00', { check: 'rules' })])],
    ['the source check failed as the approval was written', 'SOURCE_CHECK_CONTRADICTS', closedAnd([], [failed('09:10:00', '09:20:00', { check: 'source' })])],
  ])
})

describe('one part of the identity', () => {
  table([
    ['only the record is of another incident', 'INCIDENT_MISMATCH', { record: { incident: 'DEMO-2' } }],
    ['only the record is of another step', 'STEP_CHANGED', { record: { step: 'restore' } }],
    ['an event of this step on another path', 'EVENT_IN_ANOTHER_STEP', { record: { events: [...CLOSE, event('10:20:00', 'evidence-lost', null, { path: 'path-2' })] } }],
    ['the owner holds one account twice', 'IDS_NOT_UNIQUE', { approval: { heldAccounts: ['H1', 'H1', 'H2'] } }],
    ['a reading has one account twice', 'IDS_NOT_UNIQUE', firstSafe({ held: [...held('09:03:00'), account('H1', 'disabled', '09:03:00')] })],
    ['the owner declined, and names a reading', 'REFERENCE_MISSING', { record: { events: [CLOSE[0]!, event('09:05:00', 'owner-declined', 'R1')] } }],
    ['the use has the time and the kind, and another id', 'APPROVAL_USE_NOT_RECORDED', { used: u => [{ ...u[0]!, id: 'X' }] }],
    ['partial, and the traffic was moved without an event', 'TRAFFIC_MOVED_WITHOUT_EVENT', { approval: PARTIAL, record: UNRESOLVED, used: () => [{ id: 'X', operation: 'traffic:serving', usedAt: T('10:20:00') }] }],
    ...([['is ready', event('09:30:00', 'evidence-lost')], ['was being closed to', event('09:30:00', 'close-started', null, notReady)], ['was closed to', event('09:30:00', 'close-proven', 'R1', notReady)]] as const)
      .map(([what, e]): Row => [`no closing revision, and one ${what}`, 'CLOSING_NOT_IN_TARGETS', { targets: { closing: null }, record: { events: [...LOST, e] } }]),
  ])
})

describe('what one reading shows', () => {
  table([
    ['another revision, with the controls of the approved one', 'PROOF_NOT_SHOWN', { record: { ...SAFE, readings: SAFE.readings.map(x => ({ ...x, ...on(OTHER) })) } }],
    ['one of two held accounts is unknown', 'PROOF_NOT_SHOWN', firstSafe({ held: [account('H1', 'disabled', '09:03:00'), account('H2', 'unknown', '09:03:00')] })],
    ['closed, and then Hosting answers', 'READING_UNEXPLAINED', closedAnd([closed('R3', '10:30:00', { hosting: '200' })])],
    ['closed, and then the direct address answers', 'READING_UNEXPLAINED', closedAnd([closed('R3', '10:30:00', { direct: '200' })])],
    ['closed, and then the server is gone', 'READING_UNEXPLAINED', closedAnd([closed('R3', '10:30:00', { livez: 503 })])],
    ['read closed at the moment it was proven safe', 'READING_UNEXPLAINED', safeAnd([closed('R3', '09:04:00')])],
    ['a held account is on at the moment it was proven safe', 'READING_UNEXPLAINED', safeAnd([open('R3', '09:04:00', { held: held('09:04:00', 'enabled') })])],
    ['read otherwise before the deploy, and a check failed after it', 'READING_UNEXPLAINED', safeAnd([open('R3', '09:40:00', on(OTHER))], [failed('10:15:00', '10:16:00')])],
    ['read otherwise as the deploy began, and a check failed after it', 'READING_UNEXPLAINED', safeAnd([open('R3', '10:01:00', on(OTHER))], [failed('10:15:00', '10:16:00')])],
  ])
})

describe('before anything was proven', () => {
  const earlier = (over: Partial<Reading>) => open('R3', '08:55:00', over)
  table([
    ['read once more after the controls passed, accounts off', FULL, safeAnd([earlier({})])],
    ['one of two held accounts was still on', 'PROOF_NOT_SHOWN', safeAnd([earlier({ held: [account('H1', 'disabled', '08:54:00'), account('H2', 'enabled', '08:54:00')] })])],
    ['a held account was on, and later a check was unknown', 'PROOF_NOT_SHOWN', safeAnd([open('R3', '08:35:00', { held: held('08:35:00', 'enabled') })], [unknown('08:55:00', '08:56:00')])],
    ['two unknown checks: the later one counts, wherever it is listed', 'PROOF_NOT_SHOWN', safeAnd([], [unknown('08:55:00', '08:56:00'), check('C3', '08:20:00', '08:30:00', 'unknown')])],
    ['the traffic check failed, and then the controls passed', FULL, safeAnd([], [failed('08:20:00', '08:30:00', { check: 'traffic' })])],
    ['a tenth of the traffic on a revision nobody approved', 'READING_UNEXPLAINED', partial([earlier({ traffic: [{ revision: SERVING, percent: 90 }, { revision: OTHER, percent: 10 }] })])],
    ['such a revision is listed without traffic', 'API_NOT_PROVEN', { record: { events: [], readings: [earlier({ traffic: [{ revision: SERVING, percent: 100 }, { revision: OTHER, percent: 0 }] })] } }],
    ['closed and then open, and nothing was written down', 'API_NOT_PROVEN', { record: { events: [], readings: [closed('R3', '08:30:00'), open('R4', '08:40:00')] } }],
    ['such a revision, named at that moment', PART, partial([earlier(on(OTHER))], [event('08:55:00', 'found-unsafe', 'R3', notReady)])],
    ['such a revision, and something else was done before it was named', 'READING_UNEXPLAINED', partial([earlier(on(OTHER))], [event('08:56:00', 'close-started'), event('08:58:00', 'found-unsafe', 'R3', notReady)])],
    ['such a revision after everything was lost', 'FULL_WITHOUT_SAFE_API', { record: { ...UNRESOLVED, readings: [open('R3', '09:30:00', on(OTHER))] } }],
    ['found unsafe, and the controls that are said to prove it safe again failed', 'PROOF_NOT_SHOWN', { record: { ...SAFE, events: [event('08:30:00', 'found-unsafe'), ...SAFE.events], checks: [{ ...C1, result: 'failed' }] } }],
    ['found unsafe after the reading that is said to prove it', 'PROOF_NOT_SHOWN', { record: { ...SAFE, events: [event('09:04:30', 'found-unsafe'), ...SAFE.events] } }],
  ])
})

describe('closed before the round', () => {
  const pre = (readings: Reading[], checks: Check[] = []) => closedAnd(readings, checks, { events: PRE })
  it('says so', () => {
    expect(assessCase({ record: { events: PRE } }, good)).toMatchObject({ api: { closedBy: 'before-this-round' } })
    expect(assessCase({ approval: PARTIAL, record: { ...UNRESOLVED, events: [CLOSE[0]!, CLOSE[1]!, event('09:05:00', 'close-failed')] } }, good)).toMatchObject({ exit: 13, api: { now: 'unresolved', closedBy: null } })
  })
  table([
    ['read closed twice', FULL, pre([closed('R0', '08:30:00')])],
    ['a tenth of the traffic was elsewhere', 'CLOSE_WITHOUT_OPERATION', pre([closed('R0', '08:30:00', { traffic: [{ revision: CLOSING, percent: 90 }, { revision: SERVING, percent: 10 }] })])],
    ['open afterwards', 'READING_UNEXPLAINED', pre([open('R3', '10:30:00')])],
    ['open at that very moment', 'READING_UNEXPLAINED', pre([open('R3', '09:04:00')])],
    ['the controls passed afterwards', FULL, pre([], [passed('10:19:00', '10:20:00')])],
    ['the controls passed as it was read', FULL, pre([], [passed('09:00:00', '09:04:00')])],
    ['the controls were unknown', FULL, pre([], [unknown('08:30:00', '08:31:00')])],
    ['the controls of another revision passed', FULL, pre([], [passed('08:30:00', '08:31:00', { revision: OTHER })])],
    ['another check of the serving revision passed', FULL, pre([], [passed('08:30:00', '08:31:00', { check: 'other' })])],
    ['the traffic check of the closing revision passed', FULL, pre([], [passed('08:30:00', '08:31:00', traffic(CLOSING))])],
    ['that check failed between the reading and the event', 'PROOF_NOT_SHOWN', pre([], [failed('09:04:10', '09:04:30', traffic(CLOSING))])],
  ])
})

describe('which check says something about the API', () => {
  table([
    ['another check of the serving revision', FULL, safeAnd([], [failed('10:15:00', '10:16:00', { check: 'other' })])],
    ['the controls of the closing revision, while closed', FULL, closedAnd([], [failed('10:15:00', '10:16:00', { revision: CLOSING })])],
    ['the traffic of another revision, while closed', FULL, closedAnd([], [failed('10:15:00', '10:16:00', traffic(OTHER))])],
    ['the traffic of the closing revision, while open', FULL, safeAnd([], [failed('09:30:00', '09:31:00', traffic(CLOSING))])],
    ['the traffic of the closing revision, between the reading and the event', 'PROOF_NOT_SHOWN', closedAnd([], [failed('09:04:10', '09:04:30', traffic(CLOSING))])],
    ['the controls were unknown while the API was opened again', 'PROOF_NOT_SHOWN', reopenedAnd([], [unknown('09:02:10', '09:02:20')])],
    ['an approval with the id of the check does not explain it', 'CHECK_UNEXPLAINED', safeAnd([R3], [failed('10:15:00', '10:16:00')], { events: [...SAFE.events, event('10:18:00', 'close-started', 'C2'), AGAIN[1]!], apiAfter: 'R3' })],
    ['the rules check is unknown after they were settled', 'RULES_CHECK_CONTRADICTS', { approval: PARTIAL, record: { ...UNRESOLVED, checks: [unknown('10:13:00', '10:14:00', { check: 'rules' })] } }],
    ['the rules check passed after they were settled', FULL, closedAnd([], [passed('10:13:00', '10:14:00', { check: 'rules' })])],
    ['the source check passed', FULL, closedAnd([], [passed('09:50:00', '09:51:00', { check: 'source' })])],
  ])

  it('names what did not pass and was not weighed, and nothing else', () => {
    const named = (c: Case) => (assessCase(c, good) as { notWeighed?: object[] }).notWeighed
    expect(named(closedAnd([], [unknown('10:15:00', '10:16:00', { check: 'other' }), check('C3', '10:15:00', '10:16:00', 'passed', { check: 'other' })]))).toEqual([{ id: 'C2', result: 'unknown' }])
    expect(named({ record: { ...SAFE, checks: [unknown('08:20:00', '08:30:00'), C1] } })).toEqual([])
  })
})

describe('who came on, and when', () => {
  const shut = (id: string, t: string, ...accounts: Reading['held']) => closed(id, t, { held: accounts })
  table([
    ['off, and still off', FULL, reopenedAnd([shut('R3', '08:54:00', account('H1', 'disabled', '08:54:00')), shut('R4', '08:58:00', account('H1', 'disabled', '08:58:00'))])],
    ['on before it was ever off', FULL, reopenedAnd([shut('R3', '08:54:00', account('H1', 'enabled', '08:54:00'))])],
    ['on, and still on', FULL, reopenedAnd([shut('R3', '08:54:00', account('H1', 'enabled', '08:54:00')), shut('R4', '08:58:00', account('H1', 'enabled', '08:58:00'))])],
    ['one off, and another one on', FULL, reopenedAnd([shut('R3', '08:54:00', account('H1', 'disabled', '08:54:00')), shut('R4', '08:58:00', account('H2', 'enabled', '08:58:00'))])],
    ['came on as the API was opened', 'ACCOUNT_REOPENED', reopenedAnd([shut('R3', '08:54:00', account('H1', 'disabled', '08:54:00')), shut('R4', '09:00:00', account('H1', 'enabled', '09:00:00'))])],
    ['came on after it was safe again', 'READING_UNEXPLAINED', reopenedAnd([open('R3', '09:40:00', { held: held('09:40:00', 'enabled') })])],
    ['while it is opened: no account was read', FULL, reopenedAnd([open('R3', '09:02:30', { held: [] })])],
    ['while it is opened: one of two is on', 'READING_UNEXPLAINED', { record: { ...REOPENED, checks: [check('C1', '09:02:40', '09:02:50', 'passed')], readings: [...REOPENED.readings, open('R3', '09:02:30', { held: [account('H1', 'disabled', '09:02:30'), account('H2', 'enabled', '09:02:30')] })] } }],
  ])
})

describe('what explains that the closing revision lost the traffic', () => {
  /** Closed, a loss at 10:17 that names `ref`, read open at 10:17:30, and closed again */
  const lostAs = (ref: string, checks: Check[] = []) => closedAnd([open('R4', '10:17:30'), R3], checks, { events: [...CLOSE, event('10:17:00', 'found-unsafe', ref), ...AGAIN], apiAfter: 'R3' })
  /** Unresolved, and yet read closed at 09:24 */
  const SHUT = closed('R3', '09:24:00')
  const names = (t: string, ref: string) => event(t, 'evidence-lost', ref, notReady)
  table([
    ['its traffic check failed', FULL, lostAs('C2', [failed('10:15:00', '10:16:00', traffic(CLOSING))])],
    ['its traffic check is unknown', 'READING_UNEXPLAINED', lostAs('C2', [unknown('10:15:00', '10:16:00', traffic(CLOSING))])],
    ['the traffic check of another revision failed', 'READING_UNEXPLAINED', lostAs('C2', [failed('10:15:00', '10:16:00', traffic(OTHER))])],
    ['its controls failed', 'READING_UNEXPLAINED', lostAs('C2', [failed('10:15:00', '10:16:00', { revision: CLOSING })])],
    ['a reading that shows it closed', 'READING_UNEXPLAINED', lostAs('R2')],
    ['the same, and another check failed', 'READING_UNEXPLAINED', lostAs('R2', [failed('10:15:00', '10:16:00')])],
    ['the same, and its controls failed', 'READING_UNEXPLAINED', lostAs('R2', [failed('10:15:00', '10:16:00', { revision: CLOSING })])],
    ['the same, and its traffic check had failed while it was closed', 'READING_UNEXPLAINED', lostAs('R2', [failed('09:02:10', '09:03:00', traffic(CLOSING))])],
    ['one of two open readings is named before the second', PART, partial([SHUT, open('R4', '10:20:00'), open('R5', '10:25:00')], [...LOST, names('10:21:00', 'R4')])],
    ['one is named as the second is made', PART, partial([SHUT, open('R4', '10:20:00'), open('R5', '10:21:00')], [...LOST, names('10:21:00', 'R4')])],
    ['only the second is named, after both', 'READING_UNEXPLAINED', partial([SHUT, open('R4', '10:20:00'), open('R5', '10:25:00')], [...LOST, names('10:26:00', 'R5')])],
    ['named once, closed again, and open once more', 'READING_UNEXPLAINED', partial([SHUT, open('R4', '09:30:00'), closed('R5', '09:40:00'), open('R6', '09:50:00')], [...LOST, names('09:31:00', 'R4')])],
    ['an event that is no loss names it', 'READING_UNEXPLAINED', partial([SHUT, open('R4', '09:39:00')], [...LOST, event('09:39:00', 'safe-proven', 'R4')])],
    ['open and closed at one moment: nobody can say which was first', PART, partial([SHUT, open('R4', '09:24:00')])],
    ['read closed at the moment it was opened with an approval', FULL, reopenedAnd([closed('R3', '09:00:00')])],
  ])
})

describe('what a round cannot take back', () => {
  table([
    ['proven closed twice', FULL, closedAnd([closed('R3', '09:29:00')], [], { events: [...CLOSE, event('09:30:00', 'close-proven', 'R3')] })],
    ['closing failed', PART, partial([], [CLOSE[0]!, CLOSE[1]!, event('09:05:00', 'close-failed')])],
    ['the owner declined what was not asked', 'API_EVENTS_INVALID', { record: { events: [...CLOSE, event('09:30:00', 'owner-declined')] } }],
    ['the owner declined, and then it is said to be closed', 'OWNER_DECLINED', { record: { events: [CLOSE[0]!, event('09:05:00', 'owner-declined'), event('09:06:00', 'close-proven')] } }],
    ['opened while unresolved, and lost once more', 'API_REOPENED_WHILE_UNRESOLVED', partial([], [...LOST, event('09:30:00', 'reopen-started'), event('09:40:00', 'evidence-lost', null, notReady)])],
  ])
})

describe('the ages', () => {
  const ages = (c: Case) => (assessCase(c, good) as { ages?: object }).ages
  it('of a closed API: the reading alone, whatever else it says', () => {
    const over = { controls: 'C1', held: held('08:59:00') }
    expect(ages({ record: { readings: [closed('R1', '09:04:00', over), closed('R2', '10:14:00', over)], checks: [C1], events: CLOSE } })).toEqual({ atDeploy: { reading: 3420, controls: null, held: null }, now: { reading: 2760, controls: null, held: null } })
  })
  it('of a safe API without held accounts', () => {
    expect(ages({ approval: { heldAccounts: [] }, record: { ...SAFE, readings: SAFE.readings.map(x => ({ ...x, held: [] })) } })).toEqual({ atDeploy: { reading: 3420, controls: 4260, held: null }, now: { reading: 2760, controls: 7800, held: null } })
  })
})
