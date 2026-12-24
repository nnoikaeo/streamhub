/**
 * TEST CODE. Preloaded into scripts/seed-firestore.ts by seedFirestore.test.ts:
 *
 *   node --import loopbackOnly.mjs --import tsx scripts/seed-firestore.ts
 *
 * If a guard in the script is ever broken, the tests must fail without anything
 * leaving this machine. So every TCP connect to a non-loopback address and every
 * DNS lookup throws, and every TCP connect is written to CONNECT_LOG first.
 * (tsx's own local socket has a path, not a host, and is left alone.)
 *
 * SWITCH_HOST: after the third fetch — the probe's last — the environment names
 * this other Firestore host. The SDK reads the variable itself when the client
 * is built, so this is the case where the probed host and the SDK's differ.
 */
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import dns from 'node:dns'
import net from 'node:net'

const LOOPBACK = new Set(['127.0.0.1', '::1'])
const log = line => appendFileSync(process.env.CONNECT_LOG, `${line}\n`)

const connect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (...args) {
  const o = Array.isArray(args[0]) ? args[0][0] : args[0]
  const options = typeof o === 'object' && o !== null ? o : { port: o, host: args[1] }
  if (!options.path) {
    log(`tcp ${options.host}:${options.port}`)
    if (!LOOPBACK.has(options.host)) throw new Error('loopbackOnly: refused a non-loopback connect')
  }
  return connect.apply(this, args)
}

const refuseLookup = (host) => {
  log(`dns ${host}`)
  throw new Error('loopbackOnly: refused a DNS lookup')
}
const guardLookup = fn => (host, ...rest) => net.isIP(host) ? fn(host, ...rest) : refuseLookup(host)
dns.lookup = guardLookup(dns.lookup)
dns.promises.lookup = guardLookup(dns.promises.lookup)
syncBuiltinESMExports()

if (process.env.SWITCH_HOST) {
  const realFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async (...args) => {
    const res = await realFetch(...args)
    if (++calls === 3) process.env.FIRESTORE_EMULATOR_HOST = process.env.SWITCH_HOST
    return res
  }
}
