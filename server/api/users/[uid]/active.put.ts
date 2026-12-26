import { getAdminDb } from '../../../utils/firestoreAdmin'
import { activityDocument } from '../../../utils/auditLog'
import { requireActiveAdmin } from '../../../utils/invitationAuth'
import { storedActiveStatus } from '../../../utils/userStatus'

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
 * Only `isActive` and `updatedAt` are written; every other body field is ignored.
 */
export default defineEventHandler(async (event) => {
  try {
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
    console.log('[API] PUT /api/users/:uid/active -', uid, '→', isActive)

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    const actorRef = db.collection('users').doc(actor.uid)
    const userRef = db.collection('users').doc(uid)
    const result = await db.runTransaction(async (tx) => {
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
        return { changed: false as const, email }
      }

      const updatedAt = new Date().toISOString()
      tx.update(userRef, { isActive, updatedAt })

      const audit = activityDocument({
        action: isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
        performedBy: actor.uid,
        performedByEmail: actor.email,
        target: email || uid,
        metadata: { uid, before, after: isActive },
      })
      tx.set(db.collection('audit-log').doc(audit.id), audit.data)
      return { changed: true as const, email, updatedAt }
    })

    if (result.changed) {
      console.log(`[AuditLog] ${isActive ? 'ACTIVATE_USER' : 'DEACTIVATE_USER'} by ${actor.email} → ${result.email || uid} (Firestore)`)
    }

    return {
      success: true,
      changed: result.changed,
      data: { uid, isActive, ...(result.changed ? { updatedAt: result.updatedAt } : {}) },
    }
  } catch (error: unknown) {
    console.error('[API] Error setting user status:', getErrorMessage(error))
    if (getErrorStatus(error)) throw error
    throw createError({ statusCode: 500, message: 'Failed to update user status' })
  }
})
