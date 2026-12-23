/**
 * Effective-access and folder-integrity audit (P0-1 PR-0c). READ-ONLY.
 *
 *   npm run audit:access:emulator              # the local emulator (npm run emulators running)
 *   npm run audit:access:emulator -- --json    # machine-readable
 *
 * Production (NOT approved yet — D7; needs the owner's explicit go-ahead):
 *   npx tsx scripts/audit-effective-access.ts --target production \
 *     --project streamhub-1c27a --confirm-production-read
 *
 * Guards (scripts/audit/auditTarget.ts): a target must be named; emulator
 * needs a demo-* project on loopback hosts that answer as the emulators;
 * production needs the project and the confirm flag, no emulator variables,
 * not under CI or Vitest, and a service account for that same project.
 *
 * Reads users, groups, folders and dashboards once each, projected to the
 * fields in scripts/audit/readOnlySource.ts — no embed URL, email or name is
 * read. Writes nothing to Firestore and nothing to disk; the report goes to
 * stdout. Docs: docs/OPERATIONS/effective-access-audit.md
 */

import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { initializeApp, cert, deleteApp, type App } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { decideAuditTarget, type AuditOptions } from './audit/auditTarget'
import { firestoreSource } from './audit/readOnlySource'
import { analyzeEffectiveAccess } from './audit/effectiveAccess'
import { formatReport } from './audit/formatReport'
import { verifyEmulators } from './emulatorProbe'
import { AuditError, formatCliError } from './audit/cliError'

async function openApp(options: AuditOptions): Promise<App> {
  const { target } = options
  if (target.kind === 'emulator') {
    const probe = await verifyEmulators(target)
    // probe.reason quotes the hosts and what answered there — not printed (review F11)
    if (!probe.ok) throw new AuditError('The emulator hosts did not answer as the Firebase emulators — start them with: npm run emulators')
    return initializeApp({ projectId: target.projectId }, 'effective-access-audit')
  }

  // Production: credentials from .env.local only, read here and nowhere else
  const envPath = resolve(import.meta.dirname, '..', '.env.local')
  const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) as Record<string, string> : {}
  const raw = env.GOOGLE_SERVICE_ACCOUNT_KEY
  if (!raw) throw new AuditError('No GOOGLE_SERVICE_ACCOUNT_KEY in .env.local')
  let key: { project_id?: unknown }
  try {
    key = JSON.parse(raw) as { project_id?: unknown }
  } catch {
    // JSON.parse quotes part of its input in the message — never print it
    throw new AuditError('GOOGLE_SERVICE_ACCOUNT_KEY in .env.local is not valid JSON')
  }
  if (key.project_id !== target.projectId) {
    throw new AuditError('The service account in .env.local is for a different project than --project')
  }
  return initializeApp({ credential: cert(key as Parameters<typeof cert>[0]), projectId: target.projectId }, 'effective-access-audit')
}

async function main() {
  const decision = decideAuditTarget(process.argv.slice(2), process.env)
  if (!decision.ok) {
    console.error(`❌ Refusing to run: ${decision.reason}`)
    process.exit(1)
  }
  const { options } = decision
  const app = await openApp(options)
  try {
    const startedAt = new Date().toISOString()
    const source = firestoreSource(getFirestore(app))
    const snapshot = {
      users: await source.readCollection('users'),
      groups: await source.readCollection('groups'),
      folders: await source.readCollection('folders'),
      dashboards: await source.readCollection('dashboards'),
    }
    const finishedAt = new Date().toISOString()
    const report = analyzeEffectiveAccess(snapshot, { showIds: options.showIds })
    const meta = {
      target: options.target.kind === 'emulator' ? `emulator ${options.target.projectId}` : `PRODUCTION ${options.target.projectId}`,
      startedAt,
      finishedAt,
      reads: source.stats,
    }
    if (options.json) console.log(JSON.stringify({ ...meta, report }, null, 2))
    else console.log(formatReport(report, meta))
  } finally {
    await deleteApp(app)
  }
}

main().catch((e: unknown) => {
  console.error(`❌ ${formatCliError(e)}`)
  process.exit(1)
})
