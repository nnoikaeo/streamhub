/**
 * Which Firestore the effective-access audit may read, decided from the
 * command line and the environment before any SDK is initialised (P0-1 PR-0c).
 *
 * Two targets, and no default — a run that names neither is refused:
 *
 * - `--target emulator`: the local emulator. The same guard as the seed and
 *   the emulator tests (shared/utils/emulatorEnv.ts): a `demo-*` project and
 *   loopback hosts. The CLI then probes that the hosts really are emulators.
 * - `--target production --project <id> --confirm-production-read`: the real
 *   database, read-only. Refused when any emulator variable is set (a mixed
 *   setup could aim at either), under CI or Vitest (automated runs never load
 *   production credentials), and for a `demo-*` id. Running it at all still
 *   needs the owner's approval (D7 — not given as of 2026-12-23).
 */

import { decideEmulatorEnv } from '../../shared/utils/emulatorEnv'

export type AuditTarget =
  | { kind: 'emulator', projectId: string, firestoreHost: string, authHost: string }
  | { kind: 'production', projectId: string }

export interface AuditOptions {
  target: AuditTarget
  /** Print machine-readable JSON instead of the text summary */
  json: boolean
  /** Print dashboard and folder ids instead of D01/F01 labels. Never user ids. */
  showIds: boolean
}

export type AuditTargetDecision = { ok: true, options: AuditOptions } | { ok: false, reason: string }

export type AuditEnv = Record<string, string | undefined>

const FLAGS = new Set(['--target', '--project', '--confirm-production-read', '--json', '--ids'])

const EMULATOR_VARS = ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'NUXT_PUBLIC_USE_EMULATORS']

/**
 * Refusal messages never echo what was typed or set (review F11): an unknown
 * argument or target, a project id or a host could be anything, a pasted
 * secret included. Each reason below is fixed text.
 */
function emulatorRefusal(reason: string): string {
  if (reason.includes('demo-')) return 'Emulator mode needs a demo-* project id (GCLOUD_PROJECT) — the value set is not echoed'
  if (reason.includes('both')) return 'Emulator mode needs both FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST'
  if (reason.includes('loopback')) return 'Emulator hosts must be loopback host:port (127.0.0.1, localhost or [::1]) — the values set are not echoed'
  return 'Emulator environment refused'
}

const truthy = (v: string | undefined) => v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false'

export function decideAuditTarget(argv: readonly string[], env: AuditEnv): AuditTargetDecision {
  const values = new Map<string, string>()
  const switches = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!FLAGS.has(arg)) return { ok: false, reason: `Unknown argument at position ${i + 1} (not echoed) — allowed: ${[...FLAGS].join(' ')}` }
    if (arg === '--target' || arg === '--project') {
      const value = argv[i + 1]
      if (!value || value.startsWith('--')) return { ok: false, reason: `${arg} needs a value` }
      values.set(arg, value)
      i++
    } else {
      switches.add(arg)
    }
  }

  const json = switches.has('--json')
  const showIds = switches.has('--ids')
  const target = values.get('--target')

  if (target === 'emulator') {
    if (values.has('--project') || switches.has('--confirm-production-read')) {
      return { ok: false, reason: '--project and --confirm-production-read belong to --target production only' }
    }
    const decision = decideEmulatorEnv({
      useEmulators: env.NUXT_PUBLIC_USE_EMULATORS,
      projectId: env.GCLOUD_PROJECT || env.NUXT_PUBLIC_FIREBASE_PROJECT_ID,
      firestoreHost: env.FIRESTORE_EMULATOR_HOST,
      authHost: env.FIREBASE_AUTH_EMULATOR_HOST,
    })
    if (decision.mode !== 'emulator') {
      return { ok: false, reason: decision.mode === 'refuse' ? emulatorRefusal(decision.reason) : 'Emulator mode is not set (run through npm run audit:access:emulator)' }
    }
    const { projectId, firestoreHost, authHost } = decision
    return { ok: true, options: { target: { kind: 'emulator', projectId, firestoreHost, authHost }, json, showIds } }
  }

  if (target === 'production') {
    const projectId = values.get('--project')
    if (!projectId) return { ok: false, reason: '--target production needs --project <id>' }
    if (projectId.startsWith('demo-')) return { ok: false, reason: 'A demo- project is never production; use --target emulator' }
    if (!switches.has('--confirm-production-read')) {
      return { ok: false, reason: '--target production needs --confirm-production-read (and the owner\'s approval, D7)' }
    }
    if (truthy(env.CI) || truthy(env.VITEST)) {
      return { ok: false, reason: 'Refusing production under CI or Vitest — automated runs never load production credentials' }
    }
    const set = EMULATOR_VARS.filter(k => truthy(env[k]))
    if (set.length) return { ok: false, reason: `Refusing production while emulator variables are set: ${set.join(', ')}` }
    return { ok: true, options: { target: { kind: 'production', projectId }, json, showIds } }
  }

  return { ok: false, reason: target ? 'Unknown target (not echoed) — use --target emulator | --target production' : 'Name a target: --target emulator | --target production' }
}
