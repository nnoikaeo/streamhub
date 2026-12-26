import { randomUUID } from 'node:crypto'
import type { Firestore } from 'firebase-admin/firestore'
import type { H3Event } from 'h3'
import { activityDocument } from './auditLog'
import { isDevRuntime } from './authRoutes'
import { adminEnvironment, hasRuntimeIndicator, revokeUserTokens, safeErrorCode, settleWithin } from './firebaseAdmin'
import { isFirestoreMode } from './firestoreAdmin'

/**
 * Ending a disabled account's sessions (PR-1b, technical-design-v2 §4.9).
 *
 * Firestore says whether an account is on; Firebase Auth holds its sessions.
 * No transaction spans the two, so the revoke comes after the Firestore commit
 * and can fail on its own. When it does the account is still off — every server
 * route refuses it — but if it is turned on again before a revoke succeeds, the
 * old sessions work again. Hence the warning, the audit and the retry route.
 */

// ── time ────────────────────────────────────────────────────────────────────

/**
 * The function is killed at 60 s (prepare-firebase-deploy.mjs). Requests plan
 * for 50, counted from the auth middleware; the rest covers a cold start. The
 * numbers divide up that limit — none was measured on production.
 */
export const REQUEST_DEADLINE_MS = 50_000
export const REVOKE_BUDGET_MS = 8_000
export const AUDIT_BUDGET_MS = 5_000
export const RESPONSE_RESERVE_MS = 2_000
/** Revoke, audit and answer */
export const AFTER_COMMIT_MS = REVOKE_BUDGET_MS + AUDIT_BUDGET_MS + RESPONSE_RESERVE_MS
/** That, and 15 s for the transaction itself */
export const BEFORE_TRANSACTION_MS = AFTER_COMMIT_MS + 15_000
/** Not worth starting a call with less */
const MIN_CALL_MS = 1_000

/** Monotonic, so a clock adjustment does not move the deadline */
export function startRequestClock(event: H3Event): void {
  event.context.requestStartedAt ??= performance.now()
}

export function remainingMs(event: H3Event): number {
  startRequestClock(event)
  return REQUEST_DEADLINE_MS - (performance.now() - (event.context.requestStartedAt as number))
}

// ── environment ─────────────────────────────────────────────────────────────

/**
 * May this process change Firebase Auth accounts? Only the deployed function,
 * or local dev with both emulators set up. `npm run dev` reads the production
 * project, so it may not; nor may a production build started by hand.
 */
export function decideAuthMutation(env: {
  dev: boolean
  firestoreMode: boolean
  emulator: 'off' | 'emulator' | 'refuse'
  runtimeIndicator: boolean
}): boolean {
  if (!env.firestoreMode || env.emulator === 'refuse') return false
  if (env.emulator === 'emulator') return env.dev
  return !env.dev && env.runtimeIndicator
}

export function isAuthMutationAllowed(): boolean {
  return decideAuthMutation({
    dev: isDevRuntime(),
    firestoreMode: isFirestoreMode(),
    emulator: adminEnvironment().mode,
    runtimeIndicator: hasRuntimeIndicator(),
  })
}

// ── revoke ──────────────────────────────────────────────────────────────────

/**
 * - `revoked`: Firebase Auth confirmed it
 * - `failed`: it refused — nothing was revoked
 * - `unknown`: no answer in time, or a network or server error; it may have worked
 * - `not-attempted`: no call was made (see `reason`)
 * - `auth-user-not-found`: there is no Auth account, so no session to end
 */
export type RevokeOutcome = 'revoked' | 'failed' | 'unknown' | 'not-attempted' | 'auth-user-not-found'
export type NotAttemptedReason = 'deadline' | 'account-reactivated'
export type SessionWarning = 'SESSION_REVOKE_FAILED' | 'AUDIT_WRITE_FAILED'

export interface RevokeReport {
  revoke: { outcome: RevokeOutcome, reason?: NotAttemptedReason }
  warnings: SessionWarning[]
}

/** Codes that say the request was refused before it changed anything */
const REFUSED_CODES = new Set([
  'app/not-initialized',
  'app/invalid-credential',
  'auth/invalid-credential',
  'auth/insufficient-permission',
  'auth/project-not-found',
  'auth/invalid-uid',
])

