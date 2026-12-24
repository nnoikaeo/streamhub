/**
 * What the audit CLI prints when it fails (P0-1 PR-0c, review F4, F11).
 *
 * Only messages this code wrote are printed. Anything else — a Firestore or
 * gRPC error, a JSON.parse error on the service-account key (Node quotes a
 * slice of the input), a network error naming a URL — is reduced to an error
 * name and code, and only names and codes on the allowlists below are shown.
 * Any other value is replaced by a generic word: a custom name or code could
 * carry data as easily as a message.
 */

/**
 * An error whose message was written by the audit and is safe to print.
 * `code` is a fixed identifier (for example AUDIT_IDENTITY_NOT_PINNED) that a
 * production report records as its failure code; it never carries input.
 */
export class AuditError extends Error {
  override name = 'AuditError'
  constructor(message: string, readonly code?: string) {
    super(message)
  }
}

const NAMES = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'FirebaseError', 'FirebaseAppError', 'FetchError', 'AbortError'])

/** gRPC status codes, as Firestore errors carry them */
const GRPC = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED']

const CODES = new Set([
  // Node network and file errors
  'ENOTFOUND', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'ENOENT', 'EACCES', 'ERR_INVALID_URL',
  // Firebase Admin and Firestore string codes
  'app/invalid-credential', 'app/no-app', 'app/duplicate-app', 'app/invalid-app-options', 'app/network-error',
  'permission-denied', 'unauthenticated', 'unavailable', 'deadline-exceeded', 'not-found', 'resource-exhausted', 'internal', 'cancelled',
])

function safeCode(code: unknown): string {
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code < GRPC.length) return `${code} ${GRPC[code]}`
  if (typeof code === 'string' && CODES.has(code)) return code
  return code === undefined || code === null ? '' : 'code withheld'
}

export function formatCliError(e: unknown): string {
  if (e instanceof AuditError) return e.message
  const name = e instanceof Error && NAMES.has(e.name) ? e.name : 'Error'
  // gRPC errors carry a numeric code, Node and Firebase errors a string one
  const code = safeCode(typeof e === 'object' && e !== null && 'code' in e ? (e as { code: unknown }).code : undefined)
  return `Audit failed: ${name}${code ? ` (${code})` : ''} — details withheld, they may contain data`
}
