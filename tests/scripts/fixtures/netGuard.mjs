/**
 * Fail-closed network guard for the production-audit tests (P0-1 PR-0c.2a,
 * review F36, F44, F45, F50, F52). TEST CODE: loaded only by tests, never by
 * the audit. Production reads none of the NETGUARD_* variables.
 *
 *   node --import <this file> --import tsx <entry>
 *
 * `--import` modules run in order before the entry, so this runs before tsx
 * and before any production module. It installs itself twice:
 *
 * - in the main thread, at import;
 * - in the module-loader hooks thread, by registering this same file as a
 *   hooks module BEFORE tsx registers its own. tsx transpiles in that thread
 *   and starts esbuild from there (measured: `spawn <esbuild> --service=<v>
 *   --ping`, on a cold cache only) — a guard in the main thread alone would
 *   never see it.
 *
 * In each thread it replaces the JavaScript entry points to the network and
 * to other processes: net, tls, http, https, http2, fetch, WebSocket, every
 * lookup/resolve/reverse of dns, dns.promises and both Resolver classes (the
 * list is read from the modules, so a function a newer Node adds is caught),
 * dgram (the factory and Socket.prototype bind/connect/send), every function
 * child_process exports plus ChildProcess.prototype.spawn, and
 * worker_threads.Worker. Socket.prototype.connect and
 * ChildProcess.prototype.spawn are the two places the others end up in, so a
 * path this list does not name still stops there. Each refusal is written to
 * the attempt log BEFORE the error is thrown, so an attempt is recorded even
 * when the caller catches the error. Nothing is allowed: there is no host or
 * port allowlist, loopback included. Native addons and process.binding are
 * not covered (the audit uses neither).
 *
 * Child processes are refused too, except two measured, exact shapes:
 * - git rev-parse HEAD / git status --porcelain --untracked-files=normal
 *   (the audit's tool revision, local only), through execFileSync;
 * - tsx's own esbuild binary, by real path: spawn with exactly
 *   ['--service=<that esbuild's version>', '--ping'] (the async service,
 *   Node 24), or execFileSync with exactly ['--service=<version>'] (the sync
 *   API with worker threads off, Node 22 — see ESBUILD_WORKER_THREADS).
 *
 * Then it checks itself, in each thread: the replaced set must cover what the
 * modules export, every replacement must still be in place, and every one of
 * them is called once and must refuse and log exactly one line. Any failure —
 * a missing variable, a gap, a replacement that did not take, the hooks
 * thread not arming — exits 97 before the entry is loaded.
 *
 * Evidence, all under NETGUARD_DIR:
 * - attempts.<case>.<pid>.jsonl — one JSON line per event:
 *   { thread: 'main'|'hooks', kind: 'self-test'|'denied'|'denied-ipc'|'allowed', what }
 *   ('denied-ipc' is only tsx's own local parent socket; see TSX_PIPE)
 * - hooks.<case>.<pid> — the hooks thread armed, with the names it self-tested;
 * - armed.<case>.<role>.<pid> — the whole process armed, written last, before
 *   the entry runs, with the names the main thread self-tested. role comes
 *   from the entry's file name.
 */

import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import net from 'node:net'
import { basename, join } from 'node:path'
import tls from 'node:tls'
import workerThreads from 'node:worker_threads'
import { createRequire, register, syncBuiltinESMExports } from 'node:module'

const thread = workerThreads.isMainThread ? 'main' : 'hooks'
const env = process.env
const DIR = env.NETGUARD_DIR
const CASE = env.NETGUARD_CASE
const BREAK = env.NETGUARD_SELFTEST_BREAK ?? '' // 'main' | 'hooks': the M11 fail-closed control

// Captured before anything is replaced
const appendFileSync = fs.appendFileSync.bind(fs)
const writeFileSync = fs.writeFileSync.bind(fs)
const existsSync = fs.existsSync.bind(fs)
const realpathSync = fs.realpathSync.bind(fs)
const readFileSync = fs.readFileSync.bind(fs)

function failClosed(reason) {
  if (thread === 'hooks') throw new Error(`netGuard (hooks): ${reason}`)
  process.stderr.write(`NETGUARD_FAILED ${reason}\n`)
  process.exit(97)
}

