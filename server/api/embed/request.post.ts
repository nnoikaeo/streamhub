import { readBody, setCookie } from 'h3'
import {
  createEmbedToken,
  resolveEmbedSecret,
  createEmbedSession,
  SESSION_COOKIE_NAME,
  SESSION_TTL_SECONDS,
} from '../../utils/embedToken'
import { resolveEmbedAccess } from '../../utils/embedAccess'
import { sendForbidden, sendUnauthorized } from '../../utils/apiResponse'

export default defineEventHandler(async (event) => {
  const body = await readBody(event)
  const { dashboardId } = body || {}

  if (!dashboardId) {
    throw createError({ statusCode: 400, message: 'dashboardId is required' })
  }
  // It becomes a Firestore path and is sealed into the token, so one plain id
  if (typeof dashboardId !== 'string' || dashboardId.includes('/')) {
    throw createError({ statusCode: 400, message: 'dashboardId is invalid' })
  }

  // Verify user identity
  const uid = event.context.auth?.uid
  if (!uid) {
    return sendUnauthorized(event, 'Authentication required')
  }

  const access = await resolveEmbedAccess(uid, dashboardId)
  if (!access.allowed) {
    if (access.statusCode === 403) return sendForbidden(event, access.message)
    throw createError({ statusCode: access.statusCode, message: access.message })
  }

  const embedTokenSecret = resolveEmbedSecret(useRuntimeConfig(event).embedTokenSecret)
  if (!embedTokenSecret) {
    throw createError({ statusCode: 500, message: 'Embed tokens are not configured' })
  }

  // The token names the dashboard; its URL is read again when it is redeemed
  const token = createEmbedToken(dashboardId, uid, embedTokenSecret)

  // Bind the token to this browser. `GET /api/embed/{token}` is an iframe
  // navigation and carries no Authorization header, so the cookie is the only
  // identity it can check the token against. `__session` because that is the
  // one cookie name Firebase Hosting forwards to Cloud Functions.
  setCookie(event, SESSION_COOKIE_NAME, createEmbedSession(uid, embedTokenSecret), {
    httpOnly: true,
    // Localhost dev runs over plain HTTP, where a Secure cookie is dropped.
    secure: !import.meta.dev,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
  })

  return {
    success: true,
    data: {
      token,
      proxyUrl: `/api/embed/${token}`,
    },
  }
})
