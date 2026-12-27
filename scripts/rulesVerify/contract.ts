/**
 * The contract of `npm run rules:verify` (Phase 12, F153): its arguments, its
 * exit codes, and everything it may say when it fails.
 *
 * A failure is a code from the table below and nothing else. The reason printed
 * is the fixed text next to the code, so an API error, a credential or a line of
 * git output has no way into a message.
 */

/**
 * - 0 `VERIFIED`: at the moment of the reads, the active `cloud.firestore`
 *   release of the approved project held exactly the bytes of the approved git
 *   blob. It does not say that the release has reached every server, that the
 *   rules work, or that anyone approved a deployment.
 * - 1 the active content is not the approved content, or cannot be shown to be
 * - 2 the arguments or the credential's identity are incomplete
 * - 3 the git source or the bundle is not what was approved
 * - 4 another project, database or configuration
 * - 5 it could not be checked
 * - 6 the active release is missing, ambiguous, or changed during the check
 */
export const EXIT = {
  VERIFIED: 0,
  CONTENT: 1,
  ARGUMENTS: 2,
  SOURCE: 3,
  TARGET: 4,
  UNAVAILABLE: 5,
  RELEASE: 6,
} as const

export type ExitCode = typeof EXIT[keyof typeof EXIT]

const FAILURES = {
  // ── arguments ──
  ARGUMENT_MISSING: [EXIT.ARGUMENTS, 'arguments', 'A required argument is missing or empty'],
  ARGUMENT_UNKNOWN: [EXIT.ARGUMENTS, 'arguments', 'An argument is not part of the contract'],
  ARGUMENT_DUPLICATE: [EXIT.ARGUMENTS, 'arguments', 'An argument is given more than once'],
  PROJECT_MALFORMED: [EXIT.ARGUMENTS, 'arguments', '--expected-project is not a Google Cloud project id'],
  VARIANT_UNSUPPORTED: [EXIT.ARGUMENTS, 'arguments', '--variant must be R-new, ER-1 or ER-2'],
  OBJECT_ID_MALFORMED: [EXIT.ARGUMENTS, 'arguments', '--commit, --tree and --blob take full 40-character lowercase git object ids'],
  OBJECT_ID_IS_CONTENT_HASH: [EXIT.ARGUMENTS, 'arguments', 'A 64-character SHA-256 was given where a git object id belongs; the two are never comparable'],
  DATABASE_UNSUPPORTED: [EXIT.TARGET, 'arguments', '--database must be (default)'],
  // ── git ──
  GIT_UNAVAILABLE: [EXIT.SOURCE, 'source', 'A git command failed, timed out or could not be started'],
  REPOSITORY_MISMATCH: [EXIT.SOURCE, 'source', 'Git does not resolve to the root of this repository'],
  OBJECT_FORMAT_UNSUPPORTED: [EXIT.SOURCE, 'source', 'The repository does not use SHA-1 object ids'],
  COMMIT_MISMATCH: [EXIT.SOURCE, 'source', 'HEAD is not the approved commit'],
  TREE_MISMATCH: [EXIT.SOURCE, 'source', 'The commit does not have the approved tree'],
  SOURCE_MISSING: [EXIT.SOURCE, 'source', 'The approved commit has no rules file for this variant'],
  SOURCE_NOT_REGULAR: [EXIT.SOURCE, 'source', 'The rules source is not a regular file'],
  BLOB_MISMATCH: [EXIT.SOURCE, 'source', 'The rules file in the commit is not the approved blob'],
  BLOB_CORRUPT: [EXIT.SOURCE, 'source', 'The bytes read from git do not hash to the approved blob'],
  WORKTREE_DIRTY: [EXIT.SOURCE, 'source', 'There are staged, unstaged or untracked changes'],
  INDEX_FLAGS_SET: [EXIT.SOURCE, 'source', 'A tracked file is marked assume-unchanged or skip-worktree'],
  WORKTREE_SOURCE_DIFFERS: [EXIT.SOURCE, 'source', 'The rules file on disk is not the approved blob'],
  // ── content ──
  SOURCE_ENCODING: [EXIT.SOURCE, 'content', 'The rules source is not valid UTF-8'],
  SOURCE_BOM: [EXIT.SOURCE, 'content', 'The rules source contains a byte order mark'],
  SOURCE_LINE_ENDING: [EXIT.SOURCE, 'content', 'The rules source contains a carriage return'],
  SOURCE_CONTROL_CHARACTER: [EXIT.SOURCE, 'content', 'The rules source contains a control character'],
  SOURCE_EMPTY: [EXIT.SOURCE, 'content', 'The rules source is empty'],
  SOURCE_FINAL_NEWLINE: [EXIT.SOURCE, 'content', 'The rules source must end with exactly one line feed'],
  // ── bundle ──
  BUNDLE_FAILED: [EXIT.SOURCE, 'bundle', 'The deployment bundle could not be written or read back'],
  BUNDLE_UNEXPECTED_FILE: [EXIT.SOURCE, 'bundle', 'The bundle holds something other than its two regular files'],
  BUNDLE_CONFIG_UNEXPECTED: [EXIT.SOURCE, 'bundle', 'The bundle configuration names more or other than one Firestore rules target'],
  BUNDLE_CONTENT_MISMATCH: [EXIT.SOURCE, 'bundle', 'The rules in the bundle are not the approved source'],
  // ── credential ──
  CREDENTIAL_MISSING: [EXIT.ARGUMENTS, 'credential', 'No service account credential is configured'],
  CREDENTIAL_EMPTY: [EXIT.ARGUMENTS, 'credential', 'A credential setting is present but blank; unset it or give it a value'],
  CREDENTIAL_AMBIGUOUS: [EXIT.ARGUMENTS, 'credential', 'More than one credential is configured in the same place; keep one'],
  CREDENTIAL_UNREADABLE: [EXIT.ARGUMENTS, 'credential', 'The service account credential could not be read'],
  CREDENTIAL_PROJECT_MISSING: [EXIT.ARGUMENTS, 'credential', 'The credential does not name its project'],
  CREDENTIAL_PROJECT_MISMATCH: [EXIT.TARGET, 'credential', 'The credential belongs to another project'],
  // ── API ──
  API_PERMISSION_DENIED: [EXIT.UNAVAILABLE, 'api', 'The Rules API refused the credential'],
  API_RATE_LIMITED: [EXIT.UNAVAILABLE, 'api', 'The Rules API is limiting requests'],
  API_SERVER_ERROR: [EXIT.UNAVAILABLE, 'api', 'The Rules API answered with a server error'],
  API_TIMEOUT: [EXIT.UNAVAILABLE, 'api', 'The Rules API did not answer in time'],
  API_FAILED: [EXIT.UNAVAILABLE, 'api', 'The Rules API could not be read'],
  API_RESPONSE_INVALID: [EXIT.UNAVAILABLE, 'api', 'The Rules API answered with an unexpected shape'],
  // ── release ──
  RELEASE_MISSING: [EXIT.RELEASE, 'release', 'The project has no cloud.firestore release'],
  RELEASE_NAME_MISMATCH: [EXIT.RELEASE, 'release', 'The API returned another release than the one asked for'],
  RULESET_PROJECT_MISMATCH: [EXIT.TARGET, 'release', 'The active ruleset belongs to another project'],
  RULESET_MISSING: [EXIT.RELEASE, 'release', 'The active ruleset does not exist'],
  RULESET_NAME_MISMATCH: [EXIT.RELEASE, 'release', 'The API returned another ruleset than the active one'],
  RULESET_FILE_COUNT: [EXIT.RELEASE, 'release', 'The active ruleset does not hold exactly one file'],
  RELEASE_CHANGED: [EXIT.RELEASE, 'release', 'The active release changed between two reads'],
  // ── result ──
  CONTENT_MISMATCH: [EXIT.CONTENT, 'comparison', 'The active rules are not the approved rules'],
  CONTENT_IDENTITY_UNPROVEN: [EXIT.CONTENT, 'comparison', 'The active rules differ from the approved rules in line endings or whitespace only; identity is not proven'],
  UNEXPECTED: [EXIT.UNAVAILABLE, 'internal', 'Unexpected error, details withheld because they may contain data'],
} as const satisfies Record<string, readonly [ExitCode, string, string]>

