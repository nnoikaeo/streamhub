#!/usr/bin/env node
/**
 * Offline check of the evidence of one Firestore rules deploy (Phase 12, A2-W2):
 * the owner's approval, the operator's record and the Firebase CLI's debug log.
 * Uses no network and no credential, and never deploys or retries.
 *
 *   npm run rules:evidence -- --approval <FILE> --record <FILE> --transcript <FILE>
 *
 * Exit codes: 10 the owner decides, 11 checks are still open, 12 stop, 2 the
 * arguments. There is no 0. Files and fields: docs/REFERENCE/rules-evidence.md.
 */
import { resolve } from 'node:path'
import { runEvidence, stopped } from './rulesEvidence/run'

const finish = ({ exit, out, err }) => {
  if (err) console.error(err)
  process.stdout.write(`${out}\n`, () => process.exit(exit))
}
process.on('uncaughtException', () => finish(stopped(null)))
process.on('unhandledRejection', () => finish(stopped(null)))

finish(runEvidence(process.argv.slice(2), resolve(import.meta.dirname, '..'), process.env))
