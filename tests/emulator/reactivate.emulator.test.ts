/**
 * POST /api/invitations/reactivate against the real Firestore emulator (#538).
 *
 * The unit tests (tests/server/invitationRoutes.test.ts) pin the same rules on
 * an in-memory fake whose transactions only *imitate* Firestore's. These run
 * the handler on real Firestore transactions — real contention, real retries,
 * a real commit rejected by the server — and check, for every request, the
 * response, the account's final state, its group memberships and how many
 * audit entries it left.
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 * Refuses to start unless the project is demo-* and both hosts are loopback
 * and answer as the emulators (the same guards as `seed:emulator`). Every doc
 * it writes is named after one run id, so it never touches the seeded accounts
 * and two runs never collide; the emulator is thrown away anyway.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import type { H3Event } from 'h3'
import { initializeApp, deleteApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore, type Transaction, type DocumentReference } from 'firebase-admin/firestore'
import { verifyEmulators } from '../../scripts/emulatorProbe'
import reactivateHandler from '../../server/api/invitations/reactivate.post'
import activeHandler from '../../server/api/users/[uid]/active.put'

/** What the routes get from getAdminDb() — swapped per test to inject a fault */
let routeDb: Firestore

// Only the instance is swapped; the query helpers stay real
vi.mock('../../server/utils/firestoreAdmin', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/firestoreAdmin')>(),
  isFirestoreMode: () => true,
  getAdminDb: () => routeDb,
}))

let app: App
let db: Firestore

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

  app = initializeApp({ projectId: decision.projectId }, 'reactivate-emulator-test')
  db = getFirestore(app)
})

afterAll(async () => {
  if (app) await deleteApp(app)
})

// ── fixtures ────────────────────────────────────────────────────────────────

const runId = Date.now().toString(36)
let n = 0
/** Ids and the target address for one test — nothing shared between tests */
let ids: { admin: string, admin2: string, target: string, email: string, groupA: string, groupB: string }

beforeEach(async () => {
  n++
  const p = `qa538_${runId}_${n}`
  ids = {
    admin: `${p}_admin`,
    admin2: `${p}_admin2`,
    target: `${p}_target`,
    email: `qa538.${runId}.${n}@gmail.com`,
    groupA: `${p}_groupA`,
    groupB: `${p}_groupB`,
  }
  const now = new Date().toISOString()
  const user = (uid: string, email: string, role: string, isActive: boolean, groups: string[] = []) =>
    ({ uid, email, firstName: uid, lastName: '', role, company: 'STTH', groups, isActive, createdAt: now, updatedAt: now })

  const batch = db.batch()
  batch.set(db.collection('users').doc(ids.admin), user(ids.admin, `${ids.admin}@example.test`, 'admin', true))
  batch.set(db.collection('users').doc(ids.admin2), user(ids.admin2, `${ids.admin2}@example.test`, 'admin', true))
  // Disabled while still named in groupB — reactivating into groupA must move it
  batch.set(db.collection('users').doc(ids.target), user(ids.target, ids.email, 'user', false, [ids.groupB]))
  batch.set(db.collection('groups').doc(ids.groupA), { name: 'A', members: [] })
  batch.set(db.collection('groups').doc(ids.groupB), { name: 'B', members: [ids.target] })
  await batch.commit()

  routeDb = db
})

/** Each event carries its own body: concurrent requests must not share one stub */
const bodies = new WeakMap<H3Event, unknown>()
vi.stubGlobal('readBody', vi.fn(async (event: H3Event) => bodies.get(event)))

function makeEvent(uid: string, body: unknown): H3Event {
  const auth = { uid, email: `${uid}@example.test`, emailVerified: true, name: 'Google Name', picture: null }
  const event = { context: { auth }, node: { req: {}, res: {} } } as unknown as H3Event
  bodies.set(event, body)
  return event
}

const reactivateBody = () => ({ email: ids.email, role: 'user', company: 'STTH', groups: [ids.groupA] })

function reactivate(actor: string, body: unknown = reactivateBody()) {
  return settle(reactivateHandler(makeEvent(actor, body)))
}

async function settle(p: Promise<unknown>): Promise<{ status: number | 'ok', body?: unknown }> {
  try {
    return { status: 'ok', body: await p }
  } catch (e: unknown) {
    return { status: getErrorStatus(e) ?? -1 }
  }
}

async function target() {
  return (await db.collection('users').doc(ids.target).get()).data()!
}
async function members(group: string) {
  return (await db.collection('groups').doc(group).get()).get('members') as string[]
}
/** Every audit entry about the target account, from either route */
async function audits() {
  const snap = await db.collection('audit-log').where('metadata.uid', '==', ids.target).get()
  return snap.docs.map(d => d.data())
}

async function expectUntouched() {
  expect((await target()).isActive).toBe(false)
  expect(await members(ids.groupA)).toEqual([])
  expect(await members(ids.groupB)).toEqual([ids.target])
  expect(await audits()).toHaveLength(0)
}

/**
 * The real Firestore, with its transactions intercepted: `before` runs after
 * the request has passed requireActiveAdmin and right before the transaction
 * starts; `wrapTx` sees every transaction handle the route is given.
 */
