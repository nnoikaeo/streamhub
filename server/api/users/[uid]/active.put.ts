import { createError } from 'h3'
import { getAdminDb, isFirestoreMode } from '../../../utils/firestoreAdmin'
import { safeErrorCode, settleWithin } from '../../../utils/firebaseAdmin'
import { activityDocument } from '../../../utils/auditLog'
import { requireActiveAdmin } from '../../../utils/invitationAuth'
import { storedActiveStatus } from '../../../utils/userStatus'
import {
  AFTER_COMMIT_MS,
  BEFORE_TRANSACTION_MS,
  RESPONSE_RESERVE_MS,
  isAuthMutationAllowed,
  newActivityId,
  remainingMs,
  revokeSessionsWithAudit,
} from '../../../utils/sessionRevocation'

/**
 * PUT /api/users/:uid/active — body `{ isActive: boolean }`.
 *
 * The status switch on /admin/users. It used to be a client `updateDoc` that
 * wrote `isActive` and nothing else — no record of who turned an account off
 * or on (found while disabling the TC 3.9.24 test accounts, 2026-12-09).
 * `firestore.rules` now refuses any client write that touches `isActive`, so
 * this route is the only way to change it on an existing profile.
 *
 * - The actor comes from the verified token (`requireActiveAdmin`, BUG-046),
 *   and is checked **again inside the transaction** against the actor's own
 *   doc: an admin switched off while this request is in flight is refused
 *   (403) instead of committing on the strength of a read made before.
 * - The body states the status wanted, not "toggle": a repeated call, or one
 *   racing another admin, finds the account already there and changes nothing
 *   — no write, no audit (`changed: false`).
 * - A profile with no `isActive` field (or a non-boolean one) is in neither
 *   state: login lets it in (`isActive === false` is the only refusal) while
 *   the embed and admin checks refuse it (only `true` passes). So asking for
 *   either status writes it explicitly, and the audit's `before` is `null`.
 * - The user write and its audit entry commit in one transaction, so a failed
 *   write leaves no audit claiming it happened, and a status change cannot
 *   land without its audit.
 * - Self-deactivation is allowed, as it always was from the page.
 *
 * - Turning an account **off** then ends its sessions in Firebase Auth (PR-1b),
 *   after the commit and only then. That can fail while the account is off, so
 *   it never fails the request: the answer is still 200, with `revoke.outcome`
 *   and `warnings`. POST /api/users/:uid/revoke-sessions tries again.
 *
 * Only `isActive` and `updatedAt` are written; every other body field is ignored.
 *
 * **A commit whose answer was lost.** Firestore's SDK reruns the callback after
 * errors that may hide a commit that worked. The rerun would find the account
 * already off and report "nothing changed" — no revoke, no warning — or, when
 * an admin turns off their own account, 403. So the audit entry's id is fixed
 * for the whole request, and a rerun looks for it first: found and matching,
 * the change is this request's own. When neither can be shown, the answer is
 * 503 `COMMIT_OUTCOME_UNKNOWN`, not a guess.
 */

const failure = (code: string, message: string) => createError({ statusCode: 503, message, data: { code } })
const outcomeUnknown = () => failure('COMMIT_OUTCOME_UNKNOWN', 'The change may or may not have been saved — reload to see the current status')

/**
 * gRPC codes after which a commit may still have been applied: CANCELLED,
 * UNKNOWN, DEADLINE_EXCEEDED, INTERNAL, UNAVAILABLE — and ALREADY_EXISTS, which
 * a resent `create` of our own entry gets.
 */
const AMBIGUOUS_COMMIT = new Set([1, 2, 4, 6, 13, 14])
const maybeCommitted = (error: unknown) =>
  AMBIGUOUS_COMMIT.has((error as { code?: unknown } | null)?.code as number)

interface StatusChange {
  changed: boolean
  email: string
  updatedAt?: string
  /** The account was already switched back by the time this was confirmed */
  superseded?: boolean
}

