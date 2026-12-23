/**
 * Offline harness for the production audit's transport (P0-1 PR-0c.1, review
 * F18, F23, F24, F27). Run as its own process by productionTransport.test.ts:
 *
 *   node --import tsx tests/scripts/fixtures/productionHarness.ts
 *
 * - Runs the REAL production modules — runProductionAudit, createBoundAuth,
 *   openProductionFirestore, firestoreSource, the token checks, the report
 *   file — against a local TLS gRPC endpoint that speaks Firestore's RunQuery.
 *   Only the identity (synthetic), tokeninfo/IAM (fake fetch), git (fake) and
 *   the endpoint differ from a real run.
 * - The network is closed before any connection: a socket to anything but
 *   127.0.0.1:<the endpoint's port> is destroyed before connect, DNS answers
 *   only firestore.googleapis.com (with 127.0.0.1) and IP literals, and DNS
 *   TXT/resolve, UDP, http(s) and global fetch all refuse. Every refused
 *   attempt is recorded; the test fails on any.
 * - The endpoint records every RPC's `authorization` metadata values on its
 *   own, so the test can check each request carried exactly one value equal to
 *   the validated token.
 *
 * Configured by HARNESS_* variables — this file is test code; the production
 * CLI never reads them. Prints one line `HARNESS_RESULT <json>` before exit.
 * The token is never printed.
 */

import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import { createRequire, syncBuiltinESMExports } from 'node:module'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import { resolve } from 'node:path'
import { checkTransport, type RpcRecord } from './transportCheck'

const env = process.env
const CASE = env.HARNESS_CASE ?? 'ok'
const ROOT = resolve(import.meta.dirname, '../../..')
// Synthetic. Given by the test so it can scan every output for it; the audit itself never reads a token from the environment.
const TOKEN = env.HARNESS_TOKEN ?? `ya29.SYNTHETIC-${randomBytes(24).toString('hex')}`
const MAPPED_HOST = 'firestore.googleapis.com'

const ev = {
  blocked: [] as string[],
  connects: [] as string[],
  decoyReads: [] as string[],
  unhandled: 0,
  fetchCalls: [] as string[],
}
process.on('unhandledRejection', () => {
  ev.unhandled++
})

// ---- network isolation, installed before any SDK code runs ------------------
let allowedPort = -1
const deny = (what: string) => {
  ev.blocked.push(what)
  return Object.assign(new Error(`network blocked in harness: ${what}`), { code: 'EHARNESSBLOCKED' })
}

const origConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  const first = args[0]
  let host: unknown
  let port: unknown
  if (Array.isArray(first)) {
    host = (first[0] as { host?: unknown }).host
    port = (first[0] as { port?: unknown }).port
  } else if (typeof first === 'object' && first !== null) {
    host = (first as { host?: unknown, path?: unknown }).host ?? (first as { path?: unknown }).path
    port = (first as { port?: unknown }).port
  } else {
    port = first
    host = typeof args[1] === 'string' ? args[1] : 'localhost'
  }
  const target = `${String(host)}:${String(port)}`
  if (host !== '127.0.0.1' || Number(port) !== allowedPort) {
    const err = deny(`connect ${target}`)
    process.nextTick(() => this.destroy(err))
    return this
  }
  ev.connects.push(target)
  return (origConnect as (...a: unknown[]) => net.Socket).apply(this, args)
} as typeof net.Socket.prototype.connect

type LookupCb = (err: Error | null, address?: string | Array<{ address: string, family: number }>, family?: number) => void
const answer = (host: string): string | null => (net.isIP(host) ? host : host === MAPPED_HOST ? '127.0.0.1' : null)
dns.lookup = function (host: string, opts: unknown, cb?: LookupCb) {
  const callback = (typeof opts === 'function' ? opts : cb) as LookupCb
  const all = typeof opts === 'object' && opts !== null && (opts as { all?: boolean }).all
  const addr = answer(host)
  if (!addr) return process.nextTick(callback, deny(`dns.lookup ${host}`))
  const family = net.isIP(addr)
  if (all) return process.nextTick(callback, null, [{ address: addr, family }])
  process.nextTick(callback, null, addr, family)
} as typeof dns.lookup
dns.promises.lookup = (async (host: string, opts?: { all?: boolean }) => {
  const addr = answer(host)
  if (!addr) throw deny(`dns.promises.lookup ${host}`)
  const family = net.isIP(addr)
  return opts?.all ? [{ address: addr, family }] : { address: addr, family }
}) as typeof dns.promises.lookup
for (const name of ['resolve', 'resolve4', 'resolve6', 'resolveTxt', 'resolveSrv', 'resolveAny'] as const) {
  ;(dns.promises as unknown as Record<string, unknown>)[name] = async (host: string) => {
    throw deny(`dns.promises.${name} ${host}`)
  }
  ;(dns.promises.Resolver.prototype as unknown as Record<string, unknown>)[name] = async (host: string) => {
    throw deny(`Resolver.${name} ${host}`)
  }
  ;(dns as unknown as Record<string, unknown>)[name] = (host: string, ...rest: unknown[]) => {
    const cb = rest[rest.length - 1] as (e: Error) => void
    process.nextTick(cb, deny(`dns.${name} ${host}`))
  }
}
dgram.createSocket = ((..._a: unknown[]) => {
  throw deny('dgram.createSocket')
}) as typeof dgram.createSocket
for (const [mod, label] of [[http, 'http'], [https, 'https']] as const) {
  ;(mod as unknown as Record<string, unknown>).request = () => {
    throw deny(`${label}.request`)
  }
  ;(mod as unknown as Record<string, unknown>).get = () => {
    throw deny(`${label}.get`)
  }
}
globalThis.fetch = (async () => {
  throw deny('global fetch')
}) as typeof fetch

