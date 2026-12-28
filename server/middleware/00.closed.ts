import { setResponseHeader, setResponseStatus } from 'h3'

/**
 * RC-3: the whole server API is closed. This file is the only difference in
 * source between this candidate and the release it was made from. It must never
 * be on `develop`; removing it is how the API opens again.
 *
 * `00.` puts it before every other middleware, so a request is refused before
 * its token is read and before anything can reach Firestore, Auth or mail.
 *
 * The one way through is `GET /api/livez`, compared with the URL as it was sent.
 * `event.path` and `getRequestURL()` are already decoded or normalised, and would
 * let `/api/%6Civez` or `/api/x/../livez` pass for it. A query string is refused too.
 */
export default defineEventHandler((event) => {
  const { method, url } = event.node.req
  if (method === 'GET' && url === '/api/livez') return

  setResponseStatus(event, 503)
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { success: false, code: 'SERVER_CLOSED' }
})
