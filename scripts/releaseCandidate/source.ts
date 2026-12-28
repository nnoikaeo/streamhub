/**
 * The source of a candidate, read from git objects alone (A3-Pre). Nothing here
 * looks at the working tree, and nothing checks out, fetches or writes.
 *
 * The allowed difference is worked out from the release and the policy, and the
 * real one is compared with it and with the statement. A statement that lists a
 * forbidden file therefore does not allow it.
 */

import { realGit, type GitRunner } from '../rulesVerify/gitSource'
import { CandidateError, CLOSING_FILE, type Change, type Policy, type Statement } from './contract'

const line = (output: Buffer) => output.toString('utf8').replace(/\n$/, '')

export function gitOf(root: string): GitRunner {
  const git = realGit(root)
  return (args) => {
    try {
      return git(args)
    } catch {
      throw new CandidateError('GIT_UNAVAILABLE')
    }
  }
}

interface Entry { mode: string, type: string, id: string }

/** One path of one commit, or null when it is not there. A directory comes back as its tree */
export function entryAt(git: GitRunner, commit: string, path: string): Entry | null {
  const record = git(['ls-tree', '-z', '--full-tree', commit, '--', path]).toString('utf8').split('\0').find(Boolean)
  const match = record && /^(\d{6}) (\w+) ([0-9a-f]{40})\t/.exec(record)
  if (!match) return null
  return { mode: match[1]!, type: match[2]!, id: match[3]! }
}

/** Every difference between two commits, renames as a deletion and an addition */
function difference(git: GitRunner, from: string, to: string, ...paths: string[]): Change[] {
  const parts = git(['diff-tree', '-r', '-z', '--raw', '--full-index', '--no-renames', '--no-ext-diff', from, to, '--', ...paths]).toString('utf8').split('\0')
  const changes: Change[] = []
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const match = /^:(\d{6}) (\d{6}) [0-9a-f]{40} ([0-9a-f]{40}) ([AMDT])$/.exec(parts[i]!)
    if (!match) throw new CandidateError('GIT_UNAVAILABLE')
    const [, oldMode, newMode, blob, letter] = match
    const deleted = letter === 'D'
    if (![deleted ? oldMode : newMode].every(m => m === '100644') || (letter !== 'A' && oldMode !== '100644')) throw new CandidateError('FILE_NOT_REGULAR')
    changes.push({ path: parts[i + 1]!, change: deleted ? 'deleted' : letter === 'A' ? 'added' : 'modified', blob: deleted ? null : blob! })
  }
  return changes
}

/** Not `merge-base --is-ancestor`: its "no" is an exit code, and a GitRunner takes any of those for a failure */
const isAncestor = (git: GitRunner, older: string, newer: string) => line(git(['rev-list', '--count', older, `^${newer}`])) === '0'

function assertCommits(git: GitRunner, s: Statement): void {
  if (line(git(['rev-parse', '--is-shallow-repository'])) !== 'false') throw new CandidateError('HISTORY_INCOMPLETE')
  for (const id of [s.main, s.release.commit, s.source.commit]) assertCommit(git, id)
  for (const { commit, tree } of [s.release, s.source]) {
    if (line(git(['rev-parse', '--verify', `${commit}^{tree}`])) !== tree) throw new CandidateError('TREE_MISMATCH')
  }
  // Holds only when develop goes into main with a merge commit, not a squash
  if (!isAncestor(git, s.main, s.release.commit)) throw new CandidateError('MAIN_NOT_IN_RELEASE')
  const parents = line(git(['rev-list', '--parents', `${s.release.commit}..${s.source.commit}`])).split('\n')
  // Each commit on the way has one parent, and the way starts at the release
  if (!isAncestor(git, s.release.commit, s.source.commit) || parents.some(p => p.split(' ').length !== 2)) throw new CandidateError('RELEASE_NOT_BASE')
}

function assertCommit(git: GitRunner, id: string): void {
  let type: string
  try {
    type = line(git(['cat-file', '-t', id]))
  } catch {
    throw new CandidateError('COMMIT_UNKNOWN')
  }
  if (type !== 'commit') throw new CandidateError('COMMIT_UNKNOWN')
}

