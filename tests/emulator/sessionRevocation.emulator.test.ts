/**
 * Session revocation against the real Auth and Firestore emulators (PR-1b).
 *
 * E1: where exactly the SDK draws the line between `auth_time` and `validSince`.
 * E2: the whole path, through the real middleware, the real routes and the real
 *     Admin SDK init — nothing here sets `event.context.auth`.
 *
 * What this cannot show: that the server asks for the revocation check (against
 * an emulator the SDK always makes it — verifyToken.test.ts pins the flag), that
 * a refresh token stops working (the emulator does not check), token signatures,
 * and production IAM.
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import { createEvent, type H3Event } from 'h3'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { deleteApp, getApps } from 'firebase-admin/app'
import { getAuth, type Auth } from 'firebase-admin/auth'
import { Transaction, type Firestore } from 'firebase-admin/firestore'
import { verifyEmulators } from '../../scripts/emulatorProbe'
import { getAdminDb } from '../../server/utils/firestoreAdmin'
import { revokeUserTokens } from '../../server/utils/firebaseAdmin'
import middleware from '../../server/middleware/auth'
import putActive from '../../server/api/users/[uid]/active.put'
import retryRevoke from '../../server/api/users/[uid]/revoke-sessions.post'

// `nuxt dev` is the only place the emulators are allowed
vi.mock('../../server/utils/authRoutes', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/authRoutes')>(),
  isDevRuntime: () => true,
}))
// The real call, unless a case makes it fail
vi.mock('../../server/utils/firebaseAdmin', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../server/utils/firebaseAdmin')>()
  return { ...real, revokeUserTokens: vi.fn(real.revokeUserTokens) }
})

let db: Firestore
let auth: Auth
let authHost: string

beforeAll(async () => {
  const decision = decideEmulatorEnv({
    useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS,
    projectId: process.env.GCLOUD_PROJECT,
    firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
    authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (decision.mode !== 'emulator') {
    throw new Error(`Refusing to run: ${decision.mode === 'refuse' ? decision.reason : 'emulator mode is not set (run through npm run test:emulator)'}`)
  }
  const probe = await verifyEmulators(decision)
  if (!probe.ok) throw new Error(`Refusing to run: ${probe.reason} — start the emulators with: npm run emulators`)
  authHost = decision.authHost
  // The server's own init, not one made for the test
  db = getAdminDb()!
  expect(getApps().map(a => a.options.projectId)).toEqual([decision.projectId])
  auth = getAuth(getApps()[0]!)
})
afterAll(async () => { await Promise.all(getApps().map(deleteApp)) })

const runId = Date.now().toString(36)
let n = 0

async function signIn(email: string): Promise<{ uid: string, idToken: string }> {
  const google = JSON.stringify({ sub: `google-${email}`, email, email_verified: true, name: 'Synthetic' })
  const res = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo-api-key`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ requestUri: 'http://localhost', postBody: `id_token=${encodeURIComponent(google)}&providerId=google.com`, returnSecureToken: true }),
  })
  const body = await res.json() as { localId: string, idToken: string }
  return { uid: body.localId, idToken: body.idToken }
}

const second = () => Math.floor(Date.now() / 1000)
/** Until the clock is in a later second than `after` */
async function pastSecond(after: number) {
  while (second() <= after) await new Promise(r => setTimeout(r, 25))
}
const authTime = (idToken: string) =>
  (JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString()) as { auth_time: number }).auth_time
const validSince = async (uid: string) => new Date((await auth.getUser(uid)).tokensValidAfterTime!).getTime() / 1000

const bodies = new WeakMap<H3Event, unknown>()
const params = new WeakMap<H3Event, string>()
vi.stubGlobal('readBody', async (event: H3Event) => bodies.get(event))

interface Answer { status: number, code?: string, changed?: boolean, revoke?: { outcome: string }, warnings?: string[] }