interface RevokeAttempt { outcome: RevokeOutcome, errorCode?: string }

async function attemptRevoke(uid: string, budgetMs: number): Promise<RevokeAttempt> {
  if (budgetMs < MIN_CALL_MS) return { outcome: 'not-attempted' }
  const result = await settleWithin(() => revokeUserTokens(uid), budgetMs)
  if (result.state === 'done') return { outcome: 'revoked' }
  if (result.state === 'timeout') return { outcome: 'unknown', errorCode: 'timeout' }
  const errorCode = safeErrorCode(result.error)
  if (errorCode === 'auth/user-not-found') return { outcome: 'auth-user-not-found' }
  return { outcome: REFUSED_CODES.has(errorCode) ? 'failed' : 'unknown', errorCode }
}

export const sessionsEnded = (outcome: RevokeOutcome): boolean =>
  outcome === 'revoked' || outcome === 'auth-user-not-found'

// ── audit ───────────────────────────────────────────────────────────────────

/** An id no other request can have, in the shape the other activity entries use */
export const newActivityId = (): string => `activity_${randomUUID()}`

/**
 * Write one audit entry, trying twice within the budget. Both tries write the
 * same content to the same id, so a first try that lands late cannot leave a
 * second entry.
 */
async function writeAudit(db: Firestore, data: Record<string, unknown>, budgetMs: number): Promise<boolean> {
  const deadline = performance.now() + budgetMs
  const ref = db.collection('audit-log').doc(newActivityId())
  for (const share of [0.5, 1]) {
    const left = (deadline - performance.now()) * share
    if (left < MIN_CALL_MS / 2) break
    const result = await settleWithin(async () => { await ref.set(data) }, left)
    if (result.state === 'done') return true
    console.warn(`[sessions] audit write ${result.state === 'timeout' ? 'timed out' : `failed: ${safeErrorCode(result.error)}`}`)
  }
  return false
}

/**
 * Revoke `uid`'s sessions and record how it went. Never throws: by the time
 * this runs the account change is committed, and nothing here may turn that
 * into an error. `skip` records a revoke that must not be made.
 */
export async function revokeSessionsWithAudit(event: H3Event, db: Firestore, input: {
  uid: string
  email: string
  actor: { uid: string, email: string }
  trigger: 'deactivate' | 'retry'
  skip?: NotAttemptedReason
}): Promise<RevokeReport> {
  const { uid, email, actor, trigger, skip } = input
  const { outcome, errorCode } = skip
    ? { outcome: 'not-attempted' as const, errorCode: undefined }
    : await attemptRevoke(uid, Math.min(REVOKE_BUDGET_MS, remainingMs(event) - AUDIT_BUDGET_MS - RESPONSE_RESERVE_MS))
  const reason = outcome === 'not-attempted' ? skip ?? 'deadline' : undefined

  const ended = sessionsEnded(outcome)
  const detail = `uid=${uid} trigger=${trigger} outcome=${outcome}${reason ? ` reason=${reason}` : ''}${errorCode ? ` code=${errorCode}` : ''}`
  if (ended) console.log(`[sessions] ${detail}`)
  else console.warn(`[sessions] SESSION_REVOKE_FAILED ${detail}`)

  const { data } = activityDocument({
    action: ended ? 'REVOKE_SESSIONS' : 'REVOKE_SESSIONS_FAILED',
    performedBy: actor.uid,
    performedByEmail: actor.email,
    target: email || uid,
    // Firestore refuses `undefined` at any depth, and activityDocument strips
    // only the top level: leave out what has no value
    metadata: { uid, trigger, outcome, ...(reason ? { reason } : {}), ...(errorCode ? { errorCode } : {}) },
  })
  const audited = await writeAudit(db, data, Math.min(AUDIT_BUDGET_MS, remainingMs(event) - RESPONSE_RESERVE_MS))
  if (!audited) console.warn(`[sessions] AUDIT_WRITE_FAILED ${detail}`)

  return {
    revoke: { outcome, ...(reason ? { reason } : {}) },
    warnings: [
      ...(ended ? [] : ['SESSION_REVOKE_FAILED' as const]),
      ...(audited ? [] : ['AUDIT_WRITE_FAILED' as const]),
    ],
  }
}
