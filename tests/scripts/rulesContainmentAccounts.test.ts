/**
 * The held accounts by their own clock (Phase 12, ER-EV-2, EV-585-01). A reading collects what was read of
 * the accounts before it, so the order of the readings is not the order of the accounts. Synthetic, offline.
 */
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { at, readOnce, type Approval, type Approvals, type Held, type Reading, type RoundRecord, type Targets } from '../../scripts/rulesContainment/inputs'
import { accountsAmbiguous, ages, apiAt } from '../../scripts/rulesContainment/state'
import type { RulesRepo } from './fixtures/rulesRepo'
import { assessCase, closed, event, held, LOST, on, papersOf, PARTIAL, REOPENED, rulesRepo, rulesRun, SAFE, safe, T, UNRESOLVED, type Case, type RulesRun } from './fixtures/rulesContainment'

let repo: RulesRepo
let good: RulesRun
beforeAll(() => {
  repo = rulesRepo()
  good = rulesRun(repo)
})
afterAll(() => repo.remove())

const FULL = 'full-candidate', PART = 'partial', AMBIGUOUS = 'ACCOUNT_ORDER_AMBIGUOUS', REOPENED_ACCOUNT = 'ACCOUNT_REOPENED'
const answer = (c: Case) => {
  const o = assessCase(c, good)
  return o.problem ?? o.containment
}
type State = Held['state']
const seen = (account: string, state: State, t: string): Held => ({ account, state, readAt: T(t) })
/** Read while the API was closed: collected at `t`, each account at its own time */
const collected = (id: string, t: string, ...accounts: Held[]) => closed(id, t, { held: accounts })
/** Closed 08:52, opened again 09:00 with an approval, safe before the deploy; and these readings as well */
const reopened = (...extra: Reading[]): Case => ({ record: { ...REOPENED, readings: [REOPENED.readings[0]!, ...extra, ...REOPENED.readings.slice(1)] } })
const table = (rows: [name: string, want: string, c: () => Case][]) => it.each(rows)('%s: %s', (_, want, c) => expect(answer(c())).toBe(want))

describe('EV-585-01: off, then on, collected the other way round, before the API is opened again', () => {
  const off = collected('X1', '08:56:00', seen('H1', 'disabled', '08:54:00'))
  const back = collected('X2', '08:55:00', seen('H1', 'enabled', '08:54:01'))
  table([
    ['the later reading first in the list', REOPENED_ACCOUNT, () => reopened(off, back)],
    ['the list sorted by the time of the readings', REOPENED_ACCOUNT, () => reopened(back, off)],
    ['both in one collection each second', REOPENED_ACCOUNT, () => reopened(collected('X1', '08:55:00', seen('H1', 'disabled', '08:54:00')), collected('X2', '08:55:00', seen('H1', 'enabled', '08:54:01')))],
    ['off once more afterwards', REOPENED_ACCOUNT, () => reopened(off, back, collected('X3', '08:57:00', seen('H1', 'disabled', '08:56:30')))],
    ['on again only for the other account', REOPENED_ACCOUNT, () => reopened(collected('X1', '08:55:00', seen('H1', 'disabled', '08:54:00'), seen('H2', 'enabled', '08:54:01')), collected('X2', '08:56:00', seen('H2', 'disabled', '08:54:00')))],
    ['on at the moment the API is opened, collected later', REOPENED_ACCOUNT, () => reopened(off, safe('X2', '09:03:00', '09:00:00', { controls: null, held: [seen('H1', 'enabled', '09:00:00')] }))],
    ['on before it was off, collected later', FULL, () => reopened(collected('X1', '08:55:00', seen('H1', 'disabled', '08:54:01')), collected('X2', '08:56:00', seen('H1', 'enabled', '08:54:00')))],
    ['one off, another one on', FULL, () => reopened(collected('X1', '08:56:00', seen('H1', 'disabled', '08:54:00')), collected('X2', '08:55:00', seen('H2', 'enabled', '08:54:01')))],
    ['not known afterwards', FULL, () => reopened(off, collected('X2', '08:55:00', seen('H1', 'unknown', '08:54:01')))],
    ['not known, then on', FULL, () => reopened(collected('X1', '08:56:00', seen('H1', 'unknown', '08:54:00')), back)],
  ])

  it('an approval to open does not make it good', () => {
    const c = reopened(off, back)
    expect(answer({ ...c, issued: l => l.map(p => ({ ...p, acknowledgesOpen: true })) })).toBe(REOPENED_ACCOUNT)
  })
})

