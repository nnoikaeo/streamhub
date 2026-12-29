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
    history: { changes: [], readAt: at(66) },
  }
  edit(a)
  return a
}
const round = (edit: (r: Round) => void = () => {}): Round => {
  const r: Round = {
    environment: 'production', assessedAt: at(70), accounts: [account('a'), account('b')], accountsComplete: { shown: true, readAt: at(67) },
    blocked: Object.fromEntries(REOPENING.map(way => [way, { since: at(-30), readAt: at(67) }])) as Round['blocked'],
    listener: { environment: 'non-production', result: 'ended', at: at(-5000) }, rules: { state: 'emergency', readAt: at(67) }, api: { state: 'closed', readAt: at(67) },
  }
  edit(r)
  return r
}
const first = (edit: (a: AccountReadings) => void) => assessRound(round((r) => { r.accounts = [account('a', edit), account('b')] }))

describe('complete readings', () => {
  it('under emergency rules: the owner decides, nothing goes on by itself', () => {
    expect(assessRound(round())).toMatchObject({ decision: 'owner-decision', verdict: 'PASS', reasons: [] })
  })
  it('an open API counts only when it was proven safe', () => {
    expect(assessRound(round((r) => { r.api.state = 'open-proven' })).decision).toBe('owner-decision')
  })
  it('no account is off, and that was shown', () => {
    expect(assessRound(round((r) => { r.accounts = [] })).decision).toBe('owner-decision')
  })
  it('a change that opened nothing and that somebody can explain is no obstacle', () => {
    expect(first((a) => { a.history!.changes = [{ at: at(5), what: 'other', explained: true }] }).decision).toBe('owner-decision')
  })
})

describe('made-up or emulator readings never reach the owner as evidence', () => {
  it.each<[string, (r: Round) => void]>([
    ['everything from the emulator', (r) => { r.environment = 'emulator'; r.listener!.environment = 'emulator' }],
    ['the listener test alone from the emulator', (r) => { r.listener!.environment = 'emulator' }],
    ['the accounts alone from the emulator', (r) => { r.environment = 'emulator' }],
    ['the accounts from a test project', (r) => { r.environment = 'non-production' }],
  ])('%s', (_name, edit) => expect(assessRound(round(edit))).toMatchObject({ verdict: 'UNKNOWN', decision: 'synthetic-only', reasons: ['NOT_REAL'] }))

  it('and what is wrong with them is still said', () => {
    expect(assessRound(round((r) => { r.environment = 'emulator'; r.rules.state = 'normal' }))).toMatchObject({ verdict: 'FAIL', decision: 'hold', reasons: ['RULES_ALREADY_NORMAL', 'NOT_REAL'] })
  })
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
    ['its history was not read', (a) => { a.history = null }, 'UNKNOWN', 'HISTORY_NOT_READ'],
    ['somebody changed it and nobody knows why', (a) => { a.history!.changes = [{ at: at(5), what: 'other', explained: false }] }, 'FAIL', 'CHANGE_UNEXPLAINED'],
    // Turning it off again does not bring the evidence back
    ['it was on for a while, for a known reason', (a) => { a.history!.changes = [{ at: at(5), what: 'opened', explained: true }] }, 'FAIL', 'ACCOUNT_REOPENED'],
    ['its history was read before the wait was over', (a) => { a.history!.readAt = at(64) }, 'UNKNOWN', 'READ_TOO_EARLY'],
    ['its history ends before the flags were read', (a) => { a.again!.readAt = at(67) }, 'UNKNOWN', 'HISTORY_ENDS_EARLY'],
    ['its history ends before the token time was read', (a) => { a.lastRefresh!.readAt = at(67) }, 'UNKNOWN', 'HISTORY_ENDS_EARLY'],
    ['it changed after its flags were read', (a) => { a.lastRefresh!.readAt = at(69); a.history = { changes: [{ at: at(68), what: 'other', explained: true }], readAt: at(69) } }, 'UNKNOWN', 'CHANGED_AFTER_READING'],
    ['it changed after its token time was read', (a) => { a.again!.readAt = at(69); a.history = { changes: [{ at: at(68), what: 'other', explained: true }], readAt: at(69) } }, 'UNKNOWN', 'CHANGED_AFTER_READING'],
    ['it changed at the very moment it was read', (a) => { a.history!.changes = [{ at: at(66), what: 'other', explained: true }] }, 'UNKNOWN', 'CHANGED_AFTER_READING'],
    ['a change is later than the history that shows it', (a) => { a.history!.changes = [{ at: at(68), what: 'other', explained: true }] }, 'UNKNOWN', 'TIME_INVALID'],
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
    expect(first((a) => { a.again!.readAt = at(65); a.lastRefresh = { value: http(TN, -1000), readAt: at(65) }; a.history!.readAt = at(65) }).decision).toBe('owner-decision')
  })

  it('a contradiction outweighs what is missing', () => {
    expect(first((a) => { a.history = null; a.lastRefresh!.value = http(1) })).toMatchObject({ verdict: 'FAIL', decision: 'hold' })
  })
})

