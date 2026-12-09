import { getAdminDb, fsQuery } from '../../utils/firestoreAdmin'
import { logActivity } from '../../utils/auditLog'
import { sendInvitationEmail } from '../../utils/emailService'
import { requireActiveAdmin, parseInviteRole, stringList, INVITATION_TTL_MS } from '../../utils/invitationAuth'
import type { Invitation, StoredUser } from '~/types/invitation'

export default defineEventHandler(async (event) => {
  try {
    // Before anything is read, written or mailed — see invitationAuth.ts
    const actor = await requireActiveAdmin(event)

    const body = await readBody(event)
    console.log('[API] POST /api/invitations -', body.email)

    if (!body.email || !body.role || !body.company) {
      throw createError({
        statusCode: 400,
        message: 'email, role, and company are required'
      })
    }

    // Gmail only — the form shows @gmail.com as a fixed suffix, and this stops
    // a request built by hand from inviting another domain
    if (!isGmailAddress(body.email)) {
      throw createError({
        statusCode: 400,
        message: 'Only @gmail.com addresses can be invited'
      })
    }
    const email = String(body.email).trim().toLowerCase()
    const role = parseInviteRole(body.role)

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    // Pre-check: Check users collection for existing user with this email
    const existingUsers = await fsQuery<StoredUser>(db, 'users', 'email', email)
    const existingUser = existingUsers[0]

    if (existingUser) {
      if (existingUser.isActive) {
        return {
          success: false,
          error: 'User already active',
          existingUser: { uid: existingUser.uid, email: existingUser.email }
        }
      } else {
        return {
          success: false,
          action: 'user_exists_inactive',
          existingUser: { uid: existingUser.uid, email: existingUser.email, role: existingUser.role, company: existingUser.company }
        }
      }
    }

    // Check for duplicate pending invitation
    const pendingInvs = await fsQuery<Invitation>(db, 'invitations', 'email', email)
    const pendingDuplicate = pendingInvs.find(inv => inv.status === 'pending')

    if (pendingDuplicate) {
      throw createError({
        statusCode: 409,
        message: 'A pending invitation already exists for this email'
      })
    }

    const now = new Date()
    // Fixed, as on every other path (bulk, resend): the form never sends a
    // length, and an open-ended one from the body is a key that never expires
    const expiresAt = new Date(now.getTime() + INVITATION_TTL_MS)
    const id = `inv_${Date.now()}`

    const invitation: Invitation = {
      id,
      email,
      firstName: cleanNamePart(body.firstName),
      lastName: cleanNamePart(body.lastName),
      role,
      company: String(body.company),
      status: 'pending',
      // The verified admin, never the body's invitedBy / invitedByName
      invitedBy: actor.uid,
      invitedByName: actor.name,
      message: typeof body.message === 'string' ? body.message : '',
      assignedFolders: stringList(body.assignedFolders),
      assignedGroups: stringList(body.assignedGroups),
      invitationCode: crypto.randomUUID(),
      expiresAt: expiresAt.toISOString(),
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    }

    await db.collection('invitations').doc(id).set(invitation)

    // Send invitation email (best-effort)
    const emailSent = await sendInvitationEmail({
      to: invitation.email,
      inviterName: invitation.invitedByName,
      role: invitation.role,
      company: invitation.company,
      invitationCode: invitation.invitationCode,
      message: invitation.message,
      expiresAt: invitation.expiresAt
    })

    // Audit log
    await logActivity({
      action: 'INVITE_USER',
      performedBy: actor.uid,
      performedByEmail: actor.email,
      target: email,
      metadata: { role, company: body.company, invitationId: id, emailSent }
    })

    return {
      success: true,
      data: invitation,
      action: 'created',
      emailSent
    }
  } catch (error: unknown) {
    console.error('[API] Error creating invitation:', getErrorMessage(error))
    if (getErrorStatus(error)) throw error
    throw createError({
      statusCode: 500,
      message: getErrorMessage(error, 'Failed to create invitation')
    })
  }
})
