/**
 * May the normal rules come back while some accounts are turned off? (Phase 12,
 * A3-Pre, E4-T offline.)
 *
 * Firestore rules check the signature and the age of an ID token, not whether the
 * session was revoked. So before the normal rules return, every account that is
 * off needs proof that no token of it is left. This file weighs readings that
 * somebody already made. It has no network code, opens no account and changes
 * nothing, and its best answer hands the decision to the owner.
 *
 * What is missing or unclear is UNKNOWN, never PASS, and so are times that cannot
 * be true together. A state that contradicts is FAIL. Readings from an emulator can never do more than show the logic works.
 *
 * How old a reading may be is not decided anywhere, so no age is refused here.
 * The result says how old the oldest one is, and the owner has to look at it.
 */

import { parseUtc } from '../rulesVerify/utcTime'

/** A lifetime of one hour for an ID token, and five minutes of margin. A minimum, not proof in itself */
export const WAIT_MINUTES = 65

export type Environment = 'emulator' | 'non-production' | 'production'

/** Both flags as they were read, whatever their type */
export interface Closing { isActive: unknown, authDisabled: unknown, readAt: string }

export interface AccountReadings {
  /** A label of the round, never a uid or an e-mail address */
  account: string
  /** The reading that showed it off: Tn */
  closed: Closing | null
  /** The same flags, read again after the wait */
  again: Closing | null
  /** `metadata.lastRefreshTime` of the Admin SDK: whole seconds, or null when Auth has none */
  lastRefresh: { value: string | null, readAt: string } | null
  /** Every change of the account since Tn, and when that history was read; null when it was not */
  history: { changes: Change[], readAt: string } | null
}

/**
 * `opened`: `isActive` or Auth went on, for however short a time. Explaining it
 * does not help: a token may have been issued, and turning it off again starts anew.
 */
export interface Change { at: string, what: 'opened' | 'other', explained: boolean }

/** Every way an account could come back. Rules cover none of them */
export const REOPENING = ['active-route', 'reactivate-route', 'new-invitation', 'console', 'admin-sdk'] as const
export type Reopening = typeof REOPENING[number]

export interface Round {
  environment: Environment
  assessedAt: string
  accounts: AccountReadings[]
  /** Somebody showed that `accounts` is every account that is off */
  accountsComplete: { shown: boolean, readAt: string }
  /** Since when each way back is blocked, and when that was last seen; null when nobody checked, or it is open */
  blocked: Record<Reopening, { since: string, readAt: string } | null>
  /** What an open listener of an account that was turned off did once its token had expired */
  listener: { environment: Environment, result: 'ended' | 'still-open', at: string } | null
  /** The rules that are active now. Which emergency variant makes no difference here, and only the rules tools name them */
  rules: { state: 'normal' | 'emergency' | 'unknown', readAt: string }
  /** The server API uses the Admin SDK, so it is contained by itself or not at all */
  api: { state: 'closed' | 'open-proven' | 'unresolved' | 'unknown', readAt: string }
}

export type Verdict = 'PASS' | 'FAIL' | 'UNKNOWN'

