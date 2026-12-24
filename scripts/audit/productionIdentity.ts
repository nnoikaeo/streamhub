/**
 * Who the production audit runs as, and its fixed limits (P0-1 PR-0c.1).
 *
 * Production is closed in this PR: `AUDIT_SA_UNIQUE_ID` is `null`, so
 * `pinnedIdentity()` returns `null` and the CLI refuses with
 * AUDIT_IDENTITY_NOT_PINNED before it reads stdin, creates the report file or
 * touches the network. The real unique ID is pinned in PR-0c.2, after the owner
 * creates the service account (D7-A0). There is no flag or environment
 * variable that supplies an identity: tests pass a synthetic one to
 * `runProductionAudit` directly.
 */

export const AUDIT_PROJECT_ID = 'streamhub-1c27a'
export const AUDIT_DATABASE_ID = '(default)'
/** Follows from the account name the owner chose (streamhub-audit-ro). */
export const AUDIT_SA_EMAIL = 'streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com'
/** The service account's numeric unique ID. `null` until PR-0c.2 pins it. */
export const AUDIT_SA_UNIQUE_ID: string | null = null

/** One CLI invocation, end to end, including any retry inside the SDK (F21). */
export const AUDIT_TIMEOUT_MS = 120_000
/** gcloud is asked for --lifetime=900; a token claiming more is refused. */
export const TOKEN_MAX_LIFETIME_S = 900
/** A token must outlive the timeout plus a margin: 120 s + 30 s (decision 6). */
export const TOKEN_MIN_REMAINING_S = 150
/** Both are needed: cloud-platform for Firestore and testIamPermissions, userinfo.email for tokeninfo to name the account (F25). */
export const REQUIRED_SCOPES = ['https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/cloud-platform'] as const

export interface AuditIdentity {
  projectId: string
  databaseId: string
  email: string
  uniqueId: string
}

/** The identity production must prove, or `null` while it is not pinned. */
export function pinnedIdentity(): AuditIdentity | null {
  if (AUDIT_SA_UNIQUE_ID === null) return null
  return { projectId: AUDIT_PROJECT_ID, databaseId: AUDIT_DATABASE_ID, email: AUDIT_SA_EMAIL, uniqueId: AUDIT_SA_UNIQUE_ID }
}
