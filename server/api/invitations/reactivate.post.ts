import { FieldValue } from 'firebase-admin/firestore'
import { getAdminDb, fsQuery } from '../../utils/firestoreAdmin'
import { logActivity } from '../../utils/auditLog'
import type { StoredUser } from '~/types/invitation'
import { planGroupMembership } from '../../utils/inviteMembership'
import { requireActiveAdmin, parseInviteRole, stringList } from '../../utils/invitationAuth'
import { storedActiveStatus } from '../../utils/userStatus'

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

    const users = await fsQuery<StoredUser>(db, 'users', 'email', email)
    const inactiveUser = users.find(u => !u.isActive)

    if (!inactiveUser) {
      throw createError({
        statusCode: 404,
        message: 'No inactive user found with this email'
      })
    }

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

    // Mirror the rewritten groups[] onto groups.members[] in the same batch —
    // see planGroupMembership (BUG-040 pattern).
    const groupSnaps = await db.collection('groups').get()
    const plan = planGroupMembership({
      uid: inactiveUser.uid,
      groupIds: updates.groups ?? [],
      groups: groupSnaps.docs.map(d => ({ id: d.id, members: d.get('members') as string[] | undefined })),
    })
    const batch = db.batch()
    batch.update(db.collection('users').doc(inactiveUser.uid), updates)
    for (const id of plan.join) batch.update(db.collection('groups').doc(id), { members: FieldValue.arrayUnion(inactiveUser.uid) })
    for (const id of plan.leave) batch.update(db.collection('groups').doc(id), { members: FieldValue.arrayRemove(inactiveUser.uid) })
    await batch.commit()

    const updatedUser: StoredUser = { ...inactiveUser, ...updates }

    // Audit log
    await logActivity({
      action: 'REACTIVATE_USER',
      performedBy: actor.uid,
      performedByEmail: actor.email,
      target: email,
      // before/after in the same shape as ACTIVATE_USER (PUT /api/users/:uid/active):
      // `before` is false, or null for a profile that never had the field
      metadata: {
        uid: updatedUser.uid,
        role: updatedUser.role,
        company: updatedUser.company,
        before: storedActiveStatus(inactiveUser.isActive),
        after: true,
      }
    })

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
