/**
 * The packages of the deployed function come from the root lockfile (RC-ART-01).
 * Made-up packages, plus the real package.json and lockfile of this repository.
 * No npm and no network: that `npm ci` accepts the result is shown by the PR checks.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { functionsPackage, identityOf, run } from '../../scripts/functionsPackage.mjs'

type Json = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const hash = (c: string) => `sha512-${c.repeat(86)}==`
const pkg = (name: string, version: string, more: Json = {}): Json => ({ version, resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-${version}.tgz`, integrity: hash('a'), ...more })

const DEPENDENCIES = { 'firebase-admin': '^13.0.0', 'firebase-functions': '7.4.1', web: '^1.0.0' }
/** `web` needs old `util` below it, the top has a new one: Nitro lists the old one */
const input = () => ({
  output: { name: 'app-prod', version: '1.0.0', type: 'module', main: 'index.mjs', engines: { node: '22' }, dependencies: { 'web': '1.2.0', 'util': '1.0.0', 'firebase-admin': '13.10.0', 'firebase-functions': '7.4.1', 'sharp': '0.35.4', '@img/colour': '1.0.0', '@img/sharp-darwin-arm64': '0.35.4', 'here': 'file:../here', '@parcel/watcher-linux-x64-glibc': '2.5.0' } } as Json,
  project: { dependencies: { ...DEPENDENCIES }, devDependencies: { tool: '1.0.0' }, overrides: { leaf: '^2.0.0', util: '^1.0.0' } } as Json,
  lock: { lockfileVersion: 3, packages: {
    '': { dependencies: { ...DEPENDENCIES }, devDependencies: { tool: '1.0.0' } },
    'node_modules/web': pkg('web', '1.2.0', { dependencies: { util: '^1.0.0', leaf: '^1.0.0' }, optionalDependencies: { native: '1.0.0', 'not-here': '1.0.0' } }),
    'node_modules/web/node_modules/util': pkg('util', '1.0.0', { dependencies: { leaf: '*' } }),
    'node_modules/util': pkg('util', '2.0.0'),
    'node_modules/leaf': pkg('leaf', '2.1.0'),
    'node_modules/native': pkg('native', '1.0.0', { optional: true, os: ['linux'], dependencies: { 'native-lib': '1.0.0' } }),
    'node_modules/native-lib': pkg('native-lib', '1.0.0', { optional: true }),
    'node_modules/tool': pkg('tool', '1.0.0', { dev: true }),
    'node_modules/firebase-admin': pkg('firebase-admin', '13.10.0', { dependencies: { util: '^2.0.0' } }),
    'node_modules/firebase-functions': pkg('firebase-functions', '7.4.1', { dependencies: { shared: '1.0.0' }, peerDependencies: { 'firebase-admin': '^13.0.0', 'graph': '*' }, peerDependenciesMeta: { graph: { optional: true } } }),
    'node_modules/graph': pkg('graph', '1.0.0', { dev: true }),
    'node_modules/shared': pkg('shared', '1.0.0', { dev: true, bundleDependencies: ['inside'], dependencies: { inside: '1.0.0' } }),
    'node_modules/shared/node_modules/inside': { version: '1.0.0', inBundle: true },
  } as Json } as Json,
  nvmrc: '22\n', runtime: 'nodejs22' as unknown, nodeVersion: '22.11.0',
})
const make = (edit: (i: ReturnType<typeof input>) => void = () => {}) => { const i = input(); edit(i); const r = functionsPackage(i); return { ...r, pkg: JSON.parse(r.packageJson) as Json, lock: JSON.parse(r.lockJson) as Json } }
const refuses = (code: string, edit: (i: ReturnType<typeof input>) => void) => expect(() => make(edit)).toThrow(expect.objectContaining({ code }))

