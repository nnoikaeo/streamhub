/**
 * A directory `firebase deploy` can be pointed at that holds the approved rules
 * and nothing else (F153). This file prepares and checks it; nothing in the
 * repository deploys it.
 *
 * Deploying from the repository root would send whatever firestore.rules says on
 * disk at that moment, with the root firebase.json around it. The bundle is a
 * new private directory with two files: the bytes of the approved blob, and a
 * configuration that names one rules target.
 *
 * Lifecycle: `withRulesBundle` removes it when the callback ends, also on an
 * error. `createRulesBundle` leaves it for the caller, who calls `remove()`.
 */

import { lstatSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { RulesVerifyError, type Approval } from './contract'
import { contentSha256, type ContentSha256 } from './content'

const RULES_FILE = 'firestore.rules'
const CONFIG_FILE = 'firebase.json'

/** The same for every variant: the source's own path never reaches the bundle */
const bundleConfig = (database: Approval['database']) => ({ firestore: { database, rules: RULES_FILE } })

export interface RulesBundle {
  dir: string
  configPath: string
  content: ContentSha256
  remove: () => void
}

/** Reads the bundle back from disk and refuses anything but exactly what was meant */
export function checkRulesBundle(dir: string, source: Buffer, database: Approval['database']): ContentSha256 {
  let names: string[]
  let rules: Buffer
  let config: unknown
  let regular: boolean
  try {
    names = readdirSync(dir).sort()
    // lstat: a symlink to the right content is still not a file of this bundle.
    // One link: a hard link would let somebody else change it later.
    regular = lstatSync(dir).isDirectory() && names.every((name) => {
      const stat = lstatSync(join(dir, name))
      return stat.isFile() && stat.nlink === 1
    })
    if (!regular || !isDeepStrictEqual(names, [CONFIG_FILE, RULES_FILE])) throw new RulesVerifyError('BUNDLE_UNEXPECTED_FILE')
    rules = readFileSync(join(dir, RULES_FILE))
    config = parseConfig(readFileSync(join(dir, CONFIG_FILE), 'utf8'))
  } catch (error) {
    throw error instanceof RulesVerifyError ? error : new RulesVerifyError('BUNDLE_FAILED')
  }
  if (!isDeepStrictEqual(config, bundleConfig(database))) throw new RulesVerifyError('BUNDLE_CONFIG_UNEXPECTED')
  const content = contentSha256(rules)
  if (content !== contentSha256(source)) throw new RulesVerifyError('BUNDLE_CONTENT_MISMATCH')
  return content
}

function parseConfig(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new RulesVerifyError('BUNDLE_CONFIG_UNEXPECTED')
  }
}

export function createRulesBundle(source: Buffer, approval: Pick<Approval, 'database'>, parent: string = tmpdir()): RulesBundle {
  let dir: string
  try {
    // mkdtemp: a new name, mode 0700, never an existing directory or link
    dir = mkdtempSync(join(realpathSync(parent), 'rules-bundle-'))
  } catch {
    throw new RulesVerifyError('BUNDLE_FAILED')
  }
  const remove = () => rmSync(dir, { recursive: true, force: true })
  try {
    // `wx` creates or fails; it does not follow or replace
    writeFileSync(join(dir, RULES_FILE), source, { flag: 'wx', mode: 0o600 })
    writeFileSync(join(dir, CONFIG_FILE), `${JSON.stringify(bundleConfig(approval.database), null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    return { dir, configPath: join(dir, CONFIG_FILE), content: checkRulesBundle(dir, source, approval.database), remove }
  } catch (error) {
    remove()
    throw error instanceof RulesVerifyError ? error : new RulesVerifyError('BUNDLE_FAILED')
  }
}

export function withRulesBundle<T>(source: Buffer, approval: Pick<Approval, 'database'>, use: (bundle: RulesBundle) => T, parent?: string): T {
  const bundle = createRulesBundle(source, approval, parent)
  try {
    return use(bundle)
  } finally {
    bundle.remove()
  }
}

const shellQuote = (value: string) => `'${value.replaceAll('\'', `'\\''`)}'`

/** Text for a person to read. Running it needs its own approval; no code here runs it. */
export const deployCommandTemplate = (bundle: Pick<RulesBundle, 'configPath'>, approval: Pick<Approval, 'project'>) =>
  `firebase deploy --only firestore:rules --project ${approval.project} --config ${shellQuote(bundle.configPath)}`
