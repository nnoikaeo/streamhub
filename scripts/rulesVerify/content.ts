/**
 * What the rules text is, byte for byte (F153).
 *
 * Two identities exist and are never compared with each other: a **git blob id**
 * hashes a header plus the content and says which object was approved; a
 * **content SHA-256** hashes the content alone and is what source, bundle and
 * active ruleset have in common.
 */

import { createHash } from 'node:crypto'
import { RulesVerifyError } from './contract'

declare const contentHash: unique symbol
/** SHA-256 of the exact bytes. Branded so a git blob id cannot stand in for it. */
export type ContentSha256 = string & { [contentHash]: true }

export const contentSha256 = (bytes: Buffer): ContentSha256 =>
  createHash('sha256').update(bytes).digest('hex') as ContentSha256

/** The type is gone at run time. Only the form `contentSha256` writes counts, and nothing is corrected into it. */
export const isContentSha256 = (value: unknown): value is ContentSha256 =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

/** The id git gives these bytes in a SHA-1 repository */
export const gitBlobId = (bytes: Buffer): string =>
  createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

/** Accepts the source as it is or refuses it. Nothing is corrected on the way. */
export function assertRulesSource(bytes: Buffer): void {
  if (bytes.length === 0) throw new RulesVerifyError('SOURCE_EMPTY')
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new RulesVerifyError('SOURCE_ENCODING')
  }
  if (text.includes('\uFEFF')) throw new RulesVerifyError('SOURCE_BOM')
  if (text.includes('\r')) throw new RulesVerifyError('SOURCE_LINE_ENDING')
  // Tab and line feed are the only control characters a rules file needs
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u2028\u2029]/.test(text)) throw new RulesVerifyError('SOURCE_CONTROL_CHARACTER')
  if (text.trim() === '') throw new RulesVerifyError('SOURCE_EMPTY')
  if (!text.endsWith('\n') || text.endsWith('\n\n')) throw new RulesVerifyError('SOURCE_FINAL_NEWLINE')
}

/**
 * The API returns text, not bytes. A string that does not survive a round trip
 * through UTF-8 (a lone surrogate) has no bytes to compare.
 */
export function activeBytes(content: string): Buffer {
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.toString('utf8') !== content) throw new RulesVerifyError('API_RESPONSE_INVALID')
  return bytes
}

/**
 * Passes only on identical bytes. The whitespace comparison chooses which
 * failure to report and can never turn one into a pass.
 */
export function assertSameContent(approved: Buffer, active: Buffer): void {
  if (contentSha256(approved) === contentSha256(active)) return
  const bare = (bytes: Buffer) => bytes.toString('utf8').replace(/[\s\uFEFF]+/g, '')
  throw new RulesVerifyError(bare(approved) === bare(active) ? 'CONTENT_IDENTITY_UNPROVEN' : 'CONTENT_MISMATCH')
}
