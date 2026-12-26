/**
 * server/middleware/auth.ts itself — authMiddleware.test.ts covers only its
 * route lists. A real h3 event goes in; what matters is the status and code out,
 * whether a caller was set, and what the SDK was asked.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createEvent } from 'h3'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { verifyIdToken, type TokenVerification } from '../../server/utils/firebaseAdmin'
import middleware from '../../server/middleware/auth'

let dev = false
let firestoreMode = true
vi.mock('../../server/utils/firebaseAdmin', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/firebaseAdmin')>(),
  verifyIdToken: vi.fn(),
}))
vi.mock('../../server/utils/firestoreAdmin', () => ({ isFirestoreMode: () => firestoreMode, getAdminDb: () => null }))
vi.mock('../../server/utils/authRoutes', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/authRoutes')>(),
  isDevRuntime: () => dev,
}))

const verify = vi.mocked(verifyIdToken)
const good = { ok: true, token: { uid: 'real', email: 'r@sentinel.test', email_verified: true } } as unknown as TokenVerification
const fail = (status: 401 | 503, code: string) => ({ ok: false, status, code }) as TokenVerification

async function send(method: string, url: string, authorization?: string) {
  const headers = { host: 'localhost', ...(authorization === undefined ? {} : { authorization }) }
  const event = createEvent({ method, url, headers } as unknown as IncomingMessage, { statusCode: 200 } as ServerResponse)
  const body = await middleware(event) as { code?: string, success?: boolean, message?: string } | undefined
  // `undefined` lets the request through to its handler
  return { passed: body === undefined, status: event.node.res.statusCode, code: body?.code, message: body?.message, auth: event.context.auth }
}

const MODES = {
  production: () => { dev = false; firestoreMode = true },
  'dev, Firestore mode': () => { dev = true; firestoreMode = true },
  'dev, JSON mode': () => { dev = true; firestoreMode = false },
}

beforeEach(() => {
  MODES.production()
  verify.mockReset().mockResolvedValue(good)
  for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation(() => {})
})
afterEach(() => { vi.restoreAllMocks() })

describe.each(Object.keys(MODES) as (keyof typeof MODES)[])('%s', (mode) => {
  beforeEach(() => MODES[mode]())

  it('a good token names the caller; ?uid= does not', async () => {
    expect(await send('GET', '/api/audit?uid=victim', 'Bearer t')).toMatchObject({
      passed: true, auth: { uid: 'real', email: 'r@sentinel.test', emailVerified: true },
    })
  })

  // T19, T41 (no credentials answers AUTH_CHECK_UNAVAILABLE), T3, T17
  it.each([
    [401, 'TOKEN_INVALID'], [401, 'TOKEN_EXPIRED'], [401, 'TOKEN_REVOKED'], [401, 'AUTH_USER_DISABLED'], [401, 'AUTH_USER_NOT_FOUND'],
    [503, 'AUTH_CHECK_UNAVAILABLE'],
  ] as const)('%i %s: the handler does not run and ?uid= is no way round it', async (status, code) => {
    verify.mockResolvedValue(fail(status, code))
    for (const [method, url] of [['PUT', '/api/users/x/active?uid=admin'], ['GET', '/api/mock/users?uid=admin'], ['POST', '/api/embed/request?uid=admin']] as const) {
      expect(await send(method, url, 'Bearer t')).toMatchObject({ passed: false, status, code, auth: undefined })
    }
  })

  it('T1/T2 — asks the SDK for the live check, except on the exempt route', async () => {
    await send('PUT', '/api/users/x/active', 'Bearer t1')
    await send('POST', '/api/invitations/check', 'Bearer t2')
    await send('GET', '/api/invitations/check?token=x', 'Bearer t3')
    await send('GET', '/api/mock/users', 'Bearer t4')
    expect(verify.mock.calls).toEqual([['t1', true], ['t2', true], ['t3', false], ['t4', false]])
  })

  // R6
  it.each(['', ' ', 'Bearer', 'Basic abc', 'bearer t', 'Token t'])('an Authorization header of %j is refused, not ignored', async (header) => {
    expect(await send('GET', '/api/mock/users?uid=admin', header)).toMatchObject({ passed: false, status: 401, code: 'AUTH_MISSING', auth: undefined })
    expect(verify).not.toHaveBeenCalled()
  })

  it('no header on a production route: 401, whatever ?uid= says', async () => {
    for (const [method, path] of [['GET', '/api/audit'], ['GET', '/api/health'], ['POST', '/api/invitations'], ['PUT', '/api/users/x/active'], ['POST', '/api/users/x/revoke-sessions'], ['GET', '/api/embed/request']] as const) {
      expect(await send(method, `${path}?uid=admin`)).toMatchObject({
        passed: false, status: 401, code: 'AUTH_MISSING', message: 'Missing or invalid Authorization header', auth: undefined,
      })
    }
  })

  it('public and unprotected routes pass untouched', async () => {
    for (const url of ['/api/livez', '/api/invitations/verify?token=x', '/api/embed/abc', '/dashboard']) {
      expect(await send('GET', url, 'Bearer broken')).toMatchObject({ passed: true, auth: undefined })
    }
    expect(verify).not.toHaveBeenCalled()
  })
})

describe('T49 — ?uid= without a header', () => {
  const FALLBACK = [['GET', '/api/mock/users'], ['PUT', '/api/mock/users/x'], ['POST', '/api/embed/request']] as const

  it('works in local JSON mode, on the routes the JSON client uses it for', async () => {
    MODES['dev, JSON mode']()
    for (const [method, path] of FALLBACK) {
      expect(await send(method, `${path}?uid=dev1`)).toMatchObject({ passed: true, auth: { uid: 'dev1', email: null, devMode: true } })
    }
    // No uid either: the mock handlers answer that themselves
    expect(await send('GET', '/api/mock/users')).toMatchObject({ passed: true, auth: undefined })
    expect(await send('GET', '/api/mock/users?uid=a&uid=b')).toMatchObject({ passed: true, auth: undefined })
  })

  it.each(['production', 'dev, Firestore mode'] as const)('T48 — nowhere in %s', async (mode) => {
    MODES[mode]()
    for (const [method, path] of FALLBACK) {
      expect(await send(method, `${path}?uid=dev1`)).toMatchObject({ passed: false, status: 401, code: 'AUTH_MISSING', auth: undefined })
    }
  })
})
