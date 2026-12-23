/**
 * What the audit CLI prints when it fails (P0-1 PR-0c, review F4).
 *
 * Only messages this code wrote are printed. Anything else — a Firestore or
 * gRPC error, a JSON.parse error on the service-account key (Node quotes a
 * slice of the input), a network error naming a URL — is reduced to its
 * error name and code, because its message may carry a document path, a
 * key fragment, an email or a URL.
 */

/** An error whose message was written by the audit and is safe to print. */
export class AuditError extends Error {
  override name = 'AuditError'
}

export function formatCliError(e: unknown): string {
  if (e instanceof AuditError) return e.message
  const name = e instanceof Error && /^[A-Za-z]+$/.test(e.name) ? e.name : 'Error'
  // gRPC errors carry a numeric code, Node errors a string one
  const code = typeof e === 'object' && e !== null && 'code' in e ? (e as { code: unknown }).code : undefined
  const safeCode = typeof code === 'string' || typeof code === 'number' ? String(code).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) : ''
  return `Audit failed: ${name}${safeCode ? ` (${safeCode})` : ''} — details withheld, they may contain data`
}
