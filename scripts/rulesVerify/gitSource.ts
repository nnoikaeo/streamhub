/**
 * The approved rules, read from the git object that was approved (F153).
 *
 * Fail-closed: a git command that fails, is killed, times out or cannot start is
 * an error, never an empty answer. `test -z "$(git status …)"` passes when git
 * itself fails, and that is the mistake this file exists to avoid.
 *
 * Read-only: nothing here checks out, refreshes or writes the index.
 */

import { spawnSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { RulesVerifyError, type Approval } from './contract'
import { assertRulesSource, gitBlobId } from './content'

/** Runs one git command and returns its stdout, or throws */
export type GitRunner = (args: readonly string[]) => Buffer

/** The caller's environment without anything that points git at another repository or changes its answers */
export function gitEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => !name.toUpperCase().startsWith('GIT_'))),
    GIT_NO_REPLACE_OBJECTS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    LC_ALL: 'C',
  }
}

/**
 * Settings that make `status` report less than there is. `core.excludesFile`
 * also covers ~/.config/git/ignore, which git reads without any config.
 */
const HONEST = [
  '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.ignoreStat=false',
  '-c', 'core.fileMode=true', '-c', 'core.excludesFile=/dev/null',
]

export const realGit = (root: string, options: { timeoutMs?: number, env?: NodeJS.ProcessEnv } = {}): GitRunner => (args) => {
  const result = spawnSync('git', [...HONEST, ...args], {
    cwd: root,
    env: gitEnvironment(options.env ?? process.env),
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: options.timeoutMs ?? 10_000,
    maxBuffer: 32 * 1024 * 1024,
  })
  // `error` covers a missing binary, a timeout and output over the limit
  if (result.error || result.signal !== null || result.status !== 0) throw new RulesVerifyError('GIT_UNAVAILABLE')
  return result.stdout
}

const line = (output: Buffer) => output.toString('utf8').replace(/\n$/, '')
const records = (output: Buffer) => output.toString('utf8').split('\0').filter(Boolean)

export interface ApprovedSource {
  bytes: Buffer
  /** Equal to the approved ids by the time this exists */
  commit: string
  tree: string
  blob: string
}

/**
 * `HEAD` is the approved commit, it has the approved tree, the variant's path is
 * the approved blob, and the bytes hash back to the blob id.
 *
 * The working tree has no change to a tracked file and no untracked file that git
 * reports. Ignored files are allowed: node_modules and .env.local have to be
 * there. The approved bytes never come from any of them, but the installed
 * packages do run this check, so they are trusted, not verified.
 */
export function readApprovedSource(root: string, approval: Approval, git: GitRunner = realGit(root)): ApprovedSource {
  const top = line(git(['rev-parse', '--show-toplevel']))
  let sameRoot: boolean
  try {
    sameRoot = realpathSync(top) === realpathSync(root)
  } catch {
    sameRoot = false
  }
  if (!sameRoot) throw new RulesVerifyError('REPOSITORY_MISMATCH')
  if (line(git(['rev-parse', '--show-object-format'])) !== 'sha1') throw new RulesVerifyError('OBJECT_FORMAT_UNSUPPORTED')

  if (line(git(['rev-parse', '--verify', 'HEAD^{commit}'])) !== approval.commit) throw new RulesVerifyError('COMMIT_MISMATCH')
  if (line(git(['rev-parse', '--verify', `${approval.commit}^{tree}`])) !== approval.tree) throw new RulesVerifyError('TREE_MISMATCH')

  const entries = records(git(['ls-tree', '-z', '--full-tree', approval.commit, '--', approval.path]))
  if (entries.length === 0) throw new RulesVerifyError('SOURCE_MISSING')
  const entry = /^(\d{6}) (\w+) ([0-9a-f]{40})\t([\s\S]+)$/.exec(entries[0]!)
  // 100644 only: a symlink (120000), a submodule (160000) or a directory is not the rules
  if (entries.length !== 1 || !entry || entry[1] !== '100644' || entry[2] !== 'blob' || entry[4] !== approval.path) {
    throw new RulesVerifyError('SOURCE_NOT_REGULAR')
  }
  if (entry[3] !== approval.blob) throw new RulesVerifyError('BLOB_MISMATCH')

  // Flags first: they are what makes `status` stay silent about a change
  if (records(git(['ls-files', '-v', '-z'])).some(e => !e.startsWith('H '))) throw new RulesVerifyError('INDEX_FLAGS_SET')
  if (records(git(['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'])).length > 0) {
    throw new RulesVerifyError('WORKTREE_DIRTY')
  }
  // `.git/info/exclude` can hide a file from `status`. Harmless for local
  // settings, not for the rules or for the code of this check.
  if (records(git(['ls-files', '-z', '--others', '--exclude-per-directory=.gitignore', '--', 'scripts', 'rules'])).length > 0) {
    throw new RulesVerifyError('WORKTREE_DIRTY')
  }

  const bytes = git(['cat-file', 'blob', approval.blob])
  if (gitBlobId(bytes) !== approval.blob) throw new RulesVerifyError('BLOB_CORRUPT')

  // The approved bytes come from git. The copy on disk is compared as well,
  // without git's filters, because it is what a person looks at.
  let onDisk: Buffer
  try {
    const file = join(root, approval.path)
    if (!lstatSync(file).isFile()) throw new RulesVerifyError('WORKTREE_SOURCE_DIFFERS')
    onDisk = readFileSync(file)
  } catch {
    throw new RulesVerifyError('WORKTREE_SOURCE_DIFFERS')
  }
  if (!onDisk.equals(bytes)) throw new RulesVerifyError('WORKTREE_SOURCE_DIFFERS')

  assertRulesSource(bytes)
  return { bytes, commit: approval.commit, tree: approval.tree, blob: approval.blob }
}
