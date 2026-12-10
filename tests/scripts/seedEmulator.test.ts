/**
 * scripts/seed-emulator.mjs wipes both emulators with DELETEs. It must only do
 * that to the real Firebase Auth and Firestore emulators — not to whatever
 * else happens to answer on 127.0.0.1:8080 / :9099.
 *
 * Two layers: verifyEmulators against a fake fetch, and the seed script itself
 * run as a child process against local look-alike servers that answer 200
 * (with nothing that identifies an emulator) or 404. Either way the script
 * must exit non-zero having sent nothing but GETs.
 */

import { describe, it, expect, afterEach } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { verifyEmulators } from '../../scripts/emulatorProbe'

const ROOT = resolve(__dirname, '../..')

// ── verifyEmulators with a fake fetch ───────────────────────────────────────

type Reply = { status: number, body?: unknown, text?: string }
function fakeFetch(route: (url: string) => Reply) {
  const calls: { method: string, url: string }[] = []
  const impl = async (url: string, init?: { method?: string }) => {
    calls.push({ method: init?.method ?? 'GET', url })
    const r = route(url)
    return {
      ok: r.status >= 200 && r.status < 300,
      status: r.status,
      json: async () => {
        if (r.body === undefined) throw new SyntaxError('not json')
        return r.body
      },
    }
  }
  return { impl, calls }
}

const HOSTS = { projectId: 'demo-streamhub', firestoreHost: '127.0.0.1:8080', authHost: '127.0.0.1:9099' }

const emulatorLike = (url: string): Reply => {
  if (url === 'http://127.0.0.1:9099/') return { status: 200, body: { authEmulator: { ready: true } } }
  if (url.endsWith('/emulator/v1/projects/demo-streamhub/config')) return { status: 200, body: { signIn: { allowDuplicateEmails: false } } }
  if (url.endsWith('/emulator/v1/projects/demo-streamhub:ruleCoverage')) return { status: 200, body: { rules: { files: [{ content: 'rules' }] } } }
  return { status: 404 }
}

describe('verifyEmulators', () => {
  it('accepts the answers only the Auth and Firestore emulators give', async () => {
    const f = fakeFetch(emulatorLike)
    expect(await verifyEmulators({ ...HOSTS, fetchImpl: f.impl })).toEqual({ ok: true })
    expect(f.calls.every(c => c.method === 'GET')).toBe(true)
  })

  it.each([
    ['200 with an empty JSON body', (): Reply => ({ status: 200, body: {} })],
    ['200 with a plain "Ok" body', (): Reply => ({ status: 200, text: 'Ok' })],
    ['404 everywhere', (): Reply => ({ status: 404 })],
    ['500 everywhere', (): Reply => ({ status: 500, body: {} })],
  ])('refuses %s, with GETs only', async (_name, route) => {
    const f = fakeFetch(route)
    const r = await verifyEmulators({ ...HOSTS, fetchImpl: f.impl })
    expect(r.ok).toBe(false)
    expect(f.calls.every(c => c.method === 'GET')).toBe(true)
  })

  it('refuses when Auth looks right but Firestore does not answer as the emulator', async () => {
    const f = fakeFetch(url => url.includes(':8080') ? { status: 200, body: {} } : emulatorLike(url))
    const r = await verifyEmulators({ ...HOSTS, fetchImpl: f.impl })
    expect(r).toMatchObject({ ok: false })
    expect((r as { reason: string }).reason).toMatch(/Firestore/)
  })

  it('refuses when Auth says ready but has no config for the demo project', async () => {
    const f = fakeFetch(url => url.endsWith('/config') ? { status: 404 } : emulatorLike(url))
    expect((await verifyEmulators({ ...HOSTS, fetchImpl: f.impl })).ok).toBe(false)
  })

  it('refuses when nothing answers', async () => {
    const impl = async () => { throw new Error('ECONNREFUSED') }
    const r = await verifyEmulators({ ...HOSTS, fetchImpl: impl })
    expect(r).toMatchObject({ ok: false })
    expect((r as { reason: string }).reason).toMatch(/not reachable/)
  })
})

// ── the seed script against look-alike servers ──────────────────────────────

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise(r => s.close(r))))
})

/** A loopback server that answers every request the same way and records it */
async function lookAlike(status: number, body: string) {
  const seen: string[] = []
  const server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    res.writeHead(status, { 'content-type': body.startsWith('{') ? 'application/json' : 'text/plain' })
    res.end(body)
  })
  servers.push(server)
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r))
  return { host: `127.0.0.1:${(server.address() as AddressInfo).port}`, seen }
}

function runSeed(env: Record<string, string>): Promise<{ code: number | null, stderr: string }> {
  return new Promise((done) => {
    // A bare environment: no credentials, no .env files, nothing inherited
    const child = spawn(process.execPath, ['--import', 'tsx', 'scripts/seed-emulator.mjs'], {
      cwd: ROOT,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    })
    let stderr = ''
    child.stderr.on('data', d => { stderr += String(d) })
    child.on('close', code => done({ code, stderr }))
  })
}

describe('seed-emulator.mjs against services that are not the emulators', () => {
  it.each([
    ['200 with no emulator identity', 200, '{}'],
    ['200 with a plain "Ok"', 200, 'Ok'],
    ['404', 404, '{"error":"not found"}'],
  ])('%s: exits non-zero and sends no DELETE or write', async (_name, status, body) => {
    const fs = await lookAlike(status, body)
    const auth = await lookAlike(status, body)
    const { code, stderr } = await runSeed({
      NUXT_PUBLIC_USE_EMULATORS: 'true',
      GCLOUD_PROJECT: 'demo-streamhub',
      FIRESTORE_EMULATOR_HOST: fs.host,
      FIREBASE_AUTH_EMULATOR_HOST: auth.host,
    })

    expect(code).not.toBe(0)
    expect(stderr).toMatch(/Refusing to seed/)
    const all = [...fs.seen, ...auth.seen]
    expect(all.length).toBeGreaterThan(0)
    expect(all.filter(r => !r.startsWith('GET '))).toEqual([])
  }, 30_000)
})
