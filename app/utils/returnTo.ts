/**
 * Return-path handling for the login redirect (TC 6.1.1).
 *
 * When auth middleware bounces a request to `/login` it carries the page the
 * user was actually trying to reach. That value comes back through the URL, so
 * it is attacker-controlled: a crafted `?returnTo=https://evil.example` would
 * turn our own login into an open redirect. Everything here exists to make sure
 * only a same-app path can survive the round trip.
 */

import type { EndReason } from './authFailure'

/** Where a signed-in user lands when there is nothing to return to. */
export const DEFAULT_LANDING = '/dashboard'

/**
 * Paths that must never be a return target: bouncing back to the login page
 * after logging in would loop, and `/` only re-runs the redirect logic.
 */
const NON_RETURNABLE = new Set(['/', '/login'])

/**
 * Decide whether a route deserves a returnTo on the way to `/login`.
 * Query strings matter here — the permission editor is reached as
 * `/admin/permissions?dashboard=<id>`, and dropping the query would land the
 * user on an empty editor.
 */
export function shouldRemember(fullPath: string): boolean {
  const path = fullPath.split('?')[0] ?? ''
  return !NON_RETURNABLE.has(path)
}

const MAX_LENGTH = 2048
const MAX_TAGS = 20
/** Document ids and company codes. No `@` or `.`, so no address and no token fits. */
const ID = /^[A-Za-z0-9_-]{1,128}$/
const isId = (value: string) => ID.test(value)
const oneOf = (...allowed: string[]) => (value: string) => allowed.includes(value)

type Check = (value: string) => boolean
const PERMISSIONS: Record<string, Check> = { dashboard: isId, folder: isId }
/** The query each route may take back, and what a value has to look like. Other routes take none. */
const RETURN_QUERY: Record<string, Record<string, Check>> = {
  '/dashboard/discover': {
    filter: oneOf('my', 'shared'),
    type: oneOf('looker', 'sheet'),
    company: isId,
    folder: isId,
    tag: value => value.split(',').length <= MAX_TAGS && value.split(',').every(isId),
  },
  '/admin/permissions': PERMISSIONS,
  '/manage/permissions': PERMISSIONS,
}

/** Never a place to come back to: they loop, or carry an invitation code */
const NEVER = new Set(['login', 'invite'])

/**
 * Reduce whatever arrived in `?returnTo=` to a safe in-app path.
 *
 * Rejects anything that is not a plain absolute path: absolute URLs
 * (`https://evil.example`), scheme-relative ones (`//evil.example`, which the
 * browser treats as absolute), and backslash variants that some parsers
 * normalise into `//`. Parsed as well as looked at, because the session code
 * hands the result to `location.replace`, not only to the router.
 *
 * The query is kept by route, key and value (`RETURN_QUERY`). A repeated key is
 * dropped whole: picking one of two values would be a guess.
 */
export function safeReturnTo(raw: unknown, fallback: string = DEFAULT_LANDING): string {
  if (typeof raw !== 'string' || raw.length > MAX_LENGTH) return fallback

  const value = raw.trim()
  // The parser drops tabs and newlines, which can turn `/<tab>/host` into `//host`
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value)) return fallback
  if (!value.startsWith('/') || value.startsWith('//')) return fallback

  let url: URL
  let segments: string[]
  try {
    url = new URL(value, 'http://app.invalid')
    segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
  } catch {
    return fallback
  }
  if (url.origin !== 'http://app.invalid') return fallback
  if (!segments.length || !segments.every(isId) || NEVER.has(segments[0]!.toLowerCase())) return fallback

  const path = `/${segments.join('/')}`
  const kept = Object.entries(RETURN_QUERY[path] ?? {}).flatMap(([key, check]) => {
    const values = url.searchParams.getAll(key)
    return values.length === 1 && check(values[0]!) ? [`${key}=${values[0]}`] : []
  })
  return kept.length ? `${path}?${kept.join('&')}` : path
}

/**
 * The login URL the session code itself builds. Both parts are checked again
 * when the login page reads them.
 */
export function loginUrl(reason: EndReason | null, from?: string): string {
  const query = new URLSearchParams()
  if (reason) query.set('reason', reason)
  const back = from === undefined ? '' : safeReturnTo(from, '')
  if (back) query.set('returnTo', back)
  const text = query.toString()
  return text ? `/login?${text}` : '/login'
}
