/**
 * The dependencies of the deployed Cloud Function, from this commit's package-lock.json.
 *
 *   node scripts/functionsPackage.mjs prepare         writes package.json, package-lock.json and .npmrc into .output/server
 *   node scripts/functionsPackage.mjs check <SHA256>  they are still the ones of that `prepare`, and of this commit
 *
 * Both print one SHA-256 for package.json and package-lock.json. The built code is not part of it: deployOutput.mjs.
 *
 * Nitro lists what it traced, with exact versions, and `latest` for firebase-functions when that is not
 * installed. Everything below the listed packages used to be chosen by `npm install` on the day of the
 * deploy. Here every package comes out of the root lockfile with its version, address and hash, so
 * `npm ci` installs the same tree every time here. The build Google makes from the upload is expected to, not verified.
 *
 * Offline: files are read and written, nothing is installed. Anything missing or ambiguous is a refusal:
 * exit 1 and one line with a code. Used by .github/workflows/deploy.yml. See docs/REFERENCE/functions-package.md.
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REFUSALS = {
  ARGUMENTS: 'Unknown command or argument',
  OUTPUT_UNREADABLE: '.output/server/package.json is missing or is not a package file; build first',
  OUTPUT_UNEXPECTED: '.output/server has a package field or a lockfile that the build does not write',
  LOCK_UNREADABLE: 'package-lock.json is missing or is not a lockfile of version 3',
  LOCK_STALE: 'package.json and package-lock.json do not list the same dependencies',
  NODE_VERSION: '.nvmrc, firebase.json, the build output and the running Node do not name one major version',
  FRAMEWORK_NOT_PINNED: 'firebase-functions and firebase-admin have to be dependencies, firebase-functions with an exact version',
  VERSION_NOT_EXACT: 'The build output lists a dependency without an exact version',
  VERSION_NOT_LOCKED: 'The build output lists a version that package-lock.json does not have',
  LOCK_INCOMPLETE: 'A needed package is not in package-lock.json, or has no registry address or no SHA-512',
  OUTPUT_CHANGED: 'The package files in .output/server are not the ones this commit gives',
}

export class Refused extends Error {
  constructor(code, detail = '') { super(`${REFUSALS[code]}${detail && `: ${detail}`}`); this.code = code }
}
const need = (ok, code, detail) => { if (!ok) throw new Refused(code, detail) }
const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v)
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/
const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/
/**
 * Not listed by itself, as before: what Nitro traced for the machine that builds. Nothing brings `sharp` since
 * `@nuxt/image` was removed; the names stay here for any package that brings it back.
 * prepare-firebase-deploy.mjs takes the same platform names out, so they may not be there after `prepare`
 */
const isLeftOut = (name, version) => name === 'sharp' || name.startsWith('@img/') || /darwin|linux|win32|freebsd/.test(name) || String(version).startsWith('file:')
/** Any other field could install or run something: `scripts`, other kinds of dependencies, `packageManager` */
const FIELDS = new Set(['name', 'version', 'type', 'private', 'main', 'engines', 'dependencies', 'overrides'])
/** Every name npm, Yarn, pnpm and Bun write. A file with another name is not refused here; deployOutput.mjs refuses what the build did not write */
const OTHER_LOCKS = ['npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb']
const nameOf = path => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
const byText = (a, b) => a < b ? -1 : a > b ? 1 : 0

/** Where Node finds `name` from the package at `from`: its own node_modules, then every one above it */
function find(packages, from, name) {
  for (let at = from; ;) {
    const path = at ? `${at}/node_modules/${name}` : `node_modules/${name}`
    if (packages[path]) return path
    if (!at) return null
    const up = at.lastIndexOf('/node_modules/')
    at = up < 0 ? '' : at.slice(0, up)
  }
}

/** What a package needs. An optional one may be missing, a needed one may not. npm does not add an optional peer by itself */
function* needs(p) {
  const optional = p.optionalDependencies ?? {}
  for (const name of Object.keys({ ...p.dependencies, ...optional }).sort(byText)) yield [name, name in optional]
  for (const name of Object.keys(p.peerDependencies ?? {}).sort(byText)) {
    if (!(name in (p.dependencies ?? {})) && !p.peerDependenciesMeta?.[name]?.optional) yield [name, false]
  }
}

