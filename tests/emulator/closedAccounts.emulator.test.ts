/**
 * E4-T offline: the readings scripts/accountEvidence/closedAccounts.ts weighs,
 * taken from the real Admin SDK against the Auth and Firestore emulators.
 *
 * [observed] is what this emulator does. It is no evidence about Firebase: the
 * emulator signs nothing, its clock is this computer's, no token gets old here,
 * and nobody waits 65 minutes. The result can only be "synthetic-only" or "hold".
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteApp, initializeApp, type App } from 'firebase-admin/app'
import { getAuth, type Auth } from 'firebase-admin/auth'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { REOPENING, assessRound, type AccountReadings, type Round } from '../../scripts/accountEvidence/closedAccounts'
import { verifyEmulators } from '../../scripts/emulatorProbe'

let app: App
let auth: Auth
let db: Firestore
let hosts: { auth: string, firestore: string, project: string }

beforeAll(async () => {
  const decision = decideEmulatorEnv({
    useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS, projectId: process.env.GCLOUD_PROJECT,
    firestoreHost: process.env.FIRESTORE_EMULATOR_HOST, authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (decision.mode !== 'emulator') throw new Error('Refusing to run: emulator mode is not set (run through npm run test:emulator)')
  const probe = await verifyEmulators(decision)
  if (!probe.ok) throw new Error(`Refusing to run: ${probe.reason} — start the emulators with: npm run emulators`)
  hosts = { auth: decision.authHost, firestore: decision.firestoreHost, project: decision.projectId }
  app = initializeApp({ projectId: decision.projectId }, 'closed-accounts')
  auth = getAuth(app)
  db = getFirestore(app)
})
afterAll(async () => { if (app) await deleteApp(app) })

const runId = Date.now().toString(36)
const post = async (url: string, body: object) => {
  const res = await fetch(`http://${hosts.auth}/${url}?key=demo-api-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json() as Record<string, string> & { error?: { message: string } } }
}
async function signIn(name: string) {
  const email = `${name}-${runId}@example.com`
  const google = JSON.stringify({ sub: `google-${email}`, email, email_verified: true })
  return post('identitytoolkit.googleapis.com/v1/accounts:signInWithIdp', { postBody: `id_token=${encodeURIComponent(google)}&providerId=google.com`, requestUri: 'http://localhost', returnSecureToken: true })
}
const refresh = (refreshToken: string) => post('securetoken.googleapis.com/v1/token', { grant_type: 'refresh_token', refresh_token: refreshToken })
/** One read through the rules the emulator was started with: firestore.rules */
const readAs = async (idToken: string, path: string) =>
  (await fetch(`http://${hosts.firestore}/v1/projects/${hosts.project}/databases/(default)/documents/${path}`, { headers: { authorization: `Bearer ${idToken}` } })).status
const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

async function person(name: string) {
  const { body } = await signIn(name)
  const uid = body.localId!
  await db.doc(`users/${uid}`).set({ email: `${name}@example.com`, role: 'user', isActive: true, company: 'STTH', groups: [] })
  await db.doc(`dashboards/e4t-${runId}`).set({ name: 'made up', folderId: 'none' })
  return { uid, idToken: body.idToken!, refreshToken: body.refreshToken! }
}
async function turnOff(uid: string) {
  await db.doc(`users/${uid}`).update({ isActive: false })
  await auth.updateUser(uid, { disabled: true })
}
// As in sessionRevocation.emulator.test.ts: both are whole seconds, and a token of the same second is not revoked
const authTime = (idToken: string) =>
  (JSON.parse(Buffer.from(idToken.split('.')[1]!, 'base64url').toString()) as { auth_time: number }).auth_time
const validSince = async (uid: string) => Date.parse((await auth.getUser(uid)).tokensValidAfterTime!) / 1000
/** Revokes, and shows that the token is from before the line Auth draws */
async function revokeAfter({ uid, idToken }: { uid: string, idToken: string }) {
  while (Math.floor(Date.now() / 1000) <= authTime(idToken)) await wait(25)
  await auth.revokeRefreshTokens(uid)
  expect(await validSince(uid)).toBeGreaterThan(authTime(idToken))
}
async function read(uid: string) {
  const [profile, user] = [await db.doc(`users/${uid}`).get(), await auth.getUser(uid)]
  const readAt = new Date().toISOString()
  return { flags: { isActive: profile.get('isActive') as unknown, authDisabled: user.disabled as unknown, readAt }, lastRefresh: { value: user.metadata.lastRefreshTime ?? null, readAt } }
}

