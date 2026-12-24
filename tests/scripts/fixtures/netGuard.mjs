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
 * In each thread it replaces every way out that the audit or its SDKs could
 * take — net, tls, http, https, http2, fetch, WebSocket, dns (all forms),
 * dgram, child_process, worker_threads — with a refusal that is written to the
 * attempt log BEFORE the error is thrown, so an attempt is recorded even when
 * the caller catches the error. Nothing is allowed: there is no host or port
 * allowlist, loopback included.
 *
 * Child processes are refused too, except two measured, exact shapes:
 * - git rev-parse HEAD / git status --porcelain --untracked-files=normal
 *   (the audit's tool revision, local only);
 * - tsx's own esbuild binary, by real path: spawn with exactly
 *   ['--service=<that esbuild's version>', '--ping'] (the async service,
 *   Node 24), or execFileSync with exactly ['--service=<version>'] (the sync
 *   API with worker threads off, Node 22 — see ESBUILD_WORKER_THREADS).
 *
 * Then it tests itself: every replaced entry point must refuse and log. Any
 * failure — a missing variable, a patch that did not take, the hooks thread
 * not arming — exits 97 before the entry is loaded.
 *
 * Evidence, all under NETGUARD_DIR:
 * - attempts.<case>.<pid>.jsonl — one JSON line per event:
 *   { thread: 'main'|'hooks', kind: 'self-test'|'denied'|'denied-ipc'|'allowed', what }
 *   ('denied-ipc' is only tsx's own local parent socket; see TSX_PIPE)
 * - hooks.<case>.<pid> — the hooks thread armed;
 * - armed.<case>.<role>.<pid> — the whole process armed, written last, before
 *   the entry runs. role comes from the entry's file name.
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

// ---- network ----------------------------------------------------------------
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

net.Socket.prototype.connect = function (...args) {
  const err = refuseConnect('socket.connect', args)
  process.nextTick(() => this.destroy(err))
  return this
}
for (const name of ['connect', 'createConnection']) {
  net[name] = (...args) => {
    throw refuseConnect(`net.${name}`, args)
  }
}
tls.connect = (...args) => {
  throw deny(`tls.connect ${describeTarget(args)}`)
}
http2.connect = (authority) => {
  throw deny(`http2.connect ${String(authority)}`)
}
for (const [mod, label] of [[http, 'http'], [https, 'https']]) {
  for (const name of ['request', 'get']) {
    mod[name] = () => {
      throw deny(`${label}.${name}`)
    }
  }
}
globalThis.fetch = (input) => {
  const err = deny(`fetch ${typeof input === 'string' ? input : '(request)'}`)
  return Promise.reject(err)
}
if (typeof globalThis.WebSocket === 'function') {
  globalThis.WebSocket = class {
    constructor(url) {
      throw deny(`WebSocket ${String(url)}`)
    }
  }
}

const DNS_CALLBACK = ['lookup', 'lookupService', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse']
for (const name of DNS_CALLBACK) {
  dns[name] = (host, ...rest) => {
    const err = deny(`dns.${name} ${String(host)}`)
    const cb = rest[rest.length - 1]
    if (typeof cb === 'function') process.nextTick(cb, err)
  }
  dns.promises[name] = (host) => Promise.reject(deny(`dns.promises.${name} ${String(host)}`))
  dns.Resolver.prototype[name] = function (host, ...rest) {
    const err = deny(`Resolver.${name} ${String(host)}`)
    const cb = rest[rest.length - 1]
    if (typeof cb === 'function') process.nextTick(cb, err)
  }
  dns.promises.Resolver.prototype[name] = (host) => Promise.reject(deny(`promises.Resolver.${name} ${String(host)}`))
}
dgram.createSocket = () => {
  throw deny('dgram.createSocket')
}

// ---- processes and threads ----------------------------------------------------
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) {
  const orig = childProcess[name]
  childProcess[name] = function (file, args, ...rest) {
    const ok = allowedChild(name, file, args)
    if (!ok) throw deny(`child_process.${name} ${String(file)}`)
    record('allowed', ok)
    return orig.call(this, file, args, ...rest)
  }
}
for (const name of ['exec', 'execSync', 'fork']) {
  childProcess[name] = (command) => {
    throw deny(`child_process.${name} ${String(command).split(' ')[0]}`)
  }
}
workerThreads.Worker = class {
  constructor(file) {
    throw deny(`worker_threads.Worker ${basename(String(file))}`)
  }
}

syncBuiltinESMExports()

// ---- self-test: every way out must refuse and log ------------------------------
function selfTest() {
  const lines = () => (existsSync(LOG) ? readFileSync(LOG, 'utf8').split('\n').filter(Boolean).length : 0)
  const probes = {
    'socket.connect': () => new net.Socket().on('error', () => {}).connect(9, '127.0.0.1'),
    'net.connect': () => net.connect(9, '127.0.0.1'),
    'tls.connect': () => tls.connect(9, '127.0.0.1'),
    'http2.connect': () => http2.connect('https://127.0.0.1:9'),
    'http.request': () => http.request('http://127.0.0.1:9'),
    'https.request': () => https.request('https://127.0.0.1:9'),
    'fetch': () => globalThis.fetch('http://127.0.0.1:9').catch(() => {}),
    'dns.lookup': () => dns.lookup('netguard.invalid', () => {}),
    'dns.resolveTxt': () => dns.resolveTxt('netguard.invalid', () => {}),
    'dns.promises.lookup': () => dns.promises.lookup('netguard.invalid').catch(() => {}),
    'dgram': () => dgram.createSocket('udp4'),
    'child_process': () => childProcess.spawnSync('/bin/echo', ['netguard']),
    'worker': () => new workerThreads.Worker('netguard.js'),
  }
  selfTesting = true
  try {
    for (const [name, probe] of Object.entries(probes)) {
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
// Test hook for the guard's own control (M11): stands in for a replacement
// that did not take — a fetch that neither refuses nor logs, and goes nowhere.
if ((BREAK === 'main' && thread === 'main') || (BREAK === 'hooks' && thread === 'hooks')) {
  globalThis.fetch = () => Promise.resolve(new Response(''))
}
selfTest()

// ---- arm ------------------------------------------------------------------------
if (thread === 'hooks') {
  writeFileSync(join(DIR, `hooks.${CASE}.${process.pid}`), 'armed\n', { flag: 'wx' })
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
  writeFileSync(join(DIR, `armed.${CASE}.${role}.${process.pid}`), `${JSON.stringify({ case: CASE, role, pid: process.pid, threads: ['main', 'hooks'], node: process.version, esbuild: ESBUILD.execFileSync[0] })}\n`, { flag: 'wx' })
  process.stderr.write(`NETGUARD_ARMED ${CASE} ${role} ${process.pid}\n`)
}
