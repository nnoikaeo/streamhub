/**
 * scripts/seed-firestore.ts on the real Firestore emulator (P0-1 PR-S1): the
 * runs that are allowed to write. Every refusal is in
 * tests/scripts/seedFirestore.test.ts, which needs no emulator.
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 * The script writes to a demo-* project of this run's own, so the accounts
 * seed:emulator keeps in demo-streamhub are never read or touched.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { initializeApp, deleteApp, type App } from 'firebase-admin/app'
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { verifyEmulators } from '../../scripts/emulatorProbe'
import { copySeedScript, rawJson, readMockRows, SEED_ID_FIELDS as FILES } from '../scripts/fixtures/seedCopy'

const ROOT = resolve(__dirname, '../..')
const projectId = `demo-seed-${Date.now().toString(36)}`
const ids = Object.fromEntries(Object.entries(FILES).map(([name, idField]) =>
  [name, readMockRows(name).map(r => r[idField] as string).sort()]))
const tmp = mkdtempSync(join(tmpdir(), 'seed-firestore-emulator-'))

let app: App
let db: Firestore

beforeAll(async () => {
  const decision = decideEmulatorEnv({
    useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS,
    projectId,
    firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
    authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (decision.mode !== 'emulator') throw new Error('Refusing to run: emulator mode is not set (run through npm run test:emulator)')
  const probe = await verifyEmulators(decision)
  if (!probe.ok) throw new Error(`Refusing to run: ${probe.reason} — start the emulators with: npm run emulators`)
  app = initializeApp({ projectId }, 'seed-firestore-emulator-test')
  db = getFirestore(app)
})
afterAll(async () => {
  rmSync(tmp, { recursive: true, force: true })
  if (app) await deleteApp(app)
})

const seed = (...args: string[]) => seedIn(ROOT, ...args)
function seedIn(cwd: string, ...args: string[]): Promise<{ code: number | null, out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/seed-firestore.ts', ...args], {
      cwd,
      env: {
        PATH: process.env.PATH ?? '',
        NUXT_PUBLIC_USE_EMULATORS: 'true',
        GCLOUD_PROJECT: projectId,
        FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST ?? '',
        FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '',
      },
    })
    let out = ''
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    child.on('close', code => done({ code, out }))
  })
}

const stored = async () => Object.fromEntries(await Promise.all(Object.keys(FILES).map(async name =>
  [name, (await db.collection(name).get()).docs.map(d => d.id).sort()] as const)))
const empty = Object.fromEntries(Object.keys(FILES).map(name => [name, []]))

describe('seed-firestore.ts on the emulator', () => {
  it('dry run writes nothing, a plain run overwrites, --clean removes what is not in the files', async () => {
    const dry = await seed('--dry-run')
    expect(dry.code, dry.out).toBe(0)
    expect(await stored()).toEqual(empty)

    const first = await seed()
    expect(first.code, first.out).toBe(0)
    expect(await stored()).toEqual(ids)
    const user = db.collection('users').doc(ids.users![0]!)
    const original = (await user.get()).data()!
    expect(original.createdAt).toBeInstanceOf(Timestamp)

    // A plain run replaces the whole document and leaves other documents alone
    await user.set({ role: 'changed', extra: true })
    const extra = db.collection('tags').doc('not-in-the-files')
    await extra.set({ name: 'x' })
    expect((await seed()).code).toBe(0)
    expect((await user.get()).data()).toEqual(original)
    expect((await extra.get()).exists).toBe(true)

    // --clean --dry-run deletes nothing; --clean does, across more than one 500-write batch
    const batches = [0, 1].map((b) => {
      const batch = db.batch()
      for (let i = 0; i < 300; i++) batch.set(db.collection('tags').doc(`bulk-${b}-${i}`), { i })
      return batch.commit()
    })
    await Promise.all(batches)
    expect((await seed('--clean', '--dry-run')).code).toBe(0)
    expect((await db.collection('tags').count().get()).data().count).toBe(ids.tags!.length + 601)
    const clean = await seed('--clean')
    expect(clean.code, clean.out).toBe(0)
    expect(await stored()).toEqual(ids)
  })

  it('a bad id in the last collection changes nothing, in any mode (F91, F101)', async () => {
    expect((await seed('--clean')).code).toBe(0)
    // Any delete or rewrite of the first collection would remove this
    const user = db.collection('users').doc(ids.users![0]!)
    await user.update({ marker: 'still here' })
    const before = (await user.get()).updateTime

    const withId = (id: string) => [...readMockRows('tags'), { id }]
    const bad = { two: withId('a/b'), three: withId('a/b/c'), same: withId(ids.tags![0]!), raw: rawJson(withId('a@@b'), [0xFF]) }
    for (const [name, tags] of Object.entries(bad)) {
      const root = copySeedScript(join(tmp, name), { tags })
      for (const args of [[], ['--dry-run'], ['--clean'], ['--clean', '--dry-run']]) {
        const r = await seedIn(root, ...args)
        expect(r.code, r.out).toBe(1)
        expect(r.out).toMatch(/Refusing to seed: tags\.json (row|is not valid UTF-8)/)
        expect(await stored()).toEqual(ids)
        expect((await user.get()).updateTime).toEqual(before)
        expect((await db.collection('tags/a/b').get()).size).toBe(0)
      }
    }
  })

  it('a U+FFFD that is really in the file is written as it is (F101)', async () => {
    const root = copySeedScript(join(tmp, 'fffd'), { tags: rawJson([{ id: 'a@@b' }], [0xEF, 0xBF, 0xBD]) })
    const r = await seedIn(root, '--clean')
    expect(r.code, r.out).toBe(0)
    expect((await stored()).tags).toEqual(['a\uFFFDb'])
  })

  it('--clean leaves subcollections in place (F92)', async () => {
    const parent = db.collection('tags').doc('not-in-the-files')
    const child = parent.collection('notes').doc('n1')
    await parent.set({ name: 'x' })
    await child.set({ text: 'kept' })
    const r = await seed('--clean')
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/top-level documents only; subcollections stay/)
    expect((await parent.get()).exists).toBe(false)
    expect((await child.get()).data()).toEqual({ text: 'kept' })
    await child.delete()
  })

  it('a failure part-way leaves the earlier batches in place, and says so (F92)', async () => {
    // A list inside a list: a valid id, but a value Firestore refuses
    const root = copySeedScript(join(tmp, 'partial'), { tags: [{ id: 'bad-value', x: [[1]] }] })
    const r = await seedIn(root, '--clean')
    expect(r.code, r.out).toBe(1)
    expect(r.out).toMatch(/Seeding failed/)
    expect(r.out).toMatch(/may hold part of the data/)
    // tags was emptied and never refilled; the seven before it are complete
    expect(await stored()).toEqual({ ...ids, tags: [] })
  })
})