describe('what is written', () => {
  it('lists what the build traced, all exact, without what is for the building machine', () => {
    expect(make().pkg).toMatchObject({ type: 'module', main: 'index.mjs', engines: { node: '22' }, dependencies: { 'firebase-admin': '13.10.0', 'firebase-functions': '7.4.1', 'util': '1.0.0', 'web': '1.2.0' } })
    expect(Object.keys(make().pkg.dependencies)).toHaveLength(4)
  })
  it('locks each of them and all they need, and nothing else', () => {
    const { packages } = make().lock
    const versions = Object.fromEntries(Object.entries(packages as Json).filter(([k]) => k).map(([k, v]) => [k.replaceAll('node_modules/', ''), v.version]))
    expect(versions).toEqual({
      'firebase-admin': '13.10.0', 'firebase-admin/util': '2.0.0', 'firebase-functions': '7.4.1', 'leaf': '2.1.0', 'native': '1.0.0', 'native-lib': '1.0.0',
      'shared': '1.0.0', 'shared/inside': '1.0.0', 'util': '1.0.0', 'web': '1.2.0',
    })
    expect(packages[''].dependencies).toEqual(make().pkg.dependencies)
  })
  it('keeps address and hash, marks what only optional packages need, and forgets that something was for development', () => {
    const { packages } = make().lock
    expect(packages['node_modules/shared']).toMatchObject({ integrity: hash('a'), resolved: 'https://registry.npmjs.org/shared/-/shared-1.0.0.tgz', bundleDependencies: ['inside'] })
    expect(Object.keys(packages).filter(k => packages[k].optional)).toEqual(['node_modules/native', 'node_modules/native-lib'])
    expect(JSON.stringify(packages)).not.toContain('"dev"')
  })
  it('passes the overrides on; for a listed package npm wants a reference to the list', () => {
    expect(make().pkg.overrides).toEqual({ leaf: '^2.0.0', util: '$util' })
  })
  it('is the same text every time, whatever the order of the input, and another one when a hash changes', () => {
    const turned = make((i) => { for (const o of [i.output, i.lock] as Json[]) for (const k of ['dependencies', 'packages']) if (o[k]) o[k] = Object.fromEntries(Object.entries(o[k]).reverse()) })
    expect(turned.lockJson).toBe(make().lockJson)
    expect(turned.packageJson).toBe(make().packageJson)
    expect(identityOf(make((i) => { i.lock.packages['node_modules/leaf'].integrity = hash('b') }))).not.toBe(identityOf(make()))
  })
})

describe('what is refused', () => {
  it.each<[string, string, (i: ReturnType<typeof input>) => void]>([
    ['firebase-functions is "latest" in the output', 'VERSION_NOT_EXACT', (i) => { i.output.dependencies['firebase-functions'] = 'latest' }],
    ['another package is "latest"', 'VERSION_NOT_EXACT', (i) => { i.output.dependencies.web = 'latest' }],
    ['a range', 'VERSION_NOT_EXACT', (i) => { i.output.dependencies.web = '^1.2.0' }],
    ['a version that is not locked', 'VERSION_NOT_LOCKED', (i) => { i.output.dependencies.web = '1.2.1' }],
    ['a package that is not locked', 'VERSION_NOT_LOCKED', (i) => { i.output.dependencies.other = '1.0.0' }],
    ['firebase-functions is a range in package.json', 'FRAMEWORK_NOT_PINNED', (i) => { i.project.dependencies['firebase-functions'] = i.lock.packages[''].dependencies['firebase-functions'] = '^7.4.1' }],
    ['firebase-functions is not in package.json', 'FRAMEWORK_NOT_PINNED', (i) => { delete i.project.dependencies['firebase-functions']; delete i.lock.packages[''].dependencies['firebase-functions'] }],
    ['firebase-admin is not in package.json', 'FRAMEWORK_NOT_PINNED', (i) => { delete i.project.dependencies['firebase-admin']; delete i.lock.packages[''].dependencies['firebase-admin'] }],
    ['the build did not trace firebase-functions', 'FRAMEWORK_NOT_PINNED', (i) => { delete i.output.dependencies['firebase-functions'] }],
    ['the build did not trace firebase-admin', 'FRAMEWORK_NOT_PINNED', (i) => { delete i.output.dependencies['firebase-admin'] }],
    ['package.json changed, the lockfile did not', 'LOCK_STALE', (i) => { i.project.dependencies.web = '^2.0.0' }],
    ['the lockfile has a dependency more', 'LOCK_STALE', (i) => { i.lock.packages[''].dependencies.more = '1.0.0' }],
    ['another kind of lockfile', 'LOCK_UNREADABLE', (i) => { i.lock.lockfileVersion = 1 }],
    ['no lockfile', 'LOCK_UNREADABLE', (i) => { i.lock = null as never }],
    ['a needed package is missing', 'LOCK_INCOMPLETE', (i) => { delete i.lock.packages['node_modules/leaf'] }],
    ['no hash', 'LOCK_INCOMPLETE', (i) => { delete i.lock.packages['node_modules/leaf'].integrity }],
    ['a weak hash', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].integrity = 'sha1-2jmj7l5rSw0yVb/vlWAYkK/YBwk=' }],
    ['a hash of another kind, as long', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].integrity = hash('a').replace('sha512', 'sha384') }],
    ['a hash that is cut off', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].integrity = 'sha512-aaaa==' }],
    ['no TLS', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].resolved = 'http://registry.npmjs.org/leaf/-/leaf-2.1.0.tgz' }],
    ['another registry', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].resolved = 'https://registry.example.com/leaf/-/leaf-2.1.0.tgz' }],
    ['a git address', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].resolved = 'git+ssh://git@github.com/x/leaf.git#abc' }],
    ['a link', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].link = true }],
    ['a bundled package that is not inside the one that needs it', 'LOCK_INCOMPLETE', (i) => { i.lock.packages['node_modules/leaf'].inBundle = true }],
    ['the running Node is another one', 'NODE_VERSION', (i) => { i.nodeVersion = '24.3.0' }],
    ['the runtime is another one', 'NODE_VERSION', (i) => { i.runtime = 'nodejs20' }],
    ['the build output is for another one', 'NODE_VERSION', (i) => { i.output.engines.node = '20' }],
    ...(['scripts', 'optionalDependencies', 'devDependencies', 'peerDependencies', 'bundleDependencies', 'workspaces', 'packageManager'] as const).map((field): [string, string, (i: ReturnType<typeof input>) => void] => [`the output has ${field}`, 'OUTPUT_UNEXPECTED', (i) => { i.output[field] = {} }]),
    ['the output has no dependencies', 'OUTPUT_UNREADABLE', (i) => { delete i.output.dependencies }],
  ])('%s', (_name, code, edit) => refuses(code, edit))
})

