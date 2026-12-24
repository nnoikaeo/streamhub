/**
 * Isolated git clones of this repository for the production-audit tests
 * (P0-1 PR-0c.2a, review F37, F43, F46). Test code only.
 *
 * - A clone of the COMMITTED HEAD, under a temporary base, with its identity
 *   set on purpose — `null` (unpinned, "U") or a synthetic unique ID ("P") —
 *   and committed inside the clone, so the audit's tool-revision check sees a
 *   clean tree. What the repository itself pins never decides which path a
 *   test takes.
 * - `--shared`: the clone reads this repository's objects and writes only its
 *   own. Nothing is written under ROOT.
 * - node_modules is a REAL directory in the clone holding one link per
 *   package to ROOT/node_modules — never a link to ROOT/node_modules itself —
 *   and a real `.bin/` holding only what the test writes. Every write goes
 *   through `writeNew`, which refuses a path whose parent is a link or
 *   resolves outside the base, and never follows or replaces a file.
 * - `rootFingerprint()` is compared before and after: tsx's link and the hash
 *   of what it points to, the names in ROOT/node_modules/.bin, and
 *   `git status` of ROOT.
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export const ROOT = resolve(import.meta.dirname, '../../..')
export const NET_GUARD = resolve(import.meta.dirname, 'netGuard.mjs')
export const SYNTHETIC_UNIQUE_ID = '100000000000000000001'

const IDENTITY_FILE = 'scripts/audit/productionIdentity.ts'
const IDENTITY_LINE = /^export const AUDIT_SA_UNIQUE_ID: string \| null = .*$/gm

// No global or system git config: the developer's hooks, signing or aliases never apply
const gitEnv = { PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' }
export const git = (cwd: string, args: string[]) =>
  execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** The parent of `path` is a real directory inside `base`, by real path. */
function assertInside(base: string, path: string): void {
  const parent = dirname(path)
  const st = lstatSync(parent)
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`fixture: ${parent} is not a real directory`)
  const realBase = realpathSync(base)
  const realParent = realpathSync(parent)
  if (realParent !== realBase && !realParent.startsWith(realBase + sep)) throw new Error(`fixture: ${parent} is outside the fixture base`)
}

/** Creates a new file; refuses to follow a link or replace anything. */
export function writeNew(base: string, path: string, content: string, mode = 0o600): void {
  assertInside(base, path)
  const fd = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, mode)
  try {
    writeSync(fd, content)
  } finally {
    closeSync(fd)
  }
}

export function mkdirNew(base: string, path: string): void {
  assertInside(base, path)
  mkdirSync(path, { mode: 0o700 })
  const st = lstatSync(path)
  if (!st.isDirectory() || st.isSymbolicLink()) throw new Error(`fixture: ${path} is not a real directory`)
}

export interface IsolatedClone {
  root: string
  sha: string
  uniqueId: string | null
}

/**
 * The shim every tsx run in a clone goes through: it logs its pid (exec keeps
 * it, so the guard's marker carries the same pid) and starts node with the
 * network guard ahead of tsx.
 */
export const tsxShim = () => `#!/usr/bin/env bash
# Test shim (P0-1 PR-0c.2a): every tsx run in this isolated clone goes through the network guard
echo "shim|$$|$*" >> "$FAKE_LOG"
exec node --import "${NET_GUARD}" --import tsx "$@"
`

