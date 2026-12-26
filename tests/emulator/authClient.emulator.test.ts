/**
 * What the client's session rules assume about the Firebase Auth SDK (PR-1c, G0),
 * checked with the real client SDK against the Auth emulator.
 *
 * Tokens are only ever compared. No assertion receives one, so a failure
 * cannot print it.
 *
 * What this cannot show: that production's token endpoint keeps the refresh
 * token (RR-5), IndexedDB or localStorage in a browser, two tabs, and anything
 * about a revoked session on production.
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 */

import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest'
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app'
import {
  GoogleAuthProvider, connectAuthEmulator, getIdTokenResult, initializeAuth, onIdTokenChanged,
  signInWithCredential, signOut, type Auth, type Persistence, type User,
} from 'firebase/auth'
import { verifyEmulators } from '../../scripts/emulatorProbe'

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
})

/** Storage the SDK thinks is the browser's, whose removal can be made to fail or wait */
const disk = {
  store: new Map<string, unknown>(),
  removals: 0,
  remove: 'ok' as 'ok' | 'reject' | 'wait',
  release: () => {},
}
class ControlledPersistence {
  static type = 'LOCAL' as const
  readonly type = 'LOCAL' as const
  readonly _shouldAllowMigration = false
  async _isAvailable() { return true }
  async _set(key: string, value: unknown) { disk.store.set(key, structuredClone(value)) }
  async _get(key: string) { return disk.store.get(key) ?? null }
  async _remove(key: string) {
    if (!key.includes(':authUser:')) { disk.store.delete(key); return }
    disk.removals++
    if (disk.remove === 'reject') throw new Error('storage refused the delete')
    if (disk.remove === 'wait') await new Promise<void>((resolve) => { disk.release = resolve })
    disk.store.delete(key)
  }
  _addListener() {}
  _removeListener() {}
}
const storedUsers = () => [...disk.store.keys()].filter(k => k.includes(':authUser:')).length

let app: FirebaseApp
let auth: Auth
function open() {
  app = initializeApp({ apiKey: 'demo-api-key', projectId: 'demo-streamhub' }, 'auth-client')
  auth = initializeAuth(app, { persistence: ControlledPersistence as unknown as Persistence })
  connectAuthEmulator(auth, `http://${authHost}`, { disableWarnings: true })
}
/** A document reload: the SDK starts again from what is stored */
async function reopen() {
  await deleteApp(app)
  open()
  await auth.authStateReady()
}

beforeEach(() => {
  Object.assign(disk, { store: new Map(), removals: 0, remove: 'ok', release: () => {} })
  open()
})
afterEach(async () => { await deleteApp(app) })

const google = (name: string) => GoogleAuthProvider.credential(JSON.stringify({
  sub: `google-${name}`, email: `${name}@demo.test`, email_verified: true, name: 'Synthetic',
}))
const signInAs = async (name: string) => (await signInWithCredential(auth, google(name))).user
const authTime = async (user: User, force = false) => Number((await getIdTokenResult(user, force)).claims.auth_time)

const second = () => Math.floor(Date.now() / 1000)
async function pastSecond(after: number) {
  while (second() <= after) await new Promise(r => setTimeout(r, 20))
}

describe('G0 — what a session looks like to the client', () => {
  it('G0-1, G0-3: a refresh is a new id token with the same auth_time and refresh token', async () => {
    const user = await signInAs('g0-refresh')
    const before = { token: await user.getIdToken(), refresh: user.refreshToken, at: await authTime(user) }
    await pastSecond(second())
    const at = await authTime(user, true)

    expect(await user.getIdToken() === before.token).toBe(false)
    expect(at).toBe(before.at)
    expect(user.refreshToken === before.refresh).toBe(true)
  })

  it('G0-2: signing in again in a later second is a new auth_time', async () => {
    const at = await authTime(await signInAs('g0-later'))
    await signOut(auth)
    await pastSecond(at)
    expect(await authTime(await signInAs('g0-later'))).toBeGreaterThan(at)
  })

  // Not what the plan hoped for: the emulator's refresh token names the account,
  // not the sign-in. So G0-3 passing here says nothing about production, and a
  // refresh token is only ever a hint (C1): same-second sign-ins are told apart
  // by the generation, which this tab counts itself.
  it('G0-4: the emulator hands the same refresh token to every sign-in of an account', async () => {
    let sameSecond = false
    for (let attempt = 0; attempt < 10 && !sameSecond; attempt++) {
      await pastSecond(second())
      const first = await signInAs('g0-same')
      const before = { at: await authTime(first), refresh: first.refreshToken }
      await signOut(auth)
      const again = await signInAs('g0-same')
      expect(again.refreshToken === before.refresh).toBe(true)
      sameSecond = await authTime(again) === before.at
      await signOut(auth)
      await pastSecond(second())
      expect((await signInAs('g0-same')).refreshToken === before.refresh).toBe(true)
    }
    // Two sign-ins one second cannot tell apart do happen
    expect(sameSecond).toBe(true)
  })
})

describe('G0-6 — sign-out when the browser cannot delete the session', () => {
  it('rejects with no event, forgets the user in memory, and keeps the session stored', async () => {
    const user = await signInAs('g0-reject')
    const events: (string | null)[] = []
    onIdTokenChanged(auth, u => events.push(u?.uid ?? null))
    await Promise.resolve()
    events.length = 0

    disk.remove = 'reject'
    await expect(signOut(auth)).rejects.toThrow('storage refused')
    expect(auth.currentUser).toBeNull()
    expect(events).toEqual([])
    expect(storedUsers()).toBe(1)

    // RR-2: a reload finds the session again
    await reopen()
    expect(auth.currentUser?.uid).toBe(user.uid)
  })

  it('a second sign-out deletes again, and then reports the null user', async () => {
    await signInAs('g0-again')
    const events: (string | null)[] = []
    disk.remove = 'reject'
    await expect(signOut(auth)).rejects.toThrow()
    onIdTokenChanged(auth, u => events.push(u?.uid ?? null))

    const removals = disk.removals
    disk.remove = 'ok'
    await signOut(auth)
    expect(disk.removals).toBe(removals + 1)
    expect(storedUsers()).toBe(0)
    await new Promise(r => setTimeout(r, 0))
    expect(events.at(-1)).toBeNull()
  })

  it('a slow delete holds back every later sign-in until it settles', async () => {
    await signInAs('g0-slow')
    const removals = disk.removals
    disk.remove = 'wait'
    const order: string[] = []
    const out = signOut(auth).then(() => order.push('signed out'))
    await expect.poll(() => disk.removals).toBe(removals + 1)
    const next = signInAs('g0-next').then(() => order.push('signed in'))
    await new Promise(r => setTimeout(r, 150))
    expect(order).toEqual([])

    disk.release()
    await Promise.all([out, next])
    expect(order).toEqual(['signed out', 'signed in'])
    expect(auth.currentUser?.email).toBe('g0-next@demo.test')
    expect(storedUsers()).toBe(1)
  })
})
