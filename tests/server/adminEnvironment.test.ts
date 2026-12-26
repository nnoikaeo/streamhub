/**
 * Which backend the Admin SDK may be used on, decided from the environment
 * before any existing app is looked at (F126). `getAdminDb` is the real one:
 * it must give no database when initialization was refused, app or no app.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { App, AppOptions } from 'firebase-admin/app'

let apps: App[] = []
let dev = false
const initializeApp = vi.fn((options: AppOptions = {}, name = '[DEFAULT]') => {
  const app: App = { name, options }
  apps.push(app)
  return app
})
const deleteApp = vi.fn(async (gone: App) => { apps = apps.filter(a => a !== gone) })
const verify = vi.fn(async () => ({ uid: 'u' }))
const revoke = vi.fn(async () => {})
const getFirestore = vi.fn((app: App) => ({ of: app }))

vi.mock('firebase-admin/app', () => ({
  getApps: () => apps,
  initializeApp: (o?: AppOptions, n?: string) => initializeApp(o, n),
  deleteApp: (a: App) => deleteApp(a),
  cert: (sa: { project_id: string }) => ({ projectId: sa.project_id }),
}))
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: verify, revokeRefreshTokens: revoke }) }))
vi.mock('firebase-admin/firestore', () => ({ getFirestore: (app: App) => getFirestore(app) }))
vi.mock('../../server/utils/authRoutes', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/authRoutes')>(),
  isDevRuntime: () => dev,
}))

const KEYS = ['NUXT_PUBLIC_USE_EMULATORS', 'GCLOUD_PROJECT', 'NUXT_PUBLIC_FIREBASE_PROJECT_ID', 'FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_CONFIG', 'GOOGLE_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'K_SERVICE', 'FUNCTION_TARGET']
const EMULATORS = { NUXT_PUBLIC_USE_EMULATORS: 'true', GCLOUD_PROJECT: 'demo-x', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }
const REAL_KEY = { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: 'real-project' }) }
const app = (projectId?: string, name = '[DEFAULT]'): App => ({ name, options: projectId ? { projectId } : {} })
const jwt = `${Buffer.from('{}').toString('base64url')}.${Buffer.from('{}').toString('base64url')}.`

/** A process that starts now, with this environment and these apps */
async function start(env: Record<string, string>, opts: { dev?: boolean, apps?: App[] } = {}) {
  vi.resetModules()
  for (const k of KEYS) vi.stubEnv(k, undefined)
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  dev = opts.dev ?? false
  apps = opts.apps ?? []
  const admin = await import('../../server/utils/firebaseAdmin')
  const { getAdminDb } = await import('../../server/utils/firestoreAdmin')
  return { ...admin, getAdminDb }
}

async function expectClosed(p: Awaited<ReturnType<typeof start>>) {
  expect(p.ensureAdminInitialized()).toBe(false)
  expect(p.isFirebaseAdminAvailable()).toBe(false)
  expect(p.getAdminDb()).toBeNull()
  expect(await p.verifyIdToken(jwt, true)).toEqual({ ok: false, status: 503, code: 'AUTH_CHECK_UNAVAILABLE' })
  await expect(p.revokeUserTokens('u')).rejects.toMatchObject({ code: 'app/not-initialized' })
  expect(verify).not.toHaveBeenCalled()
  expect(revoke).not.toHaveBeenCalled()
  expect(getFirestore).not.toHaveBeenCalled()
}

const output: string[] = []
beforeEach(() => {
  vi.clearAllMocks()
  output.length = 0
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { output.push(a.map(String).join(' ')) })
  }
})
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks() })

