/**
 * Whether this process should talk to the local Firebase Emulator Suite, and
 * whether it is safe to.
 *
 * Local dev normally points at the production project (`npm run dev` loads
 * `.env.local`), so an emulator run that is half set up — a host missing, the
 * real project id left in — would read and write production. This decides one
 * of three things, and the callers (the client plugin, the Admin SDK init and
 * the seed script) refuse to start on `refuse`:
 *
 * - `off`: no emulator asked for, nothing set → the normal setup
 * - `emulator`: asked for, and every condition holds
 * - `refuse`: asked for (or any emulator host set), but something is missing
 *
 * Conditions: the project id starts with `demo-` (a project Firebase never
 * creates, so the emulators cannot reach a real one), and both the Firestore
 * and Auth hosts are set and are loopback addresses.
 */

export type EmulatorDecision =
  | { mode: 'off' }
  | { mode: 'emulator', projectId: string, firestoreHost: string, authHost: string }
  | { mode: 'refuse', reason: string }

export interface EmulatorEnvInput {
  /** `true` or `'true'` when the emulators were asked for */
  useEmulators?: boolean | string
  projectId?: string
  /** `host:port`, as in FIRESTORE_EMULATOR_HOST */
  firestoreHost?: string
  /** `host:port`, as in FIREBASE_AUTH_EMULATOR_HOST */
  authHost?: string
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

function isLoopbackHostPort(value: string): boolean {
  const m = value.match(/^(\[::1\]|[^:]+):(\d{1,5})$/)
  return !!m && LOOPBACK.has(m[1]!)
}

export function decideEmulatorEnv(input: EmulatorEnvInput): EmulatorDecision {
  const asked = input.useEmulators === true || input.useEmulators === 'true'
  const firestoreHost = (input.firestoreHost ?? '').trim()
  const authHost = (input.authHost ?? '').trim()
  if (!asked && !firestoreHost && !authHost) return { mode: 'off' }

  const projectId = (input.projectId ?? '').trim()
  if (!projectId.startsWith('demo-')) {
    return { mode: 'refuse', reason: `Emulator mode needs a demo- project id, got "${projectId || '(none)'}"` }
  }
  if (!firestoreHost || !authHost) {
    return { mode: 'refuse', reason: 'Emulator mode needs both FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST' }
  }
  if (!isLoopbackHostPort(firestoreHost) || !isLoopbackHostPort(authHost)) {
    return { mode: 'refuse', reason: `Emulator hosts must be loopback host:port, got "${firestoreHost}" and "${authHost}"` }
  }
  return { mode: 'emulator', projectId, firestoreHost, authHost }
}
