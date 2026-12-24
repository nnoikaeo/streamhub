/**
 * The bound credential handed to Firestore (P0-1 PR-0c.1, review F12, F18):
 * the allowlist matches what the installed SDK reads and writes, and anything
 * else is refused and recorded. The transport-level proof is in
 * productionTransport.test.ts.
 */

import { describe, it, expect } from 'vitest'
import { createBoundAuth } from '../../scripts/audit/productionAuth'
import { AUDIT_SA_UNIQUE_ID, pinnedIdentity } from '../../scripts/audit/productionIdentity'

const TOKEN = `ya29.${'B'.repeat(40)}`

type AuthShape = {
  getClient(): Promise<{ getRequestHeaders(): Promise<Record<string, string>> }>
  getUniverseDomain(): Promise<string>
} & Record<string, unknown>

describe('createBoundAuth', () => {
  it('gives one client, whose headers carry exactly the validated token', async () => {
    const bound = createBoundAuth(TOKEN)
    const auth = bound.auth as AuthShape
    const a = await auth.getClient()
    const b = await auth.getClient()
    expect(a).toBe(b)
    expect(await a.getRequestHeaders()).toEqual({ authorization: `Bearer ${TOKEN}` })
    expect(await auth.getUniverseDomain()).toBe('googleapis.com')
    expect(bound.evidence()).toMatchObject({ headerCalls: 1, getClientCalls: 2, denied: [] })
  })

  it('takes the three properties the Firestore client writes, and gives them back', () => {
    const bound = createBoundAuth(TOKEN)
    const auth = bound.auth as AuthShape
    auth.useJWTAccessWithScope = true
    auth.defaultServicePath = 'firestore.googleapis.com'
    auth.defaultScopes = ['https://www.googleapis.com/auth/datastore']
    expect(auth.defaultServicePath).toBe('firestore.googleapis.com')
    expect(bound.evidence()).toMatchObject({ denied: [], sdkWrites: ['defaultScopes', 'defaultServicePath', 'useJWTAccessWithScope'] })
  })

  it('reads `then` and symbols as undefined, so await and inspect do not trip it', async () => {
    const bound = createBoundAuth(TOKEN)
    expect(await Promise.resolve(bound.auth)).toBe(bound.auth)
    expect((bound.auth as Record<symbol, unknown>)[Symbol.toStringTag]).toBeUndefined()
    expect(bound.evidence().denied).toEqual([])
  })

  it.each([
    ['get', (a: AuthShape) => a.getProjectId],
    ['get', (a: AuthShape) => a.getAccessToken],
    ['get', (a: AuthShape) => a.cachedCredential],
    ['get', (a: AuthShape) => a.jsonContent],
  ])('refuses any other %s and records it', (_kind, touch) => {
    const bound = createBoundAuth(TOKEN)
    expect(() => touch(bound.auth as AuthShape)).toThrow()
    expect(bound.evidence().denied).toHaveLength(1)
  })

  it('refuses other writes, definitions and deletions, and records them', () => {
    const bound = createBoundAuth(TOKEN)
    const auth = bound.auth as AuthShape
    expect(Reflect.set(auth, 'cachedCredential', {})).toBe(false)
    expect(Reflect.defineProperty(auth, 'x', { value: 1 })).toBe(false)
    expect(Reflect.deleteProperty(auth, 'getClient')).toBe(false)
    expect(bound.evidence().denied).toEqual(['set:cachedCredential', 'define:x', 'delete:getClient'])
  })

  it('never shows the token in its evidence', () => {
    expect(JSON.stringify(createBoundAuth(TOKEN).evidence())).not.toContain('BBBB')
  })
})

// M1 — the identity as committed in this repository. Whether production
// refuses when unpinned is tested elsewhere on an isolated clone that forces
// each state (productionIsolated.test.ts), never on this value (PR-0c.2a F46).
//
// PR-0c.2b changes ONLY the literal on the next line (F42, F58).
const EXPECTED_UNIQUE_ID: string | null = null

describe('production identity in the repository (F19, M1)', () => {
  it('AUDIT_SA_UNIQUE_ID is the expected value, and pinnedIdentity() follows it', () => {
    expect(AUDIT_SA_UNIQUE_ID).toBe(EXPECTED_UNIQUE_ID)
    expect(pinnedIdentity()).toEqual(EXPECTED_UNIQUE_ID === null
      ? null
      : {
          projectId: 'streamhub-1c27a',
          databaseId: '(default)',
          email: 'streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com',
          uniqueId: EXPECTED_UNIQUE_ID,
        })
  })

  it('a pinned unique ID is a decimal string — a number would lose digits past 2^53', () => {
    if (EXPECTED_UNIQUE_ID === null) return
    expect(typeof EXPECTED_UNIQUE_ID).toBe('string')
    expect(EXPECTED_UNIQUE_ID).toMatch(/^\d{1,32}$/)
  })
})
