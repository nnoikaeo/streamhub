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
 * The three answers that mean the account no longer accepts this session. They
 * are a 401 with a code: the code alone, on any other status or on none, says
 * nothing about it.
 */
export function endReasonFor(failure: AuthFailure): EndReason | null {
  if (failure.status !== 401) return null
  switch (failure.code) {
    case 'TOKEN_REVOKED': return 'revoked'
    case 'AUTH_USER_DISABLED': return 'disabled'
    case 'AUTH_USER_NOT_FOUND': return 'session'
    default: return null
  }
}

export const tokenExpired = (failure: AuthFailure) => failure.status === 401 && failure.code === 'TOKEN_EXPIRED'
/** The same token will not pass; a new one is worth it only when the user asks */
export const tokenInvalid = (failure: AuthFailure) => failure.status === 401 && failure.code === 'TOKEN_INVALID'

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
 * One visit to a dashboard page. Three things with different lives:
 *
 * - the visit: one account's one sign-in on this page. Each audit action is told
 *   once in it, however often the user tries again, and only as that session.
 *   Not awaited, never repeated, and its answer never ends the session.
 * - an embed request: one press. An older one that answers late is for nobody.
 * - the context a request is checked against: the session at that press. Kept
 *   from the page's opening, it would stay in doubt for good once the refresh
 *   token had changed, and a revoked session could never end from here.
 */
export function createReportVisit(
  session: Pick<AuthSession, 'request' | 'capture' | 'verdict'>,
  post: (action: 'view' | 'denied', headers: Record<string, string>) => Promise<unknown>,
  alive: () => boolean,
) {
  let context = session.capture()
  const sent = new Set<'view' | 'denied'>()

  function record(action: 'view' | 'denied'): void {
    if (!context || sent.has(action) || !alive()) return
    sent.add(action)
    void session.request(token => post(action, { Authorization: `Bearer ${token}` }), { context, alive, endsSession: false })
  }

  return {
    record,
    /** Signed in again, or as somebody else, since the page was opened: that is another visit */
    over: () => !context || session.verdict(context) === 'stale',
    /** `ask` is the dashboard service's request; it gets the context to use */
    async open(ask: (options: EmbedRequestOptions) => Promise<EmbedOutcome>, options: Omit<EmbedRequestOptions, 'context'> = {}): Promise<EmbedOutcome> {
      if (!context) return { kind: 'stale' }
      if (session.verdict(context) === 'uncertain') context = session.capture() ?? context
      const outcome = await ask({ ...options, context })
      const action = embedAuditAction(outcome)
      if (action && (options.alive?.() ?? true)) record(action)
      return outcome
    },
  }
}