// ---- decoy credential files must never be opened -----------------------------
const DECOY = env.HARNESS_DECOY_DIR ?? '\u0000none'
const watch = <T extends (...a: never[]) => unknown>(name: string, fn: T): T =>
  function (this: unknown, ...a: Parameters<T>) {
    if (String(a[0]).startsWith(DECOY)) ev.decoyReads.push(name)
    return fn.apply(this, a)
  } as T
fs.readFileSync = watch('readFileSync', fs.readFileSync)
fs.openSync = watch('openSync', fs.openSync)
fs.readFile = watch('readFile', fs.readFile)
fs.open = watch('open', fs.open)
fs.createReadStream = watch('createReadStream', fs.createReadStream)
fs.promises.readFile = watch('promises.readFile', fs.promises.readFile)
fs.promises.open = watch('promises.open', fs.promises.open)

// ---- report-write and SDK-shutdown faults (F30, F31) -------------------------
// Only the report's own .partial descriptor is affected; ESM named imports of
// node:fs see the patched functions after syncBuiltinESMExports().
const FAULT = env.HARNESS_FAULT ?? ''
const reportFds = new Set<number>()
{
  const origOpenSync = fs.openSync
  fs.openSync = function (this: unknown, ...a: Parameters<typeof fs.openSync>) {
    const fd = origOpenSync.apply(this, a)
    if (String(a[0]).endsWith('.json.partial')) reportFds.add(fd)
    return fd
  } as typeof fs.openSync
  const ioError = (code: string) => Object.assign(new Error(`harness fault ${code}`), { code })
  const origWriteSync = fs.writeSync
  fs.writeSync = function (this: unknown, fd: number, ...rest: unknown[]) {
    if (FAULT === 'write' && reportFds.has(fd)) throw ioError('EIO')
    return (origWriteSync as (...x: unknown[]) => number).call(this, fd, ...rest)
  } as typeof fs.writeSync
  const origFsyncSync = fs.fsyncSync
  fs.fsyncSync = function (this: unknown, fd: number) {
    if (FAULT === 'fsync' && reportFds.has(fd)) throw ioError('EIO')
    return origFsyncSync.call(this, fd)
  } as typeof fs.fsyncSync
  const origLinkSync = fs.linkSync
  fs.linkSync = function (this: unknown, from: fs.PathLike, to: fs.PathLike) {
    if (FAULT === 'link' && String(from).endsWith('.json.partial')) throw ioError('EEXIST')
    return origLinkSync.call(this, from, to)
  } as typeof fs.linkSync
  const origUnlinkSync = fs.unlinkSync
  fs.unlinkSync = function (this: unknown, path: fs.PathLike) {
    if (FAULT === 'unlink' && String(path).endsWith('.json.partial')) throw ioError('EACCES')
    return origUnlinkSync.call(this, path)
  } as typeof fs.unlinkSync
  syncBuiltinESMExports()
}

// ---- the synthetic world -----------------------------------------------------
const identity = {
  projectId: 'synthetic-audit-proof',
  databaseId: '(default)',
  email: 'audit-proof@synthetic.invalid',
  uniqueId: '100000000000000000001',
}