describe('one account, one moment, two answers', () => {
  const both = (a: State, b: State, t = '08:54:00') => reopened(collected('X1', '08:55:00', seen('H1', a, t)), collected('X2', '08:56:00', seen('H1', b, t)))
  table([
    ['off and on', AMBIGUOUS, () => both('disabled', 'enabled')],
    ['on and off', AMBIGUOUS, () => both('enabled', 'disabled')],
    ['off twice', FULL, () => both('disabled', 'disabled')],
    ['on twice', FULL, () => both('enabled', 'enabled')],
    ['off and not known', FULL, () => both('disabled', 'unknown')],
    ['on and not known', FULL, () => both('unknown', 'enabled')],
    ['off for one, on for the other', FULL, () => reopened(collected('X1', '08:55:00', seen('H1', 'disabled', '08:54:00'), seen('H2', 'enabled', '08:54:00')))],
    ['written with another number of decimals', AMBIGUOUS, () => reopened(collected('X1', '08:55:00', { account: 'H1', state: 'disabled', readAt: '2030-01-01T08:54:00Z' }), collected('X2', '08:56:00', { account: 'H1', state: 'enabled', readAt: '2030-01-01T08:54:00.000Z' }))],
    ['also when it came on earlier: the record is not to be read', AMBIGUOUS, () => reopened(collected('X0', '08:54:30', seen('H1', 'disabled', '08:53:00')), collected('X1', '08:55:00', seen('H1', 'enabled', '08:54:00')), collected('X2', '08:56:00', seen('H1', 'disabled', '08:54:00')))],
    ['also in a partial round', AMBIGUOUS, () => ({ approval: PARTIAL, record: { ...UNRESOLVED, readings: [safe('X1', '09:30:00', '09:29:00', { held: held('09:29:00') }), safe('X2', '09:31:00', '09:29:00', { held: held('09:29:00', 'enabled') })].map(x => ({ ...x, controls: null })) } })],
  ])

  it('is not called "came on again": nobody can say which was first', () => {
    const w = world(both('disabled', 'enabled'))
    expect(accountsAmbiguous(w.record)).toBe(true)
    expect(apiAt(w, null).state).toBe('safe')
  })
})

/** The four papers as the assessment has them, for one function by itself */
function world(c: Case) {
  const p = papersOf(c, good)
  return { targets: JSON.parse(p.targets) as Targets, approval: JSON.parse(p.approval) as Approval, approvals: JSON.parse(p.approvals) as Approvals, record: JSON.parse(p.record) as RoundRecord }
}

describe('every order of three readings of one account', () => {
  const STATES: State[] = ['disabled', 'enabled', 'unknown'], TIMES = ['08:54:00', '08:54:01', '08:54:02'], COLLECTED = ['08:55:00', '08:56:00', '08:57:00']
  const one = STATES.flatMap(state => TIMES.map(t => ({ state, t })))
  // Written by hand, not taken from the module: compares the text of the times
  const expected = (xs: typeof one) => {
    const pairs = xs.filter(x => x.state === 'disabled').flatMap(d => xs.filter(x => x.state === 'enabled').map(e => [d.t, e.t] as const))
    return pairs.some(([d, e]) => d === e) ? AMBIGUOUS : pairs.some(([d, e]) => d < e) ? REOPENED_ACCOUNT : FULL
  }
  it.each(one)('the first one $state at $t', (a) => {
    for (const b of one) for (const c of one) {
      const xs = [a, b, c]
      const c1 = xs.map((x, i) => collected(`X${i}`, COLLECTED[i]!, seen('H1', x.state, x.t)))
      expect(answer(reopened(...c1)), JSON.stringify(xs)).toBe(expected(xs))
      expect(answer(reopened(...c1.reverse())), `reversed ${JSON.stringify(xs)}`).toBe(expected(xs))
    }
  })
})