describe('the rest of the round', () => {
  it.each<[string, (r: Round) => void, 'FAIL' | 'UNKNOWN', Reason]>([
    ['the list of accounts may not be complete', (r) => { r.accountsComplete.shown = false }, 'UNKNOWN', 'ACCOUNTS_NOT_COMPLETE'],
    ['an account is there twice', (r) => { r.accounts.push(account('a')) }, 'UNKNOWN', 'ACCOUNTS_REPEATED'],
    ['no listener test', (r) => { r.listener = null }, 'UNKNOWN', 'LISTENER_NOT_TESTED'],
    ['a listener stayed open', (r) => { r.listener!.result = 'still-open' }, 'FAIL', 'LISTENER_STILL_OPEN'],
    ['a listener test said to be of production', (r) => { r.listener!.environment = 'production' }, 'UNKNOWN', 'LISTENER_NOT_TESTED'],
    ['a listener test from the future', (r) => { r.listener!.at = at(71) }, 'UNKNOWN', 'TIME_INVALID'],
    ['the normal rules are already back', (r) => { r.rules.state = 'normal' }, 'FAIL', 'RULES_ALREADY_NORMAL'],
    ['nobody knows which rules are active', (r) => { r.rules.state = 'unknown' }, 'UNKNOWN', 'RULES_UNKNOWN'],
    // ER-1 and ER-2 do not reach the Admin SDK, so contained rules are half of it
    ['the API is not resolved', (r) => { r.api.state = 'unresolved' }, 'UNKNOWN', 'API_NOT_CONTAINED'],
    ['the API was not looked at', (r) => { r.api.state = 'unknown' }, 'UNKNOWN', 'API_NOT_CONTAINED'],
    ['the time of the assessment is no time', (r) => { r.assessedAt = 'now' }, 'UNKNOWN', 'TIME_INVALID'],
  ])('%s', (_name, edit, verdict, reason) => {
    expect(assessRound(round(edit))).toMatchObject({ verdict, decision: 'hold', reasons: expect.arrayContaining([reason]) as unknown })
  })

  it.each(REOPENING)('%s: not checked, blocked too late, or blocked in the future', (way) => {
    for (const since of [null, at(1), at(71), 'before']) {
      expect(assessRound(round((r) => { r.blocked[way] = since === null ? null : { since, readAt: at(67) } }))).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold', reasons: ['WAY_BACK_OPEN'] })
    }
    // Also when there is no closing to compare it with
    expect(assessRound(round((r) => { r.accounts = []; r.blocked[way]!.since = at(71) })).reasons).toEqual(['WAY_BACK_OPEN'])
  })
})

