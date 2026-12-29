/**
 * scripts/ciOffline.sh and its probe, as far as they can be tested without Linux and root: stand-ins for the
 * system programs, and the text of /proc by hand. That they really cut the network off is shown on the
 * runner, by scripts/ciOfflineSelfTest.sh in pr-checks.yml.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { readLocal, tryOut } from '../../scripts/ciOfflineProbe.mjs'

const SCRIPT = resolve(import.meta.dirname, '../../scripts/ciOffline.sh')
let dir: string
/** The stand-ins, written once: a Mac takes its time over every new program. What one test changes is in `bin` of its own directory */
let shared: string
const write = (path: string, text: string) => { writeFileSync(path, `#!/bin/bash\n${text}\n`); chmodSync(path, 0o755) }
const program = (name: string, text: string) => write(join(dir, 'bin', name), text)
const gone: string[] = []
const missing = (name: string) => { renameSync(join(shared, name), join(shared, `${name}.gone`)); gone.push(name) }
const log = () => existsSync(join(dir, 'log')) ? readFileSync(join(dir, 'log'), 'utf8').trim().split('\n') : []
const env = (more: Record<string, string> = {}) => ({ PATH: `${join(dir, 'bin')}:${shared}`, HOME: dir, CI: 'true', GITHUB_ACTIONS: 'true', ACTIONS_RUNTIME_TOKEN: 'synthetic', ...more }) as unknown as NodeJS.ProcessEnv
const guard = (args: string[], more?: Record<string, string>) => {
  const r = spawnSync('/bin/bash', [SCRIPT, ...args], { env: env(more), encoding: 'utf8', timeout: 20_000 })
  return { status: r.status, out: r.stdout + r.stderr }
}

beforeAll(() => {
  shared = mkdtempSync(join(tmpdir(), 'ci-offline-bin-'))
  const program = (name: string, text: string) => write(join(shared, name), text)
  program('uname', 'echo Linux')
  program('id', 'echo "${FAKE_UID:-1001}"')
  program('dirname', 'exec /usr/bin/dirname "$@"')
  program('bash', 'exec /bin/bash "$@"')
  // Each notes its name and drops its own options, so what is left is what it would start
  program('sudo', '[ "$1" = -n ] && shift; [ "$1" = true ] && exit "${NO_SUDO:-0}"; echo "sudo ${1##*/}" >> "$HOME/log"; exec "$@"')
  program('timeout', 'echo "timeout $1 $2" >> "$HOME/log"; shift 2; exec "$@"')
  program('unshare', 'while [ "$1" != -- ]; do O="$O $1"; shift; done; echo "unshare$O" >> "$HOME/log"; echo $$ > "$HOME/first"; shift; exec "$@"')
  program('ip', 'echo "ip $*" >> "$HOME/log"')
  program('setpriv', 'while [ "$1" != -- ]; do O="$O $1"; shift; done; echo "setpriv$O" >> "$HOME/log"; shift; exec "$@"')
  program('env', 'exec /usr/bin/env "$@"')
  program('node', 'echo "probe ${1##*/}" >> "$HOME/log"; [ ! -e "$HOME/not-isolated" ] || exit 91')
  program('pkill', 'echo "pkill $*" >> "$HOME/log"; exec /usr/bin/pkill "$@"')
})
afterAll(() => rmSync(shared, { recursive: true, force: true }))
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ci-offline-'))
  mkdirSync(join(dir, 'bin'))
})
afterEach(() => {
  for (const name of gone.splice(0)) renameSync(join(shared, `${name}.gone`), join(shared, name))
  rmSync(dir, { recursive: true, force: true })
})

