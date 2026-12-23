/**
 * The effective-access audit's environment guard (P0-1 PR-0c). Pure: no SDK
 * is initialised and no credential is read — the decision comes first.
 */

import { describe, it, expect } from 'vitest'
import { decideAuditTarget, type AuditEnv } from '../../scripts/audit/auditTarget'

const EMULATOR_ENV: AuditEnv = {
  NUXT_PUBLIC_USE_EMULATORS: 'true',
  GCLOUD_PROJECT: 'demo-streamhub',
  FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080',
  FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099',
}

const PROD = ['--target', 'production', '--project', 'streamhub-1c27a', '--confirm-production-read']

const refused = (argv: string[], env: AuditEnv = {}) => {
  const d = decideAuditTarget(argv, env)
  expect(d.ok).toBe(false)
  return d.ok ? '' : d.reason
}

describe('decideAuditTarget', () => {
  it('refuses a run that names no target — there is no default', () => {
    expect(refused([])).toMatch(/Name a target/)
    expect(refused(['--json'], EMULATOR_ENV)).toMatch(/Name a target/)
  })

  it('refuses unknown targets and unknown arguments', () => {
    expect(refused(['--target', 'staging'])).toMatch(/Unknown target/)
    expect(refused(['--target', 'emulator', '--apply'], EMULATOR_ENV)).toMatch(/Unknown argument/)
    expect(refused(['--target'])).toMatch(/needs a value/)
  })

  describe('emulator', () => {
    it('accepts a demo- project on loopback hosts', () => {
      expect(decideAuditTarget(['--target', 'emulator'], EMULATOR_ENV)).toEqual({
        ok: true,
        options: {
          target: { kind: 'emulator', projectId: 'demo-streamhub', firestoreHost: '127.0.0.1:8080', authHost: '127.0.0.1:9099' },
          json: false,
          showIds: false,
        },
      })
    })

    it('refuses a real project id, a missing host, or a non-loopback host', () => {
      expect(refused(['--target', 'emulator'], { ...EMULATOR_ENV, GCLOUD_PROJECT: 'streamhub-1c27a' })).toMatch(/demo-\* project/)
      expect(refused(['--target', 'emulator'], { ...EMULATOR_ENV, FIREBASE_AUTH_EMULATOR_HOST: undefined })).toMatch(/both/)
      expect(refused(['--target', 'emulator'], { ...EMULATOR_ENV, FIRESTORE_EMULATOR_HOST: '10.0.0.5:8080' })).toMatch(/loopback/)
    })

    it('refuses when emulator mode is not set at all', () => {
      expect(refused(['--target', 'emulator'], {})).toMatch(/not set/)
    })

    it('refuses production-only flags', () => {
      expect(refused(['--target', 'emulator', '--confirm-production-read'], EMULATOR_ENV)).toMatch(/production only/)
    })

    it('passes --json and --ids through', () => {
      const d = decideAuditTarget(['--target', 'emulator', '--json', '--ids'], EMULATOR_ENV)
      expect(d.ok && d.options.json && d.options.showIds).toBe(true)
    })
  })

  describe('production', () => {
    it('is accepted only with project, confirm flag and a clean environment', () => {
      expect(decideAuditTarget(PROD, {})).toEqual({
        ok: true,
        options: { target: { kind: 'production', projectId: 'streamhub-1c27a' }, json: false, showIds: false },
      })
    })

    it('needs --project and --confirm-production-read', () => {
      expect(refused(['--target', 'production', '--confirm-production-read'])).toMatch(/--project/)
      expect(refused(['--target', 'production', '--project', 'streamhub-1c27a'])).toMatch(/confirm-production-read/)
    })

    it('refuses a demo- project', () => {
      expect(refused(['--target', 'production', '--project', 'demo-streamhub', '--confirm-production-read'])).toMatch(/never production/)
    })

    it('refuses under CI or Vitest — automated runs never load production credentials', () => {
      expect(refused(PROD, { CI: 'true' })).toMatch(/CI or Vitest/)
      expect(refused(PROD, { VITEST: 'true' })).toMatch(/CI or Vitest/)
      // This very test runs under Vitest
      expect(refused(PROD, process.env)).toMatch(/CI or Vitest/)
    })

    it('refuses while any emulator variable is set', () => {
      expect(refused(PROD, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' })).toMatch(/FIRESTORE_EMULATOR_HOST/)
      expect(refused(PROD, { NUXT_PUBLIC_USE_EMULATORS: 'true' })).toMatch(/NUXT_PUBLIC_USE_EMULATORS/)
    })

    it('treats CI=false and empty values as unset', () => {
      expect(decideAuditTarget(PROD, { CI: 'false', FIRESTORE_EMULATOR_HOST: '' }).ok).toBe(true)
    })
  })

  describe('never echoes what was typed or set (review F11)', () => {
    it.each([
      [['--secret@example.com'], {}],
      [['--target', 'leak@example.com'], {}],
      [['--target', 'emulator'], { ...EMULATOR_ENV, GCLOUD_PROJECT: 'leak-project@example.com' }],
      [['--target', 'emulator'], { ...EMULATOR_ENV, FIRESTORE_EMULATOR_HOST: 'leak@example.com:8080' }],
    ] as Array<[string[], AuditEnv]>)('%j', (argv, env) => {
      const reason = refused(argv, env)
      expect(reason).not.toContain('example.com')
      expect(reason).not.toContain('leak')
    })
  })
})