const FAILS = {
  ACCOUNT_OPEN: 'The account is on again, or was never off',
  ACCOUNT_REOPENED: 'The account was on for a time after it was turned off; its evidence is void, explained or not',
  TOKEN_AFTER_CLOSING: 'The account was given a token after it was turned off',
  CHANGE_UNEXPLAINED: 'The account was changed and nobody knows why',
  LISTENER_STILL_OPEN: 'An open listener outlived its token',
  RULES_ALREADY_NORMAL: 'The normal rules are already active',
} as const
const UNKNOWNS = {
  FORM_INVALID: 'The readings do not have the required form, so none of them was weighed',
  NOT_REAL: 'Some of it comes from an emulator or a test project, or is made up; it says nothing about the real accounts',
  NEVER_READ_CLOSED: 'No reading shows when the account was off',
  NOT_READ_AGAIN: 'The account was not read again after the wait',
  FLAG_NOT_BOOLEAN: 'A flag is missing or is not a boolean',
  REFRESH_NOT_READ: 'Nobody read when the account last got a token, or Auth has no such time',
  REFRESH_UNCLEAR: 'The last token is of the same second as the closing',
  READ_TOO_EARLY: 'A reading was made before the wait was over',
  HISTORY_NOT_READ: 'The changes of the account were not read',
  HISTORY_ENDS_EARLY: 'The changes were read before the flags or the last token, so one in between is not seen',
  CHANGED_AFTER_READING: 'The account changed after its flags or its last token were read',
  TIME_INVALID: 'A time is not valid, or lies after the assessment',
  ACCOUNTS_NOT_COMPLETE: 'It is not shown that these are all accounts that are off',
  ACCOUNTS_REPEATED: 'An account is listed twice',
  WAY_BACK_OPEN: 'A way to turn an account on again is not shown to be blocked since it was off or earlier',
  BLOCKED_AFTER_READING: 'A way back was looked at before the time it is said to be blocked since, so nobody saw it blocked',
  LISTED_BEFORE_BLOCKED: 'The list of accounts was read before a way back was blocked, so one that was turned on in between is not seen',
  LISTENER_NOT_TESTED: 'No listener test outside production',
  RULES_UNKNOWN: 'It is not known which rules are active',
  API_NOT_CONTAINED: 'The server API is not shown to be closed or safe',
} as const

export type Reason = keyof typeof FAILS | keyof typeof UNKNOWNS
export const describeReason = (reason: Reason): string => ({ ...FAILS, ...UNKNOWNS })[reason]
const verdictOf = (reasons: Reason[]): Verdict => reasons.some(r => r in FAILS) ? 'FAIL' : reasons.length ? 'UNKNOWN' : 'PASS'

const SECOND = 1_000_000_000n
const WAIT = BigInt(WAIT_MINUTES) * 60n * SECOND

/** The Admin SDK writes this one time as `Tue, 29 Dec 2026 01:00:00 GMT` */
function parseHttpDate(value: string): bigint | null {
  const ms = Date.parse(value)
  return !Number.isNaN(ms) && new Date(ms).toUTCString() === value ? BigInt(ms) * 1_000_000n : null
}

export function assessAccount(a: AccountReadings, assessedAt: string): { account: string, verdict: Verdict, reasons: Reason[] } {
  const reasons = new Set<Reason>()
  const now = parseUtc(assessedAt)
  /** A time that is there, is valid and is not later than the assessment */
  const time = (value: string): bigint | null => {
    const t = parseUtc(value)
    if (t !== null && now !== null && t <= now) return t
    reasons.add('TIME_INVALID')
    return null
  }
  const flags = (c: Closing) => {
    if (c.isActive === true || c.authDisabled === false) reasons.add('ACCOUNT_OPEN')
    else if (c.isActive !== false || c.authDisabled !== true) reasons.add('FLAG_NOT_BOOLEAN')
  }

  let tn: bigint | null = null
  if (a.closed) {
    flags(a.closed)
    tn = time(a.closed.readAt)
  } else {
    reasons.add('NEVER_READ_CLOSED')
  }
  const afterWait = (readAt: string) => {
    const t = time(readAt)
    if (t !== null && tn !== null && t < tn + WAIT) reasons.add('READ_TOO_EARLY')
  }

  if (a.again) {
    flags(a.again)
    afterWait(a.again.readAt)
  } else {
    reasons.add('NOT_READ_AGAIN')
  }

  // null as well: "Auth has no time" and "the tool did not get it" look the same
  if (a.lastRefresh?.value) {
    afterWait(a.lastRefresh.readAt)
    const from = parseHttpDate(a.lastRefresh.value)
    if (from === null) reasons.add('TIME_INVALID')
    // The real time lies somewhere in that second
    else if (tn !== null && from > tn) reasons.add('TOKEN_AFTER_CLOSING')
    else if (tn !== null && from + SECOND > tn) reasons.add('REFRESH_UNCLEAR')
  } else {
    reasons.add('REFRESH_NOT_READ')
  }

  if (a.history) {
    afterWait(a.history.readAt)
    const until = parseUtc(a.history.readAt)
    const readings = [a.again, a.lastRefresh].flatMap(x => x ? [parseUtc(x.readAt)] : []).filter(t => t !== null)
    if (until !== null && readings.some(t => t > until)) reasons.add('HISTORY_ENDS_EARLY')
    for (const change of a.history.changes) {
      const t = time(change.at)
      if (t !== null && until !== null && t > until) reasons.add('TIME_INVALID')
      // At the same moment: which came first is not known
      if (t !== null && readings.some(r => t >= r)) reasons.add('CHANGED_AFTER_READING')
      if (change.what === 'opened') reasons.add('ACCOUNT_REOPENED')
      if (!change.explained) reasons.add('CHANGE_UNEXPLAINED')
    }
  } else {
    reasons.add('HISTORY_NOT_READ')
  }
  const found = [...reasons]
  return { account: a.account, verdict: verdictOf(found), reasons: found }
}

