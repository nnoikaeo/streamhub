/**
 * The real entry points as processes (Phase 12, F153), in a throwaway repository
 * holding a copy of the scripts. loopbackOnly.mjs is loaded first: it logs every
 * connection and lookup and refuses all that leave this machine. Credentials are
 * made up; the one key that can sign is generated here and belongs to nobody.
 */
import { spawnSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { argvOf, PROJECT, RulesRepo, TEXT } from './fixtures/rulesRepo'

const ROOT = resolve(import.meta.dirname, '../..')
const PRELOAD = resolve(import.meta.dirname, 'fixtures/loopbackOnly.mjs')
const STUB = resolve(import.meta.dirname, 'fixtures/rulesApiStub.mjs')
const VERIFY = 'scripts/verify-firestore-rules.mjs'
const BUNDLE = 'scripts/prepare-firestore-rules-bundle.mjs'
const KEY = JSON.stringify({ type: 'service_account', project_id: PROJECT, client_email: 'canary@example.invalid', private_key: 'CANARY-KEY' })

let repo: RulesRepo
let tmp = ''
let log = ''
let runs = 0

beforeAll(() => {
  repo = new RulesRepo({
    'firestore.rules': TEXT['R-new'],
    '.gitignore': 'node_modules\n.env.local\n',
    '.firebaserc': JSON.stringify({ projects: { default: PROJECT } }),
    'package.json': readFileSync(join(ROOT, 'package.json')),
    [VERIFY]: readFileSync(join(ROOT, VERIFY)),
    [BUNDLE]: readFileSync(join(ROOT, BUNDLE)),
  })
  cpSync(join(ROOT, 'scripts/rulesVerify'), join(repo.root, 'scripts/rulesVerify'), { recursive: true })
  repo.commit('scripts')
  symlinkSync(join(ROOT, 'node_modules'), join(repo.root, 'node_modules'))
})
afterAll(() => repo.remove())
beforeEach(() => {
  tmp = join(repo.base, `run-${++runs}`)
  mkdirSync(tmp)
  log = join(tmp, 'connections')
  writeFileSync(log, '')
})

function cli(entry: string, argv: string[], env: Record<string, string> = {}, preload: string[] = []) {
  const bundles = join(tmp, 'tmp')
  mkdirSync(bundles, { recursive: true })
  const result = spawnSync(process.execPath, ['--import', PRELOAD, ...preload.flatMap(p => ['--import', p]), '--import', 'tsx', entry, ...argv], {
    cwd: repo.root,
    env: { PATH: process.env.PATH ?? '', HOME: tmp, TMPDIR: bundles, CONNECT_LOG: log, ...env },
    encoding: 'utf8',
    timeout: 60_000,
  })
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    connections: readFileSync(log, 'utf8'),
    leftovers: readdirSync(bundles).filter(name => name.startsWith('rules-bundle-')),
  }
}

