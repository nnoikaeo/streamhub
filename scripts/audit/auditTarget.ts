/**
 * Which Firestore the effective-access audit may read, decided from the
 * command line and the environment before any SDK is initialised (P0-1 PR-0c,
 * production rules from PR-0c.1).
 *
 * Two targets, and no default — a run that names neither is refused:
 *
 * - `--target emulator`: the local emulator. The same guard as the seed and
 *   the emulator tests (shared/utils/emulatorEnv.ts): a `demo-*` project and
 *   loopback hosts. The CLI then probes that the hosts really are emulators.
 * - `--target production --project streamhub-1c27a --confirm-production-read
 *   --json (--out <file> | --preflight)`: the real database, read-only, as the
 *   audit service account through a short-lived token on stdin
 *   (productionRun.ts). `--ids` is refused. The project must be the one the
 *   audit is pinned to. Refused under CI or Vitest, while any emulator
 *   variable is set, and while any variable is set that could change which
 *   credential, endpoint, certificate or proxy the SDK uses. Clearing a
 *   variable to get past this guard (`env -u`) is against the runbook: a
 *   refusal means stop and report.
 *
 * Passing this guard is not permission to run: production stays closed until
 * the service account is pinned (AUDIT_IDENTITY_NOT_PINNED) and the owner
 * approves the run (D7-A).
 */

import { decideEmulatorEnv } from '../../shared/utils/emulatorEnv'
import { AUDIT_PROJECT_ID } from './productionIdentity'

export type AuditTarget =
  | { kind: 'emulator', projectId: string, firestoreHost: string, authHost: string }
  | { kind: 'production', projectId: string, preflight: boolean, outPath?: string }

export interface AuditOptions {
  target: AuditTarget
  /** Print machine-readable JSON instead of the text summary */
  json: boolean
  /** Print dashboard and folder ids instead of D01/F01 labels. Never user ids. Emulator only. */
  showIds: boolean
}

export type AuditTargetDecision = { ok: true, options: AuditOptions } | { ok: false, reason: string }

export type AuditEnv = Record<string, string | undefined>

const VALUE_FLAGS = new Set(['--target', '--project', '--out'])
const FLAGS = new Set([...VALUE_FLAGS, '--confirm-production-read', '--json', '--ids', '--preflight'])

const EMULATOR_VARS = ['FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST', 'NUXT_PUBLIC_USE_EMULATORS']

/**
 * Any of these could make the SDK find another credential, talk to another
 * endpoint, trust another certificate, go through a proxy or load other code.
 * Production refuses while any is set at all (review F15).
 */
export const PRODUCTION_FORBIDDEN_VARS = [
  'GOOGLE_APPLICATION_CREDENTIALS', 'google_application_credentials', 'GOOGLE_SERVICE_ACCOUNT_KEY',
  'GOOGLE_CLOUD_UNIVERSE_DOMAIN', 'GOOGLE_API_USE_CLIENT_CERTIFICATE', 'GOOGLE_API_CERTIFICATE_CONFIG',
  'FIRESTORE_PREFER_REST', 'GRPC_DEFAULT_SSL_ROOTS_FILE_PATH',
  'NODE_OPTIONS', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_USE_ENV_PROXY',
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'grpc_proxy', 'GRPC_PROXY',
] as const

/** Allowed only when they name the pinned project */
const PROJECT_VARS = ['GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT']

/**
 * Refusal messages never echo what was typed or set (review F11): an unknown
 * argument or target, a project id or a host could be anything, a pasted
 * secret included. Each reason below is fixed text; a variable is named, its
 * value never shown.
 */
function emulatorRefusal(reason: string): string {
  if (reason.includes('demo-')) return 'Emulator mode needs a demo-* project id (GCLOUD_PROJECT) — the value set is not echoed'
  if (reason.includes('both')) return 'Emulator mode needs both FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST'
  if (reason.includes('loopback')) return 'Emulator hosts must be loopback host:port (127.0.0.1, localhost or [::1]) — the values set are not echoed'
  return 'Emulator environment refused'
}

const truthy = (v: string | undefined) => v !== undefined && v !== '' && v !== '0' && v.toLowerCase() !== 'false'
const isSet = (v: string | undefined) => v !== undefined && v !== ''

export function decideAuditTarget(argv: readonly string[], env: AuditEnv): AuditTargetDecision {
  const values = new Map<string, string>()
  const switches = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (!FLAGS.has(arg)) return { ok: false, reason: `Unknown argument at position ${i + 1} (not echoed) — allowed: ${[...FLAGS].join(' ')}` }
    if (values.has(arg) || switches.has(arg)) return { ok: false, reason: `${arg} is given more than once` }
    if (VALUE_FLAGS.has(arg)) {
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
    if (values.has('--project') || values.has('--out') || switches.has('--confirm-production-read') || switches.has('--preflight')) {
      return { ok: false, reason: '--project, --out, --preflight and --confirm-production-read belong to --target production only' }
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
    if (projectId !== AUDIT_PROJECT_ID) return { ok: false, reason: 'The audit is pinned to one production project, and --project is not it (value not echoed)' }
    if (!switches.has('--confirm-production-read')) {
      return { ok: false, reason: '--target production needs --confirm-production-read (and the owner\'s approval, D7-A)' }
    }
    if (!json) return { ok: false, reason: '--target production needs --json' }
    if (showIds) return { ok: false, reason: '--ids is not allowed for production — the report keeps D01/F01 labels' }
    const preflight = switches.has('--preflight')
    const outPath = values.get('--out')
    if (preflight && outPath) return { ok: false, reason: '--preflight writes no report; leave out --out' }
    if (!preflight && !outPath) return { ok: false, reason: '--target production needs --out <file outside the repository>' }
    if (truthy(env.CI) || truthy(env.VITEST)) {
      return { ok: false, reason: 'Refusing production under CI or Vitest — automated runs never load production credentials' }
    }
    const emulatorSet = EMULATOR_VARS.filter(k => truthy(env[k]))
    if (emulatorSet.length) return { ok: false, reason: `Refusing production while emulator variables are set: ${emulatorSet.join(', ')} — stop; do not unset them to get past this` }
    const forbidden = PRODUCTION_FORBIDDEN_VARS.filter(k => isSet(env[k]))
    if (forbidden.length) return { ok: false, reason: `Refusing production while these variables are set: ${forbidden.join(', ')} — stop; do not unset them to get past this` }
    const otherProject = PROJECT_VARS.filter(k => isSet(env[k]) && env[k] !== AUDIT_PROJECT_ID)
    if (otherProject.length) return { ok: false, reason: `Refusing production: ${otherProject.join(', ')} names another project (value not echoed)` }
    return { ok: true, options: { target: { kind: 'production', projectId, preflight, ...(outPath ? { outPath } : {}) }, json, showIds } }
  }

  return { ok: false, reason: target ? 'Unknown target (not echoed) — use --target emulator | --target production' : 'Name a target: --target emulator | --target production' }
}
