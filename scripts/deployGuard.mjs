/**
 * What .github/workflows/deploy.yml checks around the production deploy.
 *
 *   node scripts/deployGuard.mjs check                         before any credential; prints the page's SHA-256
 *   node scripts/deployGuard.mjs deploy <sha256> <credential>  right before the deploy; prints the project to deploy to
 *   node scripts/deployGuard.mjs verify <sha256>               after it; prints the address that must serve the page
 *   node scripts/deployGuard.mjs served <sha256> <file>        the answer of the site is the page that was checked
 *
 * <sha256> is what `check` printed, handed on by the workflow. It is never
 * worked out again from the file it is compared with.
 *
 * Anything missing, unreadable or ambiguous is a refusal: exit 1 and one line
 * with a code. No value is ever printed with it — not a key, not a line of the
 * page, not an error message of git or JSON.parse, which quote their input.
 *
 * The approved target comes from the reviewed commit (.firebaserc and
 * firebase.json), never from the secrets it is compared with.
 */

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(import.meta.url), '../..')
const PUBLIC = '.output/public'

const REFUSALS = {
  ARGUMENTS: 'Unknown command or argument',
  SOURCE_RUN: 'GITHUB_SHA, GITHUB_REF, GITHUB_SERVER_URL or GITHUB_REPOSITORY is missing or is not a run on main',
  SOURCE_CHECKOUT: 'The checkout is not the commit of this run',
  SOURCE_CHANGED: 'Files that decide the deploy differ from the commit',
  SOURCE_REMOTE: 'GitHub did not say, clearly, which commit main is at',
  SOURCE_STALE: 'main has moved on; the run of its newest commit deploys, not this one',
  TARGET_SETTINGS: '.firebaserc or firebase.json does not name one project and its default Hosting site',
  TARGET_DEPLOY_PROJECT: 'FIREBASE_PROJECT_ID is not the approved project',
  TARGET_PUBLIC_PROJECT: 'NUXT_PUBLIC_FIREBASE_PROJECT_ID is not the approved project',
  CREDENTIAL_INVALID: 'The deploy credential is not a complete service account key',
  CREDENTIAL_PROJECT: 'The deploy credential belongs to another project',
  PAGE_MISSING: 'The built index.html cannot be read',
  PAGE_STRUCTURE: 'The built index.html is not the page generate-spa-index.mjs writes',
  PAGE_ENTRY: 'The import map, preload and module do not name one entry chunk of this build',
  PAGE_CONFIG: 'The configuration in index.html is incomplete or contradicts itself',
  PAGE_PROJECT: 'index.html is configured for another project',
  PAGE_DIGEST: 'The SHA-256 of the checked page is missing or malformed',
  PAGE_CHANGED: 'index.html is not the page that was checked',
  PAGE_SERVED: 'The site did not answer with the page that was checked',
}

class Refused extends Error {
  constructor(code) { super(REFUSALS[code]); this.code = code }
}
const need = (ok, code) => { if (!ok) throw new Refused(code) }
const attempt = (code, read) => {
  try { return read() } catch { throw new Refused(code) }
}
const isObject = v => typeof v === 'object' && v !== null && !Array.isArray(v)
const isText = v => typeof v === 'string' && v.trim() !== ''

function git(code, ...args) {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })
  need(!r.error && r.status === 0, code)
  return r.stdout
}

/** This run is for the commit that is checked out, and main is at that commit now. */
function checkSource() {
  const { GITHUB_SHA: sha = '', GITHUB_REF: ref, GITHUB_SERVER_URL: server = '', GITHUB_REPOSITORY: repository = '' } = process.env
  need(/^[0-9a-f]{40}$/.test(sha) && ref === 'refs/heads/main', 'SOURCE_RUN')
  need(/^https:\/\/[\w.-]+$/.test(server) && /^[\w.-]+\/[\w.-]+$/.test(repository), 'SOURCE_RUN')
  need(git('SOURCE_CHECKOUT', 'rev-parse', '--verify', 'HEAD^{commit}') === `${sha}\n`, 'SOURCE_CHECKOUT')
  git('SOURCE_CHANGED', 'diff', '--quiet', 'HEAD', '--', '.firebaserc', 'firebase.json', 'package.json', 'package-lock.json', '.nvmrc', 'scripts', '.github')
  // Asked of GitHub each time: a local ref only says where main was at checkout
  const answer = git('SOURCE_REMOTE', 'ls-remote', '--exit-code', `${server}/${repository}`, 'refs/heads/main')
  const main = answer.match(/^([0-9a-f]{40})\trefs\/heads\/main\n$/)?.[1]
  need(main, 'SOURCE_REMOTE')
  need(main === sha, 'SOURCE_STALE')
}

/** The approved project and address, as two reviewed files agree on them. */
function approvedTarget() {
  const read = file => attempt('TARGET_SETTINGS', () => JSON.parse(readFileSync(join(ROOT, file), 'utf8')))
  const project = read('.firebaserc')?.projects?.default
  const { hosting, functions } = read('firebase.json') ?? {}
  need(typeof project === 'string' && /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project), 'TARGET_SETTINGS')
  // No `site` and no `target`: the CLI then deploys to the project's default site
  need(isObject(hosting) && !('site' in hosting) && !('target' in hosting) && hosting.public === PUBLIC, 'TARGET_SETTINGS')
  const url = `https://${project}.web.app`
  need(Array.isArray(functions) && functions.length === 1 && functions[0]?.environmentVariables?.NUXT_APP_URL === url, 'TARGET_SETTINGS')
  return { project, url: `${url}/` }
}

