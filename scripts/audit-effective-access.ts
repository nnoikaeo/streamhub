/**
 * Effective-access and folder-integrity audit (P0-1 PR-0c, PR-0c.1). READ-ONLY.
 *
 *   npm run audit:access:emulator              # the local emulator (npm run emulators running)
 *   npm run audit:access:emulator -- --json    # machine-readable
 *
 * Production is CLOSED in this version: the audit service account is not
 * pinned yet (AUDIT_SA_UNIQUE_ID = null), so every production invocation —
 * preflight included — is refused with AUDIT_IDENTITY_NOT_PINNED before it
 * reads stdin, creates a file or touches the network. Once PR-0c.2 pins it
 * and the owner approves a run (D7-A), the wrapper scripts/run-production-audit.sh
 * pipes a 900-second token for streamhub-audit-ro into:
 *
 *   ./node_modules/.bin/tsx scripts/audit-effective-access.ts --target production \
 *     --project streamhub-1c27a --confirm-production-read --json --out <file>
 *
 * Production never reads .env.local or any service-account key: the token on
 * stdin is the only credential (scripts/audit/productionRun.ts).
 *
 * Guards: scripts/audit/auditTarget.ts. Reads users, groups, folders and
 * dashboards once each, projected to the fields in
 * scripts/audit/readOnlySource.ts — no embed URL, email or name is read.
 * Docs: docs/OPERATIONS/effective-access-audit.md
 */

import { resolve } from 'node:path'
import { initializeApp, deleteApp, type App } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { decideAuditTarget, type AuditOptions } from './audit/auditTarget'
import { firestoreSource } from './audit/readOnlySource'
import { analyzeEffectiveAccess } from './audit/effectiveAccess'
import { formatReport } from './audit/formatReport'
import { verifyEmulators } from './emulatorProbe'
import { AuditError, formatCliError } from './audit/cliError'
import { pinnedIdentity, AUDIT_TIMEOUT_MS } from './audit/productionIdentity'
import { runProductionAudit } from './audit/productionRun'
import { realGit } from './audit/toolRevision'

const ROOT = resolve(import.meta.dirname, '..')

async function runEmulator(options: AuditOptions) {
  const { target } = options
  if (target.kind !== 'emulator') throw new AuditError('Internal: not an emulator target')
  const probe = await verifyEmulators(target)
  // probe.reason quotes the hosts and what answered there — not printed (review F11)
  if (!probe.ok) throw new AuditError('The emulator hosts did not answer as the Firebase emulators — start them with: npm run emulators')
  const app: App = initializeApp({ projectId: target.projectId }, 'effective-access-audit')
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
    const meta = { target: `emulator ${target.projectId}`, startedAt, finishedAt, reads: source.stats }
    if (options.json) console.log(JSON.stringify({ ...meta, report }, null, 2))
    else console.log(formatReport(report, meta))
  } finally {
    await deleteApp(app)
  }
}

async function main() {
  const decision = decideAuditTarget(process.argv.slice(2), process.env)
  if (!decision.ok) {
    console.error(`❌ Refusing to run: ${decision.reason}`)
    process.exit(1)
  }
  const { options } = decision
  if (options.target.kind === 'production') {
    const code = await runProductionAudit(
      { preflight: options.target.preflight, outPath: options.target.outPath },
      {
        identity: pinnedIdentity(),
        env: process.env,
        stdin: process.stdin,
        fetch: globalThis.fetch,
        git: realGit(ROOT),
        repoRoot: ROOT,
        timeoutMs: AUDIT_TIMEOUT_MS,
        out: line => console.log(line),
        err: line => console.error(line),
        exit: code => process.exit(code),
        onSignal: (signal, handler) => {
          process.on(signal, handler)
          return () => process.off(signal, handler)
        },
      },
    )
    // Exit now: whatever the SDK still holds open (a retry, a channel) ends here
    process.exit(code)
  }
  await runEmulator(options)
}

main().catch((e: unknown) => {
  console.error(`❌ ${formatCliError(e)}`)
  process.exit(1)
})
