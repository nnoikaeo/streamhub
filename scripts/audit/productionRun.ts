/**
 * One production audit run, start to finish (P0-1 PR-0c.1). The order is the
 * guarantee — each step runs only if every step before it passed:
 *
 *   identity pinned → clean git revision → report file (O_EXCL, 0600)
 *   → token from stdin → tokeninfo → testIamPermissions
 *   → Firestore, bound to that same token → report
 *
 * - No identity pinned (all of PR-0c.1): refused with
 *   AUDIT_IDENTITY_NOT_PINNED before stdin is read, a file is created or the
 *   network is touched. `--preflight` is refused the same way.
 * - One CLI invocation is one attempt (F21). Nothing here retries. The
 *   Firestore SDK may resend a query inside one call; the overall timeout ends
 *   the process whatever the SDK is doing.
 * - Timeout, SIGINT and SIGTERM write the failure record synchronously, then
 *   exit 1 / 130 / 143 (F27). A kill that cannot be caught leaves the
 *   `.partial` file: an incomplete run, never rerun without a new approval.
 * - The deadline covers everything asynchronous, the Firestore client's
 *   shutdown included (F31): the client is terminated before the report is
 *   written, so a hang there ends as TIMEOUT. Synchronous steps (git, the
 *   analysis, the report write and fsync) cannot be interrupted by a timer;
 *   git is bounded by its own timeout, the rest is local work.
 * - A report write that fails (write, fsync or link) ends with
 *   REPORT_WRITE_FAILED at stage WRITE. Nothing claims a record exists when
 *   none could be written (F30). A report that is published but leaves its
 *   `.partial` behind ends with REPORT_PARTIAL_CLEANUP_FAILED, exit 1: the
 *   report exists, the run is still incomplete (F34).
 * - Everything printed is fixed text or a fixed code.
 */

import type { Firestore } from 'firebase-admin/firestore'
import { AuditError, formatCliError } from './cliError'
import { analyzeEffectiveAccess } from './effectiveAccess'
import { firestoreSource, type AuditCollection, type RawDoc } from './readOnlySource'
import { createBoundAuth } from './productionAuth'
import { openProductionFirestore, type TestTransport } from './productionFirestore'
import { AUDIT_SA_EMAIL, type AuditIdentity } from './productionIdentity'
import { prepareReportFile, type ReportWriter } from './reportFile'
import { checkProjectWritePermissions, readTokenFromStdin, validateTokenInfo, type FetchLike, type TokenEvidence, type TokenStdin } from './tokenCheck'
import { toolRevision, type GitRunner, type ToolRevision } from './toolRevision'

export const REPORT_SCHEMA = 'effective-access-audit/2'

export interface ProductionOptions {
  preflight: boolean
  /** Required unless preflight */
  outPath?: string
}

export interface ProductionDeps {
  /** `pinnedIdentity()` in the CLI — `null` throughout PR-0c.1. Tests pass a synthetic one. */
  identity: AuditIdentity | null
  env: Record<string, string | undefined>
  stdin: TokenStdin
  fetch: FetchLike
  git: GitRunner
  repoRoot: string
  timeoutMs: number
  now?: () => number
  /** Test only: a local TLS endpoint instead of firestore.googleapis.com */
  transport?: TestTransport
  out: (line: string) => void
  err: (line: string) => void
  /** Ends the process. Called by the timeout and signal handlers. */
  exit: (code: number) => void
  onSignal: (signal: 'SIGINT' | 'SIGTERM', handler: () => void) => () => void
}

type Stage = 'IDENTITY' | 'TOOL_REVISION' | 'REPORT_FILE' | 'STDIN' | 'TOKENINFO' | 'IAM' | 'FIRESTORE_READ' | 'FIRESTORE_SHUTDOWN' | 'RUNTIME_BINDING' | 'ANALYZE' | 'WRITE'

const SDK_RETRY_NOTE = 'One CLI invocation; no application retry. Inside one query the Firestore SDK may resend the request (google-gax retry-request: up to 2 more attempts on an error before any response; RunQuery retry codes). Billing counts documents actually returned.'
const COST_NOTE = 'Estimate only. Firestore bills about one read per document returned, and at least one per query; the free quota is shared with production traffic and is not guaranteed to cover this run.'