describe('T14 — an emulator setup that is not complete, or not local dev', () => {
  const cases: [string, Record<string, string>, boolean][] = [
    ['Firestore emulator only', { ...EMULATORS, FIREBASE_AUTH_EMULATOR_HOST: '' }, true],
    ['Auth emulator only', { ...EMULATORS, FIRESTORE_EMULATOR_HOST: '' }, true],
    ['a host set, emulators not asked for, real project', { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'real-project' }, true],
    ['a real project id', { ...EMULATORS, GCLOUD_PROJECT: 'real-project' }, true],
    ['a host that is not loopback', { ...EMULATORS, FIRESTORE_EMULATOR_HOST: '10.0.0.1:8080' }, true],
    ['complete, but not in dev', EMULATORS, false],
  ]
  it.each(cases)('%s: refused on a cold start, even with a service account', async (_n, env, isDev) => {
    const p = await start({ ...env, ...REAL_KEY }, { dev: isDev })
    await expectClosed(p)
    expect(initializeApp).not.toHaveBeenCalled()
  })
  it.each(cases)('T42 — %s: refused with an Admin app already there', async (_n, env, isDev) => {
    await expectClosed(await start({ ...env, ...REAL_KEY }, { dev: isDev, apps: [app('demo-x')] }))
  })
})

describe('T42/R7 — an existing app proves nothing about the environment', () => {
  it.each([
    ['emulators, app of a real project', EMULATORS, 'real-project'],
    ['emulators, app of another demo project', EMULATORS, 'demo-y'],
    ['emulators, app that names no project', EMULATORS, undefined],
    ['real backend, app of a demo project', { ...REAL_KEY }, 'demo-x'],
    ['real backend, app of another project', { ...REAL_KEY, GCLOUD_PROJECT: 'real-project' }, 'other-project'],
  ])('%s: refused, and stays refused', async (_n, env, project) => {
    const p = await start(env, { dev: env === EMULATORS, apps: [app(project)] })
    await expectClosed(p)
    // The failure is remembered: the app going away does not reopen it
    apps = []
    await expectClosed(p)
    expect(initializeApp).not.toHaveBeenCalled()
  })

  it.each([
    ['emulators, same demo project', EMULATORS, 'demo-x', true],
    ['real backend, same project', { ...REAL_KEY, GCLOUD_PROJECT: 'real-project' }, 'real-project', false],
    ['deployed function, app from default credentials', { K_SERVICE: 'server' }, undefined, false],
  ])('%s: used as it is', async (_n, env, project, isDev) => {
    const existing = app(project)
    const p = await start(env, { dev: isDev, apps: [existing] })
    expect(p.getAdminDb()).toEqual({ of: existing })
    expect(await p.verifyIdToken(jwt, true)).toMatchObject({ ok: true })
    expect(initializeApp).not.toHaveBeenCalled()
  })

  it('the project of a service-account credential counts too', async () => {
    const existing = { name: '[DEFAULT]', options: { credential: { projectId: 'other-project' } } } as unknown as App
    await expectClosed(await start({ ...REAL_KEY, GCLOUD_PROJECT: 'real-project' }, { apps: [existing] }))
  })

  it('a named app is not the default one: ours is made and used', async () => {
    const named = app('other-project', 'somebody-elses')
    const p = await start(REAL_KEY, { apps: [named] })
    const db = p.getAdminDb() as unknown as { of: App }
    expect(db.of.name).toBe('[DEFAULT]')
  })
})

describe('R8 — the setups that worked still do, from a cold start', () => {
  it.each([
    ['service account key', REAL_KEY, false],
    ['credentials file', { GOOGLE_APPLICATION_CREDENTIALS: '/dev/null' }, false],
    ['K_SERVICE', { K_SERVICE: 'server' }, false],
    ['FUNCTION_TARGET', { FUNCTION_TARGET: 'server' }, false],
    ['dev with a service account', REAL_KEY, true],
    ['dev with both emulators', EMULATORS, true],
  ])('%s', async (_n, env, isDev) => {
    const p = await start(env, { dev: isDev })
    // First call of the process: getAdminDb initializes by itself
    expect(p.getAdminDb()).toEqual({ of: apps[0] })
    expect(p.isFirebaseAdminAvailable()).toBe(true)
    await p.verifyIdToken(jwt, false)
    p.getAdminDb()
    expect(initializeApp).toHaveBeenCalledTimes(1)
  })
})

