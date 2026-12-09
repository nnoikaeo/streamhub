import { FieldValue } from 'firebase-admin/firestore'
import { getAdminDb } from '../../utils/firestoreAdmin'
import { logActivity } from '../../utils/auditLog'
import { planInviteMembership } from '../../utils/inviteMembership'
import { requireIdentity } from '../../utils/invitationAuth'
import type { Invitation, InvitationAcceptResponse, StoredUser } from '~/types/invitation'

/**
 * POST /api/invitations/accept — turn a pending invitation into a user.
 *
 * Who is accepting comes from the verified Firebase token, not the body. This
 * route used to be public and take `uid` and `email` from the request, so
 * anyone holding a code (a forwarded mail is enough) could bind the new
 * profile — and the invitation's role — to a uid of their choosing, and the
 * email check compared the invitation against a value the caller typed.
 *
 * Everything is one Firestore transaction: the code is looked up, its email,
 * status and expiry checked, the caller's uid checked for an existing profile,
 * and only then the invitation marked accepted, the user created and the
 * group / folder membership mirrored. Two tabs accepting at once cannot both
 * win, and a profile that already exists is never overwritten. The audit entry
 * is written after the commit, so a transaction retry does not log twice.
 */

type AcceptOutcome =
  | { ok: true, invitation: Invitation, user: StoredUser }
  | { ok: false, error: string, message?: string }

export default defineEventHandler(async (event): Promise<InvitationAcceptResponse> => {
  try {
    const identity = requireIdentity(event, { needEmail: true })
    const email = identity.email!

    const body = await readBody(event)
    const invitationCode = typeof body?.invitationCode === 'string' ? body.invitationCode.trim() : ''
    console.log('[API] POST /api/invitations/accept')

    if (!invitationCode) {
      throw createError({ statusCode: 400, message: 'invitationCode is required' })
    }

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    // Only a fallback for an invitation sent without a name (nameAtAcceptance)
    const googleName = identity.name
      ?? (typeof body?.displayName === 'string' ? body.displayName : null)

    const outcome = await db.runTransaction(async (tx): Promise<AcceptOutcome> => {
      const invSnap = await tx.get(
        db.collection('invitations').where('invitationCode', '==', invitationCode).limit(1)
      )
      if (invSnap.empty) {
        return { ok: false, error: 'Invitation not found' }
      }

      const invDoc = invSnap.docs[0]!
      const invitation = { ...invDoc.data(), id: invDoc.id } as Invitation

      if (invitation.email.toLowerCase() !== email) {
        return { ok: false, error: 'Email mismatch', message: 'The email you signed in with does not match the invitation email' }
      }
      if (invitation.status !== 'pending') {
        return { ok: false, error: 'Already processed', message: 'This invitation has already been ' + invitation.status }
      }

      const now = new Date()
      if (new Date(invitation.expiresAt) <= now) {
        tx.update(invDoc.ref, { status: 'expired', updatedAt: now.toISOString() })
        return { ok: false, error: 'Expired', message: 'This invitation has expired' }
      }

      // Never overwrite a profile: not this uid's, and not another uid's that
      // already holds the address
      const userRef = db.collection('users').doc(identity.uid)
      const [userSnap, sameEmail] = await Promise.all([
        tx.get(userRef),
        tx.get(db.collection('users').where('email', '==', email).limit(1)),
      ])
      if (userSnap.exists || !sameEmail.empty) {
        return { ok: false, error: 'Profile exists', message: 'This account already has a profile' }
      }

      const { firstName, lastName } = nameAtAcceptance(invitation, googleName)
      const isoNow = now.toISOString()
      const user: StoredUser = {
        uid: identity.uid,
        email,
        firstName,
        lastName,
        role: invitation.role,
        company: invitation.company,
        groups: groupsForRole(invitation.role, invitation.assignedGroups),
        isActive: true,
        createdAt: isoNow,
        updatedAt: isoNow
      }
      if (identity.picture) user.photoURL = identity.picture
      if (invitation.role === 'moderator' && invitation.assignedFolders?.length) {
        user.assignedFolders = invitation.assignedFolders
      }

      const groupRefs = user.groups.map(id => db.collection('groups').doc(id))
      const folderRefs = (user.assignedFolders ?? []).map(id => db.collection('folders').doc(id))
      const [groupSnaps, folderSnaps] = await Promise.all([
        groupRefs.length ? tx.getAll(...groupRefs) : Promise.resolve([]),
        folderRefs.length ? tx.getAll(...folderRefs) : Promise.resolve([]),
      ])
      const plan = planInviteMembership({
        uid: identity.uid,
        role: user.role,
        groupIds: user.groups,
        folderIds: user.assignedFolders ?? [],
        groups: groupSnaps.filter(s => s.exists).map(s => ({ id: s.id, members: s.get('members') as string[] | undefined })),
        folders: folderSnaps.filter(s => s.exists).map(s => ({ id: s.id, assignedModerators: s.get('assignedModerators') as string[] | undefined })),
      })

      const invitationUpdates = {
        status: 'accepted' as const,
        acceptedAt: isoNow,
        acceptedByUid: identity.uid,
        updatedAt: isoNow
      }
      tx.update(invDoc.ref, invitationUpdates)
      tx.create(userRef, user)
      for (const id of plan.groupIds) {
        tx.update(db.collection('groups').doc(id), { members: FieldValue.arrayUnion(identity.uid) })
      }
      for (const id of plan.folderIds) {
        tx.update(db.collection('folders').doc(id), { assignedModerators: FieldValue.arrayUnion(identity.uid) })
      }

      return { ok: true, invitation: { ...invitation, ...invitationUpdates }, user }
    })

    if (!outcome.ok) {
      return { success: false, error: outcome.error, message: outcome.message }
    }

    // After the commit: a retried transaction body must not log twice
    await logActivity({
      action: 'ACCEPT_INVITATION',
      performedBy: identity.uid,
      performedByEmail: email,
      target: email,
      metadata: { invitationId: outcome.invitation.id, role: outcome.invitation.role, company: outcome.invitation.company }
    })

    return { success: true, data: { invitation: outcome.invitation, user: outcome.user } }
  } catch (error: unknown) {
    console.error('[API] Error accepting invitation:', getErrorMessage(error))
    if (getErrorStatus(error)) throw error
    throw createError({
      statusCode: 500,
      message: getErrorMessage(error, 'Failed to accept invitation')
    })
  }
})
