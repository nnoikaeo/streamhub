/**
 * The production audit's access token: read from stdin, then proved to belong
 * to the audit service account before any Firestore call (P0-1 PR-0c.1,
 * review F17, F25, F26).
 *
 * - The token arrives on stdin only — never argv (visible in `ps`) or the
 *   environment (inherited). A terminal on stdin is refused: the token comes
 *   from `gcloud auth print-access-token` through a pipe.
 * - tokeninfo is Google's word on who the token belongs to. Every check must
 *   pass; there is no "good enough" path. A token without an `email` is
 *   refused even when `azp` matches, because a domain-wide delegation token
 *   carries the service account in `azp`/`aud` while acting as a person.
 * - testIamPermissions on the project is defence in depth (F20): any write
 *   permission refuses the run, but an empty answer does not prove read-only —
 *   Policy Troubleshooter on the database resource does that, before the run.
 * - Every answer is parsed by `parseStrictJson` (duplicate keys refused) from
 *   text, never through `response.json()`.
 * - Refusals carry fixed codes and never quote the token or a response.
 */

import { AuditError } from './cliError'
import { parseStrictJson, StrictJsonError } from './strictJson'
import { REQUIRED_SCOPES, TOKEN_MAX_LIFETIME_S, TOKEN_MIN_REMAINING_S, type AuditIdentity } from './productionIdentity'

export const TOKENINFO_URL = 'https://oauth2.googleapis.com/tokeninfo'
export const testIamPermissionsUrl = (projectId: string) =>
  `https://cloudresourcemanager.googleapis.com/v3/projects/${encodeURIComponent(projectId)}:testIamPermissions`

/** Every permission here would let the audit change data or move it out. None may be held. */
export const WRITE_PERMISSIONS = [
  'datastore.entities.create',
  'datastore.entities.update',
  'datastore.entities.delete',
  'datastore.databases.update',
  'datastore.databases.export',
  'datastore.databases.import',
] as const

const MAX_TOKEN_BYTES = 4096
const TOKEN_SHAPE = /^ya29\.[A-Za-z0-9._-]{16,4000}$/
const HTTP_TIMEOUT_MS = 15_000

export type FetchLike = (url: string, init: { method: 'POST', headers: Record<string, string>, body: string, redirect: 'error', signal: AbortSignal }) => Promise<{ status: number, text(): Promise<string> }>

export interface TokenStdin {
  isTTY?: boolean
  [Symbol.asyncIterator](): AsyncIterator<string | Buffer>
}

function refuse(code: string, message: string): never {
  throw new AuditError(message, code)
}

/** The token from stdin: one line, `ya29.` shape, at most 4 KiB. */
export async function readTokenFromStdin(stdin: TokenStdin): Promise<string> {
  if (stdin.isTTY) refuse('STDIN_IS_TERMINAL', 'The access token must be piped in (stdin is a terminal) — see the runbook')
  let bytes = 0
  const chunks: Buffer[] = []
  for await (const chunk of stdin) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    bytes += buf.length
    if (bytes > MAX_TOKEN_BYTES) refuse('STDIN_TOO_LARGE', 'stdin is larger than an access token can be')
    chunks.push(buf)
  }
  let text = Buffer.concat(chunks).toString('utf8')
  if (text.endsWith('\r\n')) text = text.slice(0, -2)
  else if (text.endsWith('\n')) text = text.slice(0, -1)
  if (text === '') refuse('STDIN_EMPTY', 'No access token on stdin')
  if (!TOKEN_SHAPE.test(text)) refuse('STDIN_NOT_A_TOKEN', 'stdin does not hold one access token (value not shown)')
  return text
}

async function post(fetchFn: FetchLike, url: string, headers: Record<string, string>, body: string, stage: string): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS)
  let res: { status: number, text(): Promise<string> }
  let text: string
  try {
    res = await fetchFn(url, { method: 'POST', headers, body, redirect: 'error', signal: controller.signal })
    text = await res.text()
  } catch {
    return refuse(`${stage}_UNREACHABLE`, `${stage === 'TOKENINFO' ? 'tokeninfo' : 'testIamPermissions'} could not be reached (details withheld)`)
  } finally {
    clearTimeout(timer)
  }
  if (res.status !== 200) refuse(`${stage}_HTTP_${res.status >= 400 && res.status < 600 ? res.status : 'OTHER'}`, `${stage === 'TOKENINFO' ? 'tokeninfo' : 'testIamPermissions'} refused the token (body withheld)`)
  try {
    return parseStrictJson(text)
  } catch (e) {
    const code = e instanceof StrictJsonError ? e.code : 'JSON_SYNTAX'
    return refuse(`${stage}_${code}`, `${stage === 'TOKENINFO' ? 'tokeninfo' : 'testIamPermissions'} answered with JSON that cannot be trusted (${code})`)
  }
}

/** A decimal integer given as a JSON number or a digit string (Google sends both). */
function intField(v: unknown): number | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v
  if (typeof v === 'string' && /^\d{1,15}$/.test(v)) return Number(v)
  return null
}

