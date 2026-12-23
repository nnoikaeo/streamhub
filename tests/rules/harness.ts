/**
 * Starts @firebase/rules-unit-testing against the local Firestore emulator with
 * the repo's firestore.rules, and refuses anything that is not plainly local.
 *
 * `npm run test:rules` runs these tests inside `firebase emulators:exec
 * --project demo-streamhub`, which sets FIRESTORE_EMULATOR_HOST and
 * GCLOUD_PROJECT for the child. emulatorTarget() (unit tested in `npm test`)
 * refuses a missing variable, a non-loopback host, a port outside 1–65535 and
 * a project that is not demo-*, before a single request is made.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  initializeTestEnvironment,
  type RulesTestEnvironment,
  type RulesTestContext,
} from '@firebase/rules-unit-testing'
import { seedDocs, type Principal } from './fixtures'
import { emulatorTarget } from './emulatorTarget'

export async function startRulesEnv(): Promise<RulesTestEnvironment> {
  const { host, port, projectId } = emulatorTarget(process.env)
  return initializeTestEnvironment({
    projectId,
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
