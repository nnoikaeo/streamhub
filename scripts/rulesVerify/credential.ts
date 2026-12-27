/**
 * The service account `rules:verify` reads with (F153). Loaded after every check
 * that does not need it has passed, and only on a call: importing this file
 * reads nothing.
 */

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { RulesVerifyError } from './contract'

const KEY = 'GOOGLE_SERVICE_ACCOUNT_KEY'
const KEY_PATH = 'GOOGLE_APPLICATION_CREDENTIALS'

export interface ServiceAccount {
  projectId: string
  clientEmail: string
  privateKey: string
}

/** One configured credential: the key itself, or the file it is in */
type Source = { inline: string } | { path: string }

/**
 * Exactly one setting decides. Blank is refused rather than skipped: a variable
 * that came out empty is a mistake to report, not a wish for another credential.
 */
function onlySource(settings: readonly (readonly [name: string, value: string])[]): Source | null {
  if (settings.length === 0) return null
  if (settings.length > 1) throw new RulesVerifyError('CREDENTIAL_AMBIGUOUS')
  const [name, value] = settings[0]!
  if (value.trim() === '') throw new RulesVerifyError('CREDENTIAL_EMPTY')
  return name === KEY ? { inline: value } : { path: value }
}

/** Every credential setting in .env.local, repeats included. This runs outside Nuxt, so nothing else reads the file. */
function localSettings(root: string): [string, string][] {
  let text: string
  try {
    text = readFileSync(join(root, '.env.local'), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new RulesVerifyError('CREDENTIAL_UNREADABLE')
  }
  const found: [string, string][] = []
  for (const raw of text.split('\n')) {
    const match = /^\s*(?:export\s+)?(\w+)\s*(=?)(.*)$/.exec(raw)
    if (!match || (match[1] !== KEY && match[1] !== KEY_PATH)) continue
    if (match[2] !== '=') throw new RulesVerifyError('CREDENTIAL_UNREADABLE')
    const value = match[3]!.trim()
    found.push([match[1], /^(["']).*\1$/.test(value) && value.length > 1 ? value.slice(1, -1) : value])
  }
  return found
}

/**
 * What the process was given wins, and then .env.local is not even opened. The
 * file is used only when the process names no credential. Nothing falls through:
 * a credential that is chosen and does not work is an error, never a reason to
 * try the next one.
 */
export function loadServiceAccount(root: string, env: NodeJS.ProcessEnv): ServiceAccount {
  const explicit = [KEY, KEY_PATH].flatMap(name => env[name] === undefined ? [] : [[name, env[name]] as const])
  const source = onlySource(explicit) ?? onlySource(localSettings(root))
  if (!source) throw new RulesVerifyError('CREDENTIAL_MISSING')

  let parsed: unknown
  try {
    parsed = JSON.parse('inline' in source ? source.inline : readFileSync(source.path, 'utf8'))
  } catch {
    // JSON.parse quotes its input in the message
    throw new RulesVerifyError('CREDENTIAL_UNREADABLE')
  }
  const key = (typeof parsed === 'object' && parsed !== null ? parsed : {}) as Record<string, unknown>
  if (typeof key.project_id !== 'string' || key.project_id === '') throw new RulesVerifyError('CREDENTIAL_PROJECT_MISSING')
  if (typeof key.client_email !== 'string' || !key.client_email || typeof key.private_key !== 'string' || !key.private_key) {
    throw new RulesVerifyError('CREDENTIAL_UNREADABLE')
  }
  return { projectId: key.project_id, clientEmail: key.client_email, privateKey: key.private_key }
}

export function assertCredentialProject(account: Pick<ServiceAccount, 'projectId'>, expected: string): void {
  if (account.projectId !== expected) throw new RulesVerifyError('CREDENTIAL_PROJECT_MISMATCH')
}