export interface TokenEvidence {
  source: 'tokeninfo'
  emailMatched: true
  emailVerified: true
  azpMatched: true
  audMatched: boolean | 'absent'
  subMatched: boolean | 'absent'
  expiresInAtCheck: number
  scopes: string[]
}

/**
 * tokeninfo must say, all at once: this token belongs to the audit service
 * account (email, verified; azp, and aud/sub when present, its unique ID), it
 * has the scopes the run needs, and it lives long enough — but no longer than
 * the lifetime gcloud was asked for.
 */
export async function validateTokenInfo(fetchFn: FetchLike, token: string, identity: AuditIdentity, now: () => number = Date.now): Promise<TokenEvidence> {
  const info = await post(fetchFn, TOKENINFO_URL, { 'content-type': 'application/x-www-form-urlencoded' }, new URLSearchParams({ access_token: token }).toString(), 'TOKENINFO')
  if (typeof info !== 'object' || info === null || Array.isArray(info)) return refuse('TOKENINFO_NOT_OBJECT', 'tokeninfo answered with something other than an object')
  const t = info as Record<string, unknown>

  if (!('email' in t)) refuse('TOKEN_EMAIL_MISSING', 'The token names no account (no email) — it is refused, whatever azp says')
  if (t.email !== identity.email) refuse('TOKEN_EMAIL_MISMATCH', 'The token belongs to another account than the audit service account')
  if (t.email_verified !== true && t.email_verified !== 'true') refuse('TOKEN_EMAIL_UNVERIFIED', 'tokeninfo does not mark the account as verified')
  if (t.azp !== identity.uniqueId) refuse('TOKEN_AZP_MISMATCH', 'The token was not issued to the audit service account (azp)')
  const audMatched = 'aud' in t ? t.aud === identity.uniqueId : 'absent' as const
  if (audMatched === false) refuse('TOKEN_AUD_MISMATCH', 'The token audience is not the audit service account')
  const subMatched = 'sub' in t ? t.sub === identity.uniqueId : 'absent' as const
  if (subMatched === false) refuse('TOKEN_SUB_MISMATCH', 'The token subject is not the audit service account')

  const expiresIn = intField(t.expires_in)
  if (expiresIn === null) refuse('TOKEN_EXPIRY_UNREADABLE', 'tokeninfo gave no readable expires_in')
  if (expiresIn > TOKEN_MAX_LIFETIME_S) refuse('TOKEN_LIFETIME_TOO_LONG', `The token lives longer than ${TOKEN_MAX_LIFETIME_S} s — mint it with --lifetime=${TOKEN_MAX_LIFETIME_S}`)
  if (expiresIn <= TOKEN_MIN_REMAINING_S) refuse('TOKEN_EXPIRES_TOO_SOON', `The token has ${TOKEN_MIN_REMAINING_S} s or less left — the run needs more`)
  const exp = intField(t.exp)
  if (exp === null) refuse('TOKEN_EXP_UNREADABLE', 'tokeninfo gave no readable exp')
  if (Math.abs(Math.floor(now() / 1000) + expiresIn - exp) > 60) refuse('TOKEN_EXP_INCONSISTENT', 'exp and expires_in disagree by more than 60 s — check the clock')

  if (typeof t.scope !== 'string') refuse('TOKEN_SCOPE_UNREADABLE', 'tokeninfo gave no scope list')
  const scopes = (t.scope as string).split(' ').filter(Boolean)
  for (const s of REQUIRED_SCOPES) {
    if (!scopes.includes(s)) refuse('TOKEN_SCOPE_MISSING', 'The token lacks a scope the audit needs (userinfo.email and cloud-platform)')
  }

  return { source: 'tokeninfo', emailMatched: true, emailVerified: true, azpMatched: true, audMatched, subMatched, expiresInAtCheck: expiresIn, scopes: scopes.filter(s => (REQUIRED_SCOPES as readonly string[]).includes(s)).sort() }
}

/**
 * Defence in depth only (F20): the token must hold none of the write
 * permissions on the project. An empty answer is the expected result and does
 * not by itself prove the account is read-only.
 */
export async function checkProjectWritePermissions(fetchFn: FetchLike, token: string, identity: AuditIdentity): Promise<{ checked: string[], held: [] }> {
  const res = await post(fetchFn, testIamPermissionsUrl(identity.projectId), { 'authorization': `Bearer ${token}`, 'content-type': 'application/json' }, JSON.stringify({ permissions: WRITE_PERMISSIONS }), 'IAM')
  if (typeof res !== 'object' || res === null || Array.isArray(res)) return refuse('IAM_NOT_OBJECT', 'testIamPermissions answered with something other than an object')
  const held = (res as Record<string, unknown>).permissions
  if (held !== undefined) {
    if (!Array.isArray(held) || held.some(p => typeof p !== 'string')) refuse('IAM_UNREADABLE', 'testIamPermissions gave a permission list that cannot be read')
    if ((held as unknown[]).length > 0) refuse('WRITE_PERMISSION_PRESENT', 'The audit account holds a write permission on the project — stop and fix IAM first')
  }
  return { checked: [...WRITE_PERMISSIONS], held: [] }
}