describe('the account and the proof that the API is safe', () => {
  const late = (id: string, t: string, ...accounts: Held[]) => safe(id, t, t, { controls: null, held: accounts })
  const safeAnd = (events: Reading[], over: object = {}): Case => ({ record: { ...SAFE, readings: [...SAFE.readings, ...events], ...over } })
  // SAFE: H1 and H2 read off 09:03, proven 09:04, deploy 10:01, read again 10:13 / 10:14
  const REST = [event('10:16:00', 'close-started'), event('10:18:00', 'close-proven', 'R3')]
  const thenClosed = (...extra: Reading[]): Case => ({ record: { ...SAFE, events: [...SAFE.events, ...REST], readings: [...SAFE.readings, closed('R3', '10:17:00'), ...extra], apiAfter: 'R3' } })
  table([
    ['on between the account and the proof, collected after it', 'PROOF_NOT_SHOWN', () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '09:03:30')))],
    ['on at the moment of the proof, collected when it was closed', 'READING_UNEXPLAINED', () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '09:04:00')))],
    ['on while it was safe, collected when it was closed', 'READING_UNEXPLAINED', () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '09:30:00')))],
    ['on after it was closed', FULL, () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '10:19:00')))],
    ['on as closing began', FULL, () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '10:16:00')))],
    ['off all the time', FULL, () => thenClosed(collected('X', '10:20:00', seen('H1', 'disabled', '09:30:00')))],
    ['on, before the controls were checked', FULL, () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '08:30:00')))],
    ['on as the controls check began: a check that is later is needed', 'PROOF_NOT_SHOWN', () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '08:40:00')))],
    ['on after the controls were checked', 'PROOF_NOT_SHOWN', () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '08:55:00')))],
    ['the last one that was on counts, wherever it is in the list', 'PROOF_NOT_SHOWN', () => thenClosed(collected('X', '10:20:00', seen('H1', 'enabled', '08:55:00')), collected('Y', '10:21:00', seen('H1', 'enabled', '08:30:00')))],
    ['off, then on before the first proof, and nobody wrote it down', 'READING_UNEXPLAINED', () => thenClosed(collected('X', '10:20:00', seen('H1', 'disabled', '08:20:00')), collected('Y', '10:21:00', seen('H1', 'enabled', '08:30:00')))],
    ['read after the reading that has it', 'ACCOUNT_TIMES_INVALID', () => safeAnd([late('X', '10:15:00', seen('H1', 'disabled', '10:15:01'))])],
    ['read as the reading was made', FULL, () => safeAnd([late('X', '10:15:00', seen('H1', 'disabled', '10:15:00'))])],
    ['read before this round', 'EVIDENCE_OF_ANOTHER_ROUND', () => safeAnd([late('X', '10:15:00', seen('H1', 'disabled', '07:59:59'))])],
    ['read after the assessment', 'EVIDENCE_FROM_THE_FUTURE', () => safeAnd([late('X', '11:00:01', seen('H1', 'disabled', '11:00:01'))])],
  ])

  it('was read on while the API was opened, collected when it was closed again', () => {
    const events = [...REOPENED.events.slice(0, 3), event('09:20:00', 'close-started'), event('09:22:00', 'close-proven', 'R3')]
    const c = (state: State, t: string): Case => ({ record: { events, readings: [REOPENED.readings[0]!, closed('R3', '09:21:00'), collected('X', '09:30:00', seen('H1', state, t)), closed('R2', '10:14:00')], checks: [], apiBefore: 'R3', apiAfter: 'R2' } })
    expect(answer(c('enabled', '09:10:00'))).toBe('READING_UNEXPLAINED')
    expect(answer(c('disabled', '09:10:00'))).toBe(FULL)
    expect(answer(c('enabled', '09:25:00'))).toBe(FULL)
  })

  it('a loss that names the reading explains it, in the state of the deploy too', () => {
    const X = late('X', '10:15:00', seen('H1', 'enabled', '10:14:30'))
    const named = (ref: string, at_ = '10:15:00') => safeAnd([X], { events: [...SAFE.events, event(at_, 'found-unsafe', ref, { closingReady: false })] })
    expect(answer(named('X'))).toBe(PART)
    expect(answer(named('R2'))).toBe('READING_UNEXPLAINED')
    expect(apiAt(world(named('X')), at(T('10:01:00'))).state).toBe('safe')
    // Read at 10:14:30: at 10:14:29 nobody could know, from then on somebody had to
    const alone = world(safeAnd([X]))
    expect(apiAt(alone, at(T('10:14:29'))).state).toBe('safe')
    expect(() => apiAt(alone, at(T('10:14:30')))).toThrow('READING_UNEXPLAINED')
  })
})

