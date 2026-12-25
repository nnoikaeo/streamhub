/**
 * scripts/seed-firestore.ts replaces whole documents and, with --clean, deletes
 * eight collections. It must do that to the emulator only, in every mode, and
 * fail closed when anything is unclear (P0-1 PR-S1, F72 and F80).
 *
 * The script runs as a child process against loopback servers, under a preload
 * that refuses every non-loopback connect and every DNS lookup and records each
 * connect. The runs that do seed are in tests/emulator/, on the real emulator.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest'
import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseEnv } from 'node:util'
import { copySeedScript, rawJson, readMockRows, SEED_ID_FIELDS, type SeedRows } from './fixtures/seedCopy'

const ROOT = resolve(__dirname, '../..')
const PRELOAD = resolve(__dirname, 'fixtures/loopbackOnly.mjs')
const MODES = [[], ['--dry-run'], ['--clean']]

let tmp: string
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), 'seed-firestore-')) })
afterAll(() => rmSync(tmp, { recursive: true, force: true }))

interface Fake { host: string, port: number, requests: string[], connections: number }
const open: { server: Server, sockets: Set<Socket> }[] = []
afterEach(async () => {
  for (const { server, sockets } of open.splice(0)) {
    for (const s of sockets) s.destroy()
    await new Promise(r => server.close(r))
  }
})

/** A loopback server that counts every connection, gRPC ones included */
async function fake(answer: (url: string, res: ServerResponse) => void): Promise<Fake> {
  const sockets = new Set<Socket>()
  const f: Fake = { host: '', port: 0, requests: [], connections: 0 }
  const server = createServer((req, res) => {
    f.requests.push(`${req.method} ${req.url}`)
    answer(req.url ?? '', res)
  })
  // The SDK speaks HTTP/2, which this server cannot parse: make it visible too
  server.on('clientError', (_e, s) => {
    f.requests.push('not HTTP/1')
    s.destroy()
  })
  server.on('connection', (s) => {
    f.connections++
    sockets.add(s)
  })
  open.push({ server, sockets })
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  f.port = (server.address() as AddressInfo).port
  f.host = `127.0.0.1:${f.port}`
  return f
}

const json = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

/** Answers the probe's three GETs as the real emulators do */
const asEmulators = (url: string, res: ServerResponse) => {
  if (url === '/') return json(res, 200, { authEmulator: { ready: true } })
  if (url.endsWith('/config')) return json(res, 200, { signIn: {} })
  if (url.endsWith(':ruleCoverage')) return json(res, 200, { rules: { files: [] } })
  return json(res, 404, {})
}

const goodEnv = (host: string): Record<string, string> => ({
  NUXT_PUBLIC_USE_EMULATORS: 'true',
  NUXT_PUBLIC_FIREBASE_PROJECT_ID: 'demo-streamhub',
  GCLOUD_PROJECT: 'demo-streamhub',
  FIRESTORE_EMULATOR_HOST: host,
  FIREBASE_AUTH_EMULATOR_HOST: host,
})

let runs = 0
interface Run { code: number | null, killed: boolean, out: string, connects: string[] }

function run(args: string[], env: Record<string, string>, cwd = ROOT): Promise<Run> {
  const log = join(tmp, `connects-${++runs}`)
  return new Promise((done) => {
    const child = spawn(process.execPath, ['--import', PRELOAD, '--import', 'tsx', 'scripts/seed-firestore.ts', ...args], {
      cwd,
      // Nothing inherited but PATH; an empty HOME, so no gcloud login can be found
      env: { PATH: process.env.PATH ?? '', HOME: tmp, TMPDIR: tmp, METADATA_SERVER_DETECTION: 'none', CONNECT_LOG: log, ...env },
    })
    let out = ''
    let killed = false
    child.stdout.on('data', d => { out += String(d) })
    child.stderr.on('data', d => { out += String(d) })
    // A script that got past its guards would retry gRPC for minutes
    const timer = setTimeout(() => { killed = true; child.kill('SIGKILL') }, 25_000)
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, killed, out, connects: existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : [] })
    })
  })
}

const everyMode = (env: Record<string, string>) => Promise.all(MODES.map(args => run(args, env)))