/** The packages of the root lockfile that `direct` needs, laid out for a folder that has only those */
function layOut(locked, direct) {
  const out = {}
  const from = {}
  const edges = []
  const queue = []
  const put = (path, origin) => {
    const { version, resolved, integrity, dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta, engines, os, cpu, libc, bin, hasInstallScript, bundleDependencies, link } = locked[origin]
    need(!link && EXACT.test(version ?? '') && /^https:\/\/registry\.npmjs\.org\/[^?#]+\.tgz$/.test(resolved ?? '') && SHA512.test(integrity ?? ''), 'LOCK_INCOMPLETE', nameOf(origin))
    out[path] = Object.fromEntries(Object.entries({ version, resolved, integrity, hasInstallScript, dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta, engines, os, cpu, libc, bin, bundleDependencies }).filter(([, v]) => v !== undefined))
    from[path] = origin
    queue.push(path)
  }

  for (const [name, version] of Object.entries(direct)) {
    // The build may list another version than the one at the top of the root tree
    const found = Object.keys(locked).filter(p => p && nameOf(p) === name && locked[p].version === version).sort((a, b) => a.length - b.length || byText(a, b))
    need(found.length > 0, 'VERSION_NOT_LOCKED', name)
    put(`node_modules/${name}`, found[0])
  }

  // Breadth first: all that is placed inside a package is there before anything looks through it, so nothing
  // placed later stands in front of a version that was already found
  while (queue.length) {
    const path = queue.shift()
    for (const [name, optional] of needs(locked[from[path]])) {
      const origin = find(locked, from[path], name)
      if (!origin && optional) continue
      need(origin, 'LOCK_INCOMPLETE', name)
      const { version, inBundle } = locked[origin]
      if (inBundle) {
        // It is inside the file of the package that needs it, so that one's hash covers it
        need(origin === `${from[path]}/node_modules/${name}` && EXACT.test(version ?? ''), 'LOCK_INCOMPLETE', name)
        out[`${path}/node_modules/${name}`] = { version, inBundle }
        edges.push([path, name, optional])
        continue
      }
      const there = find(out, path, name)
      if (there === null) put(`node_modules/${name}`, origin)
      else if (out[there].version !== version) put(`${path}/node_modules/${name}`, origin)
      edges.push([path, name, optional])
    }
  }

  // What only optional edges lead to. npm skips such a package on a machine it is not made for, and stops at any other
  const needed = new Set(Object.keys(direct).map(name => `node_modules/${name}`))
  for (const path of needed) for (const [by, name, optional] of edges) if (by === path && !optional) needed.add(find(out, path, name))
  for (const path of Object.keys(out)) if (!needed.has(path)) out[path].optional = true
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => byText(a, b)))
}

/**
 * package.json and package-lock.json of the function, as text.
 * @param {{ output: any, project: any, lock: any, nvmrc: string, runtime: unknown, nodeVersion: string }} input
 */
