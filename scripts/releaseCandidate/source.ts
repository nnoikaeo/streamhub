/**
 * The source of a candidate, read from git objects alone (A3-Pre). Nothing here
 * looks at the working tree, and nothing checks out, fetches or writes.
 *
 * The allowed difference is worked out from the release and the policy, and the
 * real one is compared with it and with the statement. A statement that lists a
 * forbidden file therefore does not allow it.
 */

import { lstatSync } from 'node:fs'
import { realGit, type GitRunner } from '../rulesVerify/gitSource'
import { getErrorCode } from '../../shared/utils/errors'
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

/**
 * Every difference between two commits, renames as a deletion and an addition.
 * Without `--ignore-submodules=none` a .gitmodules file, committed or not, can
 * leave a submodule out of the answer.
 */
function difference(git: GitRunner, from: string, to: string, ...paths: string[]): Change[] {
  const parts = git(['diff-tree', '-r', '-z', '--raw', '--full-index', '--no-renames', '--no-ext-diff', '--ignore-submodules=none', from, to, '--', ...paths]).toString('utf8').split('\0')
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
  // A grafts file changes the parents git reports. `git replace` is already off in the runner
  if (isThere(line(git(['rev-parse', '--path-format=absolute', '--git-path', 'info/grafts'])))) throw new CandidateError('HISTORY_INCOMPLETE')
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

function isThere(path: string): boolean {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') return false
    throw new CandidateError('GIT_UNAVAILABLE')
  }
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

/** A new file next to the other server tests. The tests of rules, configuration and emulator stay those of the release */
const OWN_TEST = /^tests\/server\/[\w-]+\.test\.ts$/
/**
 * The spellings Vitest has for leaving tests out. A text check: it finds the
 * careless one, not one that hides, and says nothing about what a test proves.
 */
const DISABLED = [
  /(?:\.\s*|\[\s*['"`])(?:skip|only|todo|skipIf|runIf|fails)\b/,
  /\b(?:skip|only|todo|fails)['"`]?\s*:/,
  /\b(?:xit|xtest|xdescribe|fit|fdescribe)\s*\(/,
]
const HAS_TEST = /^\s*(?:it|test)\b\s*[.(]/m

function assertClosing(git: GitRunner, commit: string, actual: Change[]): void {
  if (!actual.some(c => c.path === CLOSING_FILE && c.change === 'added')) throw new CandidateError('CLOSING_FILE_MISSING')
  const tests = actual.filter(c => c.path !== CLOSING_FILE)
  if (tests.some(c => c.change !== 'added' || !OWN_TEST.test(c.path))) throw new CandidateError('PATH_NOT_ALLOWED')
  if (!tests.length) throw new CandidateError('TEST_MISSING')
  const texts = tests.map(c => git(['cat-file', 'blob', c.blob!]).toString('utf8'))
  if (texts.some(t => DISABLED.some(d => d.test(t)))) throw new CandidateError('TEST_DISABLED')
  if (!texts.every(t => HAS_TEST.test(t))) throw new CandidateError('TEST_MISSING')
  // Nitro runs middleware in the order of its file names, sorted with localeCompare. First by code unit as well, so no locale matters
  const names = git(['ls-tree', '-r', '-z', '--name-only', '--full-tree', commit, '--', 'server/middleware/']).toString('utf8').split('\0').filter(Boolean)
  if (names.some(n => n !== CLOSING_FILE && (n < CLOSING_FILE || n.localeCompare(CLOSING_FILE) < 0))) throw new CandidateError('CLOSING_FILE_NOT_FIRST')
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
  /** When the release was committed, from git */
  releasedAt: string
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

  const seconds = (id: string) => Number(line(git(['show', '--no-patch', '--format=%ct', id])))
  const [released, committed] = [seconds(s.release.commit), seconds(s.source.commit)]
  const nvmrc = line(git(['cat-file', 'blob', `${s.source.commit}:.nvmrc`])).trim()
  const major = /^v?(\d+)/.exec(nvmrc)?.[1]
  const lockfile = entryAt(git, s.source.commit, 'package-lock.json')
  if (!major || !lockfile || ![released, committed].every(Number.isSafeInteger)) throw new CandidateError('GIT_UNAVAILABLE')
  return { releasedAt: new Date(released * 1000).toISOString(), committedAt: new Date(committed * 1000).toISOString(), lockfile: lockfile.id, node: major, dropsLaterClientChanges }
}
