/**
 * The token proves it is the audit service account, or the run stops (P0-1
 * PR-0c.1, review F17, F20, F25, F26). Fake fetch only — nothing leaves the
 * process.
 */

import { describe, it, expect } from 'vitest'
import { Readable } from 'node:stream'
import {
  readTokenFromStdin,
  validateTokenInfo,
  checkProjectWritePermissions,
  WRITE_PERMISSIONS,
  TOKENINFO_URL,
  type FetchLike,
} from '../../scripts/audit/tokenCheck'
import { AuditError } from '../../scripts/audit/cliError'
import { AUDIT_SA_EMAIL, AUDIT_PROJECT_ID, AUDIT_DATABASE_ID } from '../../scripts/audit/productionIdentity'

const TOKEN = `ya29.${'S'.repeat(40)}`
const NOW = 1_800_000_000_000
const ID = { projectId: AUDIT_PROJECT_ID, databaseId: AUDIT_DATABASE_ID, email: AUDIT_SA_EMAIL, uniqueId: '100000000000000000001' }
const SCOPES = 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/cloud-platform'

const good = (over: Record<string, unknown> = {}) => ({
  azp: ID.uniqueId,
  aud: ID.uniqueId,
  sub: ID.uniqueId,
  scope: SCOPES,
  exp: String(NOW / 1000 + 899),
  expires_in: '899',
  email: AUDIT_SA_EMAIL,
  email_verified: 'true',
  access_type: 'online',
  ...over,
})

function fetchReturning(status: number, body: string) {
  const calls: Array<{ url: string, init: Parameters<FetchLike>[1] }> = []
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, init })
    return { status, text: async () => body }
  }
  return { fn, calls }
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p
    return 'ok'
  } catch (e) {
    return e instanceof AuditError ? (e.code ?? 'no-code') : `not-audit:${String(e)}`
  }
}

const info = (body: object | string, status = 200) => {
  const { fn } = fetchReturning(status, typeof body === 'string' ? body : JSON.stringify(body))
  return codeOf(validateTokenInfo(fn, TOKEN, ID, () => NOW))
}

describe('readTokenFromStdin', () => {
  const stdin = (chunks: string[], isTTY?: boolean) => Object.assign(Readable.from(chunks), { isTTY })

  it('accepts one token with or without a trailing newline', async () => {
    expect(await readTokenFromStdin(stdin([`${TOKEN}\n`]))).toBe(TOKEN)
    expect(await readTokenFromStdin(stdin([TOKEN.slice(0, 10), TOKEN.slice(10), '\r\n']))).toBe(TOKEN)
    expect(await readTokenFromStdin(stdin([TOKEN]))).toBe(TOKEN)
  })

  it.each([
    ['a terminal', [TOKEN], true, 'STDIN_IS_TERMINAL'],
    ['nothing', [], undefined, 'STDIN_EMPTY'],
    ['two lines', [`${TOKEN}\n${TOKEN}\n`], undefined, 'STDIN_NOT_A_TOKEN'],
    ['not a ya29 token', ['eyJhbGciOiJSUzI1NiJ9.payload.sig\n'], undefined, 'STDIN_NOT_A_TOKEN'],
    ['a token with a space', ['ya29.abc def ghi jkl mno pqr\n'], undefined, 'STDIN_NOT_A_TOKEN'],
    ['more than 4 KiB', ['ya29.' + 'a'.repeat(5000)], undefined, 'STDIN_TOO_LARGE'],
  ] as Array<[string, string[], boolean | undefined, string]>)('refuses %s', async (_n, chunks, tty, code) => {
    expect(await codeOf(readTokenFromStdin(stdin(chunks, tty)))).toBe(code)
  })

  it('never puts the input in the refusal', async () => {
    try {
      await readTokenFromStdin(stdin(['ya29.LEAK LEAK LEAK LEAK\n']))
    } catch (e) {
      expect((e as Error).message).not.toContain('LEAK')
    }
  })
})

