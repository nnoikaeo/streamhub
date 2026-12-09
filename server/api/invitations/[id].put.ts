import { getAdminDb } from '../../utils/firestoreAdmin'
import { logActivity } from '../../utils/auditLog'
import { sendInvitationEmail } from '../../utils/emailService'
import { requireActiveAdmin, parseInvitationChange, RESENDABLE_STATUSES, INVITATION_TTL_MS } from '../../utils/invitationAuth'
import type { Invitation } from '~/types/invitation'

/**
 * PUT /api/invitations/:id — the two things the admin page does to an
 * invitation, and nothing else:
 *
 * - **cancel** `{ status: 'cancelled' }` — only a pending invitation
 * - **resend** `{ status: 'pending', resend: true }` — a pending, cancelled or
 *   expired invitation gets a new code (the old link dies), a fresh 14 days
 *   and a new mail. An accepted one cannot be revived: its user exists. Every
 *   resend refuses (409) while another pending invitation or a profile exists
 *   for the address.
 *
 * This route used to spread the whole body into the update, so a caller could
 * rewrite `role`, `email`, `invitationCode` or `status: 'accepted'` on any
 * invitation. Role, company, groups and folders are fixed once sent; to change
 * them, cancel and invite again. The expiry is the server's, not the body's.
 */

export default defineEventHandler(async (event) => {
  try {
    // Before anything is read, written or mailed — see invitationAuth.ts
    const actor = await requireActiveAdmin(event)

    const id = getRouterParam(event, 'id')
    if (!id) {
      throw createError({ statusCode: 400, message: 'Invitation ID is required' })
    }
    const change = parseInvitationChange(await readBody(event))
    console.log('[API] PUT /api/invitations/:id -', id, '|', change)

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    const docRef = db.collection('invitations').doc(id)
    const now = new Date().toISOString()
    const updates = change === 'cancel'
      ? { status: 'cancelled' as const, updatedAt: now }
      : {
          status: 'pending' as const,
          invitationCode: crypto.randomUUID(),
          expiresAt: new Date(Date.now() + INVITATION_TTL_MS).toISOString(),
          updatedAt: now
        }

    // One transaction: every check reads the state the write lands on. An
    // accept that commits first makes this one retry and see `accepted` (409);
    // one that commits after sees the new status or code and refuses. Nothing
    // is mailed or audited until the write is in.
    const existing = await db.runTransaction(async (tx) => {
      const snap = await tx.get(docRef)
      if (!snap.exists) {
        throw createError({ statusCode: 404, message: `Invitation with ID "${id}" not found` })
      }
      const current = { ...snap.data(), id: snap.id } as Invitation

      if (change === 'cancel') {
        if (current.status !== 'pending') {
          throw createError({ statusCode: 409, message: `Only a pending invitation can be cancelled (this one is ${current.status})` })
        }
      } else {
        if (!RESENDABLE_STATUSES.includes(current.status)) {
          throw createError({ statusCode: 409, message: `An ${current.status} invitation cannot be resent` })
        }
        // Checked on every resend — a pending row past its date included, not
        // only a cancelled/expired one: a new live code must not sit beside
        // another pending invitation for the address, or go to someone who
        // already has a profile
        const [otherInvs, users] = await Promise.all([
          tx.get(db.collection('invitations').where('email', '==', current.email)),
          tx.get(db.collection('users').where('email', '==', current.email).limit(1)),
        ])
        if (otherInvs.docs.some(d => d.id !== id && d.get('status') === 'pending')) {
          throw createError({ statusCode: 409, message: 'A pending invitation already exists for this email' })
        }
        if (!users.empty) {
          throw createError({ statusCode: 409, message: 'A user with this email already exists' })
        }
      }

      tx.update(docRef, updates)
      return current
    })

    if (change === 'cancel') {
      await logActivity({
        action: 'CANCEL_INVITATION',
        performedBy: actor.uid,
        performedByEmail: actor.email,
        target: existing.email,
        metadata: { invitationId: id }
      })
      return { success: true, data: { ...existing, ...updates }, action: 'updated', emailSent: false }
    }

    const resent = updates as Extract<typeof updates, { invitationCode: string }>
    const emailSent = await sendInvitationEmail({
      to: existing.email,
      inviterName: existing.invitedByName,
      role: existing.role,
      company: existing.company,
      invitationCode: resent.invitationCode,
      message: existing.message,
      expiresAt: resent.expiresAt
    })

    await logActivity({
      action: 'RESEND_INVITATION',
      performedBy: actor.uid,
      performedByEmail: actor.email,
      target: existing.email,
      metadata: { invitationId: id, emailSent }
    })

    return { success: true, data: { ...existing, ...updates }, action: 'updated', emailSent }
  } catch (error: unknown) {
    console.error('[API] Error updating invitation:', getErrorMessage(error))
    if (getErrorStatus(error)) throw error
    throw createError({ statusCode: 500, message: 'Failed to update invitation' })
  }
})
