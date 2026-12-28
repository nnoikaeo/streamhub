/**
 * RC-3 (server/middleware/00.closed.ts) in front of the real middleware and the
 * real API handlers, on a loopback server. Requests go out through node:http,
 * because fetch() tidies a URL before it sends it and the exact URL matters here.
 *
 * The Admin SDK, Resend and fetch are replaced at their edge. Every use is
 * counted, so "nothing was reached" is a measurement; the control at the end runs
 * the same requests without the closing middleware and has to reach them.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as h3 from 'h3'
import { readdirSync } from 'node:fs'
import { createServer, request, type IncomingHttpHeaders, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'

const { reached, note } = vi.hoisted(() => {
  const reached: string[] = []
  return { reached, note: (name: string) => { reached.push(name) } }
})

vi.mock('firebase-admin/app', () => {
  const use = (name: string) => () => { note(name); return { name: '[DEFAULT]', options: {} } }
  return { initializeApp: use('initializeApp'), cert: use('cert'), deleteApp: use('deleteApp'), getApps: () => [use('getApps')()] }
})
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => {
    note('getAuth')
    const refuse = async () => { throw Object.assign(new Error('refused'), { code: 'auth/argument-error' }) }
    return { verifyIdToken: refuse, revokeRefreshTokens: refuse, getUser: refuse }
  },
}))
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => { note('getFirestore'); throw new Error('no Firestore in this test') },
  FieldValue: { serverTimestamp: () => null, arrayUnion: () => null, arrayRemove: () => null, delete: () => null },
  Timestamp: { now: () => null, fromDate: () => null },
}))
vi.mock('resend', () => ({ Resend: vi.fn(() => note('Resend')) }))

const SERVER = join(import.meta.dirname, '../../server')
const files = (dir: string) => (readdirSync(join(SERVER, dir), { recursive: true, withFileTypes: true }))
  .filter(f => f.isFile()).map(f => join(f.parentPath, f.name).slice(join(SERVER, dir).length + 1).replaceAll('\\', '/')).sort()

const CLOSED = '00.closed.ts'
const middlewareFiles = files('middleware')
const routes = files('api').map((file) => {
  const [, path, method] = file.match(/^(.*?)(?:\.(get|post|put|patch|delete))?\.ts$/)!
  return { file, method, pattern: `/api/${path!.replace(/(^|\/)index$/, '')}`.replace(/\/$/, '').replace(/\[(\w+)\]/g, ':$1') }
})
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'TRACE', 'PROPFIND']

interface Answer { status: number, headers: IncomingHttpHeaders, body: string }
const servers: Server[] = []

/** The server as Nitro puts it together: middleware in file-name order, then the routes */
async function start(middleware: string[]): Promise<(method: string, path: string, headers?: Record<string, string>, body?: string) => Promise<Answer>> {
  const app = h3.createApp()
  for (const file of middleware) app.use((await import(/* @vite-ignore */ `../../server/middleware/${file}`)).default)
  const router = h3.createRouter({ preemptive: true })
  for (const r of routes) router.use(r.pattern, (await import(/* @vite-ignore */ `../../server/api/${r.file}`)).default, r.method as 'get' | undefined)
  app.use(router)
  const server = createServer(h3.toNodeListener(app) as RequestListener)
  servers.push(server)
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return (method, path, headers = {}, body) => new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers: { connection: 'close', ...headers } }, (res) => {
      const parts: Buffer[] = []
      res.on('data', (part: Buffer) => parts.push(part))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

let closed: Awaited<ReturnType<typeof start>>
let open: Awaited<ReturnType<typeof start>>

beforeAll(async () => {
  // Nitro auto-imports h3. tests/setup.ts has plain stand-ins; a real app wants the real ones
  for (const [name, value] of Object.entries(h3)) if (typeof value === 'function') vi.stubGlobal(name, value)
  vi.stubGlobal('useRuntimeConfig', () => ({
    embedTokenSecret: 'test-embed-secret', resendApiKey: 'test', appUrl: 'https://app.example.test',
    public: { appVersion: 'test', useFirestore: 'true', firebase: { authDomain: '', projectId: 'demo-test' } },
  }))
  vi.stubEnv('NUXT_PUBLIC_USE_FIRESTORE', 'true')
  for (const name of ['NUXT_PUBLIC_USE_EMULATORS', 'GCLOUD_PROJECT', 'NUXT_PUBLIC_FIREBASE_PROJECT_ID', 'FIRESTORE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) vi.stubEnv(name, '')
  vi.stubGlobal('fetch', async () => { note('fetch'); throw new Error('no network in this test') })
  for (const level of ['log', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  closed = await start(middlewareFiles)
  open = await start(middlewareFiles.filter(f => f !== CLOSED))
}, 60_000)
afterAll(async () => {
  await Promise.all(servers.map(s => new Promise(done => s.close(done))))
  vi.unstubAllEnvs()
})
beforeEach(() => { reached.length = 0 })

function expectClosed(answer: Answer, method = 'GET') {
  expect(answer.status).toBe(503)
  expect(answer.headers['cache-control']).toBe('no-store')
  expect(answer.headers['set-cookie']).toBeUndefined()
  expect(answer.headers.location).toBeUndefined()
  if (method === 'HEAD') return expect(answer.body).toBe('')
  expect(answer.headers['content-type']).toMatch(/^application\/json/)
  // The whole body: no message, no path, no version, nothing of the caller's
  expect(answer.body).toBe(JSON.stringify({ success: false, code: 'SERVER_CLOSED' }, null, answer.body.includes('\n') ? 2 : undefined))
}

const url = (pattern: string) => pattern.replace(/:\w+/g, 'some-id')
// Has the form of a JWT, or the server would refuse it before asking the SDK
const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const credentials = { authorization: `Bearer ${part({ alg: 'none' })}.${part({ sub: 'made-up' })}.x`, cookie: '__session=some-session' }

describe('order', () => {
  it('is the first middleware by file name', () => {
    expect(middlewareFiles[0]).toBe(CLOSED)
    expect(middlewareFiles.length).toBeGreaterThan(1)
  })
  it('the inventory is the real one', () => {
    expect(routes.map(r => r.pattern)).toEqual(expect.arrayContaining(['/api/livez', '/api/health', '/api/audit', '/api/audit/export', '/api/embed/:token', '/api/embed/request', '/api/invitations', '/api/users/:uid/active']))
    expect(routes.length).toBeGreaterThan(50)
  })
})

describe('GET /api/livez', () => {
  it('answers as before', async () => {
    const answer = await closed('GET', '/api/livez')
    expect(answer).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store' } })
    expect(JSON.parse(answer.body)).toEqual({ status: 'ok' })
    expect(reached).toEqual([])
  })

  it.each(METHODS.filter(m => m !== 'GET'))('%s is closed', async (method) => {
    expectClosed(await closed(method, '/api/livez'), method)
  })

  it.each([
    '/api/livez/', '/api/livez?', '/api/livez?x=1', '/api/livezx', '/api/livez/x', '/api/LIVEZ', '/API/livez', '//api/livez', '/api//livez',
    '/api/%6Civez', '/api/livez%2F', '/api/livez%00', '/api/livez%20', '/api/./livez', '/api/x/../livez', '/api/livez;x=1', '/livez', '/',
    'http://127.0.0.1/api/livez', '/api/livez/../health', '/api/livez%2F..%2Fhealth',
  ])('%s is closed', async (path) => {
    expectClosed(await closed('GET', path))
  })

  it('no header turns another request into it', async () => {
    const headers = { 'x-http-method-override': 'GET', 'x-original-url': '/api/livez', 'x-forwarded-uri': '/api/livez', 'x-rewrite-url': '/api/livez', 'x-forwarded-host': 'other.example.test' }
    expectClosed(await closed('POST', '/api/livez', headers))
    expectClosed(await closed('GET', '/api/health', headers))
  })
})

describe('everything else', () => {
  it('every route with every method, signed in or not, is closed and reaches nothing', async () => {
    for (const { pattern } of routes) {
      for (const method of METHODS) {
        if (method === 'GET' && pattern === '/api/livez') continue
        expectClosed(await closed(method, url(pattern)), method)
        expectClosed(await closed(method, url(pattern), credentials), method)
      }
    }
    expect(reached).toEqual([])
  }, 60_000)

  it.each(['/', '/index.html', '/dashboard/discover', '/api', '/api/', '/api/no-such-route', '/_nuxt/entry.js', '/_ipx/w_10/x.png', '/__nuxt_error', '/api/%', '/api/%E0%A4%A'])('%s, which is no API route, is closed too', async (path) => {
    expectClosed(await closed('GET', path))
    expect(reached).toEqual([])
  })

  it('a body is not read: valid, malformed or large', async () => {
    const headers = { ...credentials, 'content-type': 'application/json' }
    for (const body of ['{"email":"a@example.com"}', '{"email":', 'x'.repeat(300_000)]) {
      expectClosed(await closed('POST', '/api/invitations', { ...headers, 'content-length': String(body.length) }, body))
    }
    expect(reached).toEqual([])
  })
})

/** Without it the very same requests reach the SDK, so the zeros above mean something */
describe('control: the same server without 00.closed.ts', () => {
  it.each([
    ['PUT', '/api/users/some-id/active'], ['POST', '/api/users/some-id/revoke-sessions'], ['GET', '/api/audit'], ['GET', '/api/audit/export'],
    ['POST', '/api/embed/request'], ['POST', '/api/invitations'], ['POST', '/api/invitations/accept'], ['GET', '/api/invitations/verify?code=x'],
    ['GET', '/api/health'], ['POST', '/api/sheet/check-sharing'],
  ])('%s %s reaches the Admin SDK', async (method, path) => {
    const answer = await open(method, path, credentials)
    expect(answer.body).not.toContain('SERVER_CLOSED')
    expect(reached).toContain(path.startsWith('/api/invitations/verify') ? 'getFirestore' : 'getAuth')
  })

  it('and GET /api/livez answers the same', async () => {
    expect((await open('GET', '/api/livez')).body).toBe((await closed('GET', '/api/livez')).body)
  })
})