if (!DIR || !CASE || !/^[\w-]{1,80}$/.test(CASE)) failClosed('NETGUARD_DIR and NETGUARD_CASE must be set')
if (env.ESBUILD_BINARY_PATH) failClosed('ESBUILD_BINARY_PATH is set')
// esbuild's sync API (tsx's path on Node 22, measured in CI) otherwise runs in
// a Worker of its own, which this guard cannot see into. With worker threads
// off it calls its binary directly — one more exact shape below. Set here,
// before the hooks thread exists, so that thread inherits it.
if (thread === 'main' && env.ESBUILD_WORKER_THREADS === undefined) env.ESBUILD_WORKER_THREADS = '0'
if (env.ESBUILD_WORKER_THREADS !== '0') failClosed('ESBUILD_WORKER_THREADS is not 0')

const LOG = join(DIR, `attempts.${CASE}.${process.pid}.jsonl`)
let selfTesting = false
const record = (kind, what) => appendFileSync(LOG, `${JSON.stringify({ thread, kind, what })}\n`)
const deny = (what) => {
  record(selfTesting ? 'self-test' : 'denied', what)
  return Object.assign(new Error(`network blocked by netGuard: ${what}`), { code: 'ENETGUARD' })
}

// ---- the esbuild binary tsx will start --------------------------------------
function esbuildShape() {
  const fromCwd = createRequire(join(process.cwd(), 'package.json'))
  const tsxPkg = realpathSync(fromCwd.resolve('tsx/package.json'))
  const esbuildPkg = realpathSync(createRequire(tsxPkg).resolve('esbuild/package.json'))
  const version = JSON.parse(readFileSync(esbuildPkg, 'utf8')).version
  const bin = realpathSync(createRequire(esbuildPkg).resolve(`@esbuild/${process.platform}-${process.arch}/bin/esbuild`))
  // spawn: the async service; execFileSync: the sync API with worker threads off
  return { bin, spawn: [`--service=${version}`, '--ping'], execFileSync: [`--service=${version}`] }
}
let ESBUILD
try {
  ESBUILD = esbuildShape()
} catch {
  failClosed('cannot resolve the esbuild binary tsx uses')
}

const sameArgs = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i])
// The audit's tool revision, through execFileSync only
const GIT_SHAPES = [['rev-parse', 'HEAD'], ['status', '--porcelain', '--untracked-files=normal']]

function allowedChild(fn, file, args) {
  if (fn === 'execFileSync' && file === 'git' && GIT_SHAPES.some(s => sameArgs(args, s))) return `git ${args.join(' ')}`
  if ((fn === 'spawn' || fn === 'execFileSync') && typeof file === 'string' && file.startsWith('/')) {
    let real
    try {
      real = realpathSync(file)
    } catch {
      return null
    }
    if (real === ESBUILD.bin && sameArgs(args, ESBUILD[fn])) return `esbuild ${args.join(' ')}`
  }
  return null
}

// ---- replacements -------------------------------------------------------------
// Every replacement is registered with a probe; the self-test runs all of them.
const REPLACED = [] // { name, probe }
const noop = () => {}
function replace(owner, key, name, fn, probe) {
  if (typeof owner[key] !== 'function') failClosed(`nothing to replace at ${name}`)
  owner[key] = fn
  REPLACED.push({ name, probe, check: () => owner[key] === fn })
}