// Codex, A3-581-01: every route was looked at in minute 67 and said to be blocked since minute 69
describe('a way back was seen blocked: since <= readAt <= assessedAt', () => {
  const lists: [string, AccountReadings[]][] = [['no account', []], ['one account', [account('a')]], ['two accounts', [account('a'), account('b')]]]
  const ways = (set: (b: { since: string, readAt: string }) => void, only: readonly string[] = REOPENING) => (r: Round) => { for (const way of REOPENING) if (only.includes(way)) set(r.blocked[way]!) }
  const hold = (r: Round, ...reasons: Reason[]) => {
    const result = assessRound(r)
    expect(result).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold' })
    expect([...result.reasons].sort()).toEqual([...reasons].sort())
  }

  it('the case Codex found', () => hold(round((r) => { r.accounts = []; ways((b) => { b.since = at(69) })(r) }), 'BLOCKED_AFTER_READING'))

  describe.each(lists)('%s', (_name, accounts) => {
    const of = (edit: (r: Round) => void) => round((r) => { r.accounts = structuredClone(accounts); edit(r) })
    // With an account it is also after the closing, which is said first
    const late: Reason = accounts.length ? 'WAY_BACK_OPEN' : 'BLOCKED_AFTER_READING'

    it('blocked before it was looked at', () => expect(assessRound(of(() => {})).decision).toBe('owner-decision'))
    it('blocked after it was looked at, in every route or in one', () => {
      hold(of(ways((b) => { b.since = at(69) })), late)
      for (const way of REOPENING) hold(of(ways((b) => { b.since = at(69) }, [way])), late)
    })
    it('every route is compared with its own reading, not with that of another', () => {
      for (const way of REOPENING) {
        const result = assessRound(of((r) => { ways((b) => { b.readAt = at(69) })(r); Object.assign(r.blocked[way]!, { since: at(68), readAt: at(67) }) }))
        expect(result).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold', reasons: [late] })
      }
    })
    it('looked at after the assessment', () => {
      for (const way of REOPENING) hold(of(ways((b) => { b.readAt = at(70, 1) }, [way])), 'TIME_INVALID')
    })
    it('a time that is no time', () => {
      for (const way of REOPENING) {
        hold(of(ways((b) => { b.since = '2026-02-30T00:00:00Z' }, [way])), 'WAY_BACK_OPEN')
        hold(of(ways((b) => { b.readAt = '2026-12-29' }, [way])), 'TIME_INVALID')
      }
    })
    it('a time that is missing', () => {
      for (const key of ['since', 'readAt'] as const) hold(of(ways((b) => { Reflect.deleteProperty(b, key) }, ['console'])), 'FORM_INVALID')
    })
    it('what is not about accounts still counts', () => {
      expect(assessRound(of((r) => { r.rules.state = 'normal' }))).toMatchObject({ verdict: 'FAIL', decision: 'hold' })
      hold(of((r) => { r.api.state = 'unresolved' }), 'API_NOT_CONTAINED')
      hold(of((r) => { r.listener = null }), 'LISTENER_NOT_TESTED', 'NOT_REAL')
      hold(of((r) => { r.accountsComplete.shown = false }), 'ACCOUNTS_NOT_COMPLETE')
      hold(of((r) => { r.blocked.console = null }), 'WAY_BACK_OPEN')
    })
    it('readings of a test project are never more than that', () => {
      expect(assessRound(of((r) => { r.environment = 'non-production' }))).toMatchObject({ verdict: 'UNKNOWN', decision: 'synthetic-only' })
      expect(assessRound(of((r) => { r.environment = 'emulator'; ways((b) => { b.since = at(69) })(r) }))).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold' })
    })
  })

  it('the same moment is enough, and a nanosecond later is not', () => {
    const exact = (since: string, readAt: string) => round((r) => { r.accounts = []; r.accountsComplete.readAt = at(67, 1); ways((b) => { Object.assign(b, { since, readAt }) }, ['console'])(r) })
    expect(assessRound(exact('2026-12-29T01:07:00.000000001Z', '2026-12-29T01:07:00.000000001Z')).decision).toBe('owner-decision')
    hold(exact('2026-12-29T01:07:00.000000002Z', '2026-12-29T01:07:00.000000001Z'), 'BLOCKED_AFTER_READING')
  })
  it('a reading said to be of 1970 is a time like any other', () => {
    hold(round((r) => { r.accounts = []; ways((b) => { b.readAt = '1970-01-01T00:00:00Z' }, ['console'])(r) }), 'BLOCKED_AFTER_READING')
  })
  it('the list is not older than a block, also when it is empty', () => {
    const listed = (since: string, readAt: string, only: readonly string[] = REOPENING, accounts: AccountReadings[] = []) => round((r) => { r.accounts = accounts; r.accountsComplete.readAt = readAt; ways((b) => { b.since = since }, only)(r) })
    hold(listed(at(60), at(10)), 'LISTED_BEFORE_BLOCKED')
    for (const way of REOPENING) hold(listed(at(60), at(10), [way]), 'LISTED_BEFORE_BLOCKED')
    expect(assessRound(listed(at(60), at(60))).decision).toBe('owner-decision')
    hold(listed('2026-12-29T01:00:00.000000001Z', '2026-12-29T01:00:00Z', ['console']), 'LISTED_BEFORE_BLOCKED')
    hold(listed(at(60), '1970-01-01T00:00:00Z'), 'LISTED_BEFORE_BLOCKED')
    // Without a closing the account does not count, with one the wait says it first
    expect(assessRound(listed(at(60), at(10), REOPENING, [account('a', (a) => { a.closed = null })])).reasons).toEqual(['LISTED_BEFORE_BLOCKED'])
    hold(listed(at(60), at(10), REOPENING, [account('a')]), 'WAY_BACK_OPEN', 'READ_TOO_EARLY')
  })
  it('an account without a closing is nothing to compare with either', () => {
    const result = assessRound(round((r) => { r.accounts = [account('a', (a) => { a.closed = null })]; ways((b) => { b.since = at(69) })(r) }))
    expect(result).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold', reasons: ['BLOCKED_AFTER_READING'] })
  })
  it('blocked from the very moment the account was read as off is enough', () => {
    expect(assessRound(round(ways((b) => { b.since = at(TN) }))).decision).toBe('owner-decision')
    hold(round(ways((b) => { b.since = at(TN, 1) })), 'WAY_BACK_OPEN')
  })
})

