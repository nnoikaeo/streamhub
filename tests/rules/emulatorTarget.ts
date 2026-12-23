/**
 * Where the rules tests may send requests — and the refusal when the answer is
 * "nowhere safe". Pure: it reads only the env object it is given, so it is unit
 * tested in `npm test` (tests/config/rulesEmulatorGuard.test.ts) without an
 * emulator.
 *
 * `firebase emulators:exec --project demo-streamhub` sets both variables for
 * its child process. Anything else — a variable missing, a host that is not
 * loopback, a port that is not a port, a project that is not demo-* — throws
 * before a single request is made. A demo-* project id is one Firebase never
 * creates, so the emulator cannot reach a real project with it.
 */

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

export interface EmulatorTarget {
  host: string
  port: number
  projectId: string
}

export function emulatorTarget(env: Record<string, string | undefined>): EmulatorTarget {
  const raw = env.FIRESTORE_EMULATOR_HOST
  if (!raw) {
    throw new Error('FIRESTORE_EMULATOR_HOST is not set — run `npm run test:rules`, which starts the emulator')
  }
  const m = raw.match(/^(\[::1\]|[^:[\]]+):(\d{1,5})$/)
  if (!m || !LOOPBACK.has(m[1]!)) {
    throw new Error(`FIRESTORE_EMULATOR_HOST must be a loopback host:port, got "${raw}"`)
  }
  const port = Number(m[2])
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`FIRESTORE_EMULATOR_HOST has a port outside 1–65535, got "${raw}"`)
  }
  const projectId = env.GCLOUD_PROJECT
  if (!projectId) {
    throw new Error('GCLOUD_PROJECT is not set — run `npm run test:rules`, which sets it to a demo-* project')
  }
  if (!/^demo-[a-z0-9-]+$/.test(projectId)) {
    throw new Error(`GCLOUD_PROJECT must be a demo-* project, got "${projectId}"`)
  }
  return { host: m[1]!, port, projectId }
}
