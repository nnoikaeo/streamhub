/**
 * The REAL audit CLI and the REAL wrapper, unpinned and with a synthetic pin,
 * in isolated clones under the network guard (P0-1 PR-0c.2a, review F36–F38,
 * F43–F46, F50–F53). Acceptance matrix rows M4–M9; M1–M3, M10 and M11 live in
 * productionAuth, productionRun/productionTransport, productionWrapper and
 * netGuard tests.
 *
 * No case is built to reach the network. A synthetic pin only gets the CLI as
 * far as stdin, which is empty or not a token — it stops there, before
 * tokeninfo. The guard is the second line: it refuses and logs any way out, and
 * every case requires zero external attempts. Every gcloud is the fake; the
 * PATH holds nothing else that could be one.
 *
 * Identity sources (F46): U = a clone of HEAD with `null` written in; P = the
 * same with SYNTHETIC_UNIQUE_ID. Neither depends on what this repository pins.
 * The repository's own value is M1 (productionAuth.test.ts); M6 runs here
 * against the repository itself, because the environment guard stops before
 * the identity matters.
 */

import { spawn, spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  NET_GUARD, ROOT, SYNTHETIC_UNIQUE_ID, allowedCalls, createIsolatedClone, externalAttempts, readGuard, rootFingerprint,
  type GuardEvidence, type IsolatedClone, type RootFingerprint,
} from './fixtures/isolatedClone'
import { gcloudOnPath, makeTestBin, testPath } from './fixtures/wrapperFakes'

const SA = 'streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com'
const PROD_ARGS = ['--target', 'production', '--project', 'streamhub-1c27a', '--confirm-production-read', '--json']
const FAKE_TOKEN = `ya29.${'C'.repeat(40)}`

let base = ''
let bin = ''
let U: IsolatedClone
let P: IsolatedClone
let fingerprint: RootFingerprint
let caseNo = 0

beforeAll(() => {
  fingerprint = rootFingerprint()
  base = mkdtempSync(join(tmpdir(), 'audit-isolated-'))
  bin = join(base, 'bin')
  mkdirSync(bin)
  makeTestBin(bin)
  U = createIsolatedClone(base, 'unpinned', null, true)
  P = createIsolatedClone(base, 'pinned', SYNTHETIC_UNIQUE_ID, true)
}, 120_000)

afterAll(() => {
  rmSync(base, { recursive: true, force: true })
  // F43: tsx untouched, nothing written under the repository
  expect(rootFingerprint()).toEqual(fingerprint)
})

interface Case { id: string, dir: string, tmp: string, out: string, log: string, home: string }
function newCase(name: string): Case {
  const id = `${name}-${++caseNo}`
  const dir = join(base, `case-${id}`)
  const c = { id, dir, tmp: join(dir, 'tmp'), out: join(dir, 'out'), log: join(dir, 'calls.log'), home: join(dir, 'home') }
  for (const d of [dir, c.tmp, c.out, c.home]) mkdirSync(d, { mode: 0o700 })
  return c
}
const guardOf = (c: Case): GuardEvidence => readGuard(c.dir, c.id)
const pidsOf = (g: GuardEvidence, role: string) => g.armed.filter(a => a.role === role).map(a => a.pid).sort()

/** The real CLI, started directly: node --import <guard> --import tsx <cli> (M4–M6) */
function cli(cwd: string, c: Case, args: string[], stdin: string, env: Record<string, string> = {}) {
  const r = spawnSync(process.execPath, ['--import', NET_GUARD, '--import', 'tsx', 'scripts/audit-effective-access.ts', ...args], {
    cwd,
    // No VITEST or CI: the environment guard passes, so the identity is what decides
    env: { PATH: testPath(bin), HOME: c.home, TMPDIR: c.tmp, NETGUARD_DIR: c.dir, NETGUARD_CASE: c.id, ...env },
    input: stdin,
    encoding: 'utf8',
    timeout: 60_000,
  })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, out: `${r.stdout}${r.stderr}` }
}

