/**
 * Looks from the inside whether a process has no way to a network. Run by ciOffline.sh, before the command.
 * Exit 0, or 91 with the names of what is wrong.
 *
 * What can be read locally comes first. Only when all of that is right does it try to connect, and only
 * to addresses that are set aside for documentation (RFC 5737, RFC 3849) and a name that cannot exist
 * (RFC 6761): without a guard not even the probe sends anything.
 */

import { readFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { connect, createServer } from 'node:net'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** @param {{ dev: string, route: string, route6: string, status: string, uid: number }} files */
export function readLocal({ dev, route, route6, status, uid }) {
  const wrong = []
  const interfaces = dev.split('\n').slice(2).filter(l => l.trim()).map(l => l.split(':')[0].trim())
  if (interfaces.join() !== 'lo') wrong.push('INTERFACES')
  if (route.split('\n').slice(1).some(l => l.trim())) wrong.push('ROUTES')
  if (route6.split('\n').some(l => l.trim() && !/\slo$/.test(l))) wrong.push('ROUTES_IPV6')
  const field = name => status.match(new RegExp(`^${name}:[ \\t]*(.*)$`, 'm'))?.[1]?.trim()
  if (uid === 0 || !/^([1-9]\d*)\s+\1\s+\1\s+\1$/.test(field('Uid') ?? '')) wrong.push('ROOT')
  if (field('NoNewPrivs') !== '1') wrong.push('NEW_PRIVILEGES')
  if (!['CapInh', 'CapPrm', 'CapEff', 'CapBnd', 'CapAmb'].every(c => /^0+$/.test(field(c) ?? ''))) wrong.push('CAPABILITIES')
  if (field('Groups') !== '') wrong.push('GROUPS')
  return wrong
}

/** A connection attempt: 'open', or the code of the error. No answer within the time is an answer too: something took the packet */
const attempt = (/** @type {import('node:net').NetConnectOpts} */ to) => new Promise((done) => {
  const socket = connect(to)
  const end = (/** @type {string} */ result) => { socket.destroy(); done(result) }
  socket.setTimeout(2000, () => end('TIMEOUT'))
  socket.once('connect', () => end('open'))
  socket.once('error', (/** @type {NodeJS.ErrnoException} */ e) => end(e.code ?? 'ERROR'))
})
const NO_WAY = ['ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL']

/** @returns {Promise<string[]>} */
export async function tryOut(open = attempt, ask = lookup) {
  const wrong = []
  for (const host of ['192.0.2.1', '2001:db8::1']) if (!NO_WAY.includes(await open({ host, port: 443 }))) wrong.push(`REACHES ${host}`)
  // "No such name" would be an answer of a server
  const name = await ask('guard.invalid').then(() => 'found', e => e.code)
  if (name !== 'EAI_AGAIN') wrong.push('NAME_SERVER')
  for (const path of ['/var/run/docker.sock', '/run/containerd/containerd.sock']) if (await open({ path }) === 'open') wrong.push(`SOCKET ${path}`)
  const server = createServer(s => s.end())
  const port = await new Promise(done => server.once('error', () => done(0)).listen(0, '127.0.0.1', () => done(/** @type {any} */ (server.address()).port)))
  if (!port || await open({ host: '127.0.0.1', port }) !== 'open') wrong.push('LOOPBACK')
  server.close()
  return wrong
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let wrong
  try {
    const read = path => readFileSync(path, 'utf8')
    let route6 = ''
    try { route6 = read('/proc/net/ipv6_route') } catch { /* a kernel without IPv6 */ }
    wrong = readLocal({ dev: read('/proc/net/dev'), route: read('/proc/net/route'), route6, status: read('/proc/self/status'), uid: process.getuid?.() ?? 0 })
    if (!wrong.length) wrong = await tryOut()
  } catch { wrong = ['UNREADABLE'] }
  if (wrong.length) {
    console.error(`❌ ciOffline: not isolated: ${wrong.join(', ')}`)
    process.exit(91)
  }
  console.log('✅ ciOffline: only loopback, no way to become root')
}
