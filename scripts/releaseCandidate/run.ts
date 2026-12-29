/**
 * `candidate:check` and `candidate:artifact` from their arguments to their output
 * (A3-Pre). Offline: git objects, one statement and one directory are read, and
 * nothing is written, fetched, built or deployed.
 */

import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import type { GitRunner } from '../rulesVerify/gitSource'
import { parseUtc } from '../rulesVerify/utcTime'
import { identify, type ArtifactIdentity } from './artifact'
import { CandidateError, describeProblem, EXIT, LIMITS, parseStatement, POLICY, type OpenCode, type Policy, type Statement } from './contract'
import { checkSource, gitOf, type SourceFacts } from './source'

export const USAGE = `Usage:
  npm run candidate:check -- --statement <FILE> --expected-project <ID> [--artifact <DIR>]
  npm run candidate:artifact -- --artifact <DIR> [--list]

Offline. The first compares a candidate with its statement, the second prints the identity of a build output.`

export interface Output { exit: number, out: string, err: string }

function parseArguments(argv: readonly string[], allowed: readonly string[], required: readonly string[]): Map<string, string> {
  const given = new Map<string, string>()
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i]!, argv[i + 1]]
    if (!allowed.includes(flag) || given.has(flag) || !value || value.startsWith('--')) throw new CandidateError('ARGUMENTS_INVALID')
    given.set(flag, value)
  }
  if (!required.every(flag => given.has(flag))) throw new CandidateError('ARGUMENTS_INVALID')
  return given
}

function readStatement(name: string): string {
  try {
    const file = openSync(name, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(file)
      if (!stat.isFile() || stat.size === 0 || stat.size > 64 * 1024) throw new Error('size')
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(file))
    } finally {
      closeSync(file)
    }
  } catch {
    throw new CandidateError('FILE_UNREADABLE')
  }
}

function checkArtifact(s: Statement, facts: SourceFacts, identity: ArtifactIdentity | null): OpenCode[] {
  const a = s.artifact
  if (identity && identity.closed !== (s.candidate === 'RC-3')) throw new CandidateError('ARTIFACT_WRONG_STATE')
  if (!a) return ['ARTIFACT_NOT_STATED']
  if (a.commit !== s.source.commit || a.tree !== s.source.tree || a.lockfile !== facts.lockfile) throw new CandidateError('ARTIFACT_OTHER_SOURCE')
  if (a.node.slice(1).split('.')[0] !== facts.node) throw new CandidateError('ARTIFACT_NODE')
  if (!identity) return ['ARTIFACT_NOT_READ']
  if (a.files !== identity.files || a.sha256 !== identity.sha256) throw new CandidateError('ARTIFACT_MISMATCH')
  return []
}

function checkEvidence(s: Statement, policy: Policy): OpenCode[] {
  const seen = new Set<string>()
  for (const e of s.evidence) {
    const key = `${e.kind} ${e.name}`
    if (seen.has(key)) throw new CandidateError('EVIDENCE_DUPLICATE')
    seen.add(key)
    if (e.kind === 'check' && !policy.checks.includes(e.name)) throw new CandidateError('EVIDENCE_UNKNOWN')
    if (e.commit !== s.source.commit) throw new CandidateError('EVIDENCE_OTHER_COMMIT')
    if (e.result !== 'passed') throw new CandidateError('EVIDENCE_FAILED')
  }
  const open: OpenCode[] = []
  if (!policy.checks.every(name => seen.has(`check ${name}`))) open.push('CHECK_MISSING')
  if (!s.evidence.some(e => e.kind === 'source-review')) open.push('SOURCE_REVIEW_MISSING')
  if (!s.evidence.some(e => e.kind === 'artifact-review')) open.push('ARTIFACT_REVIEW_MISSING')
  return open
}

/**
 * An artifact review holds for one build only: the stated identity, and not from before that build.
 * Commit, tree and lockfile come with it, because `checkArtifact` compares the artifact with the source.
 */
function checkArtifactReviews(s: Statement): void {
  for (const e of s.evidence) {
    if (e.kind !== 'artifact-review') continue
    if (e.artifact !== s.artifact?.sha256) throw new CandidateError('EVIDENCE_OTHER_ARTIFACT')
    // A build that was repeated has a later time, also when its content came out the same
    if (parseUtc(e.at)! < parseUtc(s.artifact!.builtAt)!) throw new CandidateError('EVIDENCE_BEFORE_ARTIFACT')
  }
}

/** The release committed, then frozen, then the candidate committed, then everything else; nothing after now */
function checkOrder(s: Statement, facts: SourceFacts, now: string): void {
  const at = (value: string) => parseUtc(value)!
  const committed = at(facts.committedAt)
  const later = [...(s.artifact ? [s.artifact.builtAt] : []), ...s.evidence.map(e => e.at)].map(at)
  // Git keeps whole seconds
  const frozen = at(s.release.frozenAt) / 1_000_000_000n * 1_000_000_000n
  if (frozen < at(facts.releasedAt) || frozen > committed || committed > at(now) || later.some(t => t < committed || t > at(now))) throw new CandidateError('ORDER_INVALID')
}

export interface Options { policy?: Policy, now?: string, git?: GitRunner }

export function runCheck(argv: readonly string[], root: string, options: Options = {}): Output {
  try {
    const { policy = POLICY, now = new Date().toISOString(), git = gitOf(root) } = options
    const args = parseArguments(argv, ['--statement', '--expected-project', '--artifact'], ['--statement', '--expected-project'])
    const s = parseStatement(readStatement(args.get('--statement')!))
    if (s.project !== args.get('--expected-project')) throw new CandidateError('PROJECT_MISMATCH')
    const facts = checkSource(git, s, policy)
    const directory = args.get('--artifact')
    const identity = directory === undefined ? null : identify(directory)
    const open = [...checkArtifact(s, facts, identity), ...checkEvidence(s, policy)]
    checkOrder(s, facts, now)
    checkArtifactReviews(s)
    const decision = open.length ? 'complete-checks' : 'owner-decision'
    const body = {
      decision, problem: null, candidate: s.candidate,
      release: s.release.commit, source: s.source.commit, tree: s.source.tree,
      changedFiles: s.changes.length, artifactSha256: identity?.sha256 ?? null, open,
      limits: [...LIMITS, ...(facts.dropsLaterClientChanges ? ['LATER_CLIENT_CHANGES_DROPPED'] : [])],
    }
    return { exit: open.length ? EXIT.COMPLETE_CHECKS : EXIT.OWNER_DECISION, out: JSON.stringify(body, null, 2), err: '' }
  } catch (error) {
    return stopped(error)
  }
}

export function runArtifact(argv: readonly string[]): Output {
  try {
    const list = argv.at(-1) === '--list'
    const identity = identify(parseArguments(list ? argv.slice(0, -1) : argv, ['--artifact'], ['--artifact']).get('--artifact')!)
    const { files, sha256, closed } = identity
    // `sha256` is the hash of the listing itself, so the listing can be checked with `shasum`
    return { exit: 0, out: list ? identity.lines.join('\n') : JSON.stringify({ files, sha256, closed }, null, 2), err: '' }
  } catch (error) {
    return stopped(error)
  }
}

export function stopped(error: unknown): Output {
  const code = error instanceof CandidateError ? error.code : 'UNEXPECTED'
  const usage = code === 'ARGUMENTS_INVALID'
  const err = describeProblem(code)
  return { exit: usage ? EXIT.ARGUMENTS : EXIT.STOP, out: JSON.stringify({ decision: 'stop', problem: code }, null, 2), err: usage ? `${err}\n\n${USAGE}` : err }
}
