/**
 * E4-T offline: how the readings of closed accounts are weighed before the
 * normal rules may come back. Every reading here is made up. A PASS shows that
 * the logic accepts complete readings, not that any real account was checked.
 */

import { describe, expect, it } from 'vitest'
import { assessRound, describeReason, REOPENING, WAIT_MINUTES, type AccountReadings, type Reason, type Round } from '../../scripts/accountEvidence/closedAccounts'

const at = (minutes: number, ms = 0) => new Date(Date.UTC(2026, 11, 29, 0, 0, 0) + minutes * 60_000 + ms).toISOString()
const http = (minutes: number, ms = 0) => new Date(Date.parse(at(minutes, ms))).toUTCString()
/** The minute the accounts were read as off; times before it are negative */
const TN = 0

const account = (name: string, edit: (a: AccountReadings) => void = () => {}): AccountReadings => {
  const a: AccountReadings = {
    account: name,
    closed: { isActive: false, authDisabled: true, readAt: at(TN) },
    again: { isActive: false, authDisabled: true, readAt: at(66) },
    lastRefresh: { value: http(-10), readAt: at(66) },
    changes: [],
  }
  edit(a)
  return a
}
const round = (edit: (r: Round) => void = () => {}): Round => {
  const r: Round = {
    environment: 'production', assessedAt: at(70), accounts: [account('a'), account('b')], accountsComplete: true,
    blockedSince: Object.fromEntries(REOPENING.map(way => [way, at(-30)])) as Round['blockedSince'],
    listener: { environment: 'non-production', result: 'ended', at: at(-5000) }, rules: 'ER-2', api: 'closed',
  }
  edit(r)
  return r
}
const first = (edit: (a: AccountReadings) => void) => assessRound(round((r) => { r.accounts = [account('a', edit), account('b')] }))

describe('complete readings', () => {
  it.each(['ER-1', 'ER-2'] as const)('under %s: the owner decides, nothing goes on by itself', (rules) => {
    expect(assessRound(round((r) => { r.rules = rules }))).toMatchObject({ decision: 'owner-decision', verdict: 'PASS', reasons: [] })
  })
  it('an open API counts only when it was proven safe', () => {
    expect(assessRound(round((r) => { r.api = 'open-proven' })).decision).toBe('owner-decision')
  })
  it('no account is off, and that was shown', () => {
    expect(assessRound(round((r) => { r.accounts = [] })).decision).toBe('owner-decision')
  })
  it('a change somebody can explain is no obstacle', () => {
    expect(first((a) => { a.changes = [{ at: at(5), explained: true }] }).decision).toBe('owner-decision')
  })
})

describe('made-up or emulator readings never reach the owner as evidence', () => {
  it.each<[string, (r: Round) => void]>([
    ['everything from the emulator', (r) => { r.environment = 'emulator'; r.listener!.environment = 'emulator' }],
    ['the listener test alone from the emulator', (r) => { r.listener!.environment = 'emulator' }],
    ['the accounts alone from the emulator', (r) => { r.environment = 'emulator' }],
    ['the accounts from a test project', (r) => { r.environment = 'non-production' }],
  ])('%s', (_name, edit) => expect(assessRound(round(edit))).toMatchObject({ verdict: 'PASS', decision: 'synthetic-only' }))
})

