/**
 * scripts/run-production-audit.sh — the owner's wrapper (P0-1 PR-0c.1, review
 * F13, F22, F27, F28, F29, F32). Never calls the real gcloud: a fake one is
 * first on PATH and records every call.
 *
 * Two setups:
 * - The REAL repository's wrapper. Production is closed (identity not
 *   pinned), so it must refuse before any directory or gcloud call (F28).
 * - A FIXTURE: a temporary root holding a copy of the wrapper and a fake
 *   `node_modules/.bin/tsx` that stands in for the identity check and the
 *   audit CLI. That reaches the paths the closed production cannot — audit
 *   success with a failed revoke (exit 70), interruptions, a directory swapped
 *   under the wrapper — without any bypass in the real code (F32). The copy is
 *   checked byte for byte against the real script.
 */

import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const REAL_WRAPPER = resolve(ROOT, 'scripts/run-production-audit.sh')
const SA = 'streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com'

const SNAPSHOT_FN = `# Records what the replaced directory holds, for the test to compare after the run
snapshot() {
  ( cd "$CLOUDSDK_CONFIG" && for f in $(ls -A | sort); do
      if [ -L "$f" ]; then echo "$f -> $(readlink "$f")"; else echo "$f: $(cat "$f")"; fi
    done ) > "$FAKE_LOG.before"
}
`

const FAKE_GCLOUD = `#!/usr/bin/env bash
${SNAPSHOT_FN}
echo "gcloud|$CLOUDSDK_CONFIG|$*" >> "$FAKE_LOG"
case "$1 $2" in
  "auth login")
    [ "\${FAKE_LOGIN:-ok}" = fail ] && exit 1
    touch "$CLOUDSDK_CONFIG/credentials.db"; exit 0 ;;
  "auth print-access-token")
    echo "ya29.WRAPPERSYNTHETIC0123456789abcdef"; exit 0 ;;
  "auth revoke")
    [ "\${FAKE_REVOKE:-ok}" = fail ] && exit 1
    if [ "\${FAKE_REVOKE:-ok}" = swap ] || [ "\${FAKE_REVOKE:-ok}" = swap-fail ]; then
      # The directory is replaced while revoke runs; swap-fail then also fails the revoke
      rm -rf "$CLOUDSDK_CONFIG"; mkdir -m 700 "$CLOUDSDK_CONFIG"; printf 'during-revoke' > "$CLOUDSDK_CONFIG/keep.txt"
      [ -n "\${FAKE_SENTINEL:-}" ] && ln -s "$FAKE_SENTINEL" "$CLOUDSDK_CONFIG/credentials.db"
      snapshot
      [ "\${FAKE_REVOKE}" = swap-fail ] && exit 1
      exit 0
    fi
    rm -f "$CLOUDSDK_CONFIG/credentials.db"; exit 0 ;;
esac
exit 9
`

// Fixture only: stands in for scripts/audit-identity-check.ts and the audit CLI
const FAKE_TSX = `#!/usr/bin/env bash
${SNAPSHOT_FN}
echo "tsx|$CLOUDSDK_CONFIG|$*" >> "$FAKE_LOG"
case "$1" in
  scripts/audit-identity-check.ts) exit "\${FAKE_IDENTITY_EXIT:-0}" ;;
  scripts/audit-effective-access.ts)
    token="$(cat)"
    case "$token" in ya29.*) ;; *) exit 5 ;; esac
    case "\${FAKE_AUDIT:-ok}" in
      ok) exit 0 ;;
      fail) exit 1 ;;
      hang) echo started > "$FAKE_LOG.audit"; sleep 20; exit 0 ;;
      swap-*|same-inode)
        if [ "\${FAKE_AUDIT}" = same-inode ]; then
          for f in "$CLOUDSDK_CONFIG"/.[!.]* "$CLOUDSDK_CONFIG"/*; do rm -f "$f"; done
        else
          rm -rf "$CLOUDSDK_CONFIG"; mkdir -m 700 "$CLOUDSDK_CONFIG"
        fi
        printf 'swapped' > "$CLOUDSDK_CONFIG/credentials.db"
        printf 'keep' > "$CLOUDSDK_CONFIG/keep.txt"
        case "\${FAKE_AUDIT}" in
          swap-status) printf 'unchanged' > "$CLOUDSDK_CONFIG/pipe-status" ;;
          swap-symlink) ln -s "$FAKE_SENTINEL" "$CLOUDSDK_CONFIG/pipe-status" ;;
        esac
        snapshot; exit 0 ;;
    esac ;;
esac
exit 9
`

