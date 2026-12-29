/**
 * The production run's order and its refusals (P0-1 PR-0c.1, review F15,
 * F16, F19, F21). In-process with fakes: no network, no credential. Each step
 * must run only when every step before it passed, and the first one — the
 * pinned identity — refuses everything in this PR.
 */

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runProductionAudit, type ProductionDeps } from '../../scripts/audit/productionRun'
import type { FetchLike, TokenStdin } from '../../scripts/audit/tokenCheck'

const ROOT = resolve(import.meta.dirname, '../..')
const TOKEN = `ya29.${'R'.repeat(40)}`
const SYNTHETIC = { projectId: 'synthetic-audit-proof', databaseId: '(default)', email: 'audit-proof@synthetic.invalid', uniqueId: '100000000000000000001' }
const SHA = 'b'.repeat(40)

let base = ''
let outDir = ''
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'audit-run-'))
  outDir = join(base, 'out')
  mkdirSync(outDir, { mode: 0o700 })
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

function world(over: Partial<ProductionDeps> = {}, tokeninfo?: object) {
  const log: string[] = []
  const lines: string[] = []
  const stdin: TokenStdin = {
    isTTY: false,
    async* [Symbol.asyncIterator]() {
      log.push('stdin')
      yield `${TOKEN}\n`
    },
  }
  const fetch: FetchLike = async (url) => {
    if (url.includes('tokeninfo')) {
      log.push('tokeninfo')
      const nowS = Math.floor(Date.now() / 1000)
      return { status: 200, text: async () => JSON.stringify(tokeninfo ?? { azp: SYNTHETIC.uniqueId, aud: SYNTHETIC.uniqueId, scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/cloud-platform', exp: String(nowS + 899), expires_in: '899', email: SYNTHETIC.email, email_verified: 'true' }) }
    }
    log.push('iam')
    return { status: 200, text: async () => '{}' }
  }
  const deps: ProductionDeps = {
    identity: SYNTHETIC,
    env: {},
    stdin,
    fetch,
    git: (args) => {
      log.push(`git ${args[0]}`)
      return args[0] === 'rev-parse' ? `${SHA}\n` : ''
    },
    repoRoot: ROOT,
    timeoutMs: 10_000,
    out: l => lines.push(`out ${l}`),
    err: l => lines.push(`err ${l}`),
    exit: (c) => {
      log.push(`exit ${c}`)
    },
    onSignal: () => () => undefined,
    ...over,
  }
  return { deps, log, lines }
}

/** For a run that goes on after it was stopped: it is refused before a client is built. Without this it asked the real Firestore */
const NO_CLIENT = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }

describe('runProductionAudit — no identity (F19, M2)', () => {
  // Injected, not read from the repository: this holds whatever is pinned there (PR-0c.2a F46)
  it.each([false, true])('no pinned identity: AUDIT_IDENTITY_NOT_PINNED before stdin, file or network (preflight=%s)', async (preflight) => {
    const { deps, log, lines } = world({ identity: null })
    const out = join(outDir, 'r.json')
    expect(await runProductionAudit({ preflight, outPath: out }, deps)).toBe(1)
    expect(log).toEqual([])
    expect(readdirSync(outDir)).toEqual([])
    expect(lines.join('\n')).toContain('AUDIT_IDENTITY_NOT_PINNED')
  })
})

describe('runProductionAudit — order, with a synthetic identity', () => {
  it('preflight: git, stdin, tokeninfo, IAM — then stops, writing nothing', async () => {
    const { deps, log, lines } = world()
    expect(await runProductionAudit({ preflight: true }, deps)).toBe(0)
    expect(log).toEqual(['git rev-parse', 'git status', 'stdin', 'tokeninfo', 'iam'])
    expect(readdirSync(outDir)).toEqual([])
    const printed = lines.join('\n')
    expect(printed).toContain('preflight-passed')
    expect(printed).toContain(SHA)
    expect(printed).not.toContain('RRRR')
  })

  it('a dirty tree stops before the report file and before stdin', async () => {
    const { deps, log, lines } = world({ git: args => (args[0] === 'rev-parse' ? `${SHA}\n` : ' M scripts/x.ts\n') })
    expect(await runProductionAudit({ preflight: false, outPath: join(outDir, 'r.json') }, deps)).toBe(1)
    expect(log).toEqual([])
    expect(readdirSync(outDir)).toEqual([])
    expect(lines.join('\n')).toContain('TOOL_TREE_DIRTY')
  })

  it('an existing report stops before stdin and the network', async () => {
    const { deps, log } = world()
    const out = join(outDir, 'r.json')
    await import('node:fs').then(fs => fs.writeFileSync(out, 'old', { mode: 0o600 }))
    expect(await runProductionAudit({ preflight: false, outPath: out }, deps)).toBe(1)
    expect(log).toEqual(['git rev-parse', 'git status'])
    expect(readFileSync(out, 'utf8')).toBe('old')
  })

  it('a token that is not the audit account: a failure record, no Firestore', async () => {
    const nowS = Math.floor(Date.now() / 1000)
    const { deps, log } = world({}, { azp: SYNTHETIC.uniqueId, scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/cloud-platform', exp: String(nowS + 899), expires_in: '899', email_verified: 'true' })
    const out = join(outDir, 'r.json')
    expect(await runProductionAudit({ preflight: false, outPath: out }, deps)).toBe(1)
    expect(log).toEqual(['git rev-parse', 'git status', 'stdin', 'tokeninfo'])
    expect(existsSync(`${out}.partial`)).toBe(false)
    const rep = JSON.parse(readFileSync(out, 'utf8'))
    expect(rep).toMatchObject({ schema: 'effective-access-audit/2', status: 'failed', stage: 'TOKENINFO', code: 'TOKEN_EMAIL_MISSING', tool: { gitSha: SHA, dirty: false } })
    expect(rep.rerun).toMatch(/new owner approval/)
    expect(JSON.stringify(rep)).not.toContain('RRRR')
  })

  it('an emulator host appearing before the client is built stops the run', async () => {
    const { deps } = world({ env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' } })
    const out = join(outDir, 'r.json')
    expect(await runProductionAudit({ preflight: false, outPath: out }, deps)).toBe(1)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ status: 'failed', stage: 'FIRESTORE_READ', code: 'EMULATOR_HOST_SET' })
  })

  it('the timeout handler writes the record and exits 1, once (F21, F27)', async () => {
    let release: () => void = () => undefined
    const stuck: TokenStdin = {
      async* [Symbol.asyncIterator]() {
        await new Promise<void>((r) => {
          release = r
        })
        yield `${TOKEN}\n`
      },
    }
    const { deps, log } = world({ env: NO_CLIENT, stdin: stuck, timeoutMs: 50 })
    const out = join(outDir, 'r.json')
    const run = runProductionAudit({ preflight: false, outPath: out }, deps)
    await new Promise(r => setTimeout(r, 150))
    expect(log).toContain('exit 1')
    expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ status: 'failed', stage: 'STDIN', code: 'TIMEOUT' })
    release()
    expect(await run).toBe(1)
    expect(log).toContain('iam')
    // The late finish of the main path changed nothing
    expect(log.filter(l => l.startsWith('exit'))).toEqual(['exit 1'])
    expect(JSON.parse(readFileSync(out, 'utf8')).code).toBe('TIMEOUT')
  })

  it('a signal handler writes INTERRUPTED and exits 130 / 143', async () => {
    for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]] as const) {
      const handlers = new Map<string, () => void>()
      let release: () => void = () => undefined
      const stuck: TokenStdin = {
        async* [Symbol.asyncIterator]() {
          await new Promise<void>((r) => {
            release = r
          })
          yield `${TOKEN}\n`
        },
      }
      const { deps, log } = world({ env: NO_CLIENT, stdin: stuck, onSignal: (s, h) => {
        handlers.set(s, h)
        return () => handlers.delete(s)
      } })
      const out = join(outDir, `${signal}.json`)
      const run = runProductionAudit({ preflight: false, outPath: out }, deps)
      await new Promise(r => setTimeout(r, 20))
      handlers.get(signal)!()
      expect(log).toContain(`exit ${code}`)
      expect(JSON.parse(readFileSync(out, 'utf8'))).toMatchObject({ status: 'failed', code: 'INTERRUPTED' })
      release()
      expect(await run).toBe(1)
      expect(log).toContain('iam')
    }
  })
})