describe('one account that is not proven holds everybody back', () => {
  it.each<[string, (a: AccountReadings) => void, 'FAIL' | 'UNKNOWN', Reason]>([
    ['its profile is on again', (a) => { a.again!.isActive = true }, 'FAIL', 'ACCOUNT_OPEN'],
    ['Auth is on again', (a) => { a.again!.authDisabled = false }, 'FAIL', 'ACCOUNT_OPEN'],
    ['Auth was never off: turning the profile off is not enough', (a) => { a.closed!.authDisabled = false }, 'FAIL', 'ACCOUNT_OPEN'],
    ['the profile has no isActive', (a) => { a.again!.isActive = undefined }, 'UNKNOWN', 'FLAG_NOT_BOOLEAN'],
    ['isActive is the text "false"', (a) => { a.again!.isActive = 'false' }, 'UNKNOWN', 'FLAG_NOT_BOOLEAN'],
    ['the Auth flag was not returned', (a) => { a.closed!.authDisabled = null }, 'UNKNOWN', 'FLAG_NOT_BOOLEAN'],
    ['nobody read it as off', (a) => { a.closed = null }, 'UNKNOWN', 'NEVER_READ_CLOSED'],
    ['nobody read it again', (a) => { a.again = null }, 'UNKNOWN', 'NOT_READ_AGAIN'],
    ['it was read again a moment too early', (a) => { a.again!.readAt = at(TN + WAIT_MINUTES, -1) }, 'UNKNOWN', 'READ_TOO_EARLY'],
    ['the token time was read too early', (a) => { a.lastRefresh!.readAt = at(64) }, 'UNKNOWN', 'READ_TOO_EARLY'],
    ['it got a token after it was off', (a) => { a.lastRefresh!.value = http(1) }, 'FAIL', 'TOKEN_AFTER_CLOSING'],
    ['it got one the very next second', (a) => { a.lastRefresh!.value = http(TN, 1000) }, 'FAIL', 'TOKEN_AFTER_CLOSING'],
    ['its last token is of the second it was turned off', (a) => { a.closed!.readAt = at(TN, 400); a.again!.readAt = at(67) }, 'UNKNOWN', 'REFRESH_UNCLEAR'],
    ['Auth has no token time', (a) => { a.lastRefresh!.value = null }, 'UNKNOWN', 'REFRESH_NOT_READ'],
    ['the token time was not read', (a) => { a.lastRefresh = null }, 'UNKNOWN', 'REFRESH_NOT_READ'],
    ['the token time is no time', (a) => { a.lastRefresh!.value = 'yesterday' }, 'UNKNOWN', 'TIME_INVALID'],
    ['the token time has another form than the SDK gives it', (a) => { a.lastRefresh!.value = at(-10) }, 'UNKNOWN', 'TIME_INVALID'],
    ['its history was not read', (a) => { a.changes = null }, 'UNKNOWN', 'HISTORY_NOT_READ'],
    ['somebody changed it and nobody knows why', (a) => { a.changes = [{ at: at(5), explained: false }] }, 'FAIL', 'CHANGE_UNEXPLAINED'],
    ['a reading is from the future', (a) => { a.again!.readAt = at(71) }, 'UNKNOWN', 'TIME_INVALID'],
  ])('%s', (name, edit, verdict, reason) => {
    const result = first((a) => {
      if (name.includes('of the second')) a.lastRefresh!.value = http(TN)
      edit(a)
    })
    expect(result.accounts[0]).toMatchObject({ verdict, reasons: expect.arrayContaining([reason]) as unknown })
    expect(result.accounts[1]!.verdict).toBe('PASS')
    expect(result).toMatchObject({ verdict, decision: 'hold' })
  })

  it('65 minutes to the millisecond is enough, and the second before Tn is before Tn', () => {
    expect(first((a) => { a.again!.readAt = at(65); a.lastRefresh = { value: http(TN, -1000), readAt: at(65) } }).decision).toBe('owner-decision')
  })

  it('a contradiction outweighs what is missing', () => {
    expect(first((a) => { a.changes = null; a.lastRefresh!.value = http(1) })).toMatchObject({ verdict: 'FAIL', decision: 'hold' })
  })
})

describe('the rest of the round', () => {
  it.each<[string, (r: Round) => void, 'FAIL' | 'UNKNOWN', Reason]>([
    ['the list of accounts may not be complete', (r) => { r.accountsComplete = false }, 'UNKNOWN', 'ACCOUNTS_NOT_COMPLETE'],
    ['an account is there twice', (r) => { r.accounts.push(account('a')) }, 'UNKNOWN', 'ACCOUNTS_REPEATED'],
    ['no listener test', (r) => { r.listener = null }, 'UNKNOWN', 'LISTENER_NOT_TESTED'],
    ['a listener stayed open', (r) => { r.listener!.result = 'still-open' }, 'FAIL', 'LISTENER_STILL_OPEN'],
    ['a listener result nobody defined', (r) => { r.listener!.result = 'fine' as 'ended' }, 'UNKNOWN', 'LISTENER_NOT_TESTED'],
    ['a listener test said to be of production', (r) => { r.listener!.environment = 'production' }, 'UNKNOWN', 'LISTENER_NOT_TESTED'],
    ['a listener test from the future', (r) => { r.listener!.at = at(71) }, 'UNKNOWN', 'TIME_INVALID'],
    ['the normal rules are already back', (r) => { r.rules = 'R-new' }, 'FAIL', 'RULES_ALREADY_NORMAL'],
    ['nobody knows which rules are active', (r) => { r.rules = 'unknown' }, 'UNKNOWN', 'RULES_UNKNOWN'],
    // ER-1 and ER-2 do not reach the Admin SDK, so contained rules are half of it
    ['the API is not resolved', (r) => { r.api = 'unresolved' }, 'UNKNOWN', 'API_NOT_CONTAINED'],
    ['the API was not looked at', (r) => { r.api = 'unknown' }, 'UNKNOWN', 'API_NOT_CONTAINED'],
    ['the time of the assessment is no time', (r) => { r.assessedAt = 'now' }, 'UNKNOWN', 'TIME_INVALID'],
  ])('%s', (_name, edit, verdict, reason) => {
    expect(assessRound(round(edit))).toMatchObject({ verdict, decision: 'hold', reasons: expect.arrayContaining([reason]) as unknown })
  })

  it.each(REOPENING)('%s: not checked, blocked too late, or blocked in the future', (way) => {
    for (const since of [null, at(1), at(71), 'before']) {
      expect(assessRound(round((r) => { r.blockedSince[way] = since }))).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold', reasons: ['WAY_BACK_OPEN'] })
    }
    // Also when there is no closing to compare it with
    expect(assessRound(round((r) => { r.accounts = []; r.blockedSince[way] = at(71) })).reasons).toEqual(['WAY_BACK_OPEN'])
  })
})

describe('what it says', () => {
  it('every reason has a text, and a result holds labels and codes only', () => {
    const result = assessRound(round((r) => { r.accounts = [account('a', (a) => { a.closed = null; a.lastRefresh = null })]; r.listener = null; r.rules = 'unknown' }))
    for (const reason of [...result.reasons, ...result.accounts[0]!.reasons]) expect(describeReason(reason)).toMatch(/\w/)
    expect(Object.keys(result.accounts[0]!)).toEqual(['account', 'verdict', 'reasons'])
  })
})
