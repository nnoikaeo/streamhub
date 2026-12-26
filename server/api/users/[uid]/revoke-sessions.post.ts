import { createError } from 'h3'
import { getAdminDb, isFirestoreMode } from '../../../utils/firestoreAdmin'
import { safeErrorCode, settleWithin } from '../../../utils/firebaseAdmin'
import { requireActiveAdmin } from '../../../utils/invitationAuth'
import {
  AFTER_COMMIT_MS,
  isAuthMutationAllowed,
  remainingMs,
  revokeSessionsWithAudit,
  sessionsEnded,
} from '../../../utils/sessionRevocation'

/**
 * POST /api/users/:uid/revoke-sessions — end a disabled account's sessions
 * again (PR-1b). For when the revoke that follows a deactivation failed, or
 * never ran: the function stopped, or the account was turned off before this
 * existed.
 *
 * Only for an account whose `isActive` is exactly `false`. Anything else is 409
 * `ACCOUNT_NOT_DISABLED`: revoking an account in use signs a real person out.
 * That check is not a lock. An account turned on between the read and the
 * revoke loses its new session and signs in again; no transaction spans
 * Firestore and Firebase Auth.
 *
 * Each call revokes again and writes its own audit entry. Safe to repeat.
 */

const refuse = (statusCode: number, code: string, message: string, extra: object = {}) =>
  createError({ statusCode, message, data: { code, ...extra } })

export default defineEventHandler(async (event) => {
  try {
    if (!isFirestoreMode()) {
      throw refuse(503, 'AUTH_MUTATION_DISABLED', 'Not available in JSON mode')
    }
    const actor = await requireActiveAdmin(event)

    const uid = getRouterParam(event, 'uid')
    // Firebase Auth's own limit; a slash would name another document
    if (!uid || uid.length > 128 || uid.includes('/')) {
      throw createError({ statusCode: 400, message: 'Invalid user ID' })
    }
    if (!isAuthMutationAllowed()) {
      throw refuse(503, 'AUTH_MUTATION_DISABLED', 'Sessions cannot be ended from this environment')
    }
    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    // Both at one point in time, as close to the revoke as possible. Reads
    // only, so giving up on them leaves nothing behind.
    const users = db.collection('users')
    const read = await settleWithin(
      () => db.runTransaction(async tx => await tx.getAll(users.doc(actor.uid), users.doc(uid)), { readOnly: true }),
      remainingMs(event) - AFTER_COMMIT_MS,
    )
    if (read.state === 'error') throw read.error
    if (read.state === 'timeout' || remainingMs(event) < AFTER_COMMIT_MS) {
      throw refuse(503, 'REQUEST_DEADLINE_EXCEEDED', 'Not enough time left, nothing was changed')
    }

    const [actorSnap, target] = read.value
    if (!actorSnap?.exists || actorSnap.get('role') !== 'admin' || actorSnap.get('isActive') !== true) {
      throw createError({ statusCode: 403, message: 'Admin access required' })
    }
    if (!target?.exists) {
      throw createError({ statusCode: 404, message: 'User not found' })
    }
    if (target.get('isActive') !== false) {
      throw refuse(409, 'ACCOUNT_NOT_DISABLED', 'The account is not disabled')
    }

    const report = await revokeSessionsWithAudit(event, db, {
      uid,
      email: String(target.get('email') ?? ''),
      actor,
      trigger: 'retry',
    })
    if (!sessionsEnded(report.revoke.outcome)) {
      throw refuse(503, 'SESSION_REVOKE_FAILED', 'The sessions could not be confirmed as ended', report)
    }
    return { success: true, data: { uid }, ...report }
  } catch (error: unknown) {
    if (getErrorStatus(error)) throw error
    console.error(`[API] Error ending user sessions: ${safeErrorCode(error)}`)
    throw createError({ statusCode: 500, message: 'Failed to end the user sessions' })
  }
})
