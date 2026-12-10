import { FieldValue } from 'firebase-admin/firestore'
import { getAdminDb } from '../../utils/firestoreAdmin'
import { activityDocument } from '../../utils/auditLog'
import type { StoredUser } from '~/types/invitation'
import { planGroupMembership } from '../../utils/inviteMembership'
import { requireActiveAdmin, parseInviteRole, stringList } from '../../utils/invitationAuth'
import { storedActiveStatus } from '../../utils/userStatus'

/**
 * POST /api/invitations/reactivate — revive a soft-deleted account.
 *
 * Every read the decision rests on and every write it makes run in one
 * Firestore transaction, the same way `PUT /api/users/:uid/active` does (#538):
 *
 * - The actor is checked by `requireActiveAdmin` before anything else, and
 *   **again inside the transaction** against their own doc: an admin disabled
 *   or demoted while the request is in flight gets 403 and nothing is written.
 * - The target is found inside the transaction. Two reactivations of the same
 *   address, or one racing the status switch, cannot both see it inactive: the
 *   loser retries, finds it active, and gets the 404 a reactivate of an active
 *   account always got — no write, no audit.
 * - The user update, the `groups.members[]` mirror (BUG-040 pattern) and the
 *   `REACTIVATE_USER` audit entry commit together. A failed commit leaves the
 *   account disabled with no audit; the account cannot come back without one.
 */
export default defineEventHandler(async (event) => {
  try {
    // Before anything is read or written — see invitationAuth.ts
    const actor = await requireActiveAdmin(event)

    const body = await readBody(event)
    console.log('[API] POST /api/invitations/reactivate -', body.email)

    // performedBy / performedByEmail in the body are ignored: the actor is verified
    const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
    const company = typeof body.company === 'string' ? body.company : undefined
    // Blank keeps the account's role; anything given must be a real role
    const role = body.role ? parseInviteRole(body.role) : undefined
    const groups = Array.isArray(body.groups) ? stringList(body.groups) : undefined
    // Optional — a name left blank keeps the one the account already has
    const firstName = cleanNamePart(body.firstName)
    const lastName = cleanNamePart(body.lastName)

    if (!email) {
      throw createError({
        statusCode: 400,
        message: 'Email is required'
      })
    }
    if (!isGmailAddress(email)) {
      throw createError({
        statusCode: 400,
        message: 'Only @gmail.com addresses can be invited'
      })
    }

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    const actorRef = db.collection('users').doc(actor.uid)
    const usersWithEmail = db.collection('users').where('email', '==', email)
    const groupsCol = db.collection('groups')

    const updatedUser = await db.runTransaction(async (tx) => {
      // Re-read the actor: if their doc changes before the commit, the
      // transaction retries and sees the new state
      const actorSnap = await tx.get(actorRef)
      if (!actorSnap.exists || actorSnap.get('role') !== 'admin' || actorSnap.get('isActive') !== true) {
        throw createError({ statusCode: 403, message: 'Admin access required' })
      }

      const matches = await tx.get(usersWithEmail)
      const targetSnap = matches.docs.find(d => !d.get('isActive'))
      if (!targetSnap) {
        throw createError({
          statusCode: 404,
          message: 'No inactive user found with this email'
        })
      }
      const inactiveUser = { ...targetSnap.data(), id: targetSnap.id } as unknown as StoredUser

      // Every group, read in the transaction — reactivating compares against
      // all of them, not a before/after diff (see planGroupMembership)
      const groupSnaps = await tx.get(groupsCol)

      const now = new Date().toISOString()
      const updates: Partial<StoredUser> = {
        isActive: true,
        role: role || inactiveUser.role,
        company: company || inactiveUser.company,
        groups: groupsForRole(role || inactiveUser.role, groups || inactiveUser.groups),
        updatedAt: now
      }
      if (firstName || lastName) {
        updates.firstName = firstName
        updates.lastName = lastName
      }

      const plan = planGroupMembership({
        uid: inactiveUser.uid,
        groupIds: updates.groups ?? [],
        groups: groupSnaps.docs.map(d => ({ id: d.id, members: d.get('members') as string[] | undefined })),
      })

      tx.update(db.collection('users').doc(inactiveUser.uid), updates)
      for (const id of plan.join) tx.update(groupsCol.doc(id), { members: FieldValue.arrayUnion(inactiveUser.uid) })
      for (const id of plan.leave) tx.update(groupsCol.doc(id), { members: FieldValue.arrayRemove(inactiveUser.uid) })

      const merged: StoredUser = { ...inactiveUser, ...updates }
      const audit = activityDocument({
        action: 'REACTIVATE_USER',
        performedBy: actor.uid,
        performedByEmail: actor.email,
        target: email,
        // before/after in the same shape as ACTIVATE_USER (PUT /api/users/:uid/active):
        // `before` is false, or null for a profile that never had the field
        metadata: {
          uid: merged.uid,
          role: merged.role,
          company: merged.company,
          before: storedActiveStatus(inactiveUser.isActive),
          after: true,
        }
      })
      tx.set(db.collection('audit-log').doc(audit.id), audit.data)
      return merged
    })

    console.log(`[AuditLog] REACTIVATE_USER by ${actor.email} → ${email} (Firestore)`)

    return {
      success: true,
      data: updatedUser
    }
  } catch (error: unknown) {
    console.error('[API] Error reactivating user:', getErrorMessage(error))
    if (getErrorStatus(error)) throw error
    throw createError({
      statusCode: 500,
      message: getErrorMessage(error, 'Failed to reactivate user')
    })
  }
})