describe('one check, made after the wait', () => {
  const parts: [string, (r: Round, readAt: string) => void][] = [
    ['that the list is complete', (r, t) => { r.accountsComplete.readAt = t }],
    ['the rules', (r, t) => { r.rules.readAt = t }],
    ['the API', (r, t) => { r.api.readAt = t }],
    ...REOPENING.map((way): [string, (r: Round, readAt: string) => void] => [`that ${way} is blocked`, (r, t) => { r.blocked[way]!.readAt = t }]),
  ]
  it.each(parts)('%s: seen before the wait was over, or in the future', (_name, set) => {
    expect(assessRound(round(r => set(r, at(65)))).decision).toBe('owner-decision')
    expect(assessRound(round(r => set(r, at(65, -1))))).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold', reasons: ['READ_TOO_EARLY'] })
    expect(assessRound(round(r => set(r, at(71))))).toMatchObject({ verdict: 'UNKNOWN', decision: 'hold', reasons: ['TIME_INVALID'] })
  })

  it('the wait of the account that was turned off last counts', () => {
    const late = account('b', (a) => { a.closed!.readAt = at(10); a.again!.readAt = at(80); a.lastRefresh!.readAt = at(80); a.history!.readAt = at(80) })
    expect(assessRound(round((r) => { r.assessedAt = at(90); r.accounts = [account('a'), late] })).reasons).toEqual(['READ_TOO_EARLY'])
  })

  // Nobody decided how old is too old. A year is not refused, so it has to be seen
  it('the listener test has its own age, which is not that of the accounts', () => {
    expect(assessRound(round())).toMatchObject({ oldestReading: 4 * 60, listenerAge: 5070 * 60 })
    expect(assessRound(round((r) => { r.listener!.at = at(69, 1) }))).toMatchObject({ oldestReading: 4 * 60, listenerAge: 59 })
    for (const edit of [(r: Round) => { r.listener = null }, (r: Round) => { r.listener!.at = at(71) }, (r: Round) => { r.listener!.at = 'before' }]) expect(assessRound(round(edit))).toMatchObject({ decision: 'hold', oldestReading: 4 * 60, listenerAge: null })
  })
  it('no age is given when one of the readings has no valid time', () => {
    for (const readAt of ['before', at(71)]) expect(assessRound(round((r) => { r.api.readAt = readAt })).oldestReading).toBeNull()
  })
  it('nor when a needed reading is missing', () => {
    for (const key of ['again', 'lastRefresh', 'history'] as const) expect(assessRound(round((r) => { r.accounts = [account('a', (a) => { a[key] = null })] })), key).toMatchObject({ decision: 'hold', oldestReading: null })
    for (const way of REOPENING) expect(assessRound(round((r) => { r.blocked[way] = null })), way).toMatchObject({ decision: 'hold', oldestReading: null })
  })
  it('Tn is old on purpose and is not counted', () => {
    expect(assessRound(round((r) => { r.accounts = [account('a', (a) => { a.closed!.readAt = at(-20) })] })).oldestReading).toBe(4 * 60)
  })
  it('says how old the oldest reading is, and refuses none for it', () => {
    expect(assessRound(round()).oldestReading).toBe(4 * 60)
    expect(assessRound(round((r) => { r.assessedAt = '2027-12-29T01:07:00.000Z' }))).toMatchObject({ decision: 'owner-decision', oldestReading: 365 * 86400 + 60 })
    expect(assessRound(round((r) => { r.assessedAt = 'now' })).oldestReading).toBeNull()
  })
})

