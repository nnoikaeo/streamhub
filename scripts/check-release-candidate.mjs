#!/usr/bin/env node
/**
 * Offline check of a rollback candidate, RC-1 or RC-3 (Phase 12, A3-Pre): is it
 * the frozen release plus the approved difference and nothing else.
 * Uses no network and no credential, and never builds, pushes or deploys.
 *
 *   npm run candidate:check -- --statement <FILE> --expected-project <ID> [--artifact <DIR>]
 *   npm run candidate:artifact -- --artifact <DIR> [--list]
 *
 * `check` ends with 10 the owner decides, 11 something is still open, 12 stop,
 * 2 the arguments, never with 0. Fields: docs/REFERENCE/release-candidates.md.
 */
import { resolve } from 'node:path'
import { runArtifact, runCheck, stopped } from './releaseCandidate/run'

const finish = ({ exit, out, err }) => {
  if (err) console.error(err)
  process.stdout.write(`${out}\n`, () => process.exit(exit))
}
process.on('uncaughtException', () => finish(stopped(null)))
process.on('unhandledRejection', () => finish(stopped(null)))

const [mode, ...argv] = process.argv.slice(2)
finish(mode === 'artifact' ? runArtifact(argv) : runCheck(mode === 'check' ? argv : ['?'], resolve(import.meta.dirname, '..')))
