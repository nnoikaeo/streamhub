/**
 * Which API routes the auth middleware guards — kept apart from the middleware
 * so the test reads the real lists instead of a copy that can drift.
 */

/**
 * Routes that require authentication.
 * All /api/mock/*, /api/looker/* and /api/sheet/* routes are protected —
 * /api/sheet/check-sharing makes an outbound request, so leaving it open would
 * hand anyone a URL prober running on our IP.
 * /api/invitations/* are the Firestore-native invitation handlers (production).
 * /api/users/* are admin-only user changes that need a server-side audit.
 */
export const PROTECTED_PREFIXES = ['/api/mock/', '/api/looker/', '/api/embed/request', '/api/sheet/', '/api/audit', '/api/invitations', '/api/users/', '/api/health']

/**
 * Routes that skip auth even though they match a protected prefix — matched
 * exactly, not by prefix.
 *
 * `/api/invitations/verify` is the one production route here: /invite/accept
 * calls it before anyone has signed in, and it answers only what that page
 * shows. `check` and `accept` used to be listed too and took the caller's
 * email / uid from the request; they now need a verified token (the caller has
 * one — Google sign-in comes first — even without a profile).
 *
 * The /api/mock/ entries keep the local JSON-mode flow working; every
 * /api/mock/ route is a 404 outside dev (blockMockApi.ts).
 */
export const PUBLIC_ROUTES = [
  '/api/mock/invitations/check',
  '/api/mock/invitations/verify',
  '/api/mock/invitations/accept',
  '/api/invitations/verify',
]

export function isProtectedRoute(pathname: string): boolean {
  return PROTECTED_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

export function isPublicRoute(pathname: string): boolean {
  return PUBLIC_ROUTES.includes(pathname)
}

/**
 * Must the token also be checked against the live Auth account (revoked,
 * disabled, deleted)? Every protected production route, unless named here by
 * method **and** path — a new route is checked until someone decides otherwise.
 *
 * - `GET /api/invitations/check` runs right after sign-in, for a caller who may
 *   have no profile yet, and only reads.
 * - `/api/mock/**` is a 404 outside dev (blockMockApi.ts).
 */
export const REVOCATION_EXEMPT = ['GET /api/invitations/check']

export function needsRevocationCheck(method: string, pathname: string): boolean {
  if (pathname.startsWith('/api/mock/')) return false
  return !REVOCATION_EXEMPT.includes(`${method} ${pathname}`)
}

/**
 * Where local JSON mode may name the caller by `?uid=` when the request carries
 * no Authorization header at all: the routes the JSON client sends it to
 * (useJSONMockService.ts), and nothing that reads or writes Firestore accounts.
 */
export function allowsDevUidFallback(method: string, pathname: string): boolean {
  return pathname.startsWith('/api/mock/') || (method === 'POST' && pathname === '/api/embed/request')
}

/** `nuxt dev`. Constant `false` in a production build, so dev-only branches drop out of it. */
export function isDevRuntime(): boolean {
  return !!import.meta.dev
}