describe('F132 — an app this process creates is held to the same rule', () => {
  const key = (project_id: string) => ({ GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id, private_key: 'SENTINEL-KEY' }) })

  it.each([
    ['GCLOUD_PROJECT', { GCLOUD_PROJECT: 'real-project' }],
    ['the public project id', { NUXT_PUBLIC_FIREBASE_PROJECT_ID: 'real-project' }],
    ['no project configured', {}],
  ])('T52 — the key is for the configured project (%s): ready', async (_n, env) => {
    const p = await start({ ...key('real-project'), ...env } as Record<string, string>)
    expect(p.getAdminDb()).toEqual({ of: apps[0] })
    expect(await p.verifyIdToken(jwt, true)).toMatchObject({ ok: true })
    expect(deleteApp).not.toHaveBeenCalled()
  })

  it.each([
    ['T53 — a key for another project', { ...key('other-project'), GCLOUD_PROJECT: 'real-project' }],
    ['T53 — a key for another project, by the public id', { ...key('other-project'), NUXT_PUBLIC_FIREBASE_PROJECT_ID: 'real-project' }],
    ['T54 — a demo key, a real project', { ...key('demo-x'), GCLOUD_PROJECT: 'real-project' }],
    ['T54 — a demo key, nothing configured', key('demo-x')],
    ['T54 — a demo key and the same demo project, but no emulators', { ...key('demo-x'), GCLOUD_PROJECT: 'demo-x' }],
    ['T54 — default credentials with a demo project configured', { K_SERVICE: 'server', GCLOUD_PROJECT: 'demo-x' }],
  ])('%s: refused, our app removed, and T55 — still refused when asked again', async (_n, env) => {
    const p = await start(env as Record<string, string>)
    await expectClosed(p)
    expect(initializeApp).toHaveBeenCalledTimes(1)
    expect(deleteApp).toHaveBeenCalledTimes(1)
    expect(apps).toEqual([])

    // T55: neither corrected settings nor an app that now fits reopens it
    vi.stubEnv('GCLOUD_PROJECT', 'real-project')
    apps = [app('real-project')]
    await expectClosed(p)
    expect(initializeApp).toHaveBeenCalledTimes(1)
    expect(output.join('\n')).not.toMatch(/SENTINEL|other-project|demo-x/)
  })

  it('T55 — an app left behind is refused by a module that starts over (dev reload)', async () => {
    const left = { name: '[DEFAULT]', options: { credential: { projectId: 'other-project' } } } as unknown as App
    await expectClosed(await start({ ...key('other-project'), GCLOUD_PROJECT: 'real-project' }, { apps: [left] }))
    // Not ours to remove
    expect(deleteApp).not.toHaveBeenCalled()
  })

  it.each([
    ['the deployed function', { K_SERVICE: 'server', GCLOUD_PROJECT: 'real-project' }],
    ['a credentials file', { GOOGLE_APPLICATION_CREDENTIALS: '/dev/null', GCLOUD_PROJECT: 'real-project' }],
  ])('T56 — default credentials that name no project, %s: accepted', async (_n, env) => {
    const p = await start(env as Record<string, string>)
    expect(p.getAdminDb()).toEqual({ of: apps[0] })
    expect(deleteApp).not.toHaveBeenCalled()
  })
})

describe('T17 — initialization that fails', () => {
  it('no credentials', async () => {
    await expectClosed(await start({}, { dev: true }))
    await expectClosed(await start({}))
  })
  it('a broken service account: remembered, and not quoted in the log', async () => {
    const p = await start({ GOOGLE_SERVICE_ACCOUNT_KEY: 'SENTINEL-PRIVATE-KEY' })
    await expectClosed(p)
    vi.stubEnv('GOOGLE_SERVICE_ACCOUNT_KEY', REAL_KEY.GOOGLE_SERVICE_ACCOUNT_KEY)
    await expectClosed(p)
    expect(output.join('\n')).not.toContain('SENTINEL')
  })
})