export default defineEventHandler(async (event) => {
  try {
    // JSON mode has its own mock route; this one would reach real Firestore
    if (!isFirestoreMode()) {
      throw failure('AUTH_MUTATION_DISABLED', 'Not available in JSON mode')
    }

    // Before anything is read or written — see invitationAuth.ts
    const actor = await requireActiveAdmin(event)

    const uid = getRouterParam(event, 'uid')
    if (!uid) {
      throw createError({ statusCode: 400, message: 'User ID is required' })
    }
    const body = await readBody(event)
    const isActive = (body as { isActive?: unknown } | null)?.isActive
    if (typeof isActive !== 'boolean') {
      throw createError({ statusCode: 400, message: 'isActive must be true or false' })
    }
    // Refused before the write: an account turned off here could not have its
    // sessions ended
    if (!isActive && !isAuthMutationAllowed()) {
      throw failure('AUTH_MUTATION_DISABLED', 'Accounts cannot be turned off from this environment')
    }
    console.log('[API] PUT /api/users/:uid/active -', uid, '→', isActive)

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    const actorRef = db.collection('users').doc(actor.uid)
    const userRef = db.collection('users').doc(uid)
    const action = isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER'

    // One id and one time for the request, whichever attempt lands
    const auditRef = db.collection('audit-log').doc(newActivityId())
    const updatedAt = new Date().toISOString()

    type Snapshot = Awaited<ReturnType<typeof userRef.get>>
    /** This request's own commit, or null if the entry says anything else */
    const ownChange = (audit: Snapshot, target: Snapshot): StatusChange | null => {
      const metadata = audit.get('metadata') as { uid?: unknown, after?: unknown } | undefined
      const matches = audit.get('performedBy') === actor.uid
        && audit.get('action') === action
        && metadata?.uid === uid
        && metadata.after === isActive
      if (!matches) return null
      return {
        changed: true,
        email: String(target.get('email') ?? ''),
        updatedAt,
        superseded: storedActiveStatus(target.get('isActive')) !== isActive,
      }
    }

    // Not enough time to finish properly: stop while nothing has been written.
    // The transaction itself is never cut off by a timer — it would go on, and
    // could commit after the answer.
    if (remainingMs(event) < BEFORE_TRANSACTION_MS) {
      throw failure('REQUEST_DEADLINE_EXCEEDED', 'Not enough time left, nothing was changed')
    }

    /** A commit was sent, and nothing has shown yet whether it was applied */
    let commitSent = false
    /** Reading the entry that would show it */
    let checkingCommit = false
    let landed: StatusChange | null = null

    let result: StatusChange
    try {
      result = await db.runTransaction(async (tx): Promise<StatusChange> => {
        if (commitSent) {
          checkingCommit = true
          const auditSnap = await tx.get(auditRef)
          if (auditSnap.exists) {
            landed = ownChange(auditSnap, await tx.get(userRef))
            if (!landed) throw outcomeUnknown()
            return landed
          }
          if (remainingMs(event) < AFTER_COMMIT_MS) throw outcomeUnknown()
          checkingCommit = false
          commitSent = false
        }

        // Re-read the actor in the transaction: if their doc changes before the
        // commit, the transaction retries and sees the new state
        const actorSnap = await tx.get(actorRef)
        if (!actorSnap.exists || actorSnap.get('role') !== 'admin' || actorSnap.get('isActive') !== true) {
          throw createError({ statusCode: 403, message: 'Admin access required' })
        }

        const snap = uid === actor.uid ? actorSnap : await tx.get(userRef)
        if (!snap.exists) {
          throw createError({ statusCode: 404, message: `User with ID "${uid}" not found` })
        }
        const before = storedActiveStatus(snap.get('isActive'))
        const email = String(snap.get('email') ?? '')
        if (before === isActive) {
          return { changed: false, email }
        }

        tx.update(userRef, { isActive, updatedAt })
        const { data } = activityDocument({
          action,
          performedBy: actor.uid,
          performedByEmail: actor.email,
          target: email || uid,
          metadata: { uid, before, after: isActive },
        })
        // `create`, so an entry that is already there is never overwritten
        tx.create(auditRef, data)
        commitSent = true
        return { changed: true, email, updatedAt }
      })
    } catch (error: unknown) {
      if (!landed && commitSent) {
        // The last attempt may have been the one that landed
        const proof = await settleWithin(
          () => db.getAll(auditRef, userRef),
          Math.min(5_000, remainingMs(event) - RESPONSE_RESERVE_MS),
        )
        const [auditSnap, userSnap] = proof.state === 'done' ? proof.value : []
        if (auditSnap?.exists && userSnap) landed = ownChange(auditSnap, userSnap)
        if (!landed && (checkingCommit || auditSnap?.exists || maybeCommitted(error))) {
          console.error(`[API] User status commit outcome unknown: uid=${uid} code=${safeErrorCode(error)}`)
          throw outcomeUnknown()
        }
      }
      if (!landed) throw error
      result = landed
    }

    const response = {
      success: true,
      changed: result.changed,
      data: { uid, isActive, ...(result.changed ? { updatedAt: result.updatedAt } : {}) },
    }
    if (!result.changed) return response
    console.log(`[AuditLog] ${action} by ${actor.uid} → ${uid} (Firestore)`)
    if (isActive) return response

    return {
      ...response,
      ...await revokeSessionsWithAudit(event, db, {
        uid,
        email: result.email,
        actor,
        trigger: 'deactivate',
        // Somebody turned the account back on: its sessions are theirs to keep
        ...(result.superseded ? { skip: 'account-reactivated' as const } : {}),
      }),
    }
  } catch (error: unknown) {
    const status = getErrorStatus(error)
    if (status) throw error
    console.error(`[API] Error setting user status: ${safeErrorCode(error)}`)
    throw createError({ statusCode: 500, message: 'Failed to update user status' })
  }
})