const fakeFetch = async (url: string, init: { body: string, headers: Record<string, string> }) => {
  if (url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
    ev.fetchCalls.push('tokeninfo')
    const sent = new URLSearchParams(init.body).get('access_token')
    const nowS = Math.floor(Date.now() / 1000)
    const body = sent === TOKEN
      ? { azp: identity.uniqueId, aud: identity.uniqueId, sub: identity.uniqueId, scope: 'https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/cloud-platform', exp: String(nowS + 899), expires_in: '899', email: identity.email, email_verified: 'true', access_type: 'online' }
      : { error: 'invalid_token' }
    return { status: sent === TOKEN ? 200 : 400, text: async () => JSON.stringify(body) }
  }
  if (url.startsWith('https://cloudresourcemanager.googleapis.com/')) {
    ev.fetchCalls.push('testIamPermissions')
    const ok = init.headers.authorization === `Bearer ${TOKEN}`
    return { status: ok ? 200 : 401, text: async () => '{}' }
  }
  ev.fetchCalls.push('other')
  throw deny('fake fetch: unexpected URL')
}

async function startEndpoint(behaviour: 'ok' | 'hang' | 'permanent') {
  const req = createRequire(import.meta.url)
  const gaxDir = req.resolve('google-gax', { paths: [req.resolve('@google-cloud/firestore')] })
  const gaxReq = createRequire(gaxDir)
  const grpc = gaxReq('@grpc/grpc-js') as typeof import('@grpc/grpc-js')
  const protobuf = gaxReq('protobufjs') as typeof import('protobufjs')
  const root = protobuf.Root.fromJSON(req('@google-cloud/firestore/build/protos/v1.json'))
  const Req = root.lookupType('google.firestore.v1.RunQueryRequest')
  const Res = root.lookupType('google.firestore.v1.RunQueryResponse')
  const rpcs: RpcRecord[] = []

  const docsFor = (collection: string | null) => {
    if (collection === 'users') return [['u1', { role: { stringValue: 'user' }, isActive: { booleanValue: true }, company: { arrayValue: { values: [{ stringValue: 'SYN' }] } } }]]
    if (collection === 'groups') return [['g1', {}]]
    if (collection === 'folders') return [['f1', { parentId: { nullValue: 'NULL_VALUE' } }]]
    if (collection === 'dashboards') return [['d1', { folderId: { stringValue: 'f1' }, type: { stringValue: 'looker' }, access: { mapValue: { fields: { company: { arrayValue: { values: [{ stringValue: 'SYN' }] } } } } } }]]
    return []
  }

  const server = new grpc.Server()
  server.addService({
    runQuery: {
      path: '/google.firestore.v1.Firestore/RunQuery',
      requestStream: false,
      responseStream: true,
      requestSerialize: (m: object) => Buffer.from(Req.encode(Req.fromObject(m)).finish()),
      requestDeserialize: (b: Buffer) => Req.toObject(Req.decode(b)),
      responseSerialize: (m: object) => Buffer.from(Res.encode(Res.fromObject(m)).finish()),
      responseDeserialize: (b: Buffer) => Res.toObject(Res.decode(b)),
    },
  } as unknown as import('@grpc/grpc-js').ServiceDefinition, {
    runQuery: (call: import('@grpc/grpc-js').ServerWritableStream<{ structuredQuery?: { from?: Array<{ collectionId?: string }>, select?: { fields?: Array<{ fieldPath?: string }> } } }, object>) => {
      const q = call.request.structuredQuery
      const record: RpcRecord = {
        authorization: call.metadata.get('authorization').map(String),
        collection: q?.from?.[0]?.collectionId ?? null,
        select: (q?.select?.fields ?? []).map(f => String(f.fieldPath)),
        sentStatus: 0,
      }
      rpcs.push(record)
      process.stderr.write('HARNESS_RPC_STARTED\n')
      if (behaviour === 'hang') return
      if (behaviour === 'permanent') {
        record.sentStatus = grpc.status.PERMISSION_DENIED
        const trailer = new grpc.Metadata()
        trailer.set('x-harness', 'permanent')
        call.emit('error', { code: grpc.status.PERMISSION_DENIED, details: 'harness denial', metadata: trailer })
        return
      }
      const now = { seconds: Math.floor(Date.now() / 1000), nanos: 0 }
      for (const [id, fields] of docsFor(record.collection)) {
        call.write({ document: { name: `projects/${identity.projectId}/databases/(default)/documents/${record.collection}/${id as string}`, fields, createTime: now, updateTime: now }, readTime: now })
      }
      if (docsFor(record.collection).length === 0) call.write({ readTime: now })
      call.end()
    },
  })
  const creds = grpc.ServerCredentials.createSsl(null, [{ cert_chain: fs.readFileSync(env.HARNESS_CERT!), private_key: fs.readFileSync(env.HARNESS_KEY!) }])
  const port = await new Promise<number>((ok, fail) => server.bindAsync('127.0.0.1:0', creds, (e, p) => (e ? fail(e) : ok(p))))
  allowedPort = port
  return { port, rpcs, server }
}