describe('the form is checked, because readings are typed by people', () => {
  it.each<[string, (r: Round) => void]>([
    ['"false" as text for complete', r => Object.assign(r.accountsComplete, { shown: 'false' })],
    ['"no" as text for explained', r => Object.assign(r.accounts[0]!, { history: { readAt: at(66), changes: [{ at: at(5), what: 'other', explained: 'no' }] } })],
    ['a kind of change nobody defined', r => Object.assign(r.accounts[0]!, { history: { readAt: at(66), changes: [{ at: at(5), what: 'closed', explained: true }] } })],
    ['a change that does not say what it was', r => Object.assign(r.accounts[0]!, { history: { readAt: at(66), changes: [{ at: at(5), explained: true }] } })],
    ['a history that is not a list', r => Object.assign(r.accounts[0]!, { history: { readAt: at(66), changes: new Set([{ at: at(5), what: 'opened', explained: true }]) } })],
    ['a list with a hole', r => Object.assign(r.accounts, { length: 3 })],
    ['a label with a space, which could be the same account', r => Object.assign(r.accounts[0]!, { account: 'b ' })],
    ['an e-mail address as a label', r => Object.assign(r.accounts[0]!, { account: 'a@example.com' })],
    ['no label', r => Object.assign(r.accounts[0]!, { account: undefined })],
    ['a way back that is left out', r => Reflect.deleteProperty(r.blocked, 'console')],
    ['a field nobody defined', r => Object.assign(r, { note: 'x' })],
    ['a listener result nobody defined', r => Object.assign(r.listener!, { result: 'fine' })],
    ['an environment nobody defined', r => Object.assign(r, { environment: 'prod' })],
  ])('%s', (_name, edit) => {
    expect(assessRound(round(edit))).toEqual({ decision: 'hold', verdict: 'UNKNOWN', reasons: ['FORM_INVALID'], accounts: [], oldestReading: null, listenerAge: null })
  })
  it('nothing at all', () => expect(assessRound(null as never).reasons).toEqual(['FORM_INVALID']))
})

describe('what it says', () => {
  it('every reason has a text, and a result holds labels and codes only', () => {
    const result = assessRound(round((r) => { r.accounts = [account('a', (a) => { a.closed = null; a.lastRefresh = null })]; r.listener = null; r.rules.state = 'unknown' }))
    for (const reason of [...result.reasons, ...result.accounts[0]!.reasons]) expect(describeReason(reason)).toMatch(/\w/)
    expect(Object.keys(result.accounts[0]!)).toEqual(['account', 'verdict', 'reasons'])
  })
})
