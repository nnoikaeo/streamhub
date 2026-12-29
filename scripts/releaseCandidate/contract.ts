/**
 * The contract of `npm run candidate:check` (Phase 12, A3-Pre): what a rollback
 * candidate may change, what its statement has to say, and how the check ends.
 *
 * A candidate is the frozen release plus one approved difference:
 *
 * | | |
 * |---|---|
 * | RC-1 | the client as it was before PR-1c, on the server of the release |
 * | RC-3 | the release with one middleware that closes the server API |
 *
 * Any other file, even one, is a refusal. No exit code is 0: the best result
 * there is hands the decision to the owner.
 */

import { parseStrictJson } from '../audit/strictJson'
import { parseUtc } from '../rulesVerify/utcTime'

export type CandidateName = 'RC-1' | 'RC-3'

export const EXIT = { ARGUMENTS: 2, OWNER_DECISION: 10, COMPLETE_CHECKS: 11, STOP: 12 } as const

/** Where RC-1 goes back to. Commits of `develop`, fixed by the recovery design; a test passes its own */
export interface Policy {
  /** The client before PR-1c */
  anchor: string
  /** The merge of PR-1c. What its tests changed since the anchor is what RC-1 takes back */
  clientChange: string
  /** The CI jobs that have to pass on the candidate's own commit */
  checks: readonly string[]
}

export const POLICY: Policy = {
  anchor: '8281ed642fd39c1253a95842e470024de9439f1b',
  clientChange: 'e86e0129b49b8b96f8dc84d6fe1b53941522c089',
  checks: ['checks', 'rules'],
}

export const CLOSING_FILE = 'server/middleware/00.closed.ts'
export const CLOSING_MARK = 'SERVER_CLOSED'

const PROBLEMS = {
  // ── arguments and statement ──
  ARGUMENTS_INVALID: 'The arguments are not one of the two forms in the usage',
  FILE_UNREADABLE: 'The statement is not a readable regular file of an acceptable size in UTF-8',
  STATEMENT_INVALID: 'The statement is not strict JSON with exactly the required fields and forms',
  PROJECT_MISMATCH: 'The statement is for another project',
  CHANGE_LISTED_TWICE: 'The statement lists a path twice',
  // ── git ──
  GIT_UNAVAILABLE: 'A git command failed, so nothing can be said about the source',
  HISTORY_INCOMPLETE: 'The clone is shallow or has a grafts file; ancestry cannot be shown',
  COMMIT_UNKNOWN: 'A named commit is not in this clone',
  TREE_MISMATCH: 'A commit does not have the stated tree',
  MAIN_NOT_IN_RELEASE: 'main is not an ancestor of the release',
  RELEASE_NOT_BASE: 'The candidate is not made from the release alone',
  // ── allowlist ──
  CHANGE_NOT_LISTED: 'The candidate changes a file that the statement does not list',
  CHANGE_NOT_MADE: 'The statement lists a change that the candidate does not have',
  CHANGE_DIFFERS: 'A listed change is of another kind or has other content',
  FILE_NOT_REGULAR: 'A changed file is a link, a submodule or executable',
  PATH_NOT_ALLOWED: 'The candidate changes a file that this kind of candidate may not change',
  CLOSING_FILE_MISSING: 'RC-3 does not add the closing middleware',
  CLOSING_FILE_NOT_FIRST: 'Another middleware runs before the closing one',
  CLOSING_FILE_PRESENT: 'RC-1 contains the closing middleware',
  TEST_MISSING: 'RC-3 adds no test of its own, or a test file without a test',
  TEST_DISABLED: 'An added test skips or singles out tests',
  CLIENT_NOT_ANCHOR: 'The client is not exactly the one RC-1 goes back to',
  TEST_NOT_RESTORED: 'A test of the client change is still there, or not as it was before',
  TEST_CHANGED_SINCE: 'A test of the client change was changed again later; what to go back to needs a decision',
  // ── artifact and evidence ──
  ARTIFACT_UNREADABLE: 'The artifact is not a directory of regular files and links that stay inside it',
  ARTIFACT_NOT_OUTPUT: 'The directory is not a whole build output: server/index.mjs or public/ is not there',
  ARTIFACT_MISMATCH: 'The artifact is not the one in the statement',
  ARTIFACT_OTHER_SOURCE: 'The artifact is stated to come from another commit, tree or lockfile',
  ARTIFACT_NODE: 'The artifact was built with another major version of Node than .nvmrc names',
  ARTIFACT_WRONG_STATE: 'The built server is closed where it should be open, or open where it should be closed',
  EVIDENCE_OTHER_COMMIT: 'A check or review was made on another commit',
  EVIDENCE_FAILED: 'A check or review did not pass',
  EVIDENCE_DUPLICATE: 'The same check or review is stated twice',
  EVIDENCE_UNKNOWN: 'A check that is not one of the required ones is stated',
  EVIDENCE_OTHER_ARTIFACT: 'An artifact review is of another build output than the stated one, or none is stated',
  EVIDENCE_BEFORE_ARTIFACT: 'An artifact review is older than the build it is said to be of',
  ORDER_INVALID: 'The times run backwards, or lie in the future',
  UNEXPECTED: 'Unexpected error, details withheld because they may contain data',
} as const

