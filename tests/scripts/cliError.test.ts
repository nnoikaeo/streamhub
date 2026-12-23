/**
 * What the audit CLI prints on failure (P0-1 PR-0c, review F4): only messages
 * the audit wrote; any other error is reduced to its name and code.
 */

import { describe, it, expect } from 'vitest'
import { AuditError, formatCliError } from '../../scripts/audit/cliError'

describe('formatCliError', () => {
  it('prints an AuditError message as written', () => {
    expect(formatCliError(new AuditError('No GOOGLE_SERVICE_ACCOUNT_KEY in .env.local'))).toBe('No GOOGLE_SERVICE_ACCOUNT_KEY in .env.local')
  })

  it('withholds the message of any other error, keeping name and code', () => {
    const grpc = Object.assign(new Error('7 PERMISSION_DENIED: projects/p/databases/(default)/documents/users/uid_secret person@gmail.com'), { code: 7 })
    const out = formatCliError(grpc)
    expect(out).toBe('Audit failed: Error (7) — details withheld, they may contain data')
    expect(out).not.toMatch(/uid_secret|gmail|projects\//)
  })

  it('withholds a JSON.parse message, which quotes its input', () => {
    let err: unknown
    try {
      JSON.parse('{"private_key": "-----BEGIN PRIVATE KEY-----MIIEv')
    } catch (e) {
      err = e
    }
    const out = formatCliError(err)
    expect(out).toMatch(/^Audit failed: SyntaxError/)
    expect(out).not.toContain('PRIVATE KEY')
  })

  it('sanitises a strange code and survives non-errors', () => {
    expect(formatCliError(Object.assign(new Error('x'), { code: 'ENOTFOUND https://evil/a@b.c' }))).toBe('Audit failed: Error (ENOTFOUNDhttpsevilabc) — details withheld, they may contain data')
    expect(formatCliError('a string with someone@example.com')).toBe('Audit failed: Error — details withheld, they may contain data')
    expect(formatCliError(null)).toBe('Audit failed: Error — details withheld, they may contain data')
  })
})
