/**
 * Every file the production deploy uploads is one the build of this run wrote (RC-ART-02).
 *
 *   node scripts/deployOutput.mjs built             after the last build step; prints the SHA-256 of what was built
 *   node scripts/deployOutput.mjs prepared <SHA256> after the packages are prepared: the built files are still those;
 *                                                   prints the SHA-256 of all that is uploaded
 *   node scripts/deployOutput.mjs upload <SHA256>   right before the credential: it is still all of that, and no more
 *
 * Between `built` and `prepared` only the files in PREPARED may appear or change. After `prepared` nothing may.
 * `.output/server/node_modules` is not looked at: it is not uploaded, Google installs from the lockfile.
 *
 * The workflow hands each SHA-256 on. It is never worked out again from the files it is compared with.
 * Anything unreadable, or neither a file nor a directory, is a refusal: exit 1 and one line with a code.
 * Used by .github/workflows/deploy.yml. See docs/REFERENCE/functions-package.md.
 */

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const REFUSALS = {
  ARGUMENTS: 'Unknown command or argument',
  OUTPUT_UNREADABLE: '.output/server/index.mjs or .output/public/index.html is missing, or a file cannot be read',
  OUTPUT_UNEXPECTED: '.output has a link, a special file, or a file that only the preparation writes',
  BUILD_CHANGED: 'A built file was changed, added or removed since the build',
  UPLOAD_CHANGED: 'What would be uploaded is not what was checked',
}

export class Refused extends Error {
  constructor(code, detail = '') { super(`${REFUSALS[code]}${detail && `: ${detail}`}`); this.code = code }
}
const need = (ok, code, detail) => { if (!ok) throw new Refused(code, detail) }

/** Written by functionsPackage.mjs prepare and prepare-firebase-deploy.mjs. Of these the build itself writes package.json only */
const PREPARED = new Set(['package.json', 'package-lock.json', '.npmrc', '.gcloudignore', 'functions.yaml', '.env'].map(name => `server/${name}`))
const NOT_UPLOADED = 'server/node_modules'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** `<sha256> <size> <path>` for every file, the same line as `npm run candidate:artifact -- --list` */
export function list(output) {
  const lines = []
  const walk = (at) => {
    for (const name of readdirSync(join(output, at))) {
      const path = `${at}/${name}`
      const stat = lstatSync(join(output, path))
      // A line break in a name could make two different trees read the same
      need(!/[\r\n]/.test(name), 'OUTPUT_UNEXPECTED')
      if (path === NOT_UPLOADED && stat.isDirectory()) continue
      if (stat.isDirectory()) walk(path)
      else {
        need(stat.isFile(), 'OUTPUT_UNEXPECTED', path)
        const bytes = readFileSync(join(output, path))
        lines.push({ path, line: `${sha256(bytes)} ${bytes.length} ${path}` })
      }
    }
  }
  for (const part of ['public', 'server']) {
    need(lstatSync(join(output, part)).isDirectory(), 'OUTPUT_UNEXPECTED', part)
    walk(part)
  }
  return lines.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
}

/** @param {string} root the checkout @param {string[]} args */
export function run(root, [command, expected, ...more]) {
  need(!more.length && (command === 'built' ? expected === undefined : ['prepared', 'upload'].includes(command) && /^[0-9a-f]{64}$/.test(expected ?? '')), 'ARGUMENTS')
  let files
  try {
    files = list(join(root, '.output'))
  } catch (error) {
    throw error instanceof Refused ? error : new Refused('OUTPUT_UNREADABLE')
  }
  for (const path of ['server/index.mjs', 'public/index.html']) need(files.some(f => f.path === path), 'OUTPUT_UNREADABLE')
  const identity = some => sha256(`${some.map(f => f.line).join('\n')}\n`)
  const built = files.filter(f => !PREPARED.has(f.path))
  if (command === 'built') {
    const early = files.find(f => PREPARED.has(f.path) && f.path !== 'server/package.json')
    need(!early, 'OUTPUT_UNEXPECTED', early?.path)
    return { identity: identity(built), files: built.length }
  }
  if (command === 'prepared') need(identity(built) === expected, 'BUILD_CHANGED')
  else need(identity(files) === expected, 'UPLOAD_CHANGED')
  return { identity: identity(files), files: files.length }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { identity, files } = run(resolve(fileURLToPath(import.meta.url), '../..'), process.argv.slice(2))
    console.error(`${files} files`)
    console.log(identity)
  } catch (error) {
    // Only names of files are ever in the text
    console.error(error instanceof Refused ? `❌ ${error.code}: ${error.message}` : '❌ UNEXPECTED: details withheld')
    process.exit(1)
  }
}
