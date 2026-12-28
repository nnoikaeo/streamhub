/**
 * Starts @firebase/rules-unit-testing against the local Firestore emulator with
 * one of the repo's rules files, and refuses anything that is not plainly local.
 * firestore.rules is the default; the emergency variants have to be named, by the
 * same names and paths as `npm run rules:verify` uses.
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
import { VARIANTS, type Variant } from '../../scripts/rulesVerify/contract'

export const rulesSource = (variant: Variant): string =>
  readFileSync(resolve(__dirname, '../..', VARIANTS[variant]), 'utf8')

export async function startRulesEnv(variant: Variant = 'R-new'): Promise<RulesTestEnvironment> {
  const { host, port, projectId } = emulatorTarget(process.env)
  return initializeTestEnvironment({
    projectId,
    firestore: {
      host,
      port,
      rules: rulesSource(variant),
    },
  })
}

/**
 * Other rules for the database that is already there, the way a deploy replaces
 * them. Documents and open clients stay. Rules that do not compile throw.
 */
export async function replaceRules(source: string): Promise<void> {
  const { host, port, projectId } = emulatorTarget(process.env)
  const answer = await fetch(`http://${host}:${port}/emulator/v1/projects/${projectId}:securityRules`, {
    method: 'PUT',
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: source }] } }),
  })
  if (!answer.ok) throw new Error(`The emulator refused the rules: ${await answer.text()}`)
}

/** Wipe the emulator and write the fixture set with the rules switched off */
export async function reseed(env: RulesTestEnvironment, extra: Record<string, Record<string, unknown>> = {}): Promise<void> {
  await env.clearFirestore()
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore()
    const batch = db.batch()
    for (const [path, data] of Object.entries({ ...seedDocs(), ...extra })) batch.set(db.doc(path), data)
    await batch.commit()
  })
}

export function contextFor(env: RulesTestEnvironment, p: Principal): RulesTestContext {
  if (!p.uid) return env.unauthenticatedContext()
  return env.authenticatedContext(p.uid, { email: p.email ?? undefined, email_verified: true })
}
