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

/** The two credential settings from .env.local, which this runs outside Nuxt to read. The rest is not kept. */
function fromEnvLocal(root: string): Record<string, string> {
  let text: string
  try {
    text = readFileSync(join(root, '.env.local'), 'utf8')
  } catch {
    return {}
  }
  const found: Record<string, string> = {}
  for (const raw of text.split('\n')) {
    const match = /^\s*(\w+)\s*=(.*)$/.exec(raw)
    if (!match || (match[1] !== KEY && match[1] !== KEY_PATH)) continue
    const value = match[2]!.trim()
    found[match[1]] = /^(["']).*\1$/.test(value) && value.length > 1 ? value.slice(1, -1) : value
  }
  return found
}

export function loadServiceAccount(root: string, env: NodeJS.ProcessEnv): ServiceAccount {
  const file = fromEnvLocal(root)
  const inline = env[KEY] || file[KEY]
  const path = env[KEY_PATH] || file[KEY_PATH]
  if (!inline && !path) throw new RulesVerifyError('CREDENTIAL_MISSING')

  let parsed: unknown
  try {
    parsed = JSON.parse(inline || readFileSync(path!, 'utf8'))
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