function checkSecrets(project) {
  need(process.env.FIREBASE_PROJECT_ID === project, 'TARGET_DEPLOY_PROJECT')
  need(process.env.NUXT_PUBLIC_FIREBASE_PROJECT_ID === project, 'TARGET_PUBLIC_PROJECT')
}

/** Same rule as `rules:verify`: a key of another project is refused, whatever it may do here. */
function checkCredential(path, project) {
  const key = attempt('CREDENTIAL_INVALID', () => JSON.parse(readFileSync(path, 'utf8')))
  need(isObject(key) && key.type === 'service_account' && [key.project_id, key.client_email, key.private_key].every(isText), 'CREDENTIAL_INVALID')
  need(key.project_id === project, 'CREDENTIAL_PROJECT')
}

const SCRIPT = /<script([^>]*)>([\s\S]*?)<\/script>/g
// The whole page around its five scripts, as generate-spa-index.mjs writes it.
// Everything is spelled out, so a tag in a comment or a sixth script has no place.
const PAGE = new RegExp('^<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="[^"<>]*">'
  + '<0>(?:<link rel="stylesheet" href="/_nuxt/[\\w.-]+\\.css" crossorigin>)?<link rel="modulepreload" as="script" crossorigin href="([^"<>]*)"><1><2></head>'
  + '<body><div id="__nuxt" class="isolate"></div><div id="teleports"></div><3><4></body></html>$')
const CONFIG = 'window.__NUXT__={};window.__NUXT__.config='

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** Reads the built page as text — nothing in it is run — and returns its SHA-256. */
function checkPage(project) {
  const bytes = attempt('PAGE_MISSING', () => readFileSync(join(ROOT, PUBLIC, 'index.html')))
  const html = bytes.toString('utf8')
  need(Buffer.from(html, 'utf8').equals(bytes) && !html.includes('<!--'), 'PAGE_STRUCTURE')

  const scripts = []
  const outline = html.replace(SCRIPT, (_, attributes, text) => `<${scripts.push({ attributes, text }) - 1}>`)
  const preload = outline.match(PAGE)?.[1]
  need(preload !== undefined && scripts.length === 5, 'PAGE_STRUCTURE')
  const [map, module, colorMode, config, data] = scripts
  need(map.attributes === ' type="importmap"' && module.text === '' && colorMode.attributes === '' && !colorMode.text.includes('__NUXT__.') && !colorMode.text.includes('__NUXT__=')
    && config.attributes === '' && config.text.startsWith(CONFIG)
    && data.attributes === ' type="application/json" data-nuxt-data="nuxt-app" data-ssr="false" id="__NUXT_DATA__"' && data.text === '[{"serverRendered":1},false]', 'PAGE_STRUCTURE')

  const entry = attempt('PAGE_ENTRY', () => JSON.parse(map.text))?.imports?.['#entry']
  need(typeof entry === 'string' && /^\/_nuxt\/[\w.-]+\.js$/.test(entry), 'PAGE_ENTRY')
  need(preload === entry && module.attributes === ` type="module" src="${entry}" crossorigin` && existsSync(join(ROOT, PUBLIC, entry)), 'PAGE_ENTRY')

  const { public: settings, app } = attempt('PAGE_CONFIG', () => JSON.parse(config.text.slice(CONFIG.length))) ?? {}
  const firebase = settings?.firebase
  need(settings?.useFirestore === true && settings.useJsonMock === false && isObject(firebase), 'PAGE_CONFIG')
  need(app?.baseURL === '/' && app.buildAssetsDir === '/_nuxt/' && app.cdnURL === '', 'PAGE_CONFIG')
  need(['apiKey', 'authDomain', 'projectId', 'storageBucket', 'appId'].every(k => isText(firebase[k])), 'PAGE_CONFIG')
  // A web app id names its sender: 1:<sender>:web:<hash>
  need(Number.isSafeInteger(firebase.messagingSenderId) && firebase.messagingSenderId > 0 && firebase.appId.split(':')[1] === String(firebase.messagingSenderId), 'PAGE_CONFIG')
  need(firebase.projectId === project, 'PAGE_PROJECT')
  return sha256(bytes)
}

const VALUES = { check: 0, deploy: 2, verify: 1, served: 2 }

function main([command, ...values]) {
  need(Object.hasOwn(VALUES, command ?? '') && values.length === VALUES[command], 'ARGUMENTS')
  const [checked, file] = values
  need(command === 'check' || /^[0-9a-f]{64}$/.test(checked), 'PAGE_DIGEST')
  const { project, url } = approvedTarget()
  if (command === 'check') {
    checkSource()
    checkSecrets(project)
    return checkPage(project)
  }
  if (command === 'deploy') {
    checkSecrets(project)
    need(checkPage(project) === checked, 'PAGE_CHANGED')
    checkCredential(file, project)
    checkSource() // last: main may have moved while the rest ran
    return project
  }
  if (command === 'verify') {
    need(checkPage(project) === checked, 'PAGE_CHANGED')
    return url
  }
  need(sha256(attempt('PAGE_SERVED', () => readFileSync(file))) === checked, 'PAGE_SERVED')
  return '✅ Hosting index content match'
}

try {
  console.log(main(process.argv.slice(2)))
} catch (error) {
  console.error(error instanceof Refused ? `❌ ${error.code}: ${error.message}` : '❌ UNEXPECTED: details withheld, they may contain data')
  process.exitCode = 1
}