const GRPC_NAMES = ['OK', 'CANCELLED', 'UNKNOWN', 'INVALID_ARGUMENT', 'DEADLINE_EXCEEDED', 'NOT_FOUND', 'ALREADY_EXISTS', 'PERMISSION_DENIED',
  'RESOURCE_EXHAUSTED', 'FAILED_PRECONDITION', 'ABORTED', 'OUT_OF_RANGE', 'UNIMPLEMENTED', 'INTERNAL', 'UNAVAILABLE', 'DATA_LOSS', 'UNAUTHENTICATED']

function failureCode(e: unknown): string {
  if (e instanceof AuditError && e.code) return e.code
  const code = typeof e === 'object' && e !== null && 'code' in e ? (e as { code: unknown }).code : undefined
  if (typeof code === 'number' && Number.isInteger(code) && code >= 0 && code < GRPC_NAMES.length) return `GRPC_${GRPC_NAMES[code]}`
  return 'UNEXPECTED'
}

export async function runProductionAudit(options: ProductionOptions, deps: ProductionDeps): Promise<number> {
  const now = deps.now ?? Date.now
  const startedAt = new Date(now()).toISOString()
  let stage: Stage = 'IDENTITY'
  let writer: ReportWriter | null = null
  let tool: ToolRevision | null = null
  let tokenEvidence: TokenEvidence | null = null
  let ended = false

  const target = { projectId: deps.identity?.projectId ?? null, databaseId: deps.identity?.databaseId ?? null }

  /** Set just before the complete report is handed to the writer */
  let completeAttempted = false

  type Written = 'recorded' | 'recorded-partial-left' | 'complete-partial-left' | 'not-written' | 'no-file'

  /** What is on disk now, read from the writer — never assumed (F30, F34). */
  const onDisk = (): Written => {
    if (!writer) return 'no-file'
    if (!writer.published) return 'not-written'
    if (completeAttempted) return writer.partialLeft ? 'complete-partial-left' : 'recorded'
    return writer.partialLeft ? 'recorded-partial-left' : 'recorded'
  }

  /**
   * Synchronous: safe from a timer or signal handler. Writes the failure
   * record once, then reports what really is on disk.
   */
  const recordFailure = (code: string): Written => {
    if (writer && !writer.finished) {
      try {
        writer.finish({
          schema: REPORT_SCHEMA,
          status: 'failed',
          stage,
          code,
          tool,
          target,
          identity: { expectedPrincipal: AUDIT_SA_EMAIL, validatedPrincipal: tokenEvidence },
          startedAt,
          failedAt: new Date(now()).toISOString(),
          rerun: 'Not without a new owner approval (D7-A)',
        })
      } catch {
        // onDisk() tells what came of it
      }
    }
    return onDisk()
  }

  const WHERE: Record<Written, string> = {
    'recorded': 'failure recorded in the report',
    'recorded-partial-left': 'failure recorded in the report, but its .partial file could not be removed — the run is incomplete',
    'complete-partial-left': 'the final report was written, but its .partial file could not be removed — the run is incomplete',
    'not-written': 'NO report or failure record could be written (a .partial file may remain) — the run is incomplete',
    'no-file': 'no report file was created',
  }
  const report = (code: string, message: string, written: Written) => {
    deps.err(`❌ ${message} [${code}, stage ${stage}] — ${WHERE[written]}. Do not rerun without a new approval.`)
  }

  // The deadline stays armed until the very end, SDK shutdown included (F31).
  // A timer cannot fire inside synchronous work (git, analysis, the report
  // write and its fsync); those are bounded on their own or documented.
  const abort = (code: string, exitCode: number, message: string) => {
    if (ended) return
    ended = true
    report(code, message, recordFailure(code))
    deps.exit(exitCode)
  }
  const timer = setTimeout(() => abort('TIMEOUT', 1, `The run did not finish within ${Math.round(deps.timeoutMs / 1000)} s`), deps.timeoutMs)
  const offInt = deps.onSignal('SIGINT', () => abort('INTERRUPTED', 130, 'Interrupted (SIGINT)'))
  const offTerm = deps.onSignal('SIGTERM', () => abort('INTERRUPTED', 143, 'Terminated (SIGTERM)'))
  const settle = () => {
    clearTimeout(timer)
    offInt()
    offTerm()
  }

  let db: Firestore | null = null
  try {
    // 1. Identity — before stdin, before any file, before any network
    const identity = deps.identity
    if (!identity) {
      throw new AuditError('Production is closed: the audit service account is not pinned yet (PR-0c.2 pins it after D7-A0)', 'AUDIT_IDENTITY_NOT_PINNED')
    }

    stage = 'TOOL_REVISION'
    tool = toolRevision(deps.git)

    if (!options.preflight) {
      stage = 'REPORT_FILE'
      if (!options.outPath) throw new AuditError('--out is required', 'OUT_MISSING')
      writer = prepareReportFile(options.outPath, deps.repoRoot)
    }

    stage = 'STDIN'
    const token = await readTokenFromStdin(deps.stdin)

    stage = 'TOKENINFO'
    tokenEvidence = await validateTokenInfo(deps.fetch, token, identity, now)

    stage = 'IAM'
    const iam = await checkProjectWritePermissions(deps.fetch, token, identity)

    if (options.preflight) {
      if (ended) return 1
      ended = true
      settle()
      deps.out(JSON.stringify({ schema: REPORT_SCHEMA, status: 'preflight-passed', tool, target, identity: { expectedPrincipal: identity.email, validatedPrincipal: tokenEvidence, projectWritePermissions: iam } }, null, 2))
      return 0
    }

    stage = 'FIRESTORE_READ'
    const bound = createBoundAuth(token)
    db = openProductionFirestore(identity, bound.auth, deps.env, deps.transport)
    const source = firestoreSource(db)
    const snapshot: Record<AuditCollection, RawDoc[]> = {
      users: await source.readCollection('users'),
      groups: await source.readCollection('groups'),
      folders: await source.readCollection('folders'),
      dashboards: await source.readCollection('dashboards'),
    }
    const finishedAt = new Date(now()).toISOString()

    // 2. Shut the client down before writing anything, still under the
    // deadline: a hang ends as TIMEOUT, a rejection as SHUTDOWN_FAILED, both
    // recorded as failures — fail closed, the data read is not published.
    stage = 'FIRESTORE_SHUTDOWN'
    const closing = db
    db = null
    try {
      await closing.terminate()
    } catch {
      throw new AuditError('The Firestore client did not shut down cleanly', 'SHUTDOWN_FAILED')
    }

    stage = 'RUNTIME_BINDING'
    const binding = bound.evidence()
    if (binding.denied.length > 0) throw new AuditError('The SDK reached for a credential the audit does not offer', 'RUNTIME_BINDING_DENIED')
    if (binding.headerCalls < 1) throw new AuditError('Firestore answered without asking for the validated token', 'RUNTIME_BINDING_UNUSED')

    stage = 'ANALYZE'
    const result = analyzeEffectiveAccess(snapshot, { showIds: false })

    stage = 'WRITE'
    if (ended) return 1
    if (!writer) throw new AuditError('Internal: no report file', 'OUT_MISSING')
    // Synchronous from here to the return: the timer cannot interleave
    completeAttempted = true
    writer.finish({
      schema: REPORT_SCHEMA,
      status: 'complete',
      tool,
      target,
      identity: {
        expectedPrincipal: identity.email,
        validatedPrincipal: tokenEvidence,
        projectWritePermissions: iam,
        runtimeBinding: { ...binding, note: 'Every header the transport asked for carried the token tokeninfo validated; no other credential source was offered' },
        serverConfirmed: 'not-collected',
      },
      startedAt,
      finishedAt,
      reads: source.stats,
      cost: { estimatedBilledReads: source.stats.estimatedBilledReads, note: COST_NOTE },
      retry: SDK_RETRY_NOTE,
      sdkShutdown: 'clean',
      report: result,
    })
    ended = true
    settle()
    deps.out('✅ Report written (status: complete). Do not rerun.')
    return 0
  } catch (e) {
    if (ended) return 1
    ended = true
    settle()
    // Leave the SDK to the process exit that follows; awaiting it could hang past the deadline
    if (db) void db.terminate().catch(() => undefined)
    const code = failureCode(e)
    const message = e instanceof AuditError ? e.message : formatCliError(e)
    report(code, message, recordFailure(code))
    return 1
  }
}
