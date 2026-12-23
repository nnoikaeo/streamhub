/**
 * scripts/run-production-audit.sh — the owner's wrapper (P0-1 PR-0c.1, review
 * F13, F22, F27), run for real with a fake `gcloud` first on PATH. The audit
 * it calls is the real CLI, which refuses every production run in this PR
 * (AUDIT_IDENTITY_NOT_PINNED) — so these cases check the wrapper's own job:
 * its private gcloud directory, the token pipe, and a cleanup that is always
 * attempted and always reported apart from the audit result.
 */

import { spawn } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const ROOT = resolve(import.meta.dirname, '../..')
const WRAPPER = resolve(ROOT, 'scripts/run-production-audit.sh')
const SA = 'streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com'

const FAKE_GCLOUD = `#!/usr/bin/env bash
echo "$CLOUDSDK_CONFIG|$*" >> "$FAKE_LOG"
case "$1 $2" in
  "auth login")
    [ "\${FAKE_LOGIN:-ok}" = fail ] && exit 1
    touch "$CLOUDSDK_CONFIG/credentials.db"; exit 0 ;;
  "auth print-access-token")
    echo started > "$FAKE_LOG.token"
    if [ "\${FAKE_TOKEN:-ok}" = hang ]; then sleep 20; fi
    echo "ya29.WRAPPERSYNTHETIC0123456789abcdef"; exit 0 ;;
  "auth revoke")
    [ "\${FAKE_REVOKE:-ok}" = fail ] && exit 1
    rm -f "$CLOUDSDK_CONFIG/credentials.db"; exit 0 ;;
esac
exit 9
`

let base = ''
let bin = ''
let tmp = ''
let home = ''
let log = ''

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'audit-wrapper-'))
  bin = join(base, 'bin')
  tmp = join(base, 'tmp')
  home = join(base, 'home')
  for (const d of [bin, tmp, home]) mkdirSync(d)
  writeFileSync(join(bin, 'gcloud'), FAKE_GCLOUD)
  chmodSync(join(bin, 'gcloud'), 0o755)
  log = join(base, 'gcloud.log')
  writeFileSync(log, '')
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

interface Result {
  code: number | null
  stdout: string
  stderr: string
  calls: Array<{ config: string, args: string }>
}

function runWrapper(args: string[], fake: Record<string, string> = {}, signal?: NodeJS.Signals): Promise<Result> {
  return new Promise((done) => {
    const child = spawn('bash', [WRAPPER, ...args], {
      cwd: ROOT,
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
        if (existsSync(`${log}.token`)) {
          clearInterval(poll)
          setTimeout(() => child.kill(signal), 300)
        }
      }, 50)
      child.on('close', () => clearInterval(poll))
    }
    child.on('close', (code) => {
      const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => {
        const [config, ...rest] = l.split('|')
        return { config: config!, args: rest.join('|') }
      })
      done({ code, stdout, stderr, calls })
    })
  })
}

const auditDirs = () => readdirSync(tmp).filter(n => n.startsWith('streamhub-audit.'))

describe('run-production-audit.sh', { timeout: 60_000 }, () => {
  it.each([['preflight', ['preflight']], ['run', ['run', '/private/audit/r.json']]])('%s: private gcloud dir, 900-s token for the audit SA, audit refused, cleanup reported apart', async (_n, args) => {
    const r = await runWrapper(args)
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('AUDIT_RESULT=failed (audit exit 1)')
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=ok dir=removed')
    expect(r.stderr).toContain('AUDIT_IDENTITY_NOT_PINNED')
    expect(r.calls.map(c => c.args)).toEqual([
      'auth login --quiet',
      `auth print-access-token --impersonate-service-account=${SA} --lifetime=900`,
      'auth revoke --all',
    ])
    // Every gcloud call used the wrapper's own directory, never the owner's config
    const dirs = new Set(r.calls.map(c => c.config))
    expect(dirs.size).toBe(1)
    expect([...dirs][0]).toMatch(new RegExp(`^${tmp}/streamhub-audit\\.`))
    expect(existsSync(join(home, '.config/gcloud'))).toBe(false)
    expect(auditDirs()).toEqual([])
    expect(r.stdout + r.stderr).not.toContain('WRAPPERSYNTHETIC')
  })

  it('a failed revoke is reported, never hidden: CLEANUP INCOMPLETE and a non-zero exit', async () => {
    const r = await runWrapper(['preflight'], { FAKE_REVOKE: 'fail' })
    expect(r.code).not.toBe(0)
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=FAILED dir=removed')
    expect(r.stderr).toContain('CLEANUP INCOMPLETE — tell the owner')
  })

  it('a failed login runs no audit and still cleans up', async () => {
    const r = await runWrapper(['preflight'], { FAKE_LOGIN: 'fail' })
    expect(r.code).toBe(1)
    expect(r.stdout).toContain('AUDIT_RESULT=not-run (gcloud login failed)')
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=skipped (no login stored) dir=removed')
    expect(r.calls.map(c => c.args)).toEqual(['auth login --quiet'])
    expect(auditDirs()).toEqual([])
  })

  it('an earlier audit directory stops the wrapper, which neither deletes it nor calls gcloud', async () => {
    const old = join(tmp, 'streamhub-audit.OLDRUN01')
    mkdirSync(old, { mode: 0o700 })
    writeFileSync(join(old, 'credentials.db'), 'x')
    const r = await runWrapper(['preflight'])
    expect(r.code).toBe(2)
    expect(r.stderr).toContain('STOP: an earlier audit directory')
    expect(existsSync(join(old, 'credentials.db'))).toBe(true)
    expect(r.calls).toEqual([])
  })

  it.each([['SIGINT', 130], ['SIGTERM', 143]] as const)('%s while the token is being minted: exit %i, cleanup done and reported', async (signal, code) => {
    const r = await runWrapper(['preflight'], { FAKE_TOKEN: 'hang' }, signal)
    expect(r.code).toBe(code)
    expect(r.stdout).toContain(`AUDIT_RESULT=interrupted (exit ${code})`)
    expect(r.stdout).toContain('CLEANUP_RESULT revoke=ok dir=removed')
    expect(auditDirs()).toEqual([])
  })

  it('refuses a malformed invocation before doing anything', async () => {
    for (const args of [[], ['run'], ['run', 'a', 'b'], ['preflight', 'x'], ['other']]) {
      const r = await runWrapper(args)
      expect(r.code).toBe(64)
      expect(r.calls).toEqual([])
    }
    expect(auditDirs()).toEqual([])
  })
})