/** One request: the middleware, then — if it lets it through — the handler */
async function request(method: string, url: string, idToken: string, handler?: (e: H3Event) => Promise<unknown>, body?: unknown): Promise<Answer> {
  const event = createEvent(
    { method, url, headers: { host: 'localhost', authorization: `Bearer ${idToken}` } } as unknown as IncomingMessage,
    { statusCode: 200 } as ServerResponse,
  )
  expect(event.context.auth).toBeUndefined()
  const refused = await middleware(event) as { code?: string } | undefined
  if (refused) return { status: event.node.res.statusCode, code: refused.code }
  if (!handler) return { status: 200 }
  bodies.set(event, body)
  params.set(event, url.split('/')[3]!)
  vi.mocked(getRouterParam).mockImplementation(e => params.get(e as H3Event))
  try {
    return { status: 200, ...await handler(event) as object }
  } catch (e: unknown) {
    return { status: getErrorStatus(e) ?? -1, ...(e as { data?: object }).data }
  }
}
const setActive = (uid: string, isActive: boolean, by = admin.idToken) =>
  request('PUT', `/api/users/${uid}/active`, by, putActive, { isActive })
const endSessions = (uid: string, by = admin.idToken) => request('POST', `/api/users/${uid}/revoke-sessions`, by, retryRevoke)
/** A checked route, as far as the middleware goes */
const uses = (idToken: string) => request('POST', '/api/embed/request', idToken)
const audits = async (uid: string) =>
  (await db.collection('audit-log').where('metadata.uid', '==', uid).get()).docs.map(d => d.get('action') as string).sort()

let admin: { uid: string, idToken: string }
let target: { uid: string, idToken: string, email: string }

beforeEach(async () => {
  vi.mocked(revokeUserTokens).mockClear()
  const p = `qa1b.${runId}.${++n}`
  const email = `${p}.target@demo.test`
  admin = await signIn(`${p}.admin@demo.test`)
  target = { ...await signIn(email), email }
  const profile = (uid: string, role: string) => ({ uid, email: 'synthetic@demo.test', role, company: 'STTH', groups: [], isActive: true })
  await db.doc(`users/${admin.uid}`).set(profile(admin.uid, 'admin'))
  await db.doc(`users/${target.uid}`).set(profile(target.uid, 'user'))
})

describe('E1 — auth_time against validSince, in whole seconds', () => {
  it('T12/T27 before: refused · T26 the same second: accepted · after: accepted', async () => {
    await auth.revokeRefreshTokens(target.uid)
    const line = await validSince(target.uid)
    /** Emulator tokens are unsigned, so `auth_time` can be put exactly where the case needs it */
    const at = (auth_time: number) => {
      const claims = JSON.parse(Buffer.from(target.idToken.split('.')[1]!, 'base64url').toString()) as object
      const part = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url')
      return `${part({ alg: 'none', typ: 'JWT' })}.${part({ ...claims, auth_time })}.`
    }
    expect(await uses(at(line - 1))).toEqual({ status: 401, code: 'TOKEN_REVOKED' })
    expect(await uses(at(line))).toEqual({ status: 200 })
    expect(await uses(at(line + 1))).toEqual({ status: 200 })
  })
})