/** A Unix-socket path, or host:port. */
const describeTarget = (args) => {
  const first = args[0]
  if (Array.isArray(first)) return describeTarget(first)
  if (typeof first === 'object' && first !== null) {
    return typeof first.path === 'string' ? `unix:${first.path}` : `${String(first.host ?? 'localhost')}:${String(first.port ?? '')}`
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return `unix:${first}`
  return `${typeof args[1] === 'string' ? args[1] : 'localhost'}:${String(first)}`
}
// tsx's loader tries to reach its CLI parent over a local socket,
// <tmpdir>/tsx-<uid>/<ppid>.pipe (measured). There is no tsx CLI parent here,
// and it is no network: refused like everything else, but logged apart so
// that "external attempts = 0" stays exact.
const TSX_PIPE = /^unix:.*\/tsx-\d+\/\d+\.pipe$/
const refuseConnect = (label, args) => {
  const target = describeTarget(args)
  if (!selfTesting && TSX_PIPE.test(target)) {
    record('denied-ipc', `${label} ${target}`)
    return Object.assign(new Error(`ipc blocked by netGuard: ${target}`), { code: 'ENETGUARD' })
  }
  return deny(`${label} ${target}`)
}

// TCP, TLS, Unix sockets: Socket.prototype.connect is where net.connect,
// tls.connect, http(s), http2, fetch and WebSocket all end up in JavaScript.
// The entry points are replaced too, so the log names what was called.
replace(net.Socket.prototype, 'connect', 'net.Socket.prototype.connect', function (...args) {
  const err = refuseConnect('socket.connect', args)
  process.nextTick(() => this.destroy(err))
  return this
}, () => new net.Socket().on('error', noop).connect(9, '127.0.0.1'))
for (const key of ['connect', 'createConnection']) {
  replace(net, key, `net.${key}`, (...args) => {
    throw refuseConnect(`net.${key}`, args)
  }, () => net[key](9, '127.0.0.1'))
}
replace(tls, 'connect', 'tls.connect', (...args) => {
  throw deny(`tls.connect ${describeTarget(args)}`)
}, () => tls.connect(9, '127.0.0.1'))
replace(http2, 'connect', 'http2.connect', (authority) => {
  throw deny(`http2.connect ${String(authority)}`)
}, () => http2.connect('https://127.0.0.1:9'))
for (const [mod, label] of [[http, 'http'], [https, 'https']]) {
  for (const key of ['request', 'get']) {
    replace(mod, key, `${label}.${key}`, () => {
      throw deny(`${label}.${key}`)
    }, () => mod[key](`${label}://127.0.0.1:9`))
  }
}
replace(globalThis, 'fetch', 'fetch', input => Promise.reject(deny(`fetch ${typeof input === 'string' ? input : '(request)'}`)),
  () => globalThis.fetch('http://127.0.0.1:9').catch(noop))
if (typeof globalThis.WebSocket === 'function') {
  replace(globalThis, 'WebSocket', 'WebSocket', class {
    constructor(url) {
      throw deny(`WebSocket ${String(url)}`)
    }
  }, () => new globalThis.WebSocket('ws://127.0.0.1:9'))
}

// DNS: every lookup/resolve/reverse the module has, taken from the module
// itself, so a function a newer Node adds is never left out
const DNS_NAME = /^(lookup|resolve|reverse)/
const dnsKeys = owner => Object.getOwnPropertyNames(owner).filter(k => DNS_NAME.test(k) && typeof owner[k] === 'function')
for (const key of dnsKeys(dns)) {
  replace(dns, key, `dns.${key}`, (host, ...rest) => {
    const err = deny(`dns.${key} ${String(host)}`)
    const cb = rest[rest.length - 1]
    if (typeof cb === 'function') process.nextTick(cb, err)
  }, () => dns[key]('netguard.invalid', noop))
}
for (const key of dnsKeys(dns.promises)) {
  replace(dns.promises, key, `dns.promises.${key}`, host => Promise.reject(deny(`dns.promises.${key} ${String(host)}`)),
    () => dns.promises[key]('netguard.invalid').catch(noop))
}
for (const key of dnsKeys(dns.Resolver.prototype)) {
  replace(dns.Resolver.prototype, key, `dns.Resolver.${key}`, function (host, ...rest) {
    const err = deny(`Resolver.${key} ${String(host)}`)
    const cb = rest[rest.length - 1]
    if (typeof cb === 'function') process.nextTick(cb, err)
  }, () => new dns.Resolver()[key]('netguard.invalid', noop))
}
for (const key of dnsKeys(dns.promises.Resolver.prototype)) {
  replace(dns.promises.Resolver.prototype, key, `dns.promises.Resolver.${key}`, host => Promise.reject(deny(`promises.Resolver.${key} ${String(host)}`)),
    () => new dns.promises.Resolver()[key]('netguard.invalid').catch(noop))
}

// UDP: the factory and the socket's own methods, for a socket built directly
replace(dgram, 'createSocket', 'dgram.createSocket', () => {
  throw deny('dgram.createSocket')
}, () => dgram.createSocket('udp4'))
for (const key of ['bind', 'connect', 'send']) {
  replace(dgram.Socket.prototype, key, `dgram.Socket.prototype.${key}`, () => {
    throw deny(`dgram.${key}`)
  }, () => {
    const sock = new dgram.Socket('udp4')
    try {
      sock[key](9, '127.0.0.1')
    } finally {
      sock.close()
    }
  })
}

// ---- processes and threads ----------------------------------------------------
// ChildProcess.prototype.spawn is where spawn, execFile, exec and fork end up;
// it runs only inside a call this guard allowed. The sync variants have no
// ChildProcess, so each is replaced at the export.
let allowedDepth = 0
for (const key of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const orig = childProcess[key]
  replace(childProcess, key, `child_process.${key}`, function (file, args, ...rest) {
    const ok = allowedChild(key, file, args)
    if (!ok) throw deny(`child_process.${key} ${String(file)}`)
    record('allowed', ok)
    allowedDepth++
    try {
      return orig.call(this, file, args, ...rest)
    } finally {
      allowedDepth--
    }
  }, () => childProcess[key]('/bin/echo', ['netguard']))
}
for (const key of ['exec', 'execSync', 'fork']) {
  replace(childProcess, key, `child_process.${key}`, (command) => {
    throw deny(`child_process.${key} ${String(command).split(' ')[0]}`)
  }, () => childProcess[key]('/bin/echo'))
}
{
  const orig = childProcess.ChildProcess.prototype.spawn
  replace(childProcess.ChildProcess.prototype, 'spawn', 'child_process.ChildProcess.prototype.spawn', function (options) {
    if (allowedDepth > 0) return orig.call(this, options)
    throw deny(`ChildProcess.spawn ${String(options?.file)}`)
  }, () => new childProcess.ChildProcess().spawn({ file: '/bin/echo', args: ['echo'] }))
}
replace(workerThreads, 'Worker', 'worker_threads.Worker', class {
  constructor(file) {
    throw deny(`worker_threads.Worker ${basename(String(file))}`)
  }
}, () => new workerThreads.Worker('netguard.js'))

syncBuiltinESMExports()

// ---- completeness: what each module exports, against what was replaced --------
{
  const replaced = new Set(REPLACED.map(r => r.name))
  const required = [
    // child_process: every function it exports — ChildProcess is the class
    // (its prototype.spawn is replaced) and _forkChild is the child side of fork
    ...Object.keys(childProcess).filter(k => typeof childProcess[k] === 'function' && k !== 'ChildProcess' && k !== '_forkChild').map(k => `child_process.${k}`),
    ...dnsKeys(dns).map(k => `dns.${k}`),
    ...dnsKeys(dns.promises).map(k => `dns.promises.${k}`),
    'net.Socket.prototype.connect', 'net.connect', 'net.createConnection', 'tls.connect', 'http2.connect',
    'http.request', 'http.get', 'https.request', 'https.get', 'fetch', 'dgram.createSocket', 'worker_threads.Worker',
    'child_process.ChildProcess.prototype.spawn',
  ]
  const missing = required.filter(n => !replaced.has(n))
  if (missing.length) failClosed(`not replaced: ${missing.join(', ')}`)
  const lost = REPLACED.filter(r => !r.check()).map(r => r.name)
  if (lost.length) failClosed(`replacement did not hold: ${lost.join(', ')}`)
}

// ---- self-test: every replacement refuses and logs, once -----------------------
// Test hook for the guard's own control (M11): stands in for a replacement
// that did not take — a fetch that neither refuses nor logs, and goes nowhere.
if ((BREAK === 'main' && thread === 'main') || (BREAK === 'hooks' && thread === 'hooks')) {
  globalThis.fetch = () => Promise.resolve(new Response(''))
}
function selfTest() {
  const lines = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(Boolean).length : 0)
  selfTesting = true
  try {
    for (const { name, probe } of REPLACED) {
      const before = lines()
      try {
        probe()
      } catch {
        // refused, as it should be
      }
      if (lines() !== before + 1) failClosed(`self-test: ${name} was not refused and logged`)
    }
  } finally {
    selfTesting = false
  }
}
selfTest()
const SELF_TESTED = REPLACED.map(r => r.name)