export type ProblemCode = keyof typeof PROBLEMS

export class CandidateError extends Error {
  override name = 'CandidateError'
  constructor(readonly code: ProblemCode) {
    super(PROBLEMS[code])
  }
}

export const describeProblem = (code: ProblemCode): string => PROBLEMS[code]

/** What is still open. None of these is a contradiction, and none of them is a pass */
export type OpenCode = 'ARTIFACT_NOT_STATED' | 'ARTIFACT_NOT_READ' | 'CHECK_MISSING' | 'SOURCE_REVIEW_MISSING' | 'ARTIFACT_REVIEW_MISSING'

/** What no result says */
export const LIMITS = ['FILES_NOT_SIGNED', 'CHECK_RESULTS_ONLY_STATED', 'ARTIFACT_ORIGIN_ONLY_STATED', 'MAIN_ONLY_STATED', 'CONTENT_NOT_JUDGED', 'NOT_DEPLOYED'] as const

export interface Change {
  path: string
  change: 'added' | 'modified' | 'deleted'
  /** The new content; null for a deleted file */
  blob: string | null
}

export interface ArtifactStatement {
  commit: string
  tree: string
  /** The blob of package-lock.json */
  lockfile: string
  node: string
  builtAt: string
  files: number
  sha256: string
}

/**
 * `check` and `source-review` are about the commit: they may be older than the build and say
 * nothing about it. `artifact-review` is about one build output, named by its identity.
 */
export interface Evidence {
  kind: 'check' | 'source-review' | 'artifact-review'
  name: string
  commit: string
  /** The `sha256` of the build output that was reviewed; null for the other two kinds */
  artifact: string | null
  result: 'passed' | 'failed'
  at: string
}

export interface Statement {
  candidate: CandidateName
  project: string
  main: string
  release: { commit: string, tree: string, frozenAt: string }
  source: { commit: string, tree: string }
  changes: Change[]
  artifact: ArtifactStatement | null
  evidence: Evidence[]
}

export const SCHEMA = 'release-candidate/2'
const SHA1 = /^[0-9a-f]{40}$/
const SHA256 = /^[0-9a-f]{64}$/
/** Plain relative paths: nothing absolute, no `.` or `..` part, no control character */
const PATH = /^(?!\/)(?!(?:.*\/)?\.{1,2}(?:\/|$))[^\p{Cc}\\]{1,300}(?<!\/)$/u

type Check<T> = (value: unknown) => T
const refuse = (): never => {
  throw new CandidateError('STATEMENT_INVALID')
}
const text = (form: RegExp): Check<string> => v => typeof v === 'string' && form.test(v) ? v : refuse()
const time: Check<string> = v => parseUtc(v) === null ? refuse() : v as string
const sha1 = text(SHA1)
const orNull = <T>(check: Check<T>): Check<T | null> => v => v === null ? null : check(v)
const listOf = <T>(check: Check<T>, max: number): Check<T[]> => v => Array.isArray(v) && v.length <= max ? Array.from(v, check) : refuse()
/** Exactly these keys: an unknown one is refused, none has a default */
const fields = <T extends Record<string, Check<unknown>>>(value: unknown, shape: T): { [K in keyof T]: ReturnType<T[K]> } => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse()
  const names = Object.keys(shape)
  if (Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))) return refuse()
  return Object.fromEntries(names.map(name => [name, shape[name]!((value as Record<string, unknown>)[name])])) as { [K in keyof T]: ReturnType<T[K]> }
}

export function parseStatement(file: string): Statement {
  let value: unknown
  try {
    value = parseStrictJson(file)
  } catch {
    return refuse()
  }
  const { schema: _schema, ...s } = fields(value, {
    schema: v => v === SCHEMA ? v : refuse(),
    candidate: v => v === 'RC-1' || v === 'RC-3' ? v : refuse(),
    project: text(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
    main: sha1,
    release: v => fields(v, { commit: sha1, tree: sha1, frozenAt: time }),
    source: v => fields(v, { commit: sha1, tree: sha1 }),
    changes: listOf((v): Change => {
      const c = fields(v, { path: text(PATH), change: text(/^(?:added|modified|deleted)$/), blob: orNull(sha1) })
      return (c.change === 'deleted') === (c.blob === null) ? c as Change : refuse()
    }, 200),
    artifact: orNull(v => fields(v, {
      commit: sha1, tree: sha1, lockfile: sha1, node: text(/^v\d{1,3}\.\d{1,3}\.\d{1,3}$/), builtAt: time,
      files: n => Number.isInteger(n) && (n as number) > 0 ? n as number : refuse(), sha256: text(SHA256),
    })),
    evidence: listOf((v): Evidence => {
      const e = fields(v, {
        kind: text(/^(?:check|source-review|artifact-review)$/), name: text(/^[a-z][a-z0-9-]{0,39}$/), commit: sha1,
        artifact: orNull(text(SHA256)), result: text(/^(?:passed|failed)$/), at: time,
      })
      return (e.kind === 'artifact-review') === (e.artifact !== null) ? e as Evidence : refuse()
    }, 20),
  })
  if (new Set(s.changes.map(c => c.path)).size !== s.changes.length) throw new CandidateError('CHANGE_LISTED_TWICE')
  return s
}