interface WrapperResult { code: number | null, stdout: string, stderr: string, gcloud: string[], shim: Array<{ pid: number, args: string }> }
/** The real wrapper of a clone, with the fake gcloud and the guarded tsx shim (M7–M9) */
function wrapper(clone: IsolatedClone, c: Case, args: string[], fake: Record<string, string> = {}): Promise<WrapperResult> {
  return new Promise((done) => {
    const child = spawn('/bin/bash', [join(clone.root, 'scripts/run-production-audit.sh'), ...args], {
      env: { PATH: testPath(bin), HOME: c.home, TMPDIR: c.tmp, FAKE_LOG: c.log, NETGUARD_DIR: c.dir, NETGUARD_CASE: c.id, ...fake },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => {
      stdout += String(d)
    })
    child.stderr.on('data', (d) => {
      stderr += String(d)
    })
    child.on('close', (code) => {
      const lines = existsSync(c.log) ? readFileSync(c.log, 'utf8').split('\n').filter(Boolean) : []
      const gcloud = lines.filter(l => l.startsWith('gcloud|')).map(l => l.split('|').slice(2).join('|'))
      const shim = lines.filter(l => l.startsWith('shim|')).map((l) => {
        const [, pid, ...rest] = l.split('|')
        return { pid: Number(pid), args: rest.join('|') }
      })
      done({ code, stdout, stderr, gcloud, shim })
    })
  })
}

/** The failure record the CLI writes when report mode stops at stdin (productionRun.ts recordFailure) */
function expectStdinFailureRecord(path: string, code: string, clone: IsolatedClone) {
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const record = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  expect(record).toEqual({
    schema: 'effective-access-audit/2',
    status: 'failed',
    stage: 'STDIN',
    code,
    tool: { gitSha: clone.sha, dirty: false, node: process.version },
    target: { projectId: 'streamhub-1c27a', databaseId: '(default)' },
    identity: { expectedPrincipal: SA, validatedPrincipal: null },
    startedAt: expect.any(String),
    failedAt: expect.any(String),
    rerun: 'Not without a new owner approval (D7-A)',
  })
}

const GIT_CALLS = ['git rev-parse HEAD', 'git status --porcelain --untracked-files=normal']
// spawn ... --ping (Node 24, async service) or execFileSync --service only (Node 22, sync API)
const isEsbuild = (w: string) => /^esbuild --service=\S+( --ping)?$/.test(w)

describe('the isolated clones (F37, F43, F46)', () => {
  it('U and P are clean checkouts of HEAD, differing only in the identity line', () => {
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim()
    for (const clone of [U, P]) {
      expect(spawnSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: clone.root, encoding: 'utf8' }).stdout).toBe('')
      const changed = spawnSync('git', ['diff', '--name-only', head, 'HEAD'], { cwd: clone.root, encoding: 'utf8' }).stdout.trim()
      expect(changed === '' || changed === 'scripts/audit/productionIdentity.ts').toBe(true)
    }
    expect(readFileSync(join(U.root, 'scripts/audit/productionIdentity.ts'), 'utf8')).toContain('export const AUDIT_SA_UNIQUE_ID: string | null = null\n')
    expect(readFileSync(join(P.root, 'scripts/audit/productionIdentity.ts'), 'utf8')).toContain(`export const AUDIT_SA_UNIQUE_ID: string | null = '${SYNTHETIC_UNIQUE_ID}'\n`)
  })

  it('node_modules is a real directory of per-package links, and .bin holds only the guarded shim', () => {
    for (const clone of [U, P]) {
      const nm = join(clone.root, 'node_modules')
      expect(lstatSync(nm).isSymbolicLink()).toBe(false)
      expect(lstatSync(join(nm, '.bin')).isSymbolicLink()).toBe(false)
      expect(readdirSync(join(nm, '.bin'))).toEqual(['tsx'])
      expect(lstatSync(join(nm, '.bin/tsx')).isSymbolicLink()).toBe(false)
      expect(readFileSync(join(nm, '.bin/tsx'), 'utf8')).toContain(`--import "${NET_GUARD}" --import tsx`)
      expect(lstatSync(join(nm, 'tsx')).isSymbolicLink()).toBe(true)
    }
  })

  it('the clones run the repository\'s wrapper, byte for byte', () => {
    const real = readFileSync(join(ROOT, 'scripts/run-production-audit.sh'))
    expect(readFileSync(join(U.root, 'scripts/run-production-audit.sh'))).toEqual(real)
    expect(readFileSync(join(P.root, 'scripts/run-production-audit.sh'))).toEqual(real)
  })

  it('the only gcloud on the test PATH is the fake (F51)', () => {
    expect(gcloudOnPath(bin)).toEqual([join(bin, 'gcloud')])
  })
})

