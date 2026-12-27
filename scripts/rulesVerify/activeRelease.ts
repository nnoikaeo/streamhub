/**
 * The Firestore rules a project is running, as the Rules API states them (F153).
 *
 * The release is asked for by its full name. The old check took the first page of
 * a list and matched a suffix, which another release can also end with.
 */

import { RulesVerifyError, type FailureCode } from './contract'
import { activeBytes, contentSha256, type ContentSha256 } from './content'
import { parseUtc } from './utcTime'

/** Two read-only calls. Each returns the response body, unchecked. */
export interface RulesApi {
  getRelease: (name: string) => Promise<unknown>
  getRuleset: (name: string) => Promise<unknown>
}

export interface ActiveRelease {
  releaseName: string
  rulesetName: string
  rulesetId: string
  /** When the release last moved. A ruleset's createTime says only when it was uploaded. */
  updateTime: string
  bytes: Buffer
  content: ContentSha256
}

/**
 * The last part of `projects/<project>/rulesets/<id>`. Google does not say how
 * an id is made up, so this asks only that it is one path segment of the
 * characters ids have.
 */
export const isRulesetId = (value: unknown): value is string =>
  typeof value === 'string' && /^[\w-]+$/.test(value)

const record = (value: unknown): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new RulesVerifyError('API_RESPONSE_INVALID')
  return value as Record<string, unknown>
}

/** What went wrong, from the status alone: the error object can carry headers and tokens */
export function apiFailure(error: unknown, notFound: FailureCode): FailureCode {
  if (error instanceof RulesVerifyError) return error.code
  const e = (typeof error === 'object' && error !== null ? error : {}) as { status?: unknown, code?: unknown, response?: { status?: unknown } }
  const status = Number(e.response?.status ?? e.status ?? e.code)
  if (status === 401 || status === 403) return 'API_PERMISSION_DENIED'
  if (status === 404) return notFound
  if (status === 429) return 'API_RATE_LIMITED'
  if (status >= 500 && status <= 599) return 'API_SERVER_ERROR'
  return 'API_FAILED'
}

async function call(read: () => Promise<unknown>, notFound: FailureCode, timeoutMs: number): Promise<Record<string, unknown>> {
  let timer: NodeJS.Timeout | undefined
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RulesVerifyError('API_TIMEOUT')), timeoutMs)
    })
    return record(await Promise.race([read(), late]))
  } catch (error) {
    throw new RulesVerifyError(apiFailure(error, notFound))
  } finally {
    clearTimeout(timer)
  }
}

export async function readActiveRelease(api: RulesApi, project: string, timeoutMs = 15_000): Promise<ActiveRelease> {
  const releaseName = `projects/${project}/releases/cloud.firestore`

  const readRelease = async () => {
    const release = await call(() => api.getRelease(releaseName), 'RELEASE_MISSING', timeoutMs)
    if (typeof release.name !== 'string' || typeof release.rulesetName !== 'string' || typeof release.updateTime !== 'string') {
      throw new RulesVerifyError('API_RESPONSE_INVALID')
    }
    if (release.name !== releaseName) throw new RulesVerifyError('RELEASE_NAME_MISMATCH')
    const ruleset = /^projects\/([^/]+)\/rulesets\/([^/]+)$/.exec(release.rulesetName)
    // Being a real timestamp is also what makes it safe to print
    if (!ruleset || !isRulesetId(ruleset[2]) || parseUtc(release.updateTime) === null) {
      throw new RulesVerifyError('API_RESPONSE_INVALID')
    }
    if (ruleset[1] !== project) throw new RulesVerifyError('RULESET_PROJECT_MISMATCH')
    return { rulesetName: release.rulesetName, rulesetId: ruleset[2], updateTime: release.updateTime }
  }

  const release = await readRelease()
  const ruleset = await call(() => api.getRuleset(release.rulesetName), 'RULESET_MISSING', timeoutMs)
  if (typeof ruleset.name !== 'string') throw new RulesVerifyError('API_RESPONSE_INVALID')
  if (ruleset.name !== release.rulesetName) throw new RulesVerifyError('RULESET_NAME_MISMATCH')
  const files = record(ruleset.source).files
  if (!Array.isArray(files)) throw new RulesVerifyError('API_RESPONSE_INVALID')
  // More than one file is one ruleset with no single source to compare
  if (files.length !== 1) throw new RulesVerifyError('RULESET_FILE_COUNT')
  const { content } = record(files[0])
  if (typeof content !== 'string') throw new RulesVerifyError('API_RESPONSE_INVALID')
  const bytes = activeBytes(content)

  // The content belongs to the active release only if that is still the active one
  const again = await readRelease()
  if (again.rulesetName !== release.rulesetName || again.updateTime !== release.updateTime) throw new RulesVerifyError('RELEASE_CHANGED')

  return { releaseName, ...release, bytes, content: contentSha256(bytes) }
}
