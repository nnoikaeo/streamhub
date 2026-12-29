/**
 * firestore.rules — the `users` block.
 *
 * The status switch on /admin/users used to write `isActive` straight from the
 * browser, with no audit, under `allow write: if isAdmin()` — which reads only
 * `role`, so a disabled admin could write too. Status changes now go through
 * PUT /api/users/:uid/active (active admin, audited in the same transaction),
 * and the rules close the direct path.
 *
 * Like invitationRules.test.ts this reads the rules file as text: it pins what
 * the file says. Whether the expressions behave as read here is tested on the
 * Firestore emulator in tests/rules/ (`npm run test:rules` — the isActive guard,
 * disabled admins and own-profile reads among them). Whether Google enforces
 * the same file is `npm run rules:verify`.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const rules = readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8')
const uncommented = rules.replace(/\/\/.*$/gm, '')

/** The text from `opener` to its matching `}`, comments stripped */
function block(opener: RegExp): string {
  const found = opener.exec(uncommented)
  expect(found).not.toBeNull()
  const start = found!.index
  // The opener ends with the block's own `{` — `{uid}` inside it is not one
  let depth = 0
  for (let i = start + found![0].length - 1; i < uncommented.length; i++) {
    if (uncommented[i] === '{') depth++
    if (uncommented[i] === '}' && --depth === 0) return uncommented.slice(start, i + 1)
  }
  throw new Error(`unterminated block for ${opener}`)
}

/** `allow <ops>: <condition>;` pairs, whitespace collapsed */
function allows(text: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of text.matchAll(/allow ([\w, ]+):\s*([^;]+);/g)) {
    for (const op of m[1]!.split(',').map(s => s.trim())) out[op] = m[2]!.replace(/\s+/g, ' ').trim()
  }
  return out
}

describe('firestore.rules — users', () => {
  const users = allows(block(/match \/users\/\{\w+\}\s*\{/))

  it('states each operation on its own — no blanket `write`', () => {
    expect(Object.keys(users).sort()).toEqual(['create', 'delete', 'read', 'update'])
  })

  it('keeps the reads: own profile (login bootstrap), and admins/moderators for the pickers', () => {
    expect(users.read).toBe('if isSignedIn() && (request.auth.uid == uid || isAdminOrMod())')
  })

  it('no client creates a profile — /api/invitations/accept does, through the Admin SDK', () => {
    expect(users.create).toBe('if false')
  })

  it('update: an active admin, with isActive not changed, added or removed', () => {
    expect(users.update).toBe(
      "if isActiveAdmin() && !request.resource.data.diff(resource.data).affectedKeys().hasAny(['isActive'])"
    )
  })

  it('update restricts no other field — the edit form and group sync keep working', () => {
    // The only field named in the update condition is isActive
    const named = [...users.update!.matchAll(/'(\w+)'/g)].map(m => m[1])
    expect(named).toEqual(['isActive'])
  })

  it('delete: no client, any role (PR-A2 — hardDeleteClosed.test.ts covers dashboards and folders too)', () => {
    expect(users.delete).toBe('if false')
  })

  it('no users operation falls back to isAdmin(): they name isActiveAdmin() or nobody', () => {
    for (const op of ['create', 'update', 'delete']) expect(users[op]).not.toMatch(/\bisAdmin\(\)/)
  })
})

describe('firestore.rules — isActiveAdmin()', () => {
  const fn = block(/function isActiveAdmin\(\)\s*\{/).replace(/\s+/g, ' ')

  it('reads the caller\'s own profile', () => {
    expect(fn).toContain('get(/databases/$(database)/documents/users/$(request.auth.uid)).data')
  })

  it('needs role admin and isActive exactly true — a doc without the field is not active', () => {
    expect(fn).toMatch(/me\.role == 'admin'/)
    expect(fn).toMatch(/me\.get\('isActive', false\) == true/)
    expect(fn).toMatch(/isSignedIn\(\)/)
  })
})

describe('firestore.rules — every read and every role starts from an active profile (KR-1, KR-2)', () => {
  const fn = (name: string) => block(new RegExp(`function ${name}\\(\\)\\s*\\{`)).replace(/\s+/g, ' ')

  it('isActive() is the boolean true in the caller\'s own profile', () => {
    expect(fn('isActive')).toBe('function isActive() { return isSignedIn() && get(/databases/$(database)/documents/users/$(request.auth.uid)).data.get(\'isActive\', false) == true; }')
  })

  it.each([['isAdmin', 'admin'], ['isModerator', 'moderator']])('%s() asks for it', (name, role) => {
    expect(fn(name)).toBe(`function ${name}() { return isActive() && userRole() == '${role}'; }`)
  })

  it.each(['folders', 'dashboards', 'companies', 'regions', 'groups', 'tags'])('%s: read', (collection) => {
    expect(allows(block(new RegExp(`match /${collection}/\\{\\w+\\}\\s*\\{`))).read).toBe('if isActive()')
  })

  it('a sign-in alone opens one\'s own profile and one\'s own invitation, and nothing else', () => {
    // The definition, isActive(), isActiveAdmin(), users and invitations
    expect(uncommented.match(/isSignedIn\(\)/g)).toHaveLength(5)
  })
})

describe('firestore.rules — nothing else reaches users', () => {
  it('has no recursive wildcard that could grant a second, looser write', () => {
    expect(uncommented).not.toMatch(/\{\w+=\*\*\}/)
  })

  it('matches /users once', () => {
    expect(uncommented.match(/match \/users\//g)).toHaveLength(1)
  })
})