export function createIsolatedClone(base: string, name: string, uniqueId: string | null, withShim: boolean): IsolatedClone {
  if (uniqueId !== null && !/^\d{1,32}$/.test(uniqueId)) throw new Error('fixture: a unique ID is decimal digits')
  // The clone tests committed code: uncommitted audit code would not be in it
  if (git(ROOT, ['status', '--porcelain', '--untracked-files=normal', '--', 'scripts']).trim() !== '') {
    throw new Error('fixture: scripts/ has uncommitted changes — commit them first; the isolated clone tests the committed HEAD')
  }
  const head = git(ROOT, ['rev-parse', 'HEAD']).trim()
  const root = join(base, name)
  assertInside(base, root)
  git(base, ['clone', '--quiet', '--shared', '--no-checkout', ROOT, root])
  git(root, ['checkout', '--quiet', '--detach', head])

  const file = join(root, IDENTITY_FILE)
  const text = readFileSync(file, 'utf8')
  const found = text.match(IDENTITY_LINE) ?? []
  if (found.length !== 1) throw new Error(`fixture: expected one AUDIT_SA_UNIQUE_ID line in ${IDENTITY_FILE}, found ${found.length}`)
  const line = `export const AUDIT_SA_UNIQUE_ID: string | null = ${uniqueId === null ? 'null' : `'${uniqueId}'`}`
  if (found[0] !== line) {
    assertInside(base, file)
    const fd = openSync(file, constants.O_WRONLY | constants.O_TRUNC | constants.O_NOFOLLOW)
    try {
      writeSync(fd, text.replace(IDENTITY_LINE, line))
    } finally {
      closeSync(fd)
    }
    git(root, ['-c', 'user.name=isolated-fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false',
      'commit', '--quiet', '--no-verify', '-m', `fixture: AUDIT_SA_UNIQUE_ID = ${uniqueId === null ? 'null' : 'synthetic'}`, '--', IDENTITY_FILE])
  }
  if (!readFileSync(file, 'utf8').split('\n').includes(line)) throw new Error('fixture: the identity line was not set')

  const modules = join(root, 'node_modules')
  mkdirNew(base, modules)
  for (const entry of readdirSync(join(ROOT, 'node_modules'))) {
    if (entry === '.bin') continue
    const link = join(modules, entry)
    assertInside(base, link)
    symlinkSync(join(ROOT, 'node_modules', entry), link)
  }
  mkdirNew(base, join(modules, '.bin'))
  if (withShim) writeNew(base, join(modules, '.bin', 'tsx'), tsxShim(), 0o755)

  const status = git(root, ['status', '--porcelain', '--untracked-files=normal'])
  if (status.trim() !== '') throw new Error(`fixture: the clone is not clean:\n${status}`)
  return { root, sha: git(root, ['rev-parse', 'HEAD']).trim(), uniqueId }
}

export interface RootFingerprint {
  tsxLink: string
  tsxTargetSha256: string
  binNames: string
  gitStatus: string
}

export function rootFingerprint(): RootFingerprint {
  const tsx = join(ROOT, 'node_modules/.bin/tsx')
  const st = lstatSync(tsx)
  return {
    tsxLink: st.isSymbolicLink() ? readlinkSync(tsx) : '(not a link)',
    tsxTargetSha256: createHash('sha256').update(readFileSync(realpathSync(tsx))).digest('hex'),
    binNames: readdirSync(join(ROOT, 'node_modules/.bin')).sort().join(','),
    gitStatus: git(ROOT, ['status', '--porcelain', '--untracked-files=all']),
  }
}

// ---- the guard's evidence -----------------------------------------------------

export interface GuardEntry { pid: number, thread: 'main' | 'hooks', kind: 'self-test' | 'denied' | 'denied-ipc' | 'allowed', what: string }
export interface GuardEvidence {
  /** role → pids that armed */
  armed: Array<{ role: string, pid: number }>
  hooksArmed: number[]
  entries: GuardEntry[]
}

export function readGuard(dir: string, caseId: string): GuardEvidence {
  const armed: GuardEvidence['armed'] = []
  const hooksArmed: number[] = []
  const entries: GuardEntry[] = []
  for (const f of readdirSync(dir)) {
    const parts = f.split('.')
    if (f.startsWith(`armed.${caseId}.`)) armed.push({ role: parts[parts.length - 2]!, pid: Number(parts[parts.length - 1]) })
    else if (f.startsWith(`hooks.${caseId}.`)) hooksArmed.push(Number(parts[parts.length - 1]))
    else if (f.startsWith(`attempts.${caseId}.`)) {
      const pid = Number(parts[parts.length - 2])
      for (const l of readFileSync(join(dir, f), 'utf8').split('\n').filter(Boolean)) entries.push({ pid, ...(JSON.parse(l) as Omit<GuardEntry, 'pid'>) })
    }
  }
  return { armed, hooksArmed, entries }
}

/** Refused attempts the application made — self-test and tsx's own local socket excluded. */
export const externalAttempts = (g: GuardEvidence) => g.entries.filter(e => e.kind === 'denied')
export const allowedCalls = (g: GuardEvidence) => g.entries.filter(e => e.kind === 'allowed').map(e => e.what)