function expectRefused(r: Run, reason: RegExp) {
  expect(r.killed, r.out).toBe(false)
  expect(r.code, r.out).toBe(1)
  expect(r.out).toMatch(/Refusing to seed/)
  expect(r.out).toMatch(reason)
  expect(r.out).not.toMatch(/seeded|written|deleted/)
}

describe('environment: refused in every mode before any connection', () => {
  const cases: [string, (host: string) => Record<string, string>, RegExp][] = [
    ['no emulator environment', () => ({}), /emulator mode is not set/],
    ['a real project id with emulator hosts', h => ({ ...goodEnv(h), GCLOUD_PROJECT: 'streamhub-1c27a', NUXT_PUBLIC_FIREBASE_PROJECT_ID: 'streamhub-1c27a' }), /demo- project id/],
    ['no Firestore host', h => ({ ...goodEnv(h), FIRESTORE_EMULATOR_HOST: '' }), /needs both/],
    ['no Auth host', h => ({ ...goodEnv(h), FIREBASE_AUTH_EMULATOR_HOST: '' }), /needs both/],
    ['the production Firestore host', h => ({ ...goodEnv(h), FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' }), /loopback/],
    ['localhost, a name rather than an address', h => ({ ...goodEnv(h), FIRESTORE_EMULATOR_HOST: h.replace('127.0.0.1', 'localhost') }), /loopback IP/],
  ]
  it.each(cases)('%s', async (_name, env, reason) => {
    // It would pass the probe, so only the environment check can refuse
    const emulators = await fake(asEmulators)
    for (const r of await everyMode(env(emulators.host))) {
      expectRefused(r, reason)
      expect(r.connects).toEqual([])
    }
    expect(emulators.connections).toBe(0)
  }, 40_000)
})

describe('environment conflicts: one stray variable is enough (F80)', () => {
  const SECRET = 'do-not-print-this-value'
  const refuseEach = async (names: string[], reason: (name: string) => RegExp) => {
    const emulators = await fake(asEmulators)
    const results = await Promise.all(names.map(name => run([], { ...goodEnv(emulators.host), [name]: SECRET })))
    results.forEach((r, i) => {
      expectRefused(r, reason(names[i]!))
      expect(r.out).not.toContain(SECRET)
      expect(r.connects).toEqual([])
    })
    expect(emulators.connections).toBe(0)
  }

  it('credentials and Admin SDK options', () =>
    refuseEach(['GOOGLE_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'google_application_credentials', 'FIREBASE_CONFIG'], n => new RegExp(`unset ${n} first`)), 40_000)

  it('proxies, which grpc-js would use even for a loopback channel', async () => {
    await refuseEach(['grpc_proxy', 'http_proxy', 'https_proxy', 'all_proxy'], n => new RegExp(`unset ${n} first`))
    await refuseEach(['GRPC_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY'], n => new RegExp(`unset ${n} first`))
  }, 60_000)

  it('another project id under another name', () =>
    refuseEach(['GOOGLE_CLOUD_PROJECT', 'google_cloud_project', 'gcloud_project', 'NUXT_PUBLIC_FIREBASE_PROJECT_ID'], n => new RegExp(`${n} names another project`)), 40_000)

  it('an unknown argument', async () => {
    const emulators = await fake(asEmulators)
    for (const r of await Promise.all([run(['--force'], goodEnv(emulators.host)), run(['--clean', '--production'], goodEnv(emulators.host))])) {
      expectRefused(r, /unknown argument/)
    }
    expect(emulators.connections).toBe(0)
  }, 40_000)
})

describe('probe: refused in every mode, with GETs only', () => {
  const cases: [string, (url: string, res: ServerResponse) => void, RegExp][] = [
    ['200 with no emulator identity', (_u, res) => json(res, 200, {}), /not the Auth emulator/],
    ['404', (_u, res) => json(res, 404, {}), /not the Auth emulator/],
    ['a redirect', (_u, res) => { res.writeHead(307, { location: 'http://127.0.0.1:1/' }); res.end() }, /not reachable/],
    ['accepts and never answers', () => {}, /timeout/i],
    ['sends headers, then stalls in the body', (_u, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{') }, /Refusing/],
    ['Auth answers, Firestore never does', (url, res) => { if (!url.endsWith(':ruleCoverage')) asEmulators(url, res) }, /timeout/i],
  ]
  it.each(cases)('%s', async (_name, answer, reason) => {
    const server = await fake(answer)
    for (const r of await everyMode(goodEnv(server.host))) {
      expectRefused(r, reason)
      // The probe's own fetches and nothing else
      expect(new Set(r.connects)).toEqual(new Set([`tcp 127.0.0.1:${server.port}`]))
    }
    expect(server.requests.length).toBeGreaterThan(0)
    expect(server.requests.filter(q => !q.startsWith('GET '))).toEqual([])
  }, 40_000)

  it('nothing listening', async () => {
    for (const r of await everyMode(goodEnv('127.0.0.1:1'))) expectRefused(r, /not reachable/)
  }, 40_000)
})

describe('destination: the SDK must resolve to the probed host (F80)', () => {
  it('refuses, in every mode, when the SDK resolves to another host after the probe passed', async () => {
    const probed = await fake(asEmulators)
    const other = await fake(asEmulators)
    for (const r of await everyMode({ ...goodEnv(probed.host), SWITCH_HOST: other.host })) {
      expectRefused(r, new RegExp(`would connect to ${other.host}`))
    }
    // The probe did pass, for each of the three modes…
    expect(probed.requests).toHaveLength(9)
    // …and the other host was never contacted
    expect(other.connections).toBe(0)
  }, 40_000)
})

describe('document ids: every collection is checked before the first delete or write (F91, F101)', () => {
  const PROBE = ['GET /', 'GET /emulator/v1/projects/demo-streamhub/config', 'GET /emulator/v1/projects/demo-streamhub:ruleCoverage']
  const last = Object.keys(SEED_ID_FIELDS).at(-1)!
  const idField = SEED_ID_FIELDS[last]!

  /** The real script, byte for byte, beside mock files of the test's own */
  const everyModeWith = async (rows: SeedRows, check: (r: Run) => void) => {
    const root = copySeedScript(join(tmp, `copy-${++runs}`), rows)
    await Promise.all([...MODES, ['--clean', '--dry-run']].map(async (args) => {
      const emulators = await fake(asEmulators)
      check(await run(args, goodEnv(emulators.host), root))
      // The probe and nothing else: no list, no delete, no write
      expect([...emulators.requests].sort()).toEqual([...PROBE].sort())
    }))
  }

  it('the last collection is tags, so the seven before it are the ones at risk', () => {
    expect(last).toBe('tags')
  })

  const bad: [string, unknown, RegExp][] = [
    ['a/b, which doc() rejects', 'a/b', /contains "\/"/],
    ['a/b/c, which doc() takes as a subcollection path', 'a/b/c', /contains "\/"/],
    ['a leading slash', '/a', /contains "\/"/],
    ['a trailing slash', 'a/', /contains "\/"/],
    ['one dot', '.', /is "\." or "\.\."/],
    ['two dots', '..', /is "\." or "\.\."/],
    ['a reserved id', '__tag__', /is reserved/],
    ['a reserved id over two lines', '__a\nb__', /is reserved/],
    ['1501 bytes in 501 characters', `${'ก'.repeat(500)}a`, /longer than 1500 bytes/],
    ['half a surrogate pair, escaped in the JSON', 'a\ud800', /not valid Unicode/],
    ['empty', '', /missing or not a string/],
    ['a number', 7, /missing or not a string/],
    ['missing', undefined, /missing or not a string/],
  ]
  it.each(bad)('%s in the last collection', async (_name, id, reason) => {
    const rows = [...readMockRows(last), { name: 'bad', [idField]: id }]
    await everyModeWith({ [last]: rows }, (r) => {
      expectRefused(r, reason)
      expect(r.out).toContain(`${last}.json row ${rows.length - 1}: ${idField} `)
    })
  }, 60_000)

  const RAW: [string, number[]][] = [
    ['0xFF', [0xFF]],
    ['a character cut short', [0xE0, 0xB8]],
    ['"/" in an overlong encoding', [0xC0, 0xAF]],
    ['a surrogate encoded as UTF-8', [0xED, 0xA0, 0x80]],
  ]
  it.each(RAW)('raw bytes that are not UTF-8 in an id of the last collection: %s (F101)', async (_name, bytes) => {
    const file = rawJson([...readMockRows(last), { [idField]: 'a@@b' }], bytes)
    await everyModeWith({ [last]: file }, r => expectRefused(r, new RegExp(`${last}\\.json is not valid UTF-8`)))
  }, 60_000)

  it('raw bytes that are not UTF-8 outside the id (F101)', async () => {
    const file = rawJson([...readMockRows(last), { [idField]: 'ok', name: 'a@@b' }], [0xFF])
    await everyModeWith({ [last]: file }, r => expectRefused(r, new RegExp(`${last}\\.json is not valid UTF-8`)))
  }, 60_000)

  it('the bytes are checked before the JSON: a file that is neither is reported as not UTF-8 (F101)', async () => {
    await everyModeWith({ [last]: Buffer.from([0x7B, 0xFF]) }, r => expectRefused(r, /is not valid UTF-8/))
  }, 60_000)

  it('a leading BOM is still refused, by JSON.parse', async () => {
    const file = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify(readMockRows(last)))])
    await everyModeWith({ [last]: file }, r => expectRefused(r, /JSON/))
  }, 60_000)

  it('control: a U+FFFD that is really in the file passes, as bytes and as an escape (F101)', async () => {
    const bytes = rawJson([{ [idField]: 'a@@' }, { [idField]: 'b##' }], [0xEF, 0xBF, 0xBD])
    const root = copySeedScript(join(tmp, `copy-${++runs}`), { [last]: Buffer.from(bytes.toString('utf8').replace('##', '\\ufffd')) })
    const emulators = await fake(asEmulators)
    const r = await run(['--dry-run'], goodEnv(emulators.host), root)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/tags: 2 would be written/)
  }, 40_000)

  it('the same id twice in the last collection', async () => {
    const rows = readMockRows(last)
    await everyModeWith({ [last]: [...rows, { ...rows[0], name: 'again' }] }, (r) => {
      expectRefused(r, new RegExp(`${last}\\.json row ${rows.length}: ${idField} is the same as in row 0`))
    })
  }, 60_000)

  it.each(Object.entries(SEED_ID_FIELDS))('%s is checked too, on its own id field (%s)', async (name, field) => {
    const root = copySeedScript(join(tmp, `copy-${++runs}`), { [name]: [{ [field]: 'a/b/c' }] })
    const emulators = await fake(asEmulators)
    const r = await run(['--clean'], goodEnv(emulators.host), root)
    expectRefused(r, new RegExp(`${name}\\.json row 0: ${field} contains "/"`))
    expect([...emulators.requests].sort()).toEqual([...PROBE].sort())
  }, 40_000)

  it('control: ids Firestore allows pass, and so does one id in two collections', async () => {
    const root = copySeedScript(join(tmp, `copy-${++runs}`), {
      groups: [{ id: 'shared' }],
      tags: ['shared', '...', '__a', 'a.b', 'ก'.repeat(500), '😀', '__proto_', 'constructor'].map(id => ({ id })),
    })
    const emulators = await fake(asEmulators)
    const r = await run(['--dry-run'], goodEnv(emulators.host), root)
    expect(r.code, r.out).toBe(0)
    expect(r.out).toMatch(/tags: 8 would be written/)
  }, 40_000)
})

describe('how it is started', () => {
  const { scripts } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> }

  it('every npm script that runs it loads .env.emulator and nothing else', () => {
    const using = Object.entries(scripts).filter(([, cmd]) => cmd.includes('seed-firestore'))
    expect(using.map(([name]) => name).sort()).toEqual(['seed:firestore', 'seed:firestore:clean', 'seed:firestore:dry'])
    for (const [, cmd] of using) expect(cmd).toMatch(/^tsx --env-file=\.env\.emulator scripts\/seed-firestore\.ts( --dry-run| --clean)?$/)
  })

  it('.env.emulator holds none of the variables the script refuses', () => {
    const env = parseEnv(readFileSync(resolve(ROOT, '.env.emulator'), 'utf8'))
    expect(Object.keys(env).filter(k => /GOOGLE_|FIREBASE_CONFIG|proxy/i.test(k))).toEqual([])
  })

  it('the source has no credential or env-file path', () => {
    const code = readFileSync(resolve(ROOT, 'scripts/seed-firestore.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(code).not.toMatch(/\bcert\(|applicationDefault|credential:|\.env\b(?!\))|loadEnvFile|dotenv/)
    // The environment is read in one place, by the guard
    expect(code.match(/process\.env/g)).toHaveLength(1)
    expect(code).toContain('checkEnvironment(process.env)')
  })
})
