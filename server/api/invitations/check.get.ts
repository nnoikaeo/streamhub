import { getAdminDb } from '../../utils/firestoreAdmin'
import { requireIdentity } from '../../utils/invitationAuth'
import type { Invitation, InvitationCheckResponse } from '~/types/invitation'

/**
 * GET /api/invitations/check — "is there a pending invitation for me?"
 *
 * Asked by `/login` right after a Google sign-in finds no profile, so the
 * caller has a Firebase token but no user doc yet. The address searched is the
 * one on that verified token, never a query parameter: this route used to be
 * public, take `?email=` and return the whole invitation — code included — to
 * anyone who typed an address. It now answers only for the caller, and only
 * with the two fields the login flow reads.
 */
export default defineEventHandler(async (event): Promise<InvitationCheckResponse> => {
  try {
    const { email } = requireIdentity(event, { needEmail: true })
    console.log('[API] GET /api/invitations/check')

    const db = getAdminDb()
    if (!db) {
      throw createError({ statusCode: 503, message: 'Firestore not available' })
    }

    const now = new Date()
    const snap = await db.collection('invitations')
      .where('email', '==', email)
      .where('status', '==', 'pending')
      .get()

    const pending = snap.docs
      .map(d => ({ ...d.data(), id: d.id }) as Invitation)
      .find(inv => new Date(inv.expiresAt) > now)

    return {
      success: true,
      data: pending ? { invitationCode: pending.invitationCode, status: pending.status } : null,
      found: !!pending
    }
  } catch (error: unknown) {
    console.error('[API] Error checking invitation:', getErrorMessage(error))
    if (getErrorStatus(error)) throw error
    throw createError({
      statusCode: 500,
      message: 'Failed to check invitation'
    })
  }
})