describe('M4 — real CLI, unpinned (U) (F19)', { timeout: 120_000 }, () => {
  it.each([
    ['report', (c: Case) => ['--out', join(c.out, 'r.json')]],
    ['preflight', () => ['--preflight']],
  ])('%s: AUDIT_IDENTITY_NOT_PINNED before git, stdin or file; token on stdin never read or shown', (_n, extra) => {
    const c = newCase('m4')
    const r = cli(U.root, c, [...PROD_ARGS, ...extra(c)], `${FAKE_TOKEN}\n`)
    expect(r.code).toBe(1)
    expect(r.out).toContain('AUDIT_IDENTITY_NOT_PINNED')
    expect(r.out).not.toContain('CCCC')
    expect(readdirSync(c.out)).toEqual([])
    const g = guardOf(c)
    expect(g.armed.map(a => a.role)).toEqual(['audit-cli'])
    expect(externalAttempts(g)).toEqual([])
    // Identity comes first: not even git ran
    expect(allowedCalls(g).filter(w => w.startsWith('git'))).toEqual([])
  })
})

describe('M5 — real CLI, synthetic pin (P): stops at stdin, before tokeninfo', { timeout: 120_000 }, () => {
  it.each([
    ['empty', '', 'STDIN_EMPTY'],
    ['not a token', 'ya29.not a token!\n', 'STDIN_NOT_A_TOKEN'],
  ])('preflight, stdin %s → %s, no file', (_n, stdin, code) => {
    const c = newCase('m5p')
    const r = cli(P.root, c, [...PROD_ARGS, '--preflight'], stdin)
    expect(r.code).toBe(1)
    expect(r.out).toContain(`[${code}, stage STDIN]`)
    expect(r.out).toContain('no report file was created')
    expect(r.out).not.toContain('not a token!')
    expect(readdirSync(c.out)).toEqual([])
    const g = guardOf(c)
    expect(externalAttempts(g)).toEqual([])
    // Past the identity: git ran, exactly the two measured calls
    expect(allowedCalls(g).filter(w => !isEsbuild(w))).toEqual(GIT_CALLS)
  })

  it.each([
    ['empty', '', 'STDIN_EMPTY'],
    ['not a token', 'ya29.not a token!\n', 'STDIN_NOT_A_TOKEN'],
  ])('report, stdin %s → %s, failure record written, no .partial left', (_n, stdin, code) => {
    const c = newCase('m5r')
    const out = join(c.out, 'r.json')
    const r = cli(P.root, c, [...PROD_ARGS, '--out', out], stdin)
    expect(r.code).toBe(1)
    expect(r.out).toContain(`[${code}, stage STDIN] — failure recorded in the report`)
    expect(readdirSync(c.out)).toEqual(['r.json'])
    expectStdinFailureRecord(out, code, P)
    expect(readFileSync(out, 'utf8')).not.toContain('not a token!')
    expect(externalAttempts(guardOf(c))).toEqual([])
  })

  it('cold then warm tsx cache: esbuild is started only through an allowlisted shape, and only when cold (F50)', () => {
    const c = newCase('m5cache')
    const run = () => cli(P.root, c, [...PROD_ARGS, '--preflight'], '')
    const cold = run()
    const afterCold = guardOf(c)
    const warm = run()
    const afterWarm = guardOf(c)
    expect(cold.code).toBe(1)
    expect(warm.code).toBe(1)
    expect(afterCold.armed).toHaveLength(1)
    expect(afterWarm.armed).toHaveLength(2)
    const coldPid = afterCold.armed[0]!.pid
    const warmPid = afterWarm.armed.find(a => a.pid !== coldPid)!.pid
    const coldEsbuild = afterWarm.entries.filter(e => e.pid === coldPid && e.kind === 'allowed' && isEsbuild(e.what))
    const warmEsbuild = afterWarm.entries.filter(e => e.pid === warmPid && e.kind === 'allowed' && isEsbuild(e.what))
    expect(coldEsbuild.length).toBeGreaterThanOrEqual(1)
    expect(warmEsbuild).toEqual([])
    expect(externalAttempts(afterWarm)).toEqual([])
    // Nothing else was let through: only esbuild and the two git calls
    expect(afterWarm.entries.filter(e => e.kind === 'allowed').every(e => isEsbuild(e.what) || GIT_CALLS.includes(e.what))).toBe(true)
  })
})

describe('M6 — environment guard, real CLI in this repository', { timeout: 120_000 }, () => {
  it.each([
    ['HTTPS_PROXY', 'http://127.0.0.1:9'],
    ['NODE_OPTIONS', '--no-warnings'],
  ])('%s set → refused before the identity, git or stdin (tests the guard only — not the identity gate)', (name, value) => {
    const c = newCase('m6')
    const r = cli(ROOT, c, [...PROD_ARGS, '--preflight'], `${FAKE_TOKEN}\n`, { [name]: value })
    expect(r.code).toBe(1)
    expect(r.out).toContain(`Refusing to run: Refusing production while these variables are set: ${name}`)
    expect(r.out).not.toContain('CCCC')
    const g = guardOf(c)
    expect(externalAttempts(g)).toEqual([])
    expect(allowedCalls(g).filter(w => w.startsWith('git'))).toEqual([])
  })
})