let base = ''
let bin = ''
let tmp = ''
let home = ''
let log = ''
let fixtureRoot = ''

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'audit-wrapper-'))
  bin = join(base, 'bin')
  tmp = join(base, 'tmp')
  home = join(base, 'home')
  for (const d of [bin, tmp, home]) mkdirSync(d)
  writeFileSync(join(bin, 'gcloud'), FAKE_GCLOUD)
  chmodSync(join(bin, 'gcloud'), 0o755)
  log = join(base, 'calls.log')
  writeFileSync(log, '')

  fixtureRoot = join(base, 'fixture')
  mkdirSync(join(fixtureRoot, 'scripts'), { recursive: true })
  mkdirSync(join(fixtureRoot, 'node_modules/.bin'), { recursive: true })
  copyFileSync(REAL_WRAPPER, join(fixtureRoot, 'scripts/run-production-audit.sh'))
  writeFileSync(join(fixtureRoot, 'node_modules/.bin/tsx'), FAKE_TSX)
  chmodSync(join(fixtureRoot, 'node_modules/.bin/tsx'), 0o755)
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

interface Result {
  code: number | null
  stdout: string
  stderr: string
  calls: Array<{ tool: string, config: string, args: string }>
}

function run(wrapper: string, args: string[], fake: Record<string, string> = {}, signal?: NodeJS.Signals): Promise<Result> {
  return new Promise((done) => {
    const child = spawn('bash', [wrapper, ...args], {
      env: { PATH: `${bin}:${process.env.PATH ?? ''}`, HOME: home, TMPDIR: tmp, FAKE_LOG: log, ...fake },
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => {
      stdout += String(d)
    })
    child.stderr.on('data', (d) => {
      stderr += String(d)
    })
    if (signal) {
      const poll = setInterval(() => {
        if (existsSync(`${log}.audit`)) {
          clearInterval(poll)
          setTimeout(() => child.kill(signal), 300)
        }
      }, 50)
      child.on('close', () => clearInterval(poll))
    }
    child.on('close', (code) => {
      const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => {
        const [tool, config, ...rest] = l.split('|')
        return { tool: tool!, config: config!, args: rest.join('|') }
      })
      done({ code, stdout, stderr, calls })
    })
  })
}

const real = (args: string[], fake: Record<string, string> = {}) => run(REAL_WRAPPER, args, fake)
const fixture = (args: string[], fake: Record<string, string> = {}, signal?: NodeJS.Signals) =>
  run(join(fixtureRoot, 'scripts/run-production-audit.sh'), args, fake, signal)
const auditDirs = () => readdirSync(tmp).filter(n => n.startsWith('streamhub-audit.'))
const gcloudCalls = (r: Result) => r.calls.filter(c => c.tool === 'gcloud').map(c => c.args)

describe('run-production-audit.sh — the real wrapper, production closed (F28)', { timeout: 60_000 }, () => {
  it.each([['preflight', ['preflight']], ['run', ['run', '/private/audit/never.json']]])('%s: refused with AUDIT_IDENTITY_NOT_PINNED — no directory, no gcloud call, no report', async (_n, args) => {
    const outDir = join(base, 'out')
    mkdirSync(outDir, { mode: 0o700 })
    const r = await real(args[0] === 'run' ? ['run', join(outDir, 'r.json')] : args)
    expect(r.code).toBe(1)
    expect(r.stderr).toContain('AUDIT_IDENTITY_NOT_PINNED')
    expect(r.stdout).toContain('AUDIT_RESULT=not-run (identity not pinned)')
    expect(gcloudCalls(r)).toEqual([])
    expect(auditDirs()).toEqual([])
    expect(readdirSync(outDir)).toEqual([])
    expect(existsSync(join(home, '.config/gcloud'))).toBe(false)
  })

  it('refuses a malformed invocation before anything else', async () => {
    for (const args of [[], ['run'], ['run', 'a', 'b'], ['preflight', 'x'], ['other']]) {
      const r = await real(args)
      expect(r.code).toBe(64)
      expect(r.calls).toEqual([])
    }
    expect(auditDirs()).toEqual([])
  })

  it('the fixture runs the same script, byte for byte', () => {
    expect(readFileSync(join(fixtureRoot, 'scripts/run-production-audit.sh'))).toEqual(readFileSync(REAL_WRAPPER))
  })
})