describe('the files', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'functions-package-'))
    const i = input()
    mkdirSync(join(root, '.output/server'), { recursive: true })
    const files = { '.output/server/package.json': i.output, 'package.json': i.project, 'package-lock.json': i.lock, 'firebase.json': { functions: [{ runtime: 'nodejs22' }] } }
    for (const [name, value] of Object.entries(files)) writeFileSync(join(root, name), JSON.stringify(value))
    writeFileSync(join(root, '.nvmrc'), '22\n')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))
  const at = (name: string) => join(root, '.output/server', name)
  let prepared = ''
  const go = (command: string) => {
    const result = run(root, command === 'check' ? [command, prepared] : [command], '22.11.0')
    prepared = result.identity
    return result
  }
  const code = (c: string) => expect.objectContaining({ code: c })

  it('prepare can be repeated, and check agrees, also after another step wrote the same package.json', () => {
    const first = go('prepare')
    const text = readFileSync(at('package-lock.json'), 'utf8')
    expect(go('prepare')).toEqual(first)
    expect(readFileSync(at('package-lock.json'), 'utf8')).toBe(text)
    expect(readFileSync(at('.npmrc'), 'utf8')).toBe('ignore-scripts=true\n')
    writeFileSync(at('package.json'), JSON.stringify(JSON.parse(readFileSync(at('package.json'), 'utf8')), null, 2))
    expect(go('check')).toEqual(first)
  })
  it.each<[string, () => void]>([
    ['nothing was prepared', () => { rmSync(at('package-lock.json')) }],
    ['the lockfile was made again by npm', () => { writeFileSync(at('package-lock.json'), `${readFileSync(at('package-lock.json'), 'utf8')} `) }],
    ['scripts may run', () => { writeFileSync(at('.npmrc'), '') }],
    ['the overrides are gone', () => { const p = JSON.parse(readFileSync(at('package.json'), 'utf8')); delete p.overrides; writeFileSync(at('package.json'), JSON.stringify(p)) }],
    ['a listed package is gone', () => { const p = JSON.parse(readFileSync(at('package.json'), 'utf8')); delete p.dependencies.web; writeFileSync(at('package.json'), JSON.stringify(p)) }],
    ['the lockfile of the commit has another hash', () => { const l = input().lock; l.packages['node_modules/leaf'].integrity = hash('b'); writeFileSync(join(root, 'package-lock.json'), JSON.stringify(l)) }],
  ])('check refuses: %s', (_name, change) => {
    go('prepare')
    change()
    expect(() => go('check')).toThrow(code('OUTPUT_CHANGED'))
  })
  // What else is in the file still agrees with itself, so only the SHA-256 of `prepare` shows these
  it.each<[string, (p: Json) => void]>([
    ['another main', (p) => { p.main = 'other.mjs' }],
    ['another locked version', (p) => { p.dependencies.util = '2.0.0' }],
    ['a listed package less, with its lockfile', (p) => { delete p.dependencies.web }],
  ])('check refuses files that agree with each other but are not those of `prepare`: %s', (_name, change) => {
    go('prepare')
    const first = prepared
    const p = JSON.parse(readFileSync(at('package.json'), 'utf8')) as Json
    change(p)
    writeFileSync(at('package.json'), JSON.stringify(p))
    go('prepare')
    prepared = first
    expect(() => go('check')).toThrow(code('OUTPUT_CHANGED'))
  })
  it.each(['npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'])('another lockfile, %s, is refused before and after', (name) => {
    go('prepare')
    writeFileSync(at(name), '')
    expect(() => go('check')).toThrow(code('OUTPUT_UNEXPECTED'))
    expect(() => go('prepare')).toThrow(code('OUTPUT_UNEXPECTED'))
  })
  it('does not see the built code: that is for deployOutput.mjs (RC-ART-02)', () => {
    writeFileSync(at('index.mjs'), 'built')
    const first = go('prepare')
    writeFileSync(at('index.mjs'), 'changed after prepare')
    expect(go('check')).toEqual(first)
  })
  it.each([[[]], [['check']], [['check', 'abc']], [['prepare', 'a'.repeat(64)]], [['check', 'a'.repeat(64), 'x']]])('arguments %j', (args) => {
    expect(() => run(root, args, '22.11.0')).toThrow(code('ARGUMENTS'))
  })
  it.each([['.output/server/package.json', 'OUTPUT_UNREADABLE'], ['package-lock.json', 'LOCK_UNREADABLE'], ['package.json', 'LOCK_STALE'], ['.nvmrc', 'NODE_VERSION'], ['firebase.json', 'NODE_VERSION']])('without %s', (name, expected) => {
    rmSync(join(root, name))
    expect(() => go('prepare')).toThrow(code(expected))
  })
  it('a refusal writes nothing', () => {
    writeFileSync(join(root, '.nvmrc'), '20\n')
    const before = readFileSync(at('package.json'), 'utf8')
    expect(() => go('prepare')).toThrow(code('NODE_VERSION'))
    expect(readFileSync(at('package.json'), 'utf8')).toBe(before)
    expect(() => readFileSync(at('package-lock.json'))).toThrow()
  })
})

