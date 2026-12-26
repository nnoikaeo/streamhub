/**
 * F132 with the real firebase-admin SDK, offline: where a new app keeps its
 * project, and that a refused one is gone from the SDK's own list. The other
 * environment tests use a stand-in for the SDK (adminEnvironment.test.ts).
 * The key is made for this run; nothing here reaches a network.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { generateKeyPairSync } from 'node:crypto'
import { deleteApp, getApps } from 'firebase-admin/app'

const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const key = (project_id: string) => JSON.stringify({ project_id, client_email: 'sa@sentinel.test', private_key: pem })
const KEYS = ['NUXT_PUBLIC_USE_EMULATORS', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT', 'NUXT_PUBLIC_FIREBASE_PROJECT_ID', 'FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'FIREBASE_CONFIG', 'GOOGLE_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'K_SERVICE', 'FUNCTION_TARGET']

const output: string[] = []
beforeEach(() => {
  vi.resetModules()
  output.length = 0
  for (const k of KEYS) vi.stubEnv(k, undefined)
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...a: unknown[]) => { output.push(a.map(String).join(' ')) })
  }
})
afterEach(async () => {
  await Promise.all(getApps().map(deleteApp))
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

async function start(env: Record<string, string>): Promise<boolean> {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
  return (await import('../../server/utils/firebaseAdmin')).ensureAdminInitialized()
}

describe('the project of a new app, as the SDK holds it', () => {
  it('T52 — service account of the configured project: ready', async () => {
    expect(await start({ GOOGLE_SERVICE_ACCOUNT_KEY: key('real-project'), GCLOUD_PROJECT: 'real-project' })).toBe(true)
    expect(getApps()).toHaveLength(1)
  })

  it('T53 — service account of another project: refused, and no app is left', async () => {
    expect(await start({ GOOGLE_SERVICE_ACCOUNT_KEY: key('other-project'), GCLOUD_PROJECT: 'real-project' })).toBe(false)
    expect(getApps()).toEqual([])
    expect(output.join('\n')).not.toMatch(/other-project|sentinel|PRIVATE KEY/)
  })

  it('T53 — FIREBASE_CONFIG of another project, default credentials: refused', async () => {
    expect(await start({ K_SERVICE: 'server', GCLOUD_PROJECT: 'real-project', FIREBASE_CONFIG: '{"projectId":"other-project"}' })).toBe(false)
    expect(getApps()).toEqual([])
  })

  it('T56 — default credentials name no project yet: accepted, with and without FIREBASE_CONFIG', async () => {
    expect(await start({ K_SERVICE: 'server', GCLOUD_PROJECT: 'real-project' })).toBe(true)
    expect(getApps()[0]!.options.projectId).toBeUndefined()
    expect((getApps()[0]!.options.credential as { projectId?: string }).projectId).toBeUndefined()
    await Promise.all(getApps().map(deleteApp))
    vi.resetModules()
    expect(await start({ FIREBASE_CONFIG: '{"projectId":"real-project"}' })).toBe(true)
  })
})
