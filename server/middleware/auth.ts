import type { H3Event } from 'h3'
import { getRequestURL, getHeader, getQuery } from 'h3'
import { verifyIdToken } from '../utils/firebaseAdmin'
import { isFirestoreMode } from '../utils/firestoreAdmin'
import { sendServiceUnavailable, sendUnauthorized } from '../utils/apiResponse'
import { allowsDevUidFallback, isDevRuntime, isProtectedRoute, isPublicRoute, needsRevocationCheck } from '../utils/authRoutes'
import { startRequestClock } from '../utils/sessionRevocation'

/**
 * Who is calling. A protected route's handler runs only with a verified token:
 * 401 when the token is no good, 503 when that could not be checked — never a
 * guess in either direction. What the caller may do (403) is the handler's.
 *
 * The one exception is local JSON mode, where the mock routes may take the
 * caller from `?uid=`. Only a request with **no** Authorization header gets
 * that: a header that is empty, malformed or fails verification is an answer,
 * not an absence. It used to fall through to `?uid=`, in Firestore mode too.
 */
export default defineEventHandler(async (event: H3Event) => {
  const pathname = getRequestURL(event).pathname

  // Only apply auth to protected API routes
  if (!isProtectedRoute(pathname)) {
    return
  }

  // Skip auth for explicitly public routes
  if (isPublicRoute(pathname)) {
    return
  }

  startRequestClock(event)
  const method = event.method
  const authHeader = getHeader(event, 'authorization')

  // Local dev only: `isDevRuntime()` is a constant `false` in a production build
  if (isDevRuntime() && !isFirestoreMode() && authHeader === undefined && allowsDevUidFallback(method, pathname)) {
    const uid = getQuery(event).uid
    if (typeof uid === 'string' && uid) {
      event.context.auth = { uid, email: null, devMode: true }
      console.debug(`[auth] DEV fallback: uid=${uid}`)
    }
    // No uid: let it through — the mock handlers answer a missing caller themselves
    return
  }

  // ─── PRODUCTION, and everything else: strict auth — no fallbacks ───
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return sendUnauthorized(event, 'Missing or invalid Authorization header', 'AUTH_MISSING')
  }

  const result = await verifyIdToken(authHeader.slice(7), needsRevocationCheck(method, pathname))
  if (!result.ok) {
    return result.status === 401
      ? sendUnauthorized(event, 'Invalid or expired token', result.code)
      : sendServiceUnavailable(event, 'Authentication could not be checked, try again', result.code)
  }

  const { token } = result
  event.context.auth = {
    uid: token.uid,
    email: token.email || null,
    name: token.name || null,
    picture: token.picture || null,
    emailVerified: token.email_verified || false,
  }
})
