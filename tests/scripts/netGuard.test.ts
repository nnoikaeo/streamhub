/**
 * M11 — the network guard's own controls (P0-1 PR-0c.2a, review F44, F45,
 * F52). Everything here talks only to listeners this test opens on
 * 127.0.0.1; no case reaches beyond the machine, guarded or not.
 *
 * - positive: with the guard, every way out is refused and logged even though
 *   the probe swallows each error, and the listeners see nothing;
 * - negative: the same probe without the guard does reach the listeners — so
 *   the positive case is measuring something;
 * - fail closed: a self-test failure in either thread, or missing settings,
 *   exits 97 before the probe runs at all.
 */

import { spawnSync } from 'node:child_process'
import { createSocket, type Socket as UdpSocket } from 'node:dgram'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { NET_GUARD, ROOT, readGuard, rootFingerprint, externalAttempts, allowedCalls, guardProblems, type RootFingerprint } from './fixtures/isolatedClone'

const PROBE = resolve(import.meta.dirname, 'fixtures/netGuardProbe.mjs')
const ESBUILD = (() => {
  const tsxPkg = createRequire(join(ROOT, 'package.json')).resolve('tsx/package.json')
  const esbuildPkg = createRequire(tsxPkg).resolve('esbuild/package.json')
  return createRequire(esbuildPkg).resolve(`@esbuild/${process.platform}-${process.arch}/bin/esbuild`)
})()

let base = ''
let tcp: Server
let udp: UdpSocket
let tcpSeen = 0
let udpSeen = 0
let fingerprint: RootFingerprint

beforeAll(async () => {
  fingerprint = rootFingerprint()
  base = mkdtempSync(join(tmpdir(), 'netguard-'))
  tcp = createServer((s) => {
    tcpSeen++
    s.destroy()
  })
  udp = createSocket('udp4').on('message', () => {
    udpSeen++
  })
  await new Promise<void>(done => tcp.listen(0, '127.0.0.1', done))
  await new Promise<void>(done => udp.bind(0, '127.0.0.1', done))
})

afterAll(async () => {
  await new Promise(done => tcp.close(done))
  await new Promise<void>(done => udp.close(() => done()))
  rmSync(base, { recursive: true, force: true })
  // Nothing written under the repository, tsx untouched (F43)
  expect(rootFingerprint()).toEqual(fingerprint)
})

function probe(caseId: string, guarded: boolean, extraEnv: Record<string, string> = {}) {
  const dir = join(base, caseId)
  mkdirSync(dir)
  const sentinel = join(dir, 'probe-ran')
  tcpSeen = 0
  udpSeen = 0
  const tcpPort = (tcp.address() as { port: number }).port
  const udpPort = udp.address().port
  const r = spawnSync(process.execPath, [...(guarded ? ['--import', NET_GUARD] : []), PROBE], {
    cwd: ROOT,
    env: {
      PATH: '/usr/bin:/bin',
      TMPDIR: dir,
      NETGUARD_DIR: dir,
      NETGUARD_CASE: caseId,
      PROBE_TCP: String(tcpPort),
      PROBE_UDP: String(udpPort),
      PROBE_SENTINEL: sentinel,
      PROBE_ESBUILD: ESBUILD,
      ...extraEnv,
    },
    encoding: 'utf8',
    timeout: 60_000,
  })
  return { status: r.status, stderr: r.stderr, ran: existsSync(sentinel), dir, guard: readGuard(dir, caseId) }
}

// Give the listeners a moment to count what arrived after the probe exits
const drained = () => new Promise(done => setTimeout(done, 200))

