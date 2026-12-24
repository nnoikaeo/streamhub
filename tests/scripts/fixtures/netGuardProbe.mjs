/**
 * The guard's own control (P0-1 PR-0c.2a, review F45, M11). TEST CODE.
 *
 *   node [--import netGuard.mjs] netGuardProbe.mjs
 *
 * Tries every way out the guard closes, against a CONTROLLED endpoint only:
 * the test's TCP and UDP listeners on 127.0.0.1 (PROBE_TCP, PROBE_UDP). The
 * DNS query goes to that UDP listener through its own Resolver, so even with
 * no guard nothing leaves the machine. Every error is caught and swallowed —
 * the guard has to record the attempt anyway. Writes PROBE_SENTINEL first, so
 * the test can tell whether this file ran at all.
 */

import childProcess from 'node:child_process'
import dgram from 'node:dgram'
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { Worker } from 'node:worker_threads'

fs.writeFileSync(process.env.PROBE_SENTINEL, 'ran\n', { flag: 'wx' })
const TCP = Number(process.env.PROBE_TCP)
const UDP = Number(process.env.PROBE_UDP)
const HOST = '127.0.0.1'

const settle = (fn) => new Promise((done) => {
  const timer = setTimeout(done, 1500)
  const finish = () => {
    clearTimeout(timer)
    done()
  }
  try {
    fn(finish)
  } catch {
    finish()
  }
})
const closeOn = (s, finish) => {
  s.on('error', finish)
  s.on('connect', () => {
    s.destroy()
    finish()
  })
  s.on('secureConnect', () => {
    s.destroy()
    finish()
  })
}

const tries = {
  'net.connect': f => closeOn(net.connect(TCP, HOST), f),
  'socket.connect': f => closeOn(new net.Socket().connect(TCP, HOST), f),
  'tls.connect': f => closeOn(tls.connect({ host: HOST, port: TCP, rejectUnauthorized: false }), f),
  'http.get': f => http.get(`http://${HOST}:${TCP}/`, r => r.resume()).on('error', f).on('close', f),
  'https.get': f => https.get(`https://${HOST}:${TCP}/`, { rejectUnauthorized: false }, r => r.resume()).on('error', f).on('close', f),
  'http2.connect': (f) => {
    const s = http2.connect(`http://${HOST}:${TCP}`)
    s.on('error', f)
    s.on('connect', () => {
      s.destroy()
      f()
    })
  },
  // Past the entry points: these reach Socket.prototype.connect,
  // dgram.Socket.prototype.send and ChildProcess.prototype.spawn directly
  'http.ClientRequest': f => new http.ClientRequest(`http://${HOST}:${TCP}/`).on('error', f).on('close', f).end(),
  'dgram.Socket.send': (f) => {
    const s = new dgram.Socket('udp4')
    s.send('probe', UDP, HOST, () => {
      s.close()
      f()
    })
  },
  'ChildProcess.spawn': (f) => {
    const c = new childProcess.ChildProcess()
    c.on('exit', f)
    c.on('error', f)
    c.spawn({ file: '/bin/echo', args: ['echo', 'probe'], stdio: 'ignore' })
  },
  'fetch': f => fetch(`http://${HOST}:${TCP}/`, { signal: AbortSignal.timeout(1000) }).then(f, f),
  'dns.lookup': f => dns.lookup('localhost', f),
  'Resolver.resolveTxt': (f) => {
    const r = new dns.Resolver({ timeout: 500, tries: 1 })
    r.setServers([`${HOST}:${UDP}`])
    r.resolveTxt('netguard-probe.invalid', f)
  },
  'dgram': (f) => {
    const s = dgram.createSocket('udp4')
    s.send('probe', UDP, HOST, () => {
      s.close()
      f()
    })
  },
  'child_process.execFileSync': (f) => {
    childProcess.execFileSync('/bin/echo', ['probe'])
    f()
  },
  'esbuild with other arguments': (f) => {
    childProcess.spawnSync(process.env.PROBE_ESBUILD, ['--version'])
    f()
  },
  'worker_threads.Worker': (f) => {
    const w = new Worker('', { eval: true })
    w.on('exit', f)
    w.on('error', f)
  },
}

for (const fn of Object.values(tries)) await settle(fn)
process.exit(0)