function emit(payload: Record<string, unknown>) {
  const line = JSON.stringify({ case: CASE, ...payload, network: { blocked: ev.blocked, connects: [...new Set(ev.connects)] }, decoyReads: ev.decoyReads, unhandledRejections: ev.unhandled, fetchCalls: ev.fetchCalls })
  if (line.includes(TOKEN)) {
    process.stdout.write('HARNESS_RESULT {"tokenLeak":true}\n')
    return
  }
  process.stdout.write(`HARNESS_RESULT ${line}\n`)
}

async function main() {
  const { runProductionAudit } = await import('../../../scripts/audit/productionRun')
  const { createBoundAuth } = await import('../../../scripts/audit/productionAuth')
  const { openProductionFirestore } = await import('../../../scripts/audit/productionFirestore')
  const { firestoreSource } = await import('../../../scripts/audit/readOnlySource')
  if (FAULT === 'terminate-hang' || FAULT === 'terminate-reject') {
    const { Firestore } = await import('firebase-admin/firestore')
    Firestore.prototype.terminate = FAULT === 'terminate-hang'
      ? () => new Promise<void>(() => undefined)
      : () => Promise.reject(new Error('harness terminate failure'))
  }

  const behaviour = CASE.startsWith('hang') ? 'hang' : CASE.startsWith('permanent') ? 'permanent' : 'ok'
  const endpoint = await startEndpoint(behaviour)
  const transport = { servicePath: MAPPED_HOST, port: endpoint.port }

  // Negative controls: the same real path, with headers the check must reject
  if (CASE.startsWith('control-')) {
    const auth = CASE === 'control-wrong-token'
      ? createBoundAuth(`ya29.OTHER-${randomBytes(8).toString('hex')}`).auth
      : createControlAuth(CASE === 'control-missing-header' ? {} : { authorization: `Bearer ${TOKEN}`, Authorization: `Bearer ${TOKEN}` })
    const db = openProductionFirestore(identity, auth, {}, transport)
    let readOk: boolean
    // A request the client refuses to send is retried by the SDK with backoff;
    // three seconds is enough to see that nothing reached the endpoint.
    const gaveUp = new Promise<'gave-up'>(r => setTimeout(r, 3000, 'gave-up'))
    try {
      readOk = (await Promise.race([firestoreSource(db).readCollection('users').then(() => 'read' as const), gaveUp])) === 'read'
    } catch {
      readOk = false
    }
    emit({ readOk, rpcs: checkTransport(endpoint.rpcs, TOKEN) })
    endpoint.server.forceShutdown()
    process.exit(0)
  }

  // Direct read on a denied endpoint: what status and trailer the client really got
  if (CASE === 'permanent-direct') {
    const bound = createBoundAuth(TOKEN)
    const db = openProductionFirestore(identity, bound.auth, {}, transport)
    let received: Record<string, unknown> = {}
    try {
      await firestoreSource(db).readCollection('users')
    } catch (e) {
      const err = e as { code?: unknown, details?: unknown, metadata?: { get(k: string): unknown[] } }
      received = { code: err.code, details: err.details, trailer: err.metadata?.get('x-harness')?.map(String) ?? null }
    }
    await db.terminate().catch(() => undefined)
    emit({ received, rpcs: checkTransport(endpoint.rpcs, TOKEN), binding: bound.evidence() })
    endpoint.server.forceShutdown()
    process.exit(0)
  }

  const stdin = Readable.from([`${TOKEN}\n`])
  const git = (args: string[]) => (args[0] === 'rev-parse' ? `${'a'.repeat(40)}\n` : '')
  const code = await runProductionAudit(
    { preflight: CASE === 'preflight', outPath: env.HARNESS_OUT },
    {
      identity,
      env: {},
      stdin,
      fetch: fakeFetch,
      git,
      repoRoot: ROOT,
      timeoutMs: Number(env.HARNESS_TIMEOUT_MS ?? 30_000),
      transport,
      out: line => process.stderr.write(`OUT ${line}\n`),
      err: line => process.stderr.write(`ERR ${line}\n`),
      exit: (c) => {
        emit({ exitFrom: 'handler', code: c, rpcs: checkTransport(endpoint.rpcs, TOKEN) })
        process.exit(c)
      },
      onSignal: (signal, handler) => {
        process.on(signal, handler)
        return () => process.off(signal, handler)
      },
    },
  )
  emit({ exitFrom: 'return', code, rpcs: checkTransport(endpoint.rpcs, TOKEN) })
  endpoint.server.forceShutdown()
  process.exit(code)
}

/** A deliberately wrong credential for the negative controls only — never used by the audit. */
function createControlAuth(headers: Record<string, string>) {
  const client = { getRequestHeaders: async () => headers }
  return {
    getClient: async () => client,
    getUniverseDomain: async () => 'googleapis.com',
  }
}

main().catch(() => {
  emit({ crashed: true })
  process.exit(99)
})