describe('rules:verify', () => {
  it('N25, N26: without arguments it stops at 2, though .firebaserc and a credential are there', () => {
    const r = cli(VERIFY, [], { GOOGLE_SERVICE_ACCOUNT_KEY: KEY })
    expect(r.status).toBe(2)
    expect(r.output).toContain('ARGUMENT_MISSING')
    expect(r.output).toContain('Usage:')
    expect(r.output).not.toMatch(/CANARY|canary|✅/)
    expect(r.connections).toBe('')
  })

  it('a complete call without a credential stops at 2, with the source verified and no bundle left', () => {
    const r = cli(VERIFY, argvOf(repo.approval()))
    expect(r.status).toBe(2)
    expect(r.output).toContain('source sha-256')
    expect(r.output).toContain('CREDENTIAL_MISSING')
    expect(r.connections).toBe('')
    expect(r.leftovers).toEqual([])
  })

  it('N2: .env.local of another project stops at 4 without a connection', () => {
    writeFileSync(join(repo.root, '.env.local'), `GOOGLE_SERVICE_ACCOUNT_KEY='${KEY.replace(PROJECT, 'demo-other-project')}'\n`)
    try {
      const r = cli(VERIFY, argvOf(repo.approval()))
      expect(r.status).toBe(4)
      expect(r.output).toContain('CREDENTIAL_PROJECT_MISMATCH')
      expect(r.output).not.toMatch(/CANARY|canary|demo-other/)
      expect(r.connections).toBe('')
    } finally {
      writeFileSync(join(repo.root, '.env.local'), '')
    }
  })

  it('K01, K10, K13: the environment\'s file is the one judged, not .env.local', () => {
    const explicit = join(tmp, 'explicit.json')
    writeFileSync(explicit, KEY.replace(PROJECT, 'demo-other-project'))
    // The local key is the one that would pass the project check
    writeFileSync(join(repo.root, '.env.local'), `GOOGLE_SERVICE_ACCOUNT_KEY='${KEY}'\n`)
    try {
      const wrong = cli(VERIFY, argvOf(repo.approval()), { GOOGLE_APPLICATION_CREDENTIALS: explicit })
      const missing = cli(VERIFY, argvOf(repo.approval()), { GOOGLE_APPLICATION_CREDENTIALS: join(tmp, 'CANARY-missing.json') })
      const invalid = cli(VERIFY, argvOf(repo.approval()), { GOOGLE_SERVICE_ACCOUNT_KEY: 'CANARY' })
      const blank = cli(VERIFY, argvOf(repo.approval()), { GOOGLE_SERVICE_ACCOUNT_KEY: '' })
      expect([wrong, missing, invalid, blank].map(r => [r.status, /CREDENTIAL_\w+/.exec(r.output)?.[0]])).toEqual([
        [4, 'CREDENTIAL_PROJECT_MISMATCH'], [2, 'CREDENTIAL_UNREADABLE'], [2, 'CREDENTIAL_UNREADABLE'], [2, 'CREDENTIAL_EMPTY'],
      ])
      for (const r of [wrong, missing, invalid, blank]) {
        expect(r.output).not.toMatch(/CANARY|canary|demo-other/)
        expect(r.connections).toBe('')
      }
    } finally {
      writeFileSync(join(repo.root, '.env.local'), '')
    }
  })

  it('N21: the real API client failing prints a code and nothing it was given', () => {
    const r = cli(VERIFY, argvOf(repo.approval()), { GOOGLE_SERVICE_ACCOUNT_KEY: KEY, GOOGLE_SDK_NODE_LOGGING: '*' })
    expect(r.status).toBe(5)
    expect(r.output).toContain('API_FAILED')
    expect(r.output).not.toMatch(/CANARY|canary|Bearer|\bat .*:\d+:\d+|✅/)
    expect(r.leftovers).toEqual([])
  })

  it.each([['R-new', 0, 'VERIFIED'], ['ER-1', 1, 'CONTENT_MISMATCH']] as const)('N14: through the real API client, %s active is exit %i', (active, status, text) => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } })
    const release = `projects/${PROJECT}/releases/cloud.firestore`
    const ruleset = `projects/${PROJECT}/rulesets/aaaa-1111`
    const httpsLog = join(tmp, 'https')
    const r = cli(VERIFY, argvOf(repo.approval()), {
      GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ ...JSON.parse(KEY) as object, private_key: privateKey }),
      GOOGLE_SDK_NODE_LOGGING: '*',
      GOOGLE_CLOUD_UNIVERSE_DOMAIN: 'example.invalid',
      HTTPS_LOG: httpsLog,
      RULES_STUB: JSON.stringify({
        [`/v1/${release}`]: { name: release, rulesetName: ruleset, updateTime: '2026-12-27T10:00:00Z' },
        [`/v1/${ruleset}`]: { name: ruleset, source: { files: [{ name: 'firestore.rules', content: TEXT[active] }] } },
      }),
    }, [STUB])
    expect(r.output).toContain(text)
    expect(r.status).toBe(status)
    expect(readFileSync(httpsLog, 'utf8').trim().split('\n')).toEqual([
      'POST oauth2.googleapis.com/token',
      `GET firebaserules.googleapis.com/v1/${release}`,
      `GET firebaserules.googleapis.com/v1/${ruleset}`,
      `GET firebaserules.googleapis.com/v1/${release}`,
    ])
    expect(r.output).not.toMatch(/CANARY|canary|Bearer|PRIVATE/)
    // Only the stub's own server
    expect(r.connections).not.toMatch(/dns|tcp (?!127\.0\.0\.1:)/)
  })

  it('N5: another commit stops at 3', () => {
    const r = cli(VERIFY, argvOf({ ...repo.approval(), commit: 'd'.repeat(40) }), { GOOGLE_SERVICE_ACCOUNT_KEY: KEY })
    expect(r.status).toBe(3)
    expect(r.connections).toBe('')
  })
})