export type FailureCode = keyof typeof FAILURES

export class RulesVerifyError extends Error {
  override name = 'RulesVerifyError'
  constructor(readonly code: FailureCode) {
    super(FAILURES[code][2])
  }
}

/** Every thrown value as a code. Anything this code did not throw itself says nothing about its cause. */
export const failureCode = (error: unknown): FailureCode =>
  error instanceof RulesVerifyError ? error.code : 'UNEXPECTED'

export const exitCodeOf = (code: FailureCode): ExitCode => FAILURES[code][0]

export function describeFailure(code: FailureCode): string {
  const [exit, stage, reason] = FAILURES[code]
  return `❌ ${code} (exit ${exit}, ${stage}): ${reason}`
}

// ── arguments ───────────────────────────────────────────────────────────────

export const VARIANTS = {
  'R-new': 'firestore.rules',
  'ER-1': 'rules/emergency/er-1.rules',
  'ER-2': 'rules/emergency/er-2.rules',
} as const

export type Variant = keyof typeof VARIANTS

export interface Approval {
  project: string
  database: '(default)'
  variant: Variant
  /** Where the variant lives in the repository. Never taken from the caller. */
  path: string
  commit: string
  tree: string
  blob: string
}

const FLAGS = ['--expected-project', '--database', '--variant', '--commit', '--tree', '--blob'] as const
type Flag = typeof FLAGS[number]

