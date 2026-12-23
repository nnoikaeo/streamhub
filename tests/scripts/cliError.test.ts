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
    expect(out).toBe('Audit failed: Error (7 PERMISSION_DENIED) — details withheld, they may contain data')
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

  it('shows only allowlisted names and codes (review F11)', () => {
    const named = new Error('x')
    named.name = 'Leakname'
    expect(formatCliError(named)).toBe('Audit failed: Error — details withheld, they may contain data')
    expect(formatCliError(Object.assign(new Error('x'), { code: 'person_example_com' }))).toBe('Audit failed: Error (code withheld) — details withheld, they may contain data')
    expect(formatCliError(Object.assign(new Error('x'), { code: 99 }))).toBe('Audit failed: Error (code withheld) — details withheld, they may contain data')
    expect(formatCliError(Object.assign(new TypeError('x'), { code: 'ENOTFOUND' }))).toBe('Audit failed: TypeError (ENOTFOUND) — details withheld, they may contain data')
    expect(formatCliError(Object.assign(new Error('x'), { code: 'app/invalid-credential' }))).toBe('Audit failed: Error (app/invalid-credential) — details withheld, they may contain data')
  })

  it('survives non-errors', () => {
    expect(formatCliError('a string with someone@example.com')).toBe('Audit failed: Error — details withheld, they may contain data')
    expect(formatCliError(null)).toBe('Audit failed: Error — details withheld, they may contain data')
  })
})
