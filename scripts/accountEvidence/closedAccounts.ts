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
 * What is missing or unclear is UNKNOWN, never PASS. A reading that contradicts
 * is FAIL. Readings from an emulator can never do more than show the logic works.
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
  /** Every change of the account since Tn; null when the history was not read */
  changes: { at: string, explained: boolean }[] | null
}

/** Every way an account could come back. Rules cover none of them */
export const REOPENING = ['active-route', 'reactivate-route', 'new-invitation', 'console', 'admin-sdk'] as const
export type Reopening = typeof REOPENING[number]

export interface Round {
  environment: Environment
  assessedAt: string
  accounts: AccountReadings[]
  /** Somebody showed that `accounts` is every account that is off */
  accountsComplete: boolean
  /** Since when each way back is blocked; null when nobody checked, or it is open */
  blockedSince: Record<Reopening, string | null>
  /** What an open listener of an account that was turned off did once its token had expired */
  listener: { environment: Environment, result: 'ended' | 'still-open', at: string } | null
  /** The rules that are active now. Which emergency variant makes no difference here, and only the rules tools name them */
  rules: 'normal' | 'emergency' | 'unknown'
  /** The server API uses the Admin SDK, so it is contained by itself or not at all */
  api: 'closed' | 'open-proven' | 'unresolved' | 'unknown'
}

export type Verdict = 'PASS' | 'FAIL' | 'UNKNOWN'

const FAILS = {
  ACCOUNT_OPEN: 'The account is on again, or was never off',
  TOKEN_AFTER_CLOSING: 'The account was given a token after it was turned off',
  CHANGE_UNEXPLAINED: 'The account was changed and nobody knows why',
  LISTENER_STILL_OPEN: 'An open listener outlived its token',
  RULES_ALREADY_NORMAL: 'The normal rules are already active',
} as const
const UNKNOWNS = {
  NEVER_READ_CLOSED: 'No reading shows when the account was off',
  NOT_READ_AGAIN: 'The account was not read again after the wait',
  FLAG_NOT_BOOLEAN: 'A flag is missing or is not a boolean',
  REFRESH_NOT_READ: 'Nobody read when the account last got a token, or Auth has no such time',
  REFRESH_UNCLEAR: 'The last token is of the same second as the closing',
  READ_TOO_EARLY: 'A reading was made before the wait was over',
  HISTORY_NOT_READ: 'The changes of the account were not read',
  TIME_INVALID: 'A time is not valid, or lies after the assessment',
  ACCOUNTS_NOT_COMPLETE: 'It is not shown that these are all accounts that are off',
  ACCOUNTS_REPEATED: 'An account is listed twice',
  WAY_BACK_OPEN: 'A way to turn an account on again is not shown to be blocked since before it was off',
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

  if (!a.changes) reasons.add('HISTORY_NOT_READ')
  for (const change of a.changes ?? []) {
    time(change.at)
    if (!change.explained) reasons.add('CHANGE_UNEXPLAINED')
  }
  const found = [...reasons]
  return { account: a.account, verdict: verdictOf(found), reasons: found }
}

export interface Assessment {
  /**
   * `hold`: keep the emergency rules. `synthetic-only`: the logic is satisfied by
   * readings that prove nothing about a real project. `owner-decision`: complete;
   * bringing the rules back still needs its own approval.
   */
  decision: 'hold' | 'synthetic-only' | 'owner-decision'
  verdict: Verdict
  reasons: Reason[]
  accounts: ReturnType<typeof assessAccount>[]
}

export function assessRound(r: Round): Assessment {
  const accounts = r.accounts.map(a => assessAccount(a, r.assessedAt))
  const reasons = new Set<Reason>()
  const now = parseUtc(r.assessedAt)
  if (now === null) reasons.add('TIME_INVALID')
  if (!r.accountsComplete) reasons.add('ACCOUNTS_NOT_COMPLETE')
  if (new Set(r.accounts.map(a => a.account)).size !== r.accounts.length) reasons.add('ACCOUNTS_REPEATED')

  // Blocked from before the first account was off, or it could have been on in between
  const closings = r.accounts.map(a => a.closed && parseUtc(a.closed.readAt)).filter(t => t !== null)
  for (const way of REOPENING) {
    const since = r.blockedSince[way]
    const t = since === null ? null : parseUtc(since)
    if (t === null || now === null || t > now || closings.some(c => t > c)) reasons.add('WAY_BACK_OPEN')
  }

  if (!r.listener) {
    reasons.add('LISTENER_NOT_TESTED')
  } else {
    const at = parseUtc(r.listener.at)
    if (at === null || now === null || at > now) reasons.add('TIME_INVALID')
    if (r.listener.result === 'still-open') reasons.add('LISTENER_STILL_OPEN')
    else if (r.listener.result !== 'ended') reasons.add('LISTENER_NOT_TESTED')
    // Nobody tests this in production, and a result that says so is of something else
    if (r.listener.environment === 'production') reasons.add('LISTENER_NOT_TESTED')
  }

  if (r.rules === 'normal') reasons.add('RULES_ALREADY_NORMAL')
  else if (r.rules !== 'emergency') reasons.add('RULES_UNKNOWN')
  if (r.api !== 'closed' && r.api !== 'open-proven') reasons.add('API_NOT_CONTAINED')

  const own = [...reasons]
  const verdicts = [verdictOf(own), ...accounts.map(a => a.verdict)]
  const verdict = verdicts.includes('FAIL') ? 'FAIL' : verdicts.includes('UNKNOWN') ? 'UNKNOWN' : 'PASS'
  // The listener is never of production, so the rest of the readings has to be
  const real = r.environment === 'production' && r.listener?.environment === 'non-production'
  return { decision: verdict !== 'PASS' ? 'hold' : real ? 'owner-decision' : 'synthetic-only', verdict, reasons: own, accounts }
}