export const usage = (command: string) => `Usage:
  npm run ${command} -- \\
    --expected-project <APPROVED_PROJECT> --database "(default)" \\
    --variant <R-new|ER-1|ER-2> \\
    --commit <APPROVED_COMMIT> --tree <APPROVED_TREE> --blob <APPROVED_BLOB>

Every argument is required. Nothing is taken from .firebaserc, the credential,
the latest commit or the working tree.`

function objectId(value: string): string {
  if (/^[0-9a-f]{40}$/.test(value)) return value
  throw new RulesVerifyError(/^[0-9a-f]{64}$/i.test(value) ? 'OBJECT_ID_IS_CONTENT_HASH' : 'OBJECT_ID_MALFORMED')
}

export function parseApproval(argv: readonly string[]): Approval {
  const given = new Map<Flag, string>()
  for (let i = 0; i < argv.length; i += 2) {
    const flag = FLAGS.find(f => f === argv[i])
    if (!flag) throw new RulesVerifyError('ARGUMENT_UNKNOWN')
    if (given.has(flag)) throw new RulesVerifyError('ARGUMENT_DUPLICATE')
    const value = argv[i + 1]
    // `--commit --tree …` is a forgotten value, not a commit called `--tree`
    if (value === undefined || value.trim() === '' || value.startsWith('--')) throw new RulesVerifyError('ARGUMENT_MISSING')
    given.set(flag, value)
  }
  const need = (flag: Flag): string => {
    const value = given.get(flag)
    if (value === undefined) throw new RulesVerifyError('ARGUMENT_MISSING')
    return value
  }
  const [project, database, variant, commit, tree, blob] = FLAGS.map(need) as [string, string, string, string, string, string]

  // Google's own rule for project ids; it also keeps the value out of any path or shell trick
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) throw new RulesVerifyError('PROJECT_MALFORMED')
  if (database !== '(default)') throw new RulesVerifyError('DATABASE_UNSUPPORTED')
  if (!Object.hasOwn(VARIANTS, variant)) throw new RulesVerifyError('VARIANT_UNSUPPORTED')
  return {
    project,
    database,
    variant: variant as Variant,
    path: VARIANTS[variant as Variant],
    commit: objectId(commit),
    tree: objectId(tree),
    blob: objectId(blob),
  }
}
