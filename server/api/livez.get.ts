import { setResponseHeader } from 'h3'

/**
 * GET /api/livez — is the function answering at all?
 *
 * For an uptime monitor, so it needs no sign-in, and therefore says nothing
 * else: no version, no environment, no dependency state. It reads neither
 * Firestore nor Auth, so an outage there does not show here. That is
 * GET /api/health, for active admins.
 */
export default defineEventHandler((event) => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  return { status: 'ok' }
})