describe('run-production-audit.sh — fixture with a fake audit CLI (F32)', { timeout: 60_000 }, () => {
  it('the identity check is what gates everything: non-zero → no directory and no gcloud call', async () => {
    const r = await fixture(['preflight'], { FAKE_IDENTITY_EXIT: '1' })
    expect(r.code).toBe(1)
    expect(gcloudCalls(r)).toEqual([])
    expect(r.calls.map(c => c.args)).toEqual(['scripts/audit-identity-check.ts'])
    expect(auditDirs()).toEqual([])
  })

  it.each([
    ['preflight', ['preflight'], '--preflight'],
    ['run', ['run', '/private/audit/r.json'], '--out /private/audit/r.json'],
  ])('%s, audit ok + revoke ok → exit 0, directory removed; the private config is used for every call', async (_n, args, flag) => {
    const r = await fixture(args)
    expect(r.code).toBe(0)
    expect(r.stdout).toContain('AUDIT_RESULT=ok')
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=ok dir=removed')
    expect(gcloudCalls(r)).toEqual(['auth login --quiet', `auth print-access-token --impersonate-service-account=${SA} --lifetime=900`, 'auth revoke --all'])
    const auditCall = r.calls.find(c => c.args.startsWith('scripts/audit-effective-access.ts'))!
    expect(auditCall.args).toBe(`scripts/audit-effective-access.ts --target production --project streamhub-1c27a --confirm-production-read --json ${flag}`)
    const configs = new Set(r.calls.filter(c => c.args !== 'scripts/audit-identity-check.ts').map(c => c.config))
    expect(configs.size).toBe(1)
    expect([...configs][0]).toMatch(new RegExp(`^${tmp}/streamhub-audit\\.`))
    expect(existsSync(join(home, '.config/gcloud'))).toBe(false)
    expect(auditDirs()).toEqual([])
    expect(r.stdout + r.stderr).not.toContain('WRAPPERSYNTHETIC')
  })

  it('audit ok + revoke FAILED → exit 70, directory KEPT (700) with a recovery command that works; the next run stops (F29)', async () => {
    const r = await fixture(['preflight'], { FAKE_REVOKE: 'fail' })
    expect(r.code).toBe(70)
    expect(r.stdout).toContain('AUDIT_RESULT=ok')
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=FAILED dir=KEPT for manual recovery (mode 700)')
    expect(r.stderr).toContain('CLEANUP INCOMPLETE — tell the owner now. Do not rerun.')
    const [kept] = auditDirs()
    expect(kept).toBeDefined()
    const dir = join(tmp, kept!)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(existsSync(join(dir, 'credentials.db'))).toBe(true)
    expect(r.stderr).toContain(`CLOUDSDK_CONFIG="${dir}" gcloud auth revoke --all && rm -rf -- "${dir}"`)

    // No rerun: the kept directory stops the next attempt before any gcloud call
    writeFileSync(log, '')
    const again = await fixture(['preflight'])
    expect(again.code).toBe(2)
    expect(again.stderr).toContain('STOP: an earlier audit directory')
    expect(gcloudCalls(again)).toEqual([])
    expect(existsSync(dir)).toBe(true)

    // The printed recovery works against the directory that still exists
    const line = r.stderr.split('\n').find(l => l.includes('gcloud auth revoke --all &&'))!.trim()
    const rec = spawnSync('bash', ['-c', line], { env: { PATH: `${bin}:${process.env.PATH ?? ''}`, FAKE_LOG: log }, encoding: 'utf8' })
    expect(rec.status).toBe(0)
    expect(existsSync(dir)).toBe(false)
    expect(readFileSync(log, 'utf8')).toContain(`gcloud|${dir}|auth revoke --all`)
  })

  it.each([
    ['audit failed + revoke ok', { FAKE_AUDIT: 'fail' }, 1, 'AUDIT_RESULT=failed (audit exit 1)', 'revoke=ok dir=removed', false],
    ['audit failed + revoke FAILED', { FAKE_AUDIT: 'fail', FAKE_REVOKE: 'fail' }, 1, 'AUDIT_RESULT=failed (audit exit 1)', 'revoke=FAILED dir=KEPT', true],
    ['login failed', { FAKE_LOGIN: 'fail' }, 1, 'AUDIT_RESULT=not-run (gcloud login failed)', 'revoke=skipped (no login stored) dir=removed', false],
  ] as Array<[string, Record<string, string>, number, string, string, boolean]>)('%s', async (_n, fake, code, audit, cleanup, kept) => {
    const r = await fixture(['preflight'], fake)
    expect(r.code).toBe(code)
    expect(r.stdout).toContain(audit)
    expect(r.stdout).toContain(cleanup)
    expect(auditDirs()).toHaveLength(kept ? 1 : 0)
    expect(r.stderr.includes('CLEANUP INCOMPLETE')).toBe(kept)
  })

  it.each([
    ['SIGINT', 130, {}, 'revoke=ok dir=removed', false],
    ['SIGTERM', 143, {}, 'revoke=ok dir=removed', false],
    ['SIGTERM', 143, { FAKE_REVOKE: 'fail' }, 'revoke=FAILED dir=KEPT', true],
  ] as Array<[NodeJS.Signals, number, Record<string, string>, string, boolean]>)('%s during the audit → exit %i, cleanup reported', async (signal, code, fake, cleanup, kept) => {
    const r = await fixture(['preflight'], { FAKE_AUDIT: 'hang', ...fake }, signal)
    expect(r.code).toBe(code)
    expect(r.stdout).toContain(`AUDIT_RESULT=interrupted (exit ${code})`)
    expect(r.stdout).toContain(cleanup)
    expect(auditDirs()).toHaveLength(kept ? 1 : 0)
    expect(r.stderr.includes('CLEANUP INCOMPLETE')).toBe(kept)
  })

  /** The directory's contents as the fake recorded them, in the same form */
  function contents(dir: string): string {
    return readdirSync(dir).sort().map((f) => {
      const p = join(dir, f)
      return lstatSync(p).isSymbolicLink() ? `${f} -> ${readlinkSync(p)}` : `${f}: ${readFileSync(p, 'utf8')}`
    }).join('\n') + '\n'
  }

  // swap-*: removed and recreated (Linux often gives it the old inode back);
  // same-inode: emptied in place — inode and owner unchanged, only the marker gone.
  // In every case the replaced directory must come out exactly as it went in (F33).
  it.each([
    ['swap-dir', 'no pipe-status — none may be created'],
    ['swap-status', 'a pipe-status that must keep its content'],
    ['swap-symlink', 'a pipe-status symlink whose target must not change'],
    ['same-inode', 'marker gone, inode and owner the same'],
  ])('a directory replaced during the audit (%s: %s) is not changed at all, exit 70', async (how) => {
    const sentinel = join(base, 'sentinel.txt')
    writeFileSync(sentinel, 'sentinel-original')
    const r = await fixture(['preflight'], { FAKE_AUDIT: how, FAKE_SENTINEL: sentinel })
    expect(r.code).toBe(70)
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=not attempted (directory is not the one this run created) dir=not touched')
    expect(r.stderr).toContain('CLEANUP INCOMPLETE')
    expect(gcloudCalls(r)).not.toContain('auth revoke --all')
    const [dir] = auditDirs()
    expect(dir).toBeDefined()
    expect(contents(join(tmp, dir!))).toBe(readFileSync(`${log}.before`, 'utf8'))
    expect(existsSync(join(tmp, dir!, 'pipe-status'))).toBe(how === 'swap-status' || how === 'swap-symlink')
    expect(readFileSync(sentinel, 'utf8')).toBe('sentinel-original')
  })

  /** No revoke or rm command may name a directory whose identity did not match (F35) */
  const expectNoUnsafeRecovery = (r: Result, dir: string) => {
    const out = r.stdout + r.stderr
    expect(out).not.toContain('gcloud auth revoke')
    expect(out).not.toMatch(/rm -rf/)
    expect(out).not.toContain('is still stored in')
    expect(out).not.toContain(`CLOUDSDK_CONFIG="${dir}"`)
  }

  it.each([
    ['revoke ok', 'swap', 'ok', 0, 70],
    ['revoke FAILED, audit ok', 'swap-fail', 'ok', 0, 70],
    ['revoke FAILED, audit failed', 'swap-fail', 'fail', 1, 1],
  ] as const)('a directory replaced while revoke runs (%s): not deleted or changed, no recovery command for it', async (_n, revokeMode, auditMode, _a, code) => {
    const sentinel = join(base, 'sentinel.txt')
    writeFileSync(sentinel, 'sentinel-original')
    const r = await fixture(['preflight'], { FAKE_REVOKE: revokeMode, FAKE_AUDIT: auditMode, FAKE_SENTINEL: sentinel })
    expect(r.code).toBe(code)
    expect(r.stdout).toContain(auditMode === 'ok' ? 'AUDIT_RESULT=ok' : 'AUDIT_RESULT=failed (audit exit 1)')
    expect(r.stdout).toContain(`CLEANUP_RESULT revoke=${revokeMode === 'swap' ? 'ok' : 'FAILED'} dir=not touched (it changed during revoke)`)
    expect(r.stderr).toContain('CLEANUP INCOMPLETE')
    expect(r.stderr).toContain('is not the one this run created (it changed during revoke)')
    if (revokeMode === 'swap-fail') {
      expect(r.stderr).toContain('Revoking this run\'s gcloud login FAILED, and where that login is now cannot be confirmed.')
      expect(r.stderr).toContain('Third-party connections')
    } else {
      expect(r.stderr).toContain('This run\'s gcloud login was revoked before the change was detected.')
    }
    const [dir] = auditDirs()
    const path = join(tmp, dir!)
    expectNoUnsafeRecovery(r, path)
    expect(contents(path)).toBe(readFileSync(`${log}.before`, 'utf8'))
    expect(readFileSync(sentinel, 'utf8')).toBe('sentinel-original')
  })

  it('a directory replaced before revoke: no revoke, no recovery command for it', async () => {
    const r = await fixture(['preflight'], { FAKE_AUDIT: 'swap-dir' })
    expect(r.code).toBe(70)
    expect(r.stderr).toContain('This run\'s gcloud login was not revoked, and where it is now cannot be confirmed.')
    const [dir] = auditDirs()
    expectNoUnsafeRecovery(r, join(tmp, dir!))
  })

  it('the wrapper writes nothing into its directory after the marker: a normal run leaves only what gcloud put there', async () => {
    const r = await fixture(['preflight'], { FAKE_REVOKE: 'fail' })
    expect(r.code).toBe(70)
    const [dir] = auditDirs()
    expect(readdirSync(join(tmp, dir!)).sort()).toEqual(['.streamhub-audit-marker', 'credentials.db'])
  })

  it('an earlier directory stops the wrapper, which neither deletes it nor calls gcloud', async () => {
    const old = join(tmp, 'streamhub-audit.OLDRUN01')
    mkdirSync(old, { mode: 0o700 })
    writeFileSync(join(old, 'credentials.db'), 'x')
    const r = await fixture(['preflight'])
    expect(r.code).toBe(2)
    expect(existsSync(join(old, 'credentials.db'))).toBe(true)
    expect(gcloudCalls(r)).toEqual([])
  })
})