export interface Assessment {
  /**
   * `hold`: keep the emergency rules. `synthetic-only`: the same, and nothing is
   * missing except that the readings are of a real project. `owner-decision`: complete;
   * bringing the rules back still needs its own approval.
   */
  decision: 'hold' | 'synthetic-only' | 'owner-decision'
  verdict: Verdict
  reasons: Reason[]
  accounts: ReturnType<typeof assessAccount>[]
  /**
   * Seconds since the oldest reading that has to hold now, null when one of them is missing or has no valid time.
   * Not judged: no limit was decided. Tn is not one of them, and neither is the listener test
   */
  oldestReading: number | null
  /** Seconds since the listener test, which is of a test project and not of these accounts. Not judged either */
  listenerAge: number | null
}

const isOf = (...values: unknown[]) => (v: unknown) => values.includes(v)
const isText = (v: unknown) => typeof v === 'string'
const isFlag = isOf(true, false)
const any = () => true
type Form = (value: unknown) => boolean
const listOf = (form: Form): Form => v => Array.isArray(v) && Array.from(v).every(form)
const orNull = (form: Form): Form => v => v === null || form(v)
/** Exactly these fields. The flags are the exception below: a missing one is weighed, not refused */
const fields = (shape: Record<string, Form>): Form => v => typeof v === 'object' && v !== null && !Array.isArray(v)
  && Object.keys(v).every(k => Object.hasOwn(shape, k)) && Object.entries(shape).every(([k, form]) => form((v as Record<string, unknown>)[k]))

const CLOSING = fields({ isActive: any, authDisabled: any, readAt: isText })
/** The types say all this, but readings come from a file or a person, and `'no'` counts as true */
const ROUND = fields({
  environment: isOf('emulator', 'non-production', 'production'),
  assessedAt: isText,
  accounts: listOf(fields({
    // One spelling per label, or the same account could be there twice
    account: v => typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(v),
    closed: orNull(CLOSING),
    again: orNull(CLOSING),
    lastRefresh: orNull(fields({ value: orNull(isText), readAt: isText })),
    history: orNull(fields({ readAt: isText, changes: listOf(fields({ at: isText, what: isOf('opened', 'other'), explained: isFlag })) })),
  })),
  accountsComplete: fields({ shown: isFlag, readAt: isText }),
  blocked: fields(Object.fromEntries(REOPENING.map(way => [way, orNull(fields({ since: isText, readAt: isText }))]))),
  listener: orNull(fields({ environment: isOf('emulator', 'non-production', 'production'), result: isOf('ended', 'still-open'), at: isText })),
  rules: fields({ state: isOf('normal', 'emergency', 'unknown'), readAt: isText }),
  api: fields({ state: isOf('closed', 'open-proven', 'unresolved', 'unknown'), readAt: isText }),
})