describe('netGuard (M11)', { timeout: 120_000 }, () => {
  it('M11a positive: every way out is refused and logged although the probe catches each error; the listeners see nothing', async () => {
    const r = probe('m11a', true)
    await drained()
    expect(r.status).toBe(0)
    expect(r.ran).toBe(true)
    expect(r.guard.armed.map(a => a.role)).toEqual(['netGuardProbe'])
    // Armed in both threads, every replacement self-tested once in each, no external... except what the probe did
    const problems = guardProblems(r.guard, [{ role: 'netGuardProbe', pid: r.guard.armed[0]!.pid }])
    expect(problems.filter(p => !p.startsWith('external attempts'))).toEqual([])
    expect(tcpSeen).toBe(0)
    expect(udpSeen).toBe(0)
    const denied = externalAttempts(r.guard).map(e => e.what)
    for (const label of ['net.connect 127.0.0.1', 'socket.connect 127.0.0.1', 'tls.connect 127.0.0.1', 'http.get', 'https.get', 'http2.connect', 'fetch http://127.0.0.1', 'dns.lookup localhost', 'Resolver.resolveTxt', 'dgram.createSocket', 'dgram.send', 'ChildProcess.spawn /bin/echo', 'child_process.execFileSync /bin/echo', `child_process.spawnSync ${ESBUILD}`, 'worker_threads.Worker']) {
      expect(denied.some(w => w.startsWith(label)), label).toBe(true)
    }
    // net.connect, net.Socket#connect and http.ClientRequest (which skips http.request) each end
    // in a refused TCP connect: logged at net.connect, net.createConnection or Socket#connect,
    // depending on the Node version's http agent
    const tcp = denied.filter(w => /^(socket\.connect|net\.connect|net\.createConnection) 127\.0\.0\.1:/.test(w))
    expect(tcp.length, JSON.stringify(denied)).toBeGreaterThanOrEqual(3)
    expect(allowedCalls(r.guard)).toEqual([])
  })

  it('M11a completeness: the replaced set covers what each module exports, and each thread self-tested all of it (F60)', async () => {
    const r = probe('m11comp', true)
    const [armed] = r.guard.armed
    const [hooks] = r.guard.hooks
    expect(armed!.selfTested).toEqual(hooks!.selfTested)
    const names = new Set(armed!.selfTested)
    const childProcess = await import('node:child_process')
    const dns = await import('node:dns')
    const dnsName = /^(lookup|resolve|reverse)/
    const required = [
      ...Object.keys(childProcess.default).filter(k => typeof (childProcess.default as Record<string, unknown>)[k] === 'function' && k !== 'ChildProcess' && k !== '_forkChild').map(k => `child_process.${k}`),
      'child_process.ChildProcess.prototype.spawn',
      ...Object.getOwnPropertyNames(dns.default).filter(k => dnsName.test(k)).map(k => `dns.${k}`),
      ...Object.getOwnPropertyNames(dns.promises).filter(k => dnsName.test(k)).map(k => `dns.promises.${k}`),
      ...Object.getOwnPropertyNames(dns.Resolver.prototype).filter(k => dnsName.test(k)).map(k => `dns.Resolver.${k}`),
      ...Object.getOwnPropertyNames(dns.promises.Resolver.prototype).filter(k => dnsName.test(k)).map(k => `dns.promises.Resolver.${k}`),
      'net.Socket.prototype.connect', 'net.connect', 'net.createConnection', 'tls.connect', 'http2.connect',
      'http.request', 'http.get', 'https.request', 'https.get', 'fetch', 'WebSocket',
      'dgram.createSocket', 'dgram.Socket.prototype.bind', 'dgram.Socket.prototype.connect', 'dgram.Socket.prototype.send',
      'worker_threads.Worker',
    ]
    expect(required.filter(n => !names.has(n))).toEqual([])
    for (const thread of ['main', 'hooks'] as const) {
      const logged = r.guard.entries.filter(e => e.thread === thread && e.kind === 'self-test').length
      expect(logged, thread).toBe(names.size)
    }
    expect(r.status).toBe(0)
  })

  it('M11b negative: the same probe without the guard reaches the local listeners', async () => {
    const r = probe('m11b', false)
    await drained()
    expect(r.status).toBe(0)
    expect(r.ran).toBe(true)
    expect(tcpSeen).toBeGreaterThanOrEqual(7)
    expect(udpSeen).toBeGreaterThanOrEqual(3)
    expect(r.guard.entries).toEqual([])
  })

  it.each([
    ['m11c', 'a replacement that did not take, main thread', { NETGUARD_SELFTEST_BREAK: 'main' }, 'self-test: fetch was not refused and logged'],
    ['m11d', 'a replacement that did not take, hooks thread', { NETGUARD_SELFTEST_BREAK: 'hooks' }, 'the hooks thread did not arm'],
  ])('%s fail closed — %s: exit 97, the probe never runs', (caseId, _n, env, message) => {
    const r = probe(caseId, true, env)
    expect(r.status).toBe(97)
    expect(r.stderr).toContain(`NETGUARD_FAILED ${message}`)
    expect(r.ran).toBe(false)
    expect(r.guard.armed).toEqual([])
  })

  it('m11e fail closed — no NETGUARD_DIR: exit 97, the probe never runs', () => {
    const dir = join(base, 'm11e')
    mkdirSync(dir)
    const r = spawnSync(process.execPath, ['--import', NET_GUARD, PROBE], {
      cwd: ROOT,
      env: { PATH: '/usr/bin:/bin', NETGUARD_CASE: 'm11e', PROBE_SENTINEL: join(dir, 'probe-ran') },
      encoding: 'utf8',
    })
    expect(r.status).toBe(97)
    expect(existsSync(join(dir, 'probe-ran'))).toBe(false)
  })

  it('the guard file declares itself test code and reads no production variable', () => {
    const src = readFileSync(NET_GUARD, 'utf8')
    expect(src).toContain('TEST CODE')
    expect(src).not.toMatch(/GOOGLE_|FIREBASE_|AUDIT_/)
  })
})
