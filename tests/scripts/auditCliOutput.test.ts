/**
 * The audit CLI, run as a real process, never prints what it was given
 * (P0-1 PR-0c, review F11). Every case here is refused by the guard before
 * any SDK starts, so no Firestore — emulator or production — is touched.
 */

import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const CLI = resolve(ROOT, 'scripts/audit-effective-access.ts')
const TSX = resolve(ROOT, 'node_modules/.bin/tsx')

function run(args: string[], env: Record<string, string> = {}) {
  // A clean environment: no inherited emulator or credential variables
  const r = spawnSync(TSX, [CLI, ...args], {
    cwd: ROOT,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', VITEST: 'true', ...env },
    encoding: 'utf8',
    timeout: 30_000,
  })
  return { status: r.status, out: `${r.stdout}${r.stderr}` }
}

const SECRET = 'leak-7f3a@example.com'

describe('audit CLI output never echoes unknown input', () => {
  it.each([
    ['an unknown argument', [`--${SECRET}`], {}],
    ['an unknown target', ['--target', SECRET], {}],
    ['a value passed to --project for the emulator', ['--target', 'emulator', '--project', SECRET], {}],
    ['a non-demo project id in the environment', ['--target', 'emulator'], { NUXT_PUBLIC_USE_EMULATORS: 'true', GCLOUD_PROJECT: SECRET, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }],
    ['a non-loopback host in the environment', ['--target', 'emulator'], { NUXT_PUBLIC_USE_EMULATORS: 'true', GCLOUD_PROJECT: 'demo-x', FIRESTORE_EMULATOR_HOST: `${SECRET}:8080`, FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }],
    ['production under Vitest', ['--target', 'production', '--project', SECRET, '--confirm-production-read'], {}],
  ] as Array<[string, string[], Record<string, string>]>)('%s', (_name, args, env) => {
    const { status, out } = run(args, env)
    expect(status).toBe(1)
    expect(out).toMatch(/Refusing to run/)
    expect(out).not.toContain(SECRET)
    expect(out).not.toContain('leak-7f3a')
  })
})

// The real CLI with production arguments outside Vitest's guard (F19) runs
// only in isolated clones under the network guard, unpinned and with a
// synthetic pin: productionIsolated.test.ts (M4, M5). Run from this
// repository it would depend on what is pinned here (PR-0c.2a F46).