export function assessRound(r: Round): Assessment {
  if (!ROUND(r)) return { decision: 'hold', verdict: 'UNKNOWN', reasons: ['FORM_INVALID'], accounts: [], oldestReading: null, listenerAge: null }
  const accounts = r.accounts.map(a => assessAccount(a, r.assessedAt))
  const reasons = new Set<Reason>()
  const now = parseUtc(r.assessedAt)
  if (now === null) reasons.add('TIME_INVALID')
  if (!r.accountsComplete.shown) reasons.add('ACCOUNTS_NOT_COMPLETE')
  if (new Set(r.accounts.map(a => a.account)).size !== r.accounts.length) reasons.add('ACCOUNTS_REPEATED')

  // Blocked from before the first account was off, or it could have been on in between
  const closings = r.accounts.map(a => a.closed && parseUtc(a.closed.readAt)).filter(t => t !== null)
  const listedAt = parseUtc(r.accountsComplete.readAt)
  for (const way of REOPENING) {
    const since = r.blocked[way]?.since
    const t = since === undefined ? null : parseUtc(since)
    const seenAt = parseUtc(r.blocked[way]?.readAt)
    if (t === null || now === null || t > now || closings.some(c => t > c)) reasons.add('WAY_BACK_OPEN')
    // By itself, not through the closings: without an account there is none to compare with (A3-581-01)
    else if (seenAt !== null && t > seenAt) reasons.add('BLOCKED_AFTER_READING')
    // With a closing the list is later anyway: it is read after the wait
    else if (listedAt !== null && t > listedAt) reasons.add('LISTED_BEFORE_BLOCKED')
  }

  // One check, after the wait of the last account: what was seen before it may have changed since
  const seen = [r.accountsComplete, r.rules, r.api, ...REOPENING.flatMap(way => r.blocked[way] ?? [])]
  for (const { readAt } of seen) {
    const t = parseUtc(readAt)
    if (t === null || now === null || t > now) reasons.add('TIME_INVALID')
    else if (closings.some(c => t < c + WAIT)) reasons.add('READ_TOO_EARLY')
  }

  if (!r.listener) {
    reasons.add('LISTENER_NOT_TESTED')
  } else {
    const at = parseUtc(r.listener.at)
    if (at === null || now === null || at > now) reasons.add('TIME_INVALID')
    if (r.listener.result === 'still-open') reasons.add('LISTENER_STILL_OPEN')
    // Nobody tests this in production, and a result that says so is of something else
    if (r.listener.environment === 'production') reasons.add('LISTENER_NOT_TESTED')
  }

  if (r.rules.state === 'normal') reasons.add('RULES_ALREADY_NORMAL')
  else if (r.rules.state !== 'emergency') reasons.add('RULES_UNKNOWN')
  if (r.api.state !== 'closed' && r.api.state !== 'open-proven') reasons.add('API_NOT_CONTAINED')

  const verdicts = [verdictOf([...reasons]), ...accounts.map(a => a.verdict)]
  const worst = verdicts.includes('FAIL') ? 'FAIL' : verdicts.includes('UNKNOWN') ? 'UNKNOWN' : 'PASS'
  // The listener is never of production, so the rest of the readings has to be
  const real = r.environment === 'production' && r.listener?.environment === 'non-production'
  if (!real) reasons.add('NOT_REAL')

  /** The age of the oldest of these times, or null when one is not valid or lies after the assessment */
  const age = (times: (string | undefined)[]): number | null => {
    const ages = times.map(x => x === undefined ? null : parseUtc(x)).map(t => t === null || now === null || t > now ? null : now - t)
    return ages.includes(null) ? null : Number(ages.reduce<bigint>((a, b) => b! > a ? b! : a, 0n) / SECOND)
  }
  return {
    decision: worst !== 'PASS' ? 'hold' : real ? 'owner-decision' : 'synthetic-only',
    verdict: worst === 'PASS' && !real ? 'UNKNOWN' : worst,
    reasons: [...reasons],
    accounts,
    oldestReading: age([...seen, ...REOPENING.map(way => r.blocked[way]), ...r.accounts.flatMap(a => [a.again, a.lastRefresh, a.history])].map(x => x?.readAt)),
    listenerAge: r.listener && age([r.listener.at]),
  }
}
