/**
 * The effective-access audit's Firestore adapter on the real emulator
 * (P0-1 PR-0c).
 *
 * The unit tests run the adapter on a fake. This checks what only real
 * Firestore can: that `select()` really drops the fields it does not name
 * (embed URLs, emails, names), that `select()` with no field still lists a
 * collection, that the read stats match the documents returned, and that the report
 * built from emulator reads equals the one built in memory from the same data.
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 * Same guards as the other emulator tests: demo-* project, loopback hosts that
 * answer as the emulators. The synthetic data goes into a database of its
 * own, named after this run, so the default database — where seed:emulator
 * keeps the manual-test accounts — is never read or touched.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { initializeApp, deleteApp, type App } from 'firebase-admin/app'
import { getFirestore, type Firestore } from 'firebase-admin/firestore'
import { verifyEmulators } from '../../scripts/emulatorProbe'
import { firestoreSource, memorySource, type AuditCollection, type RawDoc } from '../../scripts/audit/readOnlySource'
import { analyzeEffectiveAccess } from '../../scripts/audit/effectiveAccess'
import { PRINCIPAL_IDS, dashboards, folders, principals } from '../fixtures/accessMatrix'

let app: App
let db: Firestore
const databaseId = `audit-${Date.now().toString(36)}`

/** The PR-0b fixture, with the private fields a real database also holds */
const seed: Record<AuditCollection, RawDoc[]> = {
  users: PRINCIPAL_IDS.map(p => {
    const { uid, ...rest } = principals[p]
    return { id: uid, data: { ...rest, isActive: true, email: `${uid}@demo.test`, firstName: 'Synthetic' } }
  }),
  groups: [{ id: 'g_fin', data: { name: 'Finance', members: ['user_grp'] } }],
  folders: folders.map(({ id, ...rest }) => ({ id, data: { ...rest, isActive: true } })),
  dashboards: dashboards.map(({ id, expected: _e, covers: _c, changedFrom: _x, ...rest }) => ({
    id,
    data: { ...rest, name: `Synthetic ${id}`, type: 'looker', lookerEmbedUrl: `https://lookerstudio.google.com/embed/reporting/${id}` },
  })),
}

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

  app = initializeApp({ projectId: decision.projectId }, 'effective-access-emulator-test')
  db = getFirestore(app, databaseId)

  // Seeding is the test harness, on the emulator; the audit itself only reads
  const batch = db.batch()
  for (const [name, docs] of Object.entries(seed)) {
    for (const d of docs) batch.set(db.collection(name).doc(d.id), d.data)
  }
  await batch.commit()
})

afterAll(async () => {
  if (app) await deleteApp(app)
})

describe('effective-access audit on the Firestore emulator', () => {
  it('select() drops every field the audit does not name', async () => {
    const source = firestoreSource(db)
    const ds = await source.readCollection('dashboards')
    const us = await source.readCollection('users')
    const gs = await source.readCollection('groups')
    expect(ds).toHaveLength(dashboards.length)
    for (const d of ds) {
      expect(d.data).not.toHaveProperty('lookerEmbedUrl')
      expect(d.data).not.toHaveProperty('name')
    }
    for (const u of us) {
      expect(u.data).not.toHaveProperty('email')
      expect(u.data).not.toHaveProperty('firstName')
    }
    // select() with no field still lists the documents, with no data
    expect(gs).toEqual([{ id: 'g_fin', data: {} }])
  })

  it('read stats count the documents returned and one estimated read per empty query', async () => {
    const source = firestoreSource(db)
    for (const name of ['users', 'groups', 'folders', 'dashboards'] as const) await source.readCollection(name)
    const docs = PRINCIPAL_IDS.length + 1 + folders.length + dashboards.length
    expect(source.stats).toMatchObject({ queries: 4, documentsReturned: docs, estimatedBilledReads: docs })
    const empty = firestoreSource(getFirestore(app, `${databaseId}-empty`))
    await empty.readCollection('groups')
    expect(empty.stats).toMatchObject({ queries: 1, documentsReturned: 0, estimatedBilledReads: 1 })
  })

  it('the report from emulator reads equals the one built in memory from the same data', async () => {
    const read = async (src: ReturnType<typeof firestoreSource>) => ({
      users: await src.readCollection('users'),
      groups: await src.readCollection('groups'),
      folders: await src.readCollection('folders'),
      dashboards: await src.readCollection('dashboards'),
    })
    const fromEmulator = analyzeEffectiveAccess(await read(firestoreSource(db)), { showIds: true })
    const fromMemory = analyzeEffectiveAccess(await read(memorySource(seed)), { showIds: true })
    expect(fromEmulator).toEqual(fromMemory)
    expect(fromEmulator.clientVsServer.cells.HANG).toBe(2)
  })

  it('the audit wrote nothing: documents are unchanged after it ran', async () => {
    const before = await db.collection('dashboards').get()
    const source = firestoreSource(db)
    analyzeEffectiveAccess({
      users: await source.readCollection('users'),
      groups: await source.readCollection('groups'),
      folders: await source.readCollection('folders'),
      dashboards: await source.readCollection('dashboards'),
    })
    const after = await db.collection('dashboards').get()
    expect(after.docs.map(d => [d.id, d.updateTime.toMillis()])).toEqual(before.docs.map(d => [d.id, d.updateTime.toMillis()]))
  })
})