export function functionsPackage({ output, project, lock, nvmrc, runtime, nodeVersion }) {
  need(isObject(output) && isObject(output.dependencies), 'OUTPUT_UNREADABLE')
  for (const field of Object.keys(output)) need(FIELDS.has(field), 'OUTPUT_UNEXPECTED', field)
  need(isObject(lock) && lock.lockfileVersion === 3 && isObject(lock.packages?.['']), 'LOCK_UNREADABLE')
  for (const kind of ['dependencies', 'devDependencies']) {
    const [a, b] = [project, lock.packages['']].map(p => JSON.stringify(Object.entries(p?.[kind] ?? {}).sort(([x], [y]) => byText(x, y))))
    need(a === b, 'LOCK_STALE')
  }
  const major = nvmrc.trim()
  need(/^\d+$/.test(major) && runtime === `nodejs${major}` && output.engines?.node === major && nodeVersion.split('.')[0] === major, 'NODE_VERSION')

  const framework = project.dependencies?.['firebase-functions']
  need(EXACT.test(framework ?? '') && project.dependencies['firebase-admin'], 'FRAMEWORK_NOT_PINNED')
  const direct = {}
  for (const [name, version] of Object.entries(output.dependencies).sort(([a], [b]) => byText(a, b))) {
    if (isLeftOut(name, version)) continue
    need(EXACT.test(version), 'VERSION_NOT_EXACT', name)
    direct[name] = version
  }
  need(direct['firebase-functions'] === framework && direct['firebase-admin'], 'FRAMEWORK_NOT_PINNED')

  const packages = layOut(lock.packages, direct)
  // The same exceptions as in the root, or npm calls the locked versions wrong. One that is listed as well has to say so
  const overrides = Object.fromEntries(Object.entries(project.overrides ?? {}).map(([name, range]) => [name, name in direct ? `$${name}` : range]))
  const { name = 'functions', version = '1.0.0' } = output
  const pkg = { ...output, name, version, dependencies: direct, overrides }
  const lockfile = { name, version, lockfileVersion: 3, requires: true, packages: { '': { name, version, dependencies: direct, engines: output.engines }, ...packages } }
  return { packageJson: `${JSON.stringify(pkg, null, 2)}\n`, lockJson: `${JSON.stringify(lockfile, null, 2)}\n`, packages: Object.keys(packages).length, listed: Object.entries(direct).map(([n, v]) => `${n}@${v}`) }
}

/** One name for both files, for the record of the deploy */
export const identityOf = ({ packageJson, lockJson }) => createHash('sha256').update(packageJson).update('\0').update(lockJson).digest('hex')

const NPMRC = 'ignore-scripts=true\n'

/** @param {string} root the checkout @param {string[]} args @param {string} nodeVersion */
export function run(root, [command, expected, ...more], nodeVersion = process.versions.node) {
  need(!more.length && (command === 'prepare' ? expected === undefined : command === 'check' && /^[0-9a-f]{64}$/.test(expected ?? '')), 'ARGUMENTS')
  const server = join(root, '.output/server')
  const json = (path, code) => {
    try { return JSON.parse(readFileSync(path, 'utf8')) } catch { throw new Refused(code) }
  }
  const text = (path, code) => {
    try { return readFileSync(path, 'utf8') } catch { throw new Refused(code) }
  }
  const output = json(join(server, 'package.json'), 'OUTPUT_UNREADABLE')
  const made = functionsPackage({
    output,
    project: json(join(root, 'package.json'), 'LOCK_STALE'),
    lock: json(join(root, 'package-lock.json'), 'LOCK_UNREADABLE'),
    nvmrc: text(join(root, '.nvmrc'), 'NODE_VERSION'),
    runtime: json(join(root, 'firebase.json'), 'NODE_VERSION').functions?.[0]?.runtime,
    nodeVersion,
  })
  for (const name of OTHER_LOCKS) need(!existsSync(join(server, name)), 'OUTPUT_UNEXPECTED', name)
  const files = { 'package.json': made.packageJson, 'package-lock.json': made.lockJson, '.npmrc': NPMRC }
  for (const [name, content] of Object.entries(files)) {
    if (command === 'prepare') writeFileSync(join(server, name), content)
    // package.json is written once more by prepare-firebase-deploy.mjs, so its spaces do not count
    else if (name === 'package.json') need(JSON.stringify(output) === JSON.stringify(JSON.parse(content)), 'OUTPUT_CHANGED', name)
    else need(text(join(server, name), 'OUTPUT_CHANGED') === content, 'OUTPUT_CHANGED', name)
  }
  const identity = identityOf(made)
  need(command === 'prepare' || identity === expected, 'OUTPUT_CHANGED', 'not the files of that `prepare`')
  return { identity, packages: made.packages, listed: made.listed }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { identity, packages, listed } = run(resolve(fileURLToPath(import.meta.url), '../..'), process.argv.slice(2))
    if (process.argv[2] === 'prepare') console.error(`Listed by the build: ${listed.join(' ')}`)
    console.error(`${packages} packages, every one from package-lock.json`)
    console.log(identity)
  } catch (error) {
    // Only names of packages and files are ever in the text
    console.error(error instanceof Refused ? `❌ ${error.code}: ${error.message}` : '❌ UNEXPECTED: details withheld')
    process.exit(1)
  }
}