describe('M7–M9 — the real wrapper in a clone, fake gcloud, guarded tsx', { timeout: 120_000 }, () => {
  const auditDirs = (c: Case) => readdirSync(c.tmp).filter(n => n.startsWith('streamhub-audit.'))

  it.each([['preflight'], ['run']])('M7 unpinned (U), %s: AUDIT_IDENTITY_NOT_PINNED — no directory, no gcloud call, no report (F28)', async (mode) => {
    const c = newCase('m7')
    const r = await wrapper(U, c, mode === 'run' ? ['run', join(c.out, 'r.json')] : ['preflight'])
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('AUDIT_IDENTITY_NOT_PINNED')
    expect(r.stdout).toContain('AUDIT_RESULT=not-run (identity not pinned)')
    expect(r.gcloud).toEqual([])
    expect(auditDirs(c)).toEqual([])
    expect(readdirSync(c.out)).toEqual([])
    expect(existsSync(join(c.home, '.config/gcloud'))).toBe(false)
    const g = guardOf(c)
    expect(r.shim.map(s => s.args)).toEqual(['scripts/audit-identity-check.ts'])
    expect(pidsOf(g, 'identity-check')).toEqual(r.shim.map(s => s.pid))
    expect(pidsOf(g, 'audit-cli')).toEqual([])
    expect(externalAttempts(g)).toEqual([])
  })

  it.each([['preflight'], ['run']])('M8 synthetic pin (P), %s, gcloud login fails: stops before any token is minted', async (mode) => {
    const c = newCase('m8')
    const r = await wrapper(P, c, mode === 'run' ? ['run', join(c.out, 'r.json')] : ['preflight'], { FAKE_LOGIN: 'fail' })
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('AUDIT_RESULT=not-run (gcloud login failed)')
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=skipped (no login stored) dir=removed')
    expect(r.gcloud).toEqual(['auth login --quiet'])
    expect(auditDirs(c)).toEqual([])
    expect(readdirSync(c.out)).toEqual([])
    const g = guardOf(c)
    expect(r.shim.map(s => s.args)).toEqual(['scripts/audit-identity-check.ts'])
    expect(pidsOf(g, 'identity-check')).toEqual(r.shim.map(s => s.pid))
    expect(pidsOf(g, 'audit-cli')).toEqual([])
    expect(externalAttempts(g)).toEqual([])
  })

  it.each([
    ['preflight', 'empty', 'STDIN_EMPTY'],
    ['preflight', 'invalid', 'STDIN_NOT_A_TOKEN'],
    ['run', 'empty', 'STDIN_EMPTY'],
    ['run', 'invalid', 'STDIN_NOT_A_TOKEN'],
  ])('M9 synthetic pin (P), %s, print-access-token gives %s with exit 0: the real CLI stops at stdin (%s); revoke, directory removed', async (mode, print, code) => {
    const c = newCase('m9')
    const out = join(c.out, 'r.json')
    const r = await wrapper(P, c, mode === 'run' ? ['run', out] : ['preflight'], { FAKE_PRINT: print })
    expect(r.code).toBe(1)
    expect(r.stderr).toContain(`[${code}, stage STDIN]`)
    expect(r.stdout).toContain('AUDIT_RESULT=failed (audit exit 1)')
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=ok dir=removed')
    expect(r.gcloud).toEqual(['auth login --quiet', `auth print-access-token --impersonate-service-account=${SA} --lifetime=900`, 'auth revoke --all'])
    expect(`${r.stdout}${r.stderr}`).not.toContain('FAKEPRINT')
    expect(auditDirs(c)).toEqual([])
    if (mode === 'run') {
      expect(readdirSync(c.out)).toEqual(['r.json'])
      expectStdinFailureRecord(out, code, P)
    } else {
      expect(readdirSync(c.out)).toEqual([])
    }
    const g = guardOf(c)
    expect(r.shim.map(s => s.args.split(' ')[0])).toEqual(['scripts/audit-identity-check.ts', 'scripts/audit-effective-access.ts'])
    expect(pidsOf(g, 'identity-check')).toEqual([r.shim[0]!.pid])
    expect(pidsOf(g, 'audit-cli')).toEqual([r.shim[1]!.pid])
    expect(g.hooksArmed.sort()).toEqual([r.shim[0]!.pid, r.shim[1]!.pid].sort())
    expect(externalAttempts(g)).toEqual([])
  })
})