describe('this repository', () => {
  const root = resolve(import.meta.dirname, '../..')
  const read = (name: string) => JSON.parse(readFileSync(join(root, name), 'utf8')) as Json

  it('the smallest function, firebase-admin and firebase-functions, can be locked', () => {
    const lock = read('package-lock.json')
    const version = (name: string) => lock.packages[`node_modules/${name}`].version as string
    const { packages, lockJson } = functionsPackage({
      output: { engines: { node: '22' }, dependencies: { 'firebase-admin': version('firebase-admin'), 'firebase-functions': version('firebase-functions') } },
      project: read('package.json'), lock, nvmrc: readFileSync(join(root, '.nvmrc'), 'utf8'), runtime: read('firebase.json').functions[0].runtime, nodeVersion: '22.0.0',
    })
    expect(packages).toBeGreaterThan(50)
    // Each package finds, from where it now is, a version that the root lockfile gives a package like it
    const above = (all: Json, from: string, name: string): string | undefined => {
      for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf('/node_modules/')))) {
        const found = all[`${at && `${at}/`}node_modules/${name}`]
        if (found || !at) return found?.version
      }
    }
    const same = (p: string, q: string) => p.split('node_modules/').pop() === q.split('node_modules/').pop()
    const made = (JSON.parse(lockJson) as Json).packages as Json
    for (const [path, p] of Object.entries(made)) {
      if (!path || p.inBundle) continue
      const origins = Object.keys(lock.packages).filter(o => o && same(o, path) && lock.packages[o].version === p.version)
      expect(origins.some(o => lock.packages[o].integrity === p.integrity), path).toBe(true)
      for (const name of Object.keys(p.dependencies ?? {})) {
        expect(origins.map(o => above(lock.packages, o, name)), `${path} needs ${name}`).toContain(above(made, path, name))
      }
    }
  })
  it('the command refuses an unknown argument and never ends with 0 then', () => {
    for (const args of [[], ['install'], ['prepare', 'x'], ['check']]) {
      const r = spawnSync(process.execPath, ['scripts/functionsPackage.mjs', ...args], { cwd: root, encoding: 'utf8' })
      expect(r).toMatchObject({ status: 1, stdout: '' })
      expect(r.stderr).toContain('ARGUMENTS')
    }
  })
})
