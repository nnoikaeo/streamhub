/**
 * `verifyIdToken` against the real firebase-admin SDK, offline: which failures
 * are the token's fault (401) and which mean we could not find out (503).
 *
 * The SDK reports a bad signature and a failed certificate download under one
 * code, told apart only by the message. These run the installed SDK, so an
 * upgrade that rewords one fails here. Google's certificates and the account
 * lookup are replaced; the decoding, the claim checks, the signature check and
 * the revocation comparison are the SDK's own. The key is made for this run.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, afterAll, type Mock } from 'vitest'
import { createSign, generateKeyPairSync } from 'node:crypto'
import { deleteApp, getApps } from 'firebase-admin/app'
import { getAuth, type Auth, type UserRecord } from 'firebase-admin/auth'
import { verifyIdToken, settleWithin, safeErrorCode, ensureAdminInitialized } from '../../server/utils/firebaseAdmin'

const PROJECT = 'synthetic-project'
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const other = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey

const b64 = (v: unknown) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url')
const now = () => Math.floor(Date.now() / 1000)

function token(claims: object = {}, header: object = {}, key = privateKey): string {
  const head = b64({ alg: 'RS256', typ: 'JWT', kid: 'k1', ...header })
  const body = b64({
    iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: 'uid_1',
    iat: now() - 60, exp: now() + 3000, auth_time: now() - 60, email: 'SENTINEL@sentinel.test', ...claims,
  })
  return `${head}.${body}.${createSign('RSA-SHA256').update(`${head}.${body}`).sign(key).toString('base64url')}`
}

interface Internals { idTokenVerifier: { signatureVerifier: { keyFetcher: { fetchPublicKeys: () => Promise<Record<string, string>> } } } }
let auth: Auth
let fetchKeys: Mock<() => Promise<Record<string, string>>>
let getUser: Mock<(uid: string) => Promise<UserRecord>>
const logged: string[] = []

beforeAll(() => {
  vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_KEY', JSON.stringify({ project_id: PROJECT, client_email: 'sa@sentinel.test', private_key: pem }))
  expect(ensureAdminInitialized()).toBe(true)
  auth = getAuth(getApps()[0]!)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await Promise.all(getApps().map(deleteApp))
})
beforeEach(() => {
  fetchKeys = vi.fn(async () => ({ k1: publicKey.export({ type: 'spki', format: 'pem' }).toString() }))
  ;(auth as unknown as Internals).idTokenVerifier.signatureVerifier.keyFetcher.fetchPublicKeys = () => fetchKeys()
  getUser = vi.fn(async () => ({ disabled: false }) as UserRecord)
  auth.getUser = (uid: string) => getUser(uid)
  logged.length = 0
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) })
  }
})
afterEach(() => {
  vi.useRealTimers()
  expect(logged.join('\n')).not.toMatch(/SENTINEL|sentinel\.test|eyJ/)
  vi.restoreAllMocks()
})

const refused = (code: string) => ({ ok: false, status: 401, code })
const unavailable = { ok: false, status: 503, code: 'AUTH_CHECK_UNAVAILABLE' }

describe('a good token', () => {
  it('T1 — the account is looked up only when asked to', async () => {
    expect(await verifyIdToken(token(), false)).toMatchObject({ ok: true, token: { uid: 'uid_1' } })
    expect(getUser).not.toHaveBeenCalled()
    expect(await verifyIdToken(token(), true)).toMatchObject({ ok: true, token: { uid: 'uid_1' } })
    expect(getUser).toHaveBeenCalledExactlyOnceWith('uid_1')
  })
  it('T1 — one SDK call, with the flag passed through', async () => {
    const spy = vi.spyOn(auth, 'verifyIdToken')
    const t = token()
    await verifyIdToken(t, true)
    expect(spy.mock.calls).toEqual([[t, true]])
  })
})

describe('T18 — the token is at fault: 401', () => {
  it.each([
    ['empty', () => ''],
    ['not a JWT', () => 'abc'],
    ['two segments', () => 'a.b'],
    ['a payload that is not JSON', () => `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64('{broken')}.x`],
    ['a payload that is an array', () => `${b64({ alg: 'RS256', typ: 'JWT', kid: 'k1' })}.${b64([1])}.x`],
    ['signed by somebody else', () => token({}, {}, other)],
    ['an unknown key id', () => token({}, { kid: 'k2' })],
    ['no key id', () => token({}, { kid: undefined })],
    ['another algorithm', () => token({}, { alg: 'HS256' })],
    ['unsigned, as the emulator issues', () => `${b64({ alg: 'none', typ: 'JWT' })}.${token().split('.')[1]}.`],
    ['another project', () => token({ aud: 'other' })],
    ['another issuer', () => token({ iss: 'https://evil.test' })],
    ['no subject', () => token({ sub: undefined })],
    ['an empty subject', () => token({ sub: '' })],
    ['a subject too long', () => token({ sub: 'x'.repeat(129) })],
    ['a custom token', () => token({ aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit' }, { kid: undefined })],
  ])('%s', async (_name, make) => {
    expect(await verifyIdToken(make(), true)).toEqual(refused('TOKEN_INVALID'))
    expect(getUser).not.toHaveBeenCalled()
  })

  it('expired', async () => {
    expect(await verifyIdToken(token({ exp: now() - 10 }), true)).toEqual(refused('TOKEN_EXPIRED'))
  })
})

describe('T3 — the account is at fault: 401, each with its own code', () => {
  it('revoked: signed in before validSince', async () => {
    getUser.mockResolvedValue({ disabled: false, tokensValidAfterTime: new Date().toUTCString() } as UserRecord)
    expect(await verifyIdToken(token({ auth_time: now() - 60 }), true)).toEqual(refused('TOKEN_REVOKED'))
    // The same token passes where the check is not asked for
    expect(await verifyIdToken(token({ auth_time: now() - 60 }), false)).toMatchObject({ ok: true })
  })
  it('disabled', async () => {
    getUser.mockResolvedValue({ disabled: true } as UserRecord)
    expect(await verifyIdToken(token(), true)).toEqual(refused('AUTH_USER_DISABLED'))
  })
  it('deleted', async () => {
    getUser.mockRejectedValue(Object.assign(new Error('SENTINEL'), { code: 'auth/user-not-found' }))
    expect(await verifyIdToken(token(), true)).toEqual(refused('AUTH_USER_NOT_FOUND'))
  })
})

describe('T17 — we could not find out: 503', () => {
  it('certificates cannot be downloaded — same SDK code as a bad signature', async () => {
    fetchKeys.mockRejectedValue(new Error('Error fetching public keys for Google certs: SENTINEL'))
    await expect(auth.verifyIdToken(token())).rejects.toMatchObject({ code: 'auth/argument-error' })
    expect(await verifyIdToken(token(), false)).toEqual(unavailable)
  })
  it.each(['app/network-error', 'app/network-timeout', 'auth/internal-error', 'auth/insufficient-permission', 'auth/invalid-credential', 'auth/argument-error', 'auth/something-new', undefined, 'toString'])(
    'the lookup fails with %s', async (code) => {
      getUser.mockRejectedValue(Object.assign(new Error('SENTINEL raw server response'), { code }))
      expect(await verifyIdToken(token(), true)).toEqual(unavailable)
    })
  it('no answer within 5 s', async () => {
    vi.useFakeTimers()
    getUser.mockImplementation(() => new Promise(() => {}))
    const pending = verifyIdToken(token(), true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await pending).toEqual(unavailable)
  })
})

describe('helpers', () => {
  it('settleWithin turns a synchronous throw into an error result', async () => {
    expect(await settleWithin(() => { throw new Error('x') }, 100)).toMatchObject({ state: 'error' })
  })
  it('safeErrorCode lets through provider codes only', () => {
    expect([{ code: 'auth/user-not-found' }, { code: 14 }, { code: 'a b@c.d' }, new Error('x'), null, 'auth/x'].map(safeErrorCode))
      .toEqual(['auth/user-not-found', 'grpc/14', 'unclassified', 'unclassified', 'unclassified', 'unclassified'])
  })
})