describe('ciOffline.sh', () => {
  it('cuts off, brings up loopback, looks from the inside, and only then starts the command', () => {
    expect(guard(['60', '/bin/sh', '-c', 'echo command >> "$HOME/log"'])).toEqual({ status: 0, out: '' })
    const user = 'setpriv --reuid 1001 --regid 1001 --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all'
    expect(log()).toEqual(['sudo timeout', 'timeout --kill-after=5 60', 'unshare --net --pid --mount-proc --fork --kill-child', 'ip link set lo up', user, 'probe ciOfflineProbe.mjs', user, 'command'])
  })
  it('hands on the arguments as they are, the exit code, and the named variables only', () => {
    expect(guard(['60', '/bin/sh', '-c', 'printf "%s|" "$@"; exit 7', 'x', 'a b', '$HOME', '', '--'])).toEqual({ status: 7, out: 'a b|$HOME||--|' })
    const names = guard(['60', '/usr/bin/env'], { SECRET: 'x', JAVA_HOME: '/java' }).out.trim().split('\n').map(l => l.split('=')[0]).sort()
    expect(names).toEqual(['CI', 'GITHUB_ACTIONS', 'HOME', 'JAVA_HOME', 'PATH'])
  })
  // Bash replaces itself with the last command of `-c`. Then the command is process 1 of the namespace,
  // and what it started goes on after the time is up
  it('the shell stays above the command', () => {
    const { status, out } = guard(['60', '/bin/sh', '-c', 'echo $$'])
    expect(status).toBe(0)
    expect(out.trim()).toMatch(/^\d+$/)
    expect(out).not.toBe(readFileSync(join(dir, 'first'), 'utf8'))
  })
  it('a probe that finds a way out stops it', () => {
    writeFileSync(join(dir, 'not-isolated'), '')
    expect(guard(['60', '/bin/sh', '-c', 'echo command >> "$HOME/log"']).status).toBe(91)
    expect(log()).not.toContain('command')
  })
  it.each(['unshare', 'ip', 'setpriv', 'timeout'])('%s fails: the command does not start', (name) => {
    program(name, 'exit 1')
    expect(guard(['60', '/bin/sh', '-c', 'echo command >> "$HOME/log"']).status).toBe(1)
    expect(log()).not.toContain('command')
  })
  it.each<[string, () => string[] | undefined, Record<string, string>?]>([
    ...['sudo', 'pkill', 'timeout', 'unshare', 'setpriv', 'ip', 'node'].map((name): [string, () => undefined] => [`${name} is missing`, () => { missing(name); return undefined }]),
    ['another system', () => { program('uname', 'echo Darwin'); return undefined }],
    ['sudo asks for a password', () => undefined, { NO_SUDO: '1' }],
    ['it is root already', () => undefined, { FAKE_UID: '0' }],
    ['not on GitHub Actions', () => undefined, { GITHUB_ACTIONS: '' }],
    ['no command', () => ['60']],
    ['no limit', () => ['npm', 'test']],
    ['a limit of nothing', () => ['0', 'npm']],
    ['a limit that is an option', () => ['--foreground', 'npm']],
  ])('refused with 90: %s', (_name, change, more) => {
    const args = change() ?? ['60', '/bin/sh', '-c', 'echo command >> "$HOME/log"']
    expect(guard(args, more).status).toBe(90)
    expect(log()).toEqual([])
  })
  it.each([['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]] as const)('%s: what it started is stopped as root, and the run is no success', async (signal, expected) => {
    const child = spawn('/bin/bash', [SCRIPT, '60', '/bin/sh', '-c', 'echo command >> "$HOME/log"; exec /bin/sleep 60'], { env: env(), stdio: 'ignore' })
    const ended = new Promise(done => child.on('exit', code => done(code)))
    for (let i = 0; i < 500 && !log().includes('command'); i++) await new Promise(r => setTimeout(r, 10))
    expect(log()).toContain('command')
    child.kill(signal)
    // The stand-ins replace each other, so what is above the command is the shell itself. The command was its
    // child and pkill ended it, except in a sandbox without process lists. End the shell if it is still there
    for (let i = 0; i < 500 && !log().some(l => l.startsWith('pkill')); i++) await new Promise(r => setTimeout(r, 10))
    const run = log().find(l => l.startsWith('pkill'))!.match(/^pkill -TERM -P (\d+)$/)![1]!
    try { process.kill(Number(run)) } catch (error) { expect(error).toMatchObject({ code: 'ESRCH' }) }
    expect(await ended).toBe(expected)
  })
})

describe('what the probe reads', () => {
  const HEAD = 'Inter-|   Receive\n face |bytes\n'
  const good = { dev: `${HEAD}    lo:       0\n`, route: 'Iface\tDestination\n', route6: '00000000000000000000000000000001 80 0 00 0 0 1 0 80200001       lo\n', uid: 1001,
    status: 'Name:\tnode\nUid:\t1001\t1001\t1001\t1001\nGroups:\t \nCapInh:\t0000000000000000\nCapPrm:\t0000000000000000\nCapEff:\t0000000000000000\nCapBnd:\t0000000000000000\nCapAmb:\t0000000000000000\nNoNewPrivs:\t1\n' }
  it('passes a process that has only loopback and no rights', () => {
    expect(readLocal(good)).toEqual([])
    expect(readLocal({ ...good, route6: '' })).toEqual([])
  })
  it.each<[string, string, Partial<typeof good>]>([
    ['another interface', 'INTERFACES', { dev: `${good.dev}  eth0: 1\n` }],
    ['no loopback', 'INTERFACES', { dev: HEAD }],
    ['a route', 'ROUTES', { route: `${good.route}eth0\t00000000\n` }],
    ['an IPv6 route', 'ROUTES_IPV6', { route6: `${good.route6}00 00 eth0\n` }],
    ['root', 'ROOT', { uid: 0 }],
    ['root kept for later', 'ROOT', { status: good.status.replace('1001\t1001\n', '0\t1001\n') }],
    ['no user in the file', 'ROOT', { status: good.status.replace(/Uid.*\n/, '') }],
    ['new privileges are possible', 'NEW_PRIVILEGES', { status: good.status.replace('NoNewPrivs:\t1', 'NoNewPrivs:\t0') }],
    ['a kernel that does not say', 'NEW_PRIVILEGES', { status: good.status.replace(/NoNewPrivs.*\n/, '') }],
    ...['Inh', 'Prm', 'Eff', 'Bnd', 'Amb'].map((c): [string, string, Partial<typeof good>] => [`Cap${c}`, 'CAPABILITIES', { status: good.status.replace(`Cap${c}:\t0`, `Cap${c}:\t1`) }]),
    ['the docker group', 'GROUPS', { status: good.status.replace('Groups:\t ', 'Groups:\t118 ') }],
    ['no line about groups', 'GROUPS', { status: good.status.replace(/Groups.*\n/, '') }],
  ])('%s', (_name, code, change) => expect(readLocal({ ...good, ...change })).toEqual([code]))
})

describe('what the probe tries', () => {
  const open = (answers: Record<string, string>) => async (to: { host?: string, path?: string }) => answers[(to.host ?? to.path)!] ?? 'ENOENT'
  const cut = { '192.0.2.1': 'ENETUNREACH', '2001:db8::1': 'EADDRNOTAVAIL', '127.0.0.1': 'open' }
  const fails = (code: string) => (() => Promise.reject(Object.assign(new Error('x'), { code }))) as never
  const run = (answers: Record<string, string>, ask = fails('EAI_AGAIN')) => tryOut(open(answers) as never, ask)
  it('passes when nothing answers but loopback', async () => expect(await run(cut)).toEqual([]))
  it.each<[string, Record<string, string>, string]>([
    ['the packet left', { '192.0.2.1': 'TIMEOUT' }, 'REACHES 192.0.2.1'], ['refused by something', { '192.0.2.1': 'ECONNREFUSED' }, 'REACHES 192.0.2.1'], ['IPv6 only', { '2001:db8::1': 'TIMEOUT' }, 'REACHES 2001:db8::1'],
    ['Docker', { '/var/run/docker.sock': 'open' }, 'SOCKET /var/run/docker.sock'], ['containerd', { '/run/containerd/containerd.sock': 'open' }, 'SOCKET /run/containerd/containerd.sock'],
    ['loopback is down', { '127.0.0.1': 'ENETUNREACH' }, 'LOOPBACK'],
  ])('%s', async (_name, change, code) => expect(await run({ ...cut, ...change })).toEqual([code]))
  it('a name server that says "no such name" is a name server', async () => {
    expect(await run(cut, fails('ENOTFOUND'))).toEqual(['NAME_SERVER'])
    expect(await run(cut, (async () => ({ address: '192.0.2.1', family: 4 })) as never)).toEqual(['NAME_SERVER'])
  })
})
