/**
 * Offline proof that the production audit's Firestore traffic carries the
 * validated token and nothing else (P0-1 PR-0c.1, review F18, F21, F23, F24,
 * F27).
 *
 * Each case runs tests/scripts/fixtures/productionHarness.ts as its own
 * process: the real production modules against a local TLS gRPC endpoint, with
 * every other connection refused before it is made. Synthetic project, account
 * and token; decoy ADC files in HOME and in both GOOGLE_APPLICATION_CREDENTIALS
 * spellings, which must never be opened. No credential, no Google, no
 * production.
 *
 * Needs `openssl` to make a throwaway certificate. Without it the suite fails
 * rather than skips — a skipped proof is no proof.
 */

import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prepareReportFile } from '../../scripts/audit/reportFile'
import { allCarriedValidatedToken, checkTransport, type RpcCheck } from './fixtures/transportCheck'

const ROOT = resolve(import.meta.dirname, '../..')
const HARNESS = resolve(import.meta.dirname, 'fixtures/productionHarness.ts')
const TOKEN = `ya29.SYNTHETIC-${randomBytes(24).toString('hex')}`

let dir = ''
let decoy = ''

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'audit-transport-'))
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', join(dir, 'key.pem'), '-out', join(dir, 'cert.pem'),
    '-days', '1', '-subj', '/CN=firestore.googleapis.com', '-addext', 'subjectAltName=DNS:firestore.googleapis.com'], { stdio: 'ignore' })
  decoy = join(dir, 'decoy')
  mkdirSync(join(decoy, 'home/.config/gcloud'), { recursive: true })
  const adc = JSON.stringify({ type: 'impersonated_service_account', service_account_impersonation_url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/someone-else@synthetic.invalid:generateAccessToken', source_credentials: { type: 'authorized_user', client_id: 'decoy', client_secret: 'decoy', refresh_token: 'decoy' } })
  writeFileSync(join(decoy, 'home/.config/gcloud/application_default_credentials.json'), adc)
  writeFileSync(join(decoy, 'upper.json'), adc)
  writeFileSync(join(decoy, 'lower.json'), adc)
})

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
})

interface HarnessResult {
  case: string
  exitFrom?: string
  code?: number
  rpcs: RpcCheck[]
  network: { blocked: string[], connects: string[] }
  decoyReads: string[]
  unhandledRejections: number
  fetchCalls: string[]
  readOk?: boolean
  received?: { code: unknown, details: unknown, trailer: unknown }
  tokenLeak?: boolean
}

interface Run {
  code: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  result: HarnessResult | null
  out: string
}

function outDir() {
  const d = mkdtempSync(join(dir, 'out-'))
  return d
}

function runHarness(caseName: string, opts: { timeoutMs?: number, signal?: NodeJS.Signals, out?: string, fault?: string } = {}): Promise<Run> {
  const out = opts.out ?? join(outDir(), 'report.json')
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', 'tsx', HARNESS], {
      cwd: ROOT,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: join(decoy, 'home'),
        GOOGLE_APPLICATION_CREDENTIALS: join(decoy, 'upper.json'),
        google_application_credentials: join(decoy, 'lower.json'),
        GRPC_DEFAULT_SSL_ROOTS_FILE_PATH: join(dir, 'cert.pem'),
        HARNESS_CERT: join(dir, 'cert.pem'),
        HARNESS_KEY: join(dir, 'key.pem'),
        HARNESS_DECOY_DIR: decoy,
        HARNESS_CASE: caseName,
        HARNESS_OUT: out,
        HARNESS_TOKEN: TOKEN,
        ...(opts.timeoutMs ? { HARNESS_TIMEOUT_MS: String(opts.timeoutMs) } : {}),
        ...(opts.fault ? { HARNESS_FAULT: opts.fault } : {}),
      },
    })
    let stdout = ''
    let stderr = ''
    let signalled = false
    child.stdout.on('data', (d) => {
      stdout += String(d)
    })
    child.stderr.on('data', (d) => {
      stderr += String(d)
      if (opts.signal && !signalled && stderr.includes('HARNESS_RPC_STARTED')) {
        signalled = true
        // Let the SDK settle into waiting on the hung RPC, then signal
        setTimeout(() => child.kill(opts.signal), 300)
      }
    })
    child.on('close', (code, signal) => {
      const line = stdout.split('\n').find(l => l.startsWith('HARNESS_RESULT '))
      done({ code, signal, stdout, stderr, out, result: line ? JSON.parse(line.slice('HARNESS_RESULT '.length)) as HarnessResult : null })
    })
  })
}