// ---- arm ------------------------------------------------------------------------
if (thread === 'hooks') {
  writeFileSync(join(DIR, `hooks.${CASE}.${process.pid}`), `${JSON.stringify({ selfTested: SELF_TESTED })}\n`, { flag: 'wx' })
} else {
  try {
    register(import.meta.url)
  } catch (e) {
    failClosed(`the hooks thread did not arm: ${e instanceof Error ? e.message : String(e)}`)
  }
  if (!existsSync(join(DIR, `hooks.${CASE}.${process.pid}`))) failClosed('the hooks thread left no marker')
  const entry = basename(process.argv[1] ?? '')
  const role = entry === 'audit-identity-check.ts'
    ? 'identity-check'
    : entry === 'audit-effective-access.ts' ? 'audit-cli' : entry.replace(/\.[cm]?[jt]s$/, '')
  writeFileSync(join(DIR, `armed.${CASE}.${role}.${process.pid}`), `${JSON.stringify({ case: CASE, role, pid: process.pid, threads: ['main', 'hooks'], node: process.version, esbuild: ESBUILD.execFileSync[0], selfTested: SELF_TESTED })}\n`, { flag: 'wx' })
  process.stderr.write(`NETGUARD_ARMED ${CASE} ${role} ${process.pid}\n`)
}