describe('E2 — through the middleware and the routes', () => {
  it('T13/T16 — off: the old token is refused; back on: still refused; a new sign-in works', async () => {
    expect(await uses(target.idToken)).toEqual({ status: 200 })

    // The revoke must fall in a later second than the sign-in, or E1's middle case applies
    await pastSecond(authTime(target.idToken))
    expect(await setActive(target.uid, false)).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' }, warnings: [] })
    expect(await validSince(target.uid)).toBeGreaterThan(authTime(target.idToken))
    expect(await uses(target.idToken)).toEqual({ status: 401, code: 'TOKEN_REVOKED' })

    expect(await setActive(target.uid, true)).toMatchObject({ status: 200, changed: true })
    expect(await uses(target.idToken)).toEqual({ status: 401, code: 'TOKEN_REVOKED' })

    await pastSecond(await validSince(target.uid))
    const again = await signIn(target.email)
    expect(again.uid).toBe(target.uid)
    expect(await uses(again.idToken)).toEqual({ status: 200 })
    // T38 — too late to retry, and asking does the new session no harm
    expect(await endSessions(target.uid)).toEqual({ status: 409, code: 'ACCOUNT_NOT_DISABLED' })
    expect(await uses(again.idToken)).toEqual({ status: 200 })

    expect(await audits(target.uid)).toEqual(['ACTIVATE_USER', 'DEACTIVATE_USER', 'REVOKE_SESSIONS'])
  })

  it('T7 — signing in again while the account is off: the retry ends that session too', async () => {
    await setActive(target.uid, false)
    await pastSecond(await validSince(target.uid))
    const sneaky = await signIn(target.email)
    expect(await uses(sneaky.idToken)).toEqual({ status: 200 }) // the token is valid; the account is not — handlers refuse it
    await pastSecond(authTime(sneaky.idToken))
    expect(await endSessions(target.uid)).toMatchObject({ status: 200, revoke: { outcome: 'revoked' } })
    expect(await uses(sneaky.idToken)).toEqual({ status: 401, code: 'TOKEN_REVOKED' })
  })

  it('T8 — retries at the same time all succeed, one entry each', async () => {
    await setActive(target.uid, false)
    const all = await Promise.all([1, 2, 3].map(() => endSessions(target.uid)))
    expect(all.map(r => r.status)).toEqual([200, 200, 200])
    expect((await audits(target.uid)).filter(a => a === 'REVOKE_SESSIONS')).toHaveLength(4)
  })

  // The accepted risk of OD-9, case 2. If this ever fails the behaviour got
  // better: update the recovery steps, do not loosen the test.
  it('T50 — a failed revoke followed by turning the account on: the OLD session works again', async () => {
    vi.mocked(revokeUserTokens).mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'app/network-error' }))
    await pastSecond(authTime(target.idToken))
    expect(await setActive(target.uid, false)).toMatchObject({ status: 200, revoke: { outcome: 'unknown' }, warnings: ['SESSION_REVOKE_FAILED'] })
    await setActive(target.uid, true)
    expect(await uses(target.idToken)).toEqual({ status: 200 })

    // The way out: off, sessions ended, then on
    expect(await setActive(target.uid, false)).toMatchObject({ revoke: { outcome: 'revoked' } })
    await setActive(target.uid, true)
    expect(await uses(target.idToken)).toEqual({ status: 401, code: 'TOKEN_REVOKED' })
  })

  it('an admin who turns themself off is out at once', async () => {
    await pastSecond(authTime(admin.idToken))
    expect(await setActive(admin.uid, false)).toMatchObject({ status: 200, revoke: { outcome: 'revoked' } })
    expect(await setActive(target.uid, false)).toEqual({ status: 401, code: 'TOKEN_REVOKED' })
  })

  it('T39 — a profile with no Auth account', async () => {
    await auth.deleteUser(target.uid)
    expect(await setActive(target.uid, false)).toMatchObject({ status: 200, revoke: { outcome: 'auth-user-not-found' }, warnings: [] })
    expect(await uses(target.idToken)).toEqual({ status: 401, code: 'AUTH_USER_NOT_FOUND' })
  })

  it('T3 — an Auth account disabled in Firebase itself', async () => {
    await auth.updateUser(target.uid, { disabled: true })
    expect(await uses(target.idToken)).toEqual({ status: 401, code: 'AUTH_USER_DISABLED' })
  })
})

describe('T45 — a lost commit answer, with the real SDK deciding to run the callback again', () => {
  /** The next commit ends in UNAVAILABLE, after or instead of being applied */
  function loseNextAnswer(applied: boolean) {
    const proto = Transaction.prototype as unknown as { commit: () => Promise<void> }
    const real = proto.commit
    let calls = 0
    vi.spyOn(proto, 'commit').mockImplementation(async function (this: unknown) {
      calls++
      if (calls === 1 && !applied) throw Object.assign(new Error('lost'), { code: 14 })
      await real.call(this)
      if (calls === 1) throw Object.assign(new Error('lost'), { code: 14 })
    })
    return () => { vi.mocked(proto.commit).mockRestore(); return calls }
  }

  it.each([['applied', true], ['not applied', false]])('%s: one change, one entry, one revoke', async (_name, applied) => {
    const restore = loseNextAnswer(applied)
    const res = await setActive(target.uid, false)
    expect(restore()).toBe(2)
    expect(res).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' } })
    expect(revokeUserTokens).toHaveBeenCalledTimes(1)
    expect(await audits(target.uid)).toEqual(['DEACTIVATE_USER', 'REVOKE_SESSIONS'])
  })

  it('applied, on the admin\'s own account: not a 403', async () => {
    const restore = loseNextAnswer(true)
    const res = await setActive(admin.uid, false)
    restore()
    expect(res).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' } })
    expect(await audits(admin.uid)).toEqual(['DEACTIVATE_USER', 'REVOKE_SESSIONS'])
  })
})
