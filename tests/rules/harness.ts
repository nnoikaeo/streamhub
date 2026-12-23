/**
 * Starts @firebase/rules-unit-testing against the local Firestore emulator with
 * the repo's firestore.rules, and refuses anything that is not plainly local.
 *
 * `npm run test:rules` runs these tests inside `firebase emulators:exec
 * --project demo-streamhub`, which sets FIRESTORE_EMULATOR_HOST for the child.
 * A demo-* project id is one Firebase never creates, so the emulator cannot
 * reach a real project; the host must be a loopback address. Either check
 * failing stops the run before a single request is made.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
  type RulesTestContext,
} from '@firebase/rules-unit-testing'
import { seedDocs, type Principal } from './fixtures'

export const PROJECT_ID = 'demo-streamhub'

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])

/** host and port of the emulator, or a thrown error saying why not */
export function emulatorTarget(env: NodeJS.ProcessEnv = process.env): { host: string, port: number } {
  const raw = env.FIRESTORE_EMULATOR_HOST
  if (!raw) {
    throw new Error('FIRESTORE_EMULATOR_HOST is not set — run `npm run test:rules`, which starts the emulator')
  }
  const m = raw.match(/^(\[::1\]|[^:]+):(\d{1,5})$/)
  if (!m || !LOOPBACK.has(m[1]!)) {
    throw new Error(`FIRESTORE_EMULATOR_HOST must be a loopback host:port, got "${raw}"`)
  }
  const project = env.GCLOUD_PROJECT
  if (project && !project.startsWith('demo-')) {
    throw new Error(`GCLOUD_PROJECT must be a demo-* project, got "${project}"`)
  }
  return { host: m[1]!, port: Number(m[2]) }
}

export async function startRulesEnv(): Promise<RulesTestEnvironment> {
  const { host, port } = emulatorTarget()
  return initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      host,
      port,
      rules: readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8'),
    },
  })
}

/** Wipe the emulator and write the fixture set with the rules switched off */
export async function reseed(env: RulesTestEnvironment): Promise<void> {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    const batch = db.batch()
    for (const [path, data] of Object.entries(seedDocs())) batch.set(db.doc(path), data)
    await batch.commit()
  })
}

export function contextFor(env: RulesTestEnvironment, p: Principal): RulesTestContext {
  if (!p.uid) return env.unauthenticatedContext()
  return env.authenticatedContext(p.uid, { email: p.email ?? undefined, email_verified: true })
}
