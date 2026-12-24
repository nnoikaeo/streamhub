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
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initializeApp, deleteApp, type App } from 'firebase-admin/app'
import { getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { verifyEmulators } from '../../scripts/emulatorProbe'

const ROOT = resolve(__dirname, '../..')
const projectId = `demo-seed-${Date.now().toString(36)}`
const FILES = { users: 'uid', dashboards: 'id', folders: 'id', companies: 'code', regions: 'code', groups: 'id', invitations: 'id', tags: 'id' } as const
const ids = Object.fromEntries(Object.entries(FILES).map(([name, idField]) => {
  const rows = JSON.parse(readFileSync(resolve(ROOT, `.data/${name}.json`), 'utf8')) as Record<string, string>[]
  return [name, rows.map(r => r[idField]!).sort()]
}))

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
afterAll(async () => { if (app) await deleteApp(app) })

function seed(...args: string[]): Promise<{ code: number | null, out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/seed-firestore.ts', ...args], {
      cwd: ROOT,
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
})