describe('what the Admin SDK reports about an account', () => {
  it('[observed] signing in and refreshing both move lastRefreshTime, which has whole seconds', async () => {
    const p = await person('refresh')
    const before = (await read(p.uid)).lastRefresh.value
    expect(before).toMatch(/^\w{3}, \d\d \w{3} \d{4} \d\d:\d\d:\d\d GMT$/)
    await wait(1100)
    expect((await refresh(p.refreshToken)).status).toBe(200)
    expect(Date.parse((await read(p.uid)).lastRefresh.value!)).toBeGreaterThan(Date.parse(before!))
  })

  it('[observed] an account that is off gets no token, by refreshing or by signing in, and its time stays', async () => {
    const p = await person('off')
    await turnOff(p.uid)
    const { flags, lastRefresh } = await read(p.uid)
    expect(flags).toMatchObject({ isActive: false, authDisabled: true })
    await wait(1100)
    expect((await refresh(p.refreshToken)).body.error?.message).toBe('USER_DISABLED')
    expect((await signIn('off')).body.error?.message).toBe('USER_DISABLED')
    expect((await read(p.uid)).lastRefresh.value).toBe(lastRefresh.value)
  })

  // Since KR-1 the rules look at `isActive`, so a closed profile stops the token it already has. They never ask
  // Auth: where the profile is active, a token from before the closing still reads until it expires. That is why
  // the wait and the proof of this file stay
  it.each<[string, (p: { uid: string, idToken: string }) => Promise<unknown>, number]>([
    ['nothing was turned off', async () => {}, 200],
    ['only the profile is off', ({ uid }) => db.doc(`users/${uid}`).update({ isActive: false }), 403],
    ['only Auth is disabled', ({ uid }) => auth.updateUser(uid, { disabled: true }), 200],
    ['the sessions are revoked and nothing else', revokeAfter, 200],
    ['the profile and Auth are both off', ({ uid }) => turnOff(uid), 403],
  ])('under firestore.rules, the token from before, when %s', async (when, change, status) => {
    const p = await person(`old-token-${when.replace(/\W+/g, '-').toLowerCase()}`)
    expect(await readAs(p.idToken, `dashboards/e4t-${runId}`)).toBe(200)
    await change(p)
    expect(await readAs(p.idToken, `dashboards/e4t-${runId}`)).toBe(status)
    expect(await readAs(p.idToken, `users/${p.uid}`)).toBe(200)
  })

  it('under firestore.rules, the same token reads again once the account is turned back on, although it was revoked', async () => {
    const p = await person('old-token-back')
    await turnOff(p.uid)
    await revokeAfter(p)
    expect(await readAs(p.idToken, `dashboards/e4t-${runId}`)).toBe(403)
    await auth.updateUser(p.uid, { disabled: false })
    await db.doc(`users/${p.uid}`).update({ isActive: true })
    expect(await validSince(p.uid)).toBeGreaterThan(authTime(p.idToken))
    expect(await readAs(p.idToken, `dashboards/e4t-${runId}`)).toBe(200)
  })

  it('turned on and off again, the account shows a token after the first closing', async () => {
    const p = await person('reopened')
    await turnOff(p.uid)
    const closed = (await read(p.uid)).flags
    await auth.updateUser(p.uid, { disabled: false })
    await wait(1100)
    expect((await refresh(p.refreshToken)).status).toBe(200)
    await auth.updateUser(p.uid, { disabled: true })
    const again = await read(p.uid)
    const result = assessRound(round([{ account: 'a', closed, again: again.flags, lastRefresh: again.lastRefresh, history: { changes: [], readAt: again.flags.readAt } }]))
    expect(result).toMatchObject({ decision: 'hold', verdict: 'FAIL' })
    expect(result.accounts[0]!.reasons).toContain('TOKEN_AFTER_CLOSING')
  })
})

function round(accounts: AccountReadings[], assessedAt = new Date().toISOString()): Round {
  return {
    environment: 'emulator', assessedAt, accounts, accountsComplete: { shown: true, readAt: assessedAt },
    blocked: Object.fromEntries(REOPENING.map(way => [way, { since: '2020-01-01T00:00:00Z', readAt: assessedAt }])) as Round['blocked'],
    listener: { environment: 'emulator', result: 'ended', at: '2020-01-01T00:00:00Z' }, rules: { state: 'emergency', readAt: assessedAt }, api: { state: 'closed', readAt: assessedAt },
  }
}

describe('the readings, weighed', () => {
  it('read again at once: too early. The same readings dated 66 minutes later: the logic is satisfied, and only the logic', async () => {
    const p = await person('weighed')
    await wait(1100)
    await turnOff(p.uid)
    const closed = (await read(p.uid)).flags
    const again = await read(p.uid)
    const now = assessRound(round([{ account: 'a', closed, again: again.flags, lastRefresh: again.lastRefresh, history: { changes: [], readAt: again.flags.readAt } }]))
    expect(now).toMatchObject({ decision: 'hold', verdict: 'UNKNOWN' })
    expect(now.accounts[0]!.reasons).toEqual(['READ_TOO_EARLY'])

    const later = new Date(Date.parse(closed.readAt) + 66 * 60_000).toISOString()
    const dated = assessRound(round([{ account: 'a', closed, again: { ...again.flags, readAt: later }, lastRefresh: { ...again.lastRefresh, readAt: later }, history: { changes: [], readAt: later } }], later))
    expect(dated).toMatchObject({ verdict: 'UNKNOWN', decision: 'synthetic-only', reasons: ['NOT_REAL'] })
  })
})