describe('validateTokenInfo (F17, F25)', () => {
  it('accepts a token that is the audit account on every count', async () => {
    const { fn, calls } = fetchReturning(200, JSON.stringify(good()))
    const ev = await validateTokenInfo(fn, TOKEN, ID, () => NOW)
    expect(ev).toMatchObject({ emailMatched: true, emailVerified: true, azpMatched: true, audMatched: true, subMatched: true, expiresInAtCheck: 899 })
    expect(calls).toHaveLength(1)
    expect(calls[0]!.url).toBe(TOKENINFO_URL)
    expect(calls[0]!.init.method).toBe('POST')
    expect(calls[0]!.init.redirect).toBe('error')
    // The token goes in the POST body, never the URL
    expect(calls[0]!.url).not.toContain(TOKEN)
    expect(new URLSearchParams(calls[0]!.init.body).get('access_token')).toBe(TOKEN)
  })

  it('accepts numbers where Google may send strings, and absent aud/sub', async () => {
    expect(await info(good({ expires_in: 899, exp: NOW / 1000 + 899, email_verified: true }))).toBe('ok')
    const { aud: _aud, sub: _sub, ...rest } = good()
    expect(await info(rest)).toBe('ok')
  })

  it.each([
    // F17: azp right and no email is NOT enough — a domain-wide delegation token looks like that
    ['no email, azp right', (() => {
      const { email: _e, ...rest } = good()
      return rest
    })(), 'TOKEN_EMAIL_MISSING'],
    ['a person\'s email with the SA in azp/aud (delegated user token)', good({ email: 'someone@gmail.com' }), 'TOKEN_EMAIL_MISMATCH'],
    ['another service account', good({ email: 'other@streamhub-1c27a.iam.gserviceaccount.com' }), 'TOKEN_EMAIL_MISMATCH'],
    ['email in another case', good({ email: AUDIT_SA_EMAIL.toUpperCase() }), 'TOKEN_EMAIL_MISMATCH'],
    ['email_verified false', good({ email_verified: 'false' }), 'TOKEN_EMAIL_UNVERIFIED'],
    ['email_verified missing', (() => {
      const { email_verified: _v, ...rest } = good()
      return rest
    })(), 'TOKEN_EMAIL_UNVERIFIED'],
    ['email_verified "TRUE"', good({ email_verified: 'TRUE' }), 'TOKEN_EMAIL_UNVERIFIED'],
    ['azp of another client', good({ azp: '999' }), 'TOKEN_AZP_MISMATCH'],
    ['azp missing', (() => {
      const { azp: _a, ...rest } = good()
      return rest
    })(), 'TOKEN_AZP_MISMATCH'],
    ['aud of another client', good({ aud: '999' }), 'TOKEN_AUD_MISMATCH'],
    ['sub of another account', good({ sub: '999' }), 'TOKEN_SUB_MISMATCH'],
    ['expires_in unreadable', good({ expires_in: '899s' }), 'TOKEN_EXPIRY_UNREADABLE'],
    ['expires_in negative', good({ expires_in: -5 }), 'TOKEN_EXPIRY_UNREADABLE'],
    ['expires_in fractional', good({ expires_in: 899.5 }), 'TOKEN_EXPIRY_UNREADABLE'],
    ['lifetime over 900 s (default 3600-s token)', good({ expires_in: '3599', exp: String(NOW / 1000 + 3599) }), 'TOKEN_LIFETIME_TOO_LONG'],
    ['150 s left exactly', good({ expires_in: '150', exp: String(NOW / 1000 + 150) }), 'TOKEN_EXPIRES_TOO_SOON'],
    ['exp missing', (() => {
      const { exp: _x, ...rest } = good()
      return rest
    })(), 'TOKEN_EXP_UNREADABLE'],
    ['exp disagrees with expires_in', good({ exp: String(NOW / 1000 + 899 + 120) }), 'TOKEN_EXP_INCONSISTENT'],
    ['no userinfo.email scope', good({ scope: 'https://www.googleapis.com/auth/cloud-platform' }), 'TOKEN_SCOPE_MISSING'],
    // F25: datastore alone cannot call testIamPermissions
    ['datastore scope instead of cloud-platform', good({ scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/datastore' }), 'TOKEN_SCOPE_MISSING'],
    ['scope not a string', good({ scope: ['x'] }), 'TOKEN_SCOPE_UNREADABLE'],
  ] as Array<[string, object, string]>)('refuses %s', async (_n, body, code) => {
    expect(await info(body)).toBe(code)
  })

  it.each([
    ['a duplicate email key', `{"email":"someone@gmail.com","email":"${AUDIT_SA_EMAIL}","email_verified":"true","azp":"${ID.uniqueId}"}`, 'TOKENINFO_JSON_DUPLICATE_KEY'],
    ['broken JSON', '{"email":', 'TOKENINFO_JSON_SYNTAX'],
    ['an array', '[]', 'TOKENINFO_NOT_OBJECT'],
  ])('refuses %s (F26: checked before parsing)', async (_n, body, code) => {
    expect(await info(body)).toBe(code)
  })

  it('refuses a non-200 answer and an unreachable endpoint', async () => {
    expect(await info({ error: 'invalid_token' }, 400)).toBe('TOKENINFO_HTTP_400')
    const failing: FetchLike = async () => {
      throw new Error('ENOTFOUND oauth2.googleapis.com')
    }
    expect(await codeOf(validateTokenInfo(failing, TOKEN, ID, () => NOW))).toBe('TOKENINFO_UNREACHABLE')
  })

  it('never puts the token or the response in a refusal', async () => {
    const { fn } = fetchReturning(200, JSON.stringify(good({ email: 'leak-person@gmail.com' })))
    try {
      await validateTokenInfo(fn, TOKEN, ID, () => NOW)
    } catch (e) {
      expect((e as Error).message).not.toMatch(/leak-person|SSSS/)
    }
  })
})

describe('checkProjectWritePermissions (F20: defence in depth)', () => {
  it('asks for every write permission with the token, and passes when none is held', async () => {
    const { fn, calls } = fetchReturning(200, '{}')
    expect(await checkProjectWritePermissions(fn, TOKEN, ID)).toEqual({ checked: [...WRITE_PERMISSIONS], held: [] })
    expect(calls[0]!.url).toBe(`https://cloudresourcemanager.googleapis.com/v3/projects/${AUDIT_PROJECT_ID}:testIamPermissions`)
    expect(calls[0]!.init.headers.authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(calls[0]!.init.body)).toEqual({ permissions: [...WRITE_PERMISSIONS] })
    expect(await codeOf(checkProjectWritePermissions(fetchReturning(200, '{"permissions":[]}').fn, TOKEN, ID))).toBe('ok')
  })

  it.each([
    ['a write permission held', '{"permissions":["datastore.entities.update"]}', 200, 'WRITE_PERMISSION_PRESENT'],
    ['an unreadable list', '{"permissions":"datastore.entities.update"}', 200, 'IAM_UNREADABLE'],
    ['a duplicate key', '{"permissions":[],"permissions":["datastore.entities.delete"]}', 200, 'IAM_JSON_DUPLICATE_KEY'],
    ['a 403', '{}', 403, 'IAM_HTTP_403'],
  ])('refuses %s', async (_n, body, status, code) => {
    expect(await codeOf(checkProjectWritePermissions(fetchReturning(status, body).fn, TOKEN, ID))).toBe(code)
  })
})
