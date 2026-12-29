#!/usr/bin/env node
/**
 * Offline check of what one deploy of the emergency rules ER-2 means for containment (Phase 12, ER-EV-2).
 * Uses no network and no credential, and never deploys, closes or opens anything.
 *
 * Exit codes: 10 a candidate for full containment, the owner decides; 13 partial; 12 stop; 2 the
 * arguments. There is no 0. Files and fields: docs/REFERENCE/rules-containment.md.
 */
import { resolve } from 'node:path'
import { runContainment, stopped } from './rulesContainment/run'

const finish = ({ exit, out, err }) => {
  if (err) console.error(err)
  process.stdout.write(`${out}\n`, () => process.exit(exit))
}
process.on('uncaughtException', () => finish(stopped('UNEXPECTED')))
process.on('unhandledRejection', () => finish(stopped('UNEXPECTED')))

finish(runContainment(process.argv.slice(2), resolve(import.meta.dirname, '..'), process.env, BigInt(Date.now()) * 1_000_000n))
