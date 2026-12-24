/**
 * Is the production audit's identity pinned? (P0-1 PR-0c.1, review F28)
 *
 *   ./node_modules/.bin/tsx scripts/audit-identity-check.ts
 *
 * Exit 0 when pinned, 1 with AUDIT_IDENTITY_NOT_PINNED when not. Run by
 * scripts/run-production-audit.sh before it creates any directory or calls
 * gcloud, so the wrapper refuses on the same source of truth as the CLI —
 * `pinnedIdentity()` in scripts/audit/productionIdentity.ts. Takes no
 * arguments and reads no environment: there is nothing to bypass it with.
 */

import { pinnedIdentity } from './audit/productionIdentity'

if (process.argv.length > 2) {
  console.error('❌ audit-identity-check takes no arguments')
  process.exit(64)
}
if (!pinnedIdentity()) {
  console.error('❌ Refusing to run: production is closed — the audit service account is not pinned yet (PR-0c.2 pins it after D7-A0) [AUDIT_IDENTITY_NOT_PINNED]')
  process.exit(1)
}
process.exit(0)