const report = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> & { identity: Record<string, unknown> }

function expectIsolated(r: Run) {
  expect(r.result, r.stderr).not.toBeNull()
  const res = r.result!
  expect(res.tokenLeak).toBeUndefined()
  expect(res.network.blocked).toEqual([])
  expect(res.network.connects.every(c => /^127\.0\.0\.1:\d+$/.test(c))).toBe(true)
  expect(new Set(res.network.connects).size).toBeLessThanOrEqual(1)
  expect(res.decoyReads).toEqual([])
  expect(res.unhandledRejections).toBe(0)
  expect(r.stdout).not.toContain(TOKEN)
  expect(r.stderr).not.toContain(TOKEN)
  expect(r.stdout + r.stderr).not.toContain(TOKEN.slice(5))
}

describe.concurrent('production audit transport, offline (real modules, local TLS endpoint)', { timeout: 90_000 }, () => {
  it('a full run: every RPC carries exactly one authorization value, the validated token', async () => {
    const r = await runHarness('ok')
    expectIsolated(r)
    expect(r.code).toBe(0)
    const res = r.result!
    expect(res.rpcs.map(c => c.collection)).toEqual(['users', 'groups', 'folders', 'dashboards'])
    expect(allCarriedValidatedToken(res.rpcs)).toBe(true)
    expect(res.fetchCalls).toEqual(['tokeninfo', 'testIamPermissions'])

    expect(existsSync(`${r.out}.partial`)).toBe(false)
    expect(statSync(r.out).mode & 0o777).toBe(0o600)
    const text = readFileSync(r.out, 'utf8')
    expect(text).not.toContain(TOKEN)
    expect(text).not.toContain(TOKEN.slice(5))
    const rep = report(r.out)
    expect(rep.status).toBe('complete')
    expect(rep.schema).toBe('effective-access-audit/2')
    expect((rep.tool as { gitSha: string }).gitSha).toMatch(/^[0-9a-f]{40}$/)
    const binding = rep.identity.runtimeBinding as { headerCalls: number, denied: string[], sdkWrites: string[] }
    expect(binding.denied).toEqual([])
    expect(binding.headerCalls).toBe(4)
    expect(binding.sdkWrites).toEqual(['defaultScopes', 'defaultServicePath', 'useJWTAccessWithScope'])
    expect(rep.identity.serverConfirmed).toBe('not-collected')
    expect((rep.report as { inventory: { dashboards: { total: number } } }).inventory.dashboards.total).toBe(1)
  })

  it('preflight checks the token and IAM, then stops: no file, no Firestore RPC', async () => {
    const out = join(outDir(), 'never.json')
    const r = await runHarness('preflight', { out })
    expectIsolated(r)
    expect(r.code).toBe(0)
    expect(r.result!.rpcs).toEqual([])
    expect(r.result!.fetchCalls).toEqual(['tokeninfo', 'testIamPermissions'])
    expect(existsSync(out)).toBe(false)
    expect(existsSync(`${out}.partial`)).toBe(false)
    expect(r.stderr).toContain('preflight-passed')
  })

  describe('negative controls: the check rejects what the audit must never send', () => {
    it('a different token (through the real bound-auth module)', async () => {
      const r = await runHarness('control-wrong-token')
      expectIsolated(r)
      expect(r.result!.rpcs).toHaveLength(1)
      expect(r.result!.rpcs[0]).toMatchObject({ exactlyOne: true, equalsValidated: false })
      expect(allCarriedValidatedToken(r.result!.rpcs)).toBe(false)
    })

    it('no authorization header at all', async () => {
      const r = await runHarness('control-missing-header')
      expectIsolated(r)
      expect(r.result!.rpcs[0]).toMatchObject({ values: 0, exactlyOne: false, equalsValidated: false })
      expect(allCarriedValidatedToken(r.result!.rpcs)).toBe(false)
    })

    it('two authorization values: the client refuses to send it, and the check would reject it', async () => {
      const r = await runHarness('control-duplicate-header')
      expectIsolated(r)
      expect(r.result!.readOk).toBe(false)
      expect(allCarriedValidatedToken(r.result!.rpcs)).toBe(false)
      const doubled = checkTransport([{ authorization: [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`], collection: 'users', select: [], sentStatus: 0 }], TOKEN)
      expect(doubled[0]).toMatchObject({ values: 2, exactlyOne: false, equalsValidated: false })
    })

    it('the check also fails an empty RPC list — no RPC is not a pass', () => {
      expect(allCarriedValidatedToken([])).toBe(false)
    })
  })

  describe('SDK retry on a denial (F21)', () => {
    it('the client receives PERMISSION_DENIED with the server\'s trailer; the SDK sent the query 3 times', async () => {
      const r = await runHarness('permanent-direct')
      expectIsolated(r)
      expect(r.result!.received).toEqual({ code: 7, details: 'harness denial', trailer: ['permanent'] })
      // google-gax's legacy server-streaming path wraps the call in retry-request,
      // which resends on any error that arrives before a response
      // (noResponseRetries: 2), whatever the status. Not RunQuery's retry codes.
      // If this number changes, the docs' retry note must change with it.
      expect(r.result!.rpcs).toHaveLength(3)
      expect(r.result!.rpcs.every(c => c.sentStatus === 7 && c.exactlyOne && c.equalsValidated)).toBe(true)
    })

    it('a full run on a denial records the failure and does not retry at application level', async () => {
      const r = await runHarness('permanent')
      expectIsolated(r)
      expect(r.code).toBe(1)
      const rep = report(r.out)
      expect(rep).toMatchObject({ status: 'failed', stage: 'FIRESTORE_READ', code: 'GRPC_PERMISSION_DENIED' })
      expect(r.result!.rpcs.every(c => c.collection === 'users')).toBe(true)
    })
  })

  describe('report write failure after all four reads (F30)', () => {
    it.each(['write', 'fsync', 'link'])('%s fails: REPORT_WRITE_FAILED at stage WRITE, no claim of a record, no re-query, nothing overwritten', async (fault) => {
      const r = await runHarness('ok', { fault })
      expectIsolated(r)
      expect(r.code).toBe(1)
      expect(r.result!.exitFrom).toBe('return')
      // All four collections read exactly once — no query repeated
      expect(r.result!.rpcs.map(c => c.collection)).toEqual(['users', 'groups', 'folders', 'dashboards'])
      expect(r.stderr).toContain('[REPORT_WRITE_FAILED, stage WRITE]')
      expect(r.stderr).toContain('NO report or failure record could be written')
      expect(r.stderr).not.toContain('failure recorded in the report')
      // Neither the path nor the raw error is shown
      expect(r.stderr).not.toContain(r.out)
      expect(r.stderr).not.toMatch(/EIO|EEXIST|harness fault/)
      expect(existsSync(r.out)).toBe(false)
      expect(existsSync(`${r.out}.partial`)).toBe(true)
      // The leftover .partial refuses the next run
      expect(() => prepareReportFile(r.out, ROOT)).toThrow(expect.objectContaining({ code: 'OUT_PARTIAL_EXISTS' }))
    })
  })

  describe('the .partial cannot be removed after the report is published (F34)', () => {
    it('complete report: REPORT_PARTIAL_CLEANUP_FAILED, exit 1, the report kept, the .partial left, no re-query', async () => {
      const r = await runHarness('ok', { fault: 'unlink' })
      expectIsolated(r)
      expect(r.code).toBe(1)
      expect(r.result!.rpcs.map(c => c.collection)).toEqual(['users', 'groups', 'folders', 'dashboards'])
      expect(r.stderr).toContain('[REPORT_PARTIAL_CLEANUP_FAILED, stage WRITE]')
      expect(r.stderr).toContain('the final report was written, but its .partial file could not be removed — the run is incomplete')
      expect(r.stderr).not.toContain('NO report')
      expect(r.stderr).not.toContain('Report written (status: complete)')
      expect(r.stderr).not.toContain(r.out)
      expect(r.stderr).not.toMatch(/EACCES|harness fault/)
      // The report stands, unchanged; the .partial beside it marks the run incomplete
      expect(report(r.out)).toMatchObject({ status: 'complete' })
      expect(existsSync(`${r.out}.partial`)).toBe(true)
      expect(() => prepareReportFile(r.out, ROOT)).toThrow(expect.objectContaining({ code: 'OUT_EXISTS' }))
    })

    it('failure record: still exit 1, says the record exists and the .partial is left', async () => {
      const r = await runHarness('permanent', { fault: 'unlink' })
      expectIsolated(r)
      expect(r.code).toBe(1)
      expect(r.stderr).toContain('[GRPC_PERMISSION_DENIED, stage FIRESTORE_READ]')
      expect(r.stderr).toContain('failure recorded in the report, but its .partial file could not be removed — the run is incomplete')
      expect(report(r.out)).toMatchObject({ status: 'failed', code: 'GRPC_PERMISSION_DENIED' })
      expect(existsSync(`${r.out}.partial`)).toBe(true)
    })
  })

  describe('SDK shutdown stays under the deadline (F31)', () => {
    it('a terminate() that never resolves ends at the timeout, recorded as a failure', async () => {
      const r = await runHarness('ok', { fault: 'terminate-hang', timeoutMs: 3000 })
      expectIsolated(r)
      expect(r.code).toBe(1)
      expect(r.result!.exitFrom).toBe('handler')
      expect(r.result!.rpcs).toHaveLength(4)
      expect(report(r.out)).toMatchObject({ status: 'failed', stage: 'FIRESTORE_SHUTDOWN', code: 'TIMEOUT' })
      expect(existsSync(`${r.out}.partial`)).toBe(false)
    })

    it('a terminate() that rejects fails closed: SHUTDOWN_FAILED, no complete report', async () => {
      const r = await runHarness('ok', { fault: 'terminate-reject' })
      expectIsolated(r)
      expect(r.code).toBe(1)
      expect(report(r.out)).toMatchObject({ status: 'failed', stage: 'FIRESTORE_SHUTDOWN', code: 'SHUTDOWN_FAILED' })
    })
  })

  describe('timeout and signals (F27): the failure record is complete before exit', () => {
    it('a hung request ends at the overall timeout', async () => {
      const r = await runHarness('hang', { timeoutMs: 3000 })
      expectIsolated(r)
      expect(r.code).toBe(1)
      expect(r.result!.exitFrom).toBe('handler')
      expect(existsSync(`${r.out}.partial`)).toBe(false)
      expect(report(r.out)).toMatchObject({ status: 'failed', stage: 'FIRESTORE_READ', code: 'TIMEOUT' })
    })

    it.each([['SIGINT', 130], ['SIGTERM', 143]] as const)('%s during a hung request exits %i with the record written', async (signal, exitCode) => {
      const r = await runHarness('hang', { signal })
      expectIsolated(r)
      expect(r.code).toBe(exitCode)
      expect(existsSync(`${r.out}.partial`)).toBe(false)
      expect(report(r.out)).toMatchObject({ status: 'failed', stage: 'FIRESTORE_READ', code: 'INTERRUPTED' })
    })

    it('SIGKILL leaves the .partial file, and the next run refuses to start', async () => {
      const r = await runHarness('hang', { signal: 'SIGKILL' })
      expect(r.signal).toBe('SIGKILL')
      expect(existsSync(r.out)).toBe(false)
      expect(existsSync(`${r.out}.partial`)).toBe(true)
      // Empty or cut short: either way it is not a report
      expect(() => JSON.parse(readFileSync(`${r.out}.partial`, 'utf8'))).toThrow()
      expect(() => prepareReportFile(r.out, ROOT)).toThrow(expect.objectContaining({ code: 'OUT_PARTIAL_EXISTS' }))
    })
  })
})