it('T03–T05: rules:bundle writes the bundle, reads no credential, connects to nothing and gives no command', () => {
  // Reading this credential would fail the run
  const r = cli(BUNDLE, argvOf(repo.approval()), { GOOGLE_SERVICE_ACCOUNT_KEY: 'CANARY' })
  expect(r.output).not.toMatch(/firebase deploy|CANARY/)
  expect(r.status).toBe(0)
  expect(r.leftovers).toHaveLength(1)
  expect(existsSync(join(tmp, 'tmp', r.leftovers[0]!, 'firebase.json'))).toBe(true)
  expect(r.connections).toBe('')
})

describe('the scripts', () => {
  const files = [VERIFY, BUNDLE, ...readdirSync(join(ROOT, 'scripts/rulesVerify')).map(f => `scripts/rulesVerify/${f}`)]

  it('importing any module reads no environment, file or network', () => {
    const modules = files.filter(f => f.endsWith('.ts')).map(f => `await import(${JSON.stringify(join(repo.root, f))})`)
    const code = `const before = JSON.stringify(process.env); ${modules.join(';')}; if (JSON.stringify(process.env) !== before) process.exit(9)`
    writeFileSync(join(repo.root, '.env.local'), 'RULES_VERIFY_CANARY=1\n')
    const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', 'tsx', '--input-type=module', '-e', code], {
      cwd: repo.root, env: { PATH: process.env.PATH ?? '', HOME: tmp, TMPDIR: tmp, CONNECT_LOG: log }, encoding: 'utf8', timeout: 60_000,
    })
    expect({ status: r.status, output: r.stdout + r.stderr }).toEqual({ status: 0, output: '' })
    expect(readFileSync(log, 'utf8')).toBe('')
  })

  it('N23: start no process but git, and call no write method of the Rules API', () => {
    const source = files.map(f => readFileSync(join(ROOT, f), 'utf8')).join('\n')
    expect(source.match(/^.*child_process.*$/gm)).toEqual(['import { spawnSync } from \'node:child_process\''])
    expect(source.match(/spawnSync\([^,]*/g)).toEqual(['spawnSync(\'git\''])
    // T01: no text in the code can print a deploy command either
    expect(source).not.toMatch(/firebase deploy|firebase-tools/)
    expect(source).not.toMatch(/\.(releases|rulesets)\.(create|patch|delete|test|list)\b/)
    expect(source.match(/googleapis\.com\/auth\/[\w.-]+/g)).toEqual(['googleapis.com/auth/firebase.readonly'])
  })

  it('package.json keeps the command name', () => {
    const { scripts } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }
    expect(scripts['rules:verify']).toBe(`tsx ${VERIFY}`)
    expect(scripts['rules:bundle']).toBe(`tsx ${BUNDLE}`)
  })
})