function interceptTransactions(hooks: { before?: () => Promise<void>, wrapTx?: (tx: Transaction) => Transaction }): Firestore {
  return new Proxy(db, {
    get(t, prop) {
      if (prop === 'runTransaction') {
        return async <T>(fn: (tx: Transaction) => Promise<T>) => {
          await hooks.before?.()
          return t.runTransaction(tx => fn(hooks.wrapTx ? hooks.wrapTx(tx) : tx))
        }
      }
      const value: unknown = Reflect.get(t, prop, t)
      return typeof value === 'function' ? value.bind(t) : value
    },
  })
}

// ── tests ───────────────────────────────────────────────────────────────────

describe('reactivate on the Firestore emulator', () => {
  it('reactivates: same response shape, groups mirrored, one REACTIVATE_USER entry', async () => {
    const res = await reactivate(ids.admin)

    expect(res.status).toBe('ok')
    expect(res.body).toMatchObject({
      success: true,
      data: { id: ids.target, uid: ids.target, email: ids.email, isActive: true, role: 'user', company: 'STTH', groups: [ids.groupA] },
    })
    expect(await target()).toMatchObject({ isActive: true, groups: [ids.groupA] })
    expect(await members(ids.groupA)).toEqual([ids.target])
    expect(await members(ids.groupB)).toEqual([])
    const entries = await audits()
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      action: 'REACTIVATE_USER',
      performedBy: ids.admin,
      target: ids.email,
      metadata: { uid: ids.target, role: 'user', company: 'STTH', before: false, after: true },
    })
  })

  it('five concurrent reactivates of one address: one succeeds, four 404, one audit', async () => {
    const results = await Promise.all([0, 1, 2, 3, 4].map(i => reactivate(i % 2 ? ids.admin2 : ids.admin)))
    const statuses = results.map(r => r.status)

    expect(statuses.filter(s => s === 'ok')).toHaveLength(1)
    expect(statuses.filter(s => s === 404)).toHaveLength(4)
    expect((await target()).isActive).toBe(true)
    expect(await members(ids.groupA)).toEqual([ids.target])
    expect(await members(ids.groupB)).toEqual([])
    expect(await audits()).toHaveLength(1)
  })

  it('a reactivate racing the status switch: the account comes back once, with one audit', async () => {
    vi.mocked(getRouterParam).mockReturnValue(ids.target)
    const [react, sw] = await Promise.all([
      reactivate(ids.admin),
      settle(activeHandler(makeEvent(ids.admin2, { isActive: true }))),
    ])

    // Whichever commits first changes the account; the other finds it on —
    // reactivate answers 404, the switch answers changed: false
    expect((await target()).isActive).toBe(true)
    const entries = await audits()
    expect(entries).toHaveLength(1)
    if (entries[0]!.action === 'REACTIVATE_USER') {
      expect(react.status).toBe('ok')
      expect(sw).toMatchObject({ status: 'ok', body: { changed: false } })
    } else {
      expect(entries[0]!.action).toBe('ACTIVATE_USER')
      expect(react.status).toBe(404)
      expect(sw).toMatchObject({ status: 'ok', body: { changed: true } })
    }
  })

  it('an actor disabled after the up-front check gets 403, with nothing written', async () => {
    routeDb = interceptTransactions({
      before: async () => { await db.collection('users').doc(ids.admin).update({ isActive: false }) },
    })
    const res = await reactivate(ids.admin)

    expect(res.status).toBe(403)
    await expectUntouched()
  })

  it('an actor demoted after the up-front check gets 403, with nothing written', async () => {
    routeDb = interceptTransactions({
      before: async () => { await db.collection('users').doc(ids.admin).update({ role: 'moderator' }) },
    })
    const res = await reactivate(ids.admin)

    expect(res.status).toBe(403)
    await expectUntouched()
  })

  it('an actor disabled concurrently: either reactivated with its audit, or 403 with nothing', async () => {
    const [res] = await Promise.all([
      reactivate(ids.admin),
      db.collection('users').doc(ids.admin).update({ isActive: false }),
    ])

    if (res.status === 'ok') {
      expect((await target()).isActive).toBe(true)
      expect(await audits()).toHaveLength(1)
    } else {
      expect(res.status).toBe(403)
      await expectUntouched()
    }
  })

  it('a commit the server rejects leaves the account disabled, the groups as they were and no audit', async () => {
    // The audit doc is made too big to store (> 1 MiB), so Firestore refuses
    // the commit itself, after the user and group updates were queued with it
    routeDb = interceptTransactions({
      wrapTx: tx => new Proxy(tx, {
        get(t, prop) {
          if (prop === 'set') {
            return (ref: DocumentReference, data: Record<string, unknown>) =>
              t.set(ref, ref.parent.id === 'audit-log' ? { ...data, padding: 'x'.repeat(1_100_000) } : data)
          }
          const value: unknown = Reflect.get(t, prop, t)
          return typeof value === 'function' ? value.bind(t) : value
        },
      }),
    })
    const res = await reactivate(ids.admin)

    expect(res.status).toBe(500)
    await expectUntouched()
  })

  it('an account that is already active: 404, nothing written', async () => {
    await db.collection('users').doc(ids.target).update({ isActive: true })
    const res = await reactivate(ids.admin)

    expect(res.status).toBe(404)
    expect(await members(ids.groupB)).toEqual([ids.target])
    expect(await audits()).toHaveLength(0)
  })
})