function assertStated(actual: Change[], stated: Change[]): void {
  const left = new Map(stated.map(c => [c.path, c]))
  for (const c of actual) {
    const s = left.get(c.path)
    if (!s) throw new CandidateError('CHANGE_NOT_LISTED')
    if (s.change !== c.change || s.blob !== c.blob) throw new CandidateError('CHANGE_DIFFERS')
    left.delete(c.path)
  }
  if (left.size) throw new CandidateError('CHANGE_NOT_MADE')
}

const DISABLED = /\b(?:describe|it|test|suite)\s*(?:\.\s*\w+\s*)*\.\s*(?:skip|only|todo|skipIf|runIf|fails)\b/

function assertClosing(git: GitRunner, commit: string, actual: Change[]): void {
  if (!actual.some(c => c.path === CLOSING_FILE && c.change === 'added')) throw new CandidateError('CLOSING_FILE_MISSING')
  const tests = actual.filter(c => c.path !== CLOSING_FILE)
  if (tests.some(c => c.change !== 'added' || !/^tests\/.+\.test\.ts$/.test(c.path))) throw new CandidateError('PATH_NOT_ALLOWED')
  if (!tests.length) throw new CandidateError('TEST_MISSING')
  if (tests.some(c => DISABLED.test(git(['cat-file', 'blob', c.blob!]).toString('utf8')))) throw new CandidateError('TEST_DISABLED')
  // Nitro runs middleware in the order of its file names
  const names = git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit, '--', 'server/middleware/']).toString('utf8').split('\0').filter(Boolean)
  if (names.sort()[0] !== CLOSING_FILE) throw new CandidateError('CLOSING_FILE_NOT_FIRST')
}

/** Returns whether going back drops more of the client than PR-1c */
function assertClientRestored(git: GitRunner, s: Statement, actual: Change[], policy: Policy): boolean {
  for (const id of [policy.anchor, policy.clientChange]) assertCommit(git, id)
  const at = (commit: string, path: string) => JSON.stringify(entryAt(git, commit, path))
  if (entryAt(git, s.source.commit, CLOSING_FILE)) throw new CandidateError('CLOSING_FILE_PRESENT')
  const tests = difference(git, policy.anchor, policy.clientChange, 'tests').map(c => c.path)
  if (actual.some(c => !c.path.startsWith('app/') && !tests.includes(c.path))) throw new CandidateError('PATH_NOT_ALLOWED')
  if (at(s.source.commit, 'app') !== at(policy.anchor, 'app')) throw new CandidateError('CLIENT_NOT_ANCHOR')
  for (const path of tests) {
    if (at(s.release.commit, path) !== at(policy.clientChange, path)) throw new CandidateError('TEST_CHANGED_SINCE')
    if (at(s.source.commit, path) !== at(policy.anchor, path)) throw new CandidateError('TEST_NOT_RESTORED')
  }
  return at(s.release.commit, 'app') !== at(policy.clientChange, 'app')
}

export interface SourceFacts {
  /** When the candidate was committed, from git */
  committedAt: string
  /** The blob of package-lock.json, the same in the release and the candidate */
  lockfile: string
  /** The major version .nvmrc names */
  node: string
  /** RC-1: the client changed again after PR-1c, and that is dropped as well */
  dropsLaterClientChanges: boolean
}

export function checkSource(git: GitRunner, s: Statement, policy: Policy): SourceFacts {
  assertCommits(git, s)
  const actual = difference(git, s.release.commit, s.source.commit)
  assertStated(actual, s.changes)
  let dropsLaterClientChanges = false
  if (s.candidate === 'RC-3') assertClosing(git, s.source.commit, actual)
  else dropsLaterClientChanges = assertClientRestored(git, s, actual, policy)

  const seconds = Number(line(git(['show', '--no-patch', '--format=%ct', s.source.commit])))
  const nvmrc = line(git(['cat-file', 'blob', `${s.source.commit}:.nvmrc`])).trim()
  const major = /^v?(\d+)/.exec(nvmrc)?.[1]
  const lockfile = entryAt(git, s.source.commit, 'package-lock.json')
  if (!major || !lockfile || !Number.isSafeInteger(seconds)) throw new CandidateError('GIT_UNAVAILABLE')
  return { committedAt: new Date(seconds * 1000).toISOString(), lockfile: lockfile.id, node: major, dropsLaterClientChanges }
}