describe('a partial approval', () => {
  const partial = (readings: Reading[]): Case => ({ approval: PARTIAL, record: { ...UNRESOLVED, events: LOST, readings } })
  it('stays partial, with accounts that came on after the API was lost', () => {
    const c = partial([safe('X', '09:32:00', '09:30:00', { controls: null, held: held('09:30:00') }), safe('Y', '09:31:00', '09:30:01', { controls: null, held: held('09:30:01', 'enabled') })])
    expect(assessCase(c, good)).toMatchObject({ containment: 'partial', decision: 'partial', exit: 13, reason: 'PARTIAL_APPROVAL' })
    expect(answer({ ...c, record: { ...c.record, proposedEnd: 'full' } })).toBe('PARTIAL_IS_NEVER_FULL')
  })
  it('does not hide an account that came on before the API was lost', () => {
    const X = safe('X', '09:32:00', '08:30:01', { controls: null, held: [seen('H1', 'enabled', '08:30:01')] })
    const Y = safe('Y', '09:31:00', '08:30:00', { controls: null, held: [seen('H1', 'disabled', '08:30:00')] })
    expect(answer(partial([X, Y]))).toBe('READING_UNEXPLAINED')
    expect(answer(partial([X]))).toBe(PART)
  })
})

describe('conditions that no other case here depends on', () => {
  const EXTRA = (id: string, t: string, held_: Held[], over: Partial<Reading> = {}) => safe(id, t, t, { controls: null, held: held_, ...over })
  const inSafe = (...extra: Reading[]): Case => ({ record: { ...SAFE, readings: [...SAFE.readings, ...extra] } })
  table([
    ['not known while it is safe', 'READING_UNEXPLAINED', () => inSafe(EXTRA('X', '10:15:00', [seen('H1', 'unknown', '10:14:30')]))],
    ['on before the controls check, but in a reading made during it', 'PROOF_NOT_SHOWN', () => inSafe(EXTRA('X', '08:45:00', [seen('H1', 'enabled', '08:39:00')]))],
    ['the same, in a reading made before it', FULL, () => inSafe(EXTRA('X', '08:39:30', [seen('H1', 'enabled', '08:39:00')]))],
    ['while it is opened again: accounts off, traffic where it was sent', FULL, () => reopened(EXTRA('X', '09:00:30', held('09:00:30')))],
    ['while it is opened again: traffic on a revision nobody approved', 'READING_UNEXPLAINED', () => reopened(EXTRA('X', '09:00:30', held('09:00:30'), on('rev-other')))],
    ['while it is opened again: on, read when it was closed, and never seen off', 'READING_UNEXPLAINED', () => reopened(EXTRA('X', '09:00:30', [seen('H1', 'enabled', '08:54:00')]))],
    ['on at the moment the proof was written down: the loss is not what comes next', 'READING_UNEXPLAINED', () => ({ record: {
      ...SAFE, readings: [...SAFE.readings, EXTRA('X', '10:15:00', [seen('H1', 'enabled', '09:05:00')])], events: [...SAFE.events, event('10:15:00', 'found-unsafe', 'X', { closingReady: false })],
    } })],
  ])
  it('opening after the owner declined to close is remembered', () => {
    const w = world({ record: { ...UNRESOLVED, events: [event('09:00:00', 'found-unsafe'), event('09:01:00', 'owner-declined'), event('09:02:00', 'reopen-started')] } })
    expect(apiAt(w, null)).toMatchObject({ state: 'declined', reopenedWhileUnresolved: true })
  })
  it('no reading, no age', () => expect(ages(world({}), null, 0n)).toBeNull())
})

it('reading a paper leaves no file open, whether it is accepted or not', () => {
  const dir = mkdtempSync(join(tmpdir(), 'containment-fd-'))
  const outside = mkdtempSync(join(tmpdir(), 'containment-out-'))
  try {
    writeFileSync(join(dir, 'paper'), '{}')
    writeFileSync(join(dir, 'empty'), '')
    const open = () => readdirSync('/dev/fd').length
    const before = open()
    for (let i = 0; i < 20; i++) {
      expect(readOnce(join(dir, 'paper'), 10, outside).bytes.toString()).toBe('{}')
      expect(() => readOnce(join(dir, 'empty'), 10, outside)).toThrow('acceptable size')
      expect(() => readOnce(join(dir, 'paper'), 1, outside)).toThrow('acceptable size')
    }
    expect(open()).toBe(before)
  } finally {
    rmSync(dir, { recursive: true })
    rmSync(outside, { recursive: true })
  }
})
