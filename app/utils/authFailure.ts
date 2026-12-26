/**
 * What a failed API call says about the session (PR-1c), and what the dashboard
 * page does with a failed embed request.
 */

import type { AuthSession, RequestOptions, RequestOutcome } from './authSession'

/** Reasons `/login?reason=` may carry. Anything else in the URL is ignored. */
export const END_REASONS = ['session', 'revoked', 'disabled', 'account-changed'] as const
export type EndReason = typeof END_REASONS[number]

export type AuthFailureKind =
  /** Firebase could not give a token, so nothing was sent */
  | 'no-token'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  /** 5xx, a timeout, a dropped connection: says nothing about the session */
  | 'unavailable'
  | 'other'

export interface AuthFailure {
  kind: AuthFailureKind
  status?: number
  /** Set by the auth middleware; a route's own 401 has none */
  code?: string
}

export function classifyAuthFailure(error: unknown): AuthFailure {
  if (getErrorCode(error)?.startsWith('auth/')) return { kind: 'no-token' }
  const status = getErrorStatus(error)
  // A thrown error nests its fields under `data`; the auth middleware answers flat
  const body = (error as { data?: { code?: unknown, data?: { code?: unknown } } } | null)?.data
  const raw = body?.data?.code ?? body?.code
  const code = typeof raw === 'string' ? raw : undefined
  const kind: AuthFailureKind
    = status === 401 ? 'unauthorized'
      : status === 403 ? 'forbidden'
        : status === 404 ? 'not-found'
          : status === undefined || status === 408 || status >= 500 ? 'unavailable'
            : 'other'
  return { kind, status, code }
}

/**
 * The three answers that mean the account no longer accepts this session. An
 * expired or unreadable token, a 403 and a 503 do not.
 */
export function endReasonFor(code: string | undefined): EndReason | null {
  switch (code) {
    case 'TOKEN_REVOKED': return 'revoked'
    case 'AUTH_USER_DISABLED': return 'disabled'
    case 'AUTH_USER_NOT_FOUND': return 'session'
    default: return null
  }
}

/** Only a value from the list, never the text itself */
export function parseEndReason(value: unknown): EndReason | null {
  return END_REASONS.find(reason => reason === value) ?? null
}

// ── Embed request ───────────────────────────────────────────────────────────

export type EmbedOutcome =
  /**
   * The server allowed it and issued a proxy URL. Not proof the report was seen:
   * the frame redeems the token by itself and tells this page nothing.
   */
  | { kind: 'ok', url: string }
  | { kind: 'failed', failure: AuthFailure }
  | { kind: 'stale' }
  | { kind: 'ended' }

export type EmbedRequestOptions = Pick<RequestOptions, 'context' | 'alive' | 'forceRefresh'>
type Requester = <T>(send: (token: string) => Promise<T>, options?: RequestOptions) => Promise<RequestOutcome<T>>
interface EmbedResponse { success: boolean, data?: { proxyUrl?: string } }

/** `POST /api/embed/request`, the same for both service modes. It only makes a token, so an expired one may be tried once more. */
export async function requestEmbedUrl(
  request: Requester,
  post: (headers: Record<string, string>) => Promise<EmbedResponse>,
  options: EmbedRequestOptions = {},
): Promise<EmbedOutcome> {
  const outcome = await request(token => post({ Authorization: `Bearer ${token}` }), { ...options, retryExpired: true })
  if (outcome.kind !== 'ok') return outcome
  const url = outcome.value.success ? outcome.value.data?.proxyUrl : undefined
  return url ? { kind: 'ok', url } : { kind: 'failed', failure: { kind: 'other' } }
}

/** What the audit log is told: allowed, refused, or nothing — a failure is neither */
export function embedAuditAction(outcome: EmbedOutcome): 'view' | 'denied' | null {
  if (outcome.kind === 'ok') return 'view'
  return outcome.kind === 'failed' && outcome.failure.kind === 'forbidden' ? 'denied' : null
}

/**
 * The audit entries of one visit to a dashboard page: each action once, however
 * often the user tries again, and only as the account that opened the page.
 * Not awaited, never repeated, and its answer never ends the session.
 */
export function createVisitAudit(
  session: Pick<AuthSession, 'request' | 'capture'>,
  post: (action: 'view' | 'denied', headers: Record<string, string>) => Promise<unknown>,
  alive: () => boolean,
) {
  const context = session.capture()
  const sent = new Set<'view' | 'denied'>()
  return {
    /** The session the page was opened in */
    context,
    record(action: 'view' | 'denied'): void {
      if (!context || sent.has(action) || !alive()) return
      sent.add(action)
      void session.request(token => post(action, { Authorization: `Bearer ${token}` }), { context, alive, endsSession: false })
    },
  }
}
