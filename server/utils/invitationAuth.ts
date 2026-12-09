import type { H3Event } from 'h3'
import { resolveUser } from './resolveUserRole'
import type { Invitation } from '~/types/invitation'

/**
 * Who is calling an invitation endpoint, as the server can prove it.
 *
 * Every invitation route used to take its actor from the request: the create,
 * bulk, edit and reactivate routes checked only that *some* Firebase ID token
 * was attached — and anyone who signs in with Google once holds one, profile
 * or not — while `accept` and `check` were public and took `uid` / `email`
 * straight from the body or query. The fields below come only from the token
 * the auth middleware verified (`event.context.auth`), never from the request.
 */
export interface VerifiedIdentity {
  uid: string
  /** Email on the verified token; null when the token carries none */
  email: string | null
  name: string | null
  picture: string | null
}

export interface AdminActor {
  uid: string
  email: string
  /** What audit and `invitedByName` show — the profile name, else the email */
  name: string
}

const INVITE_ROLES = ['admin', 'moderator', 'user'] as const

/** How long an invitation code stays usable — create, bulk and resend alike. */
export const INVITATION_TTL_MS = 14 * 24 * 60 * 60 * 1000

/** Keep only string entries; anything that is not an array is an empty list. */
export function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length > 0) : []
}

/**
 * The verified caller, or 401.
 *
 * The middleware has already rejected a missing or invalid token on these
 * routes in production; this is the handler's own check, so a route that ever
 * slips out of the middleware's prefix list fails closed instead of open. The
 * dev-only `?uid=` fallback carries no email, so the routes that need one
 * (`check`, `accept`) refuse it too.
 */
export function requireIdentity(event: H3Event, { needEmail = false } = {}): VerifiedIdentity {
  const auth = event.context.auth as Partial<VerifiedIdentity> & { emailVerified?: boolean } | undefined
  const uid = typeof auth?.uid === 'string' ? auth.uid : ''
  if (!uid) {
    throw createError({ statusCode: 401, message: 'Authentication required' })
  }

  const email = typeof auth?.email === 'string' && auth.email ? auth.email.trim().toLowerCase() : null
  if (needEmail && (!email || auth?.emailVerified !== true)) {
    throw createError({ statusCode: 401, message: 'A verified email is required' })
  }

  return {
    uid,
    email,
    name: typeof auth?.name === 'string' ? auth.name : null,
    picture: typeof auth?.picture === 'string' ? auth.picture : null,
  }
}

/**
 * The caller, if they are an active admin: 401 without a verified identity,
 * 403 with one that is not an active admin — including a token whose account
 * has no profile at all.
 *
 * Run it first, before reading or writing any invitation, sending mail or
 * logging: a refused request must leave nothing behind.
 */
export async function requireActiveAdmin(event: H3Event): Promise<AdminActor> {
  const identity = requireIdentity(event)
  const user = await resolveUser(identity.uid)

  if (!user || user.role !== 'admin' || user.isActive !== true) {
    throw createError({ statusCode: 403, message: 'Admin access required' })
  }

  const email = (user.email || identity.email || '').trim().toLowerCase()
  return {
    uid: identity.uid,
    email,
    name: userLabel(user) || email || identity.uid,
  }
}

/** A role an invitation may carry, or 400 — the body is a string from anywhere. */
export function parseInviteRole(role: unknown): Invitation['role'] {
  if (typeof role === 'string' && (INVITE_ROLES as readonly string[]).includes(role)) {
    return role as Invitation['role']
  }
  throw createError({ statusCode: 400, message: 'role must be one of admin, moderator, user' })
}

/** The same check, as a predicate for bulk rows that are skipped rather than failed. */
export function isInviteRole(role: unknown): role is Invitation['role'] {
  return typeof role === 'string' && (INVITE_ROLES as readonly string[]).includes(role)
}

export type InvitationChange = 'cancel' | 'resend'

/**
 * Read a PUT body as exactly one of the two changes the admin page makes, or
 * 400. Every other field in the body is ignored, never written.
 */
export function parseInvitationChange(body: unknown): InvitationChange {
  const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {}
  if (record.status === 'cancelled') return 'cancel'
  if (record.status === 'pending' && record.resend === true) return 'resend'
  throw createError({ statusCode: 400, message: 'Only cancel ({ status: "cancelled" }) or resend ({ status: "pending", resend: true }) is allowed' })
}

/** Statuses a resend may revive — an accepted invitation already has its user. */
export const RESENDABLE_STATUSES: readonly Invitation['status'][] = ['pending', 'cancelled', 'expired']
