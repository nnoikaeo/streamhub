import type { H3Event } from 'h3'
import { setResponseStatus } from 'h3'

export function sendForbidden(event: H3Event, message: string) {
  setResponseStatus(event, 403)
  return { success: false, error: 'Forbidden', message }
}

/** `code` is for the client to act on; the message is for people */
export function sendUnauthorized(event: H3Event, message: string, code?: string) {
  setResponseStatus(event, 401)
  return { success: false, error: 'Unauthorized', message, ...(code ? { code } : {}) }
}

export function sendServiceUnavailable(event: H3Event, message: string, code: string) {
  setResponseStatus(event, 503)
  return { success: false, error: 'Service Unavailable', message, code }
}

export function sendNotFound(event: H3Event, message: string) {
  setResponseStatus(event, 404)
  return { success: false, error: 'Not Found', message }
}

export function sendBadRequest(event: H3Event, message: string) {
  setResponseStatus(event, 400)
  return { success: false, error: 'Bad Request', message }
}
