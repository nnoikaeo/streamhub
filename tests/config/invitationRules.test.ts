/**
 * firestore.rules — the `invitations` block.
 *
 * Every invitation write goes through /api/invitations/*, which checks for an
 * active admin, mails and audits (BUG-046). The rule used to be
 * `allow write: if isAdmin()`, which reads only `role` — a disabled admin, or
 * any admin from the browser console, could write a row the server never saw.
 *
 * This reads the rules file as text: it pins what the file says. The emulator
 * run of the same rules is tests/rules/ (`npm run test:rules`), and
 * `npm run rules:verify` tells whether that is what Google enforces (rules
 * deploy by hand — see CLAUDE.md § Deploy).
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const rules = readFileSync(resolve(__dirname, '../../firestore.rules'), 'utf8')

/** The body of `match /invitations/{…} { … }`, comments stripped */
function invitationsBlock(): string {
  const start = rules.search(/match \/invitations\/\{\w+\}\s*\{/)
  expect(start).toBeGreaterThan(-1)
  let depth = 0
  for (let i = rules.indexOf('{', rules.indexOf('}', start) + 1); i < rules.length; i++) {
    if (rules[i] === '{') depth++
    if (rules[i] === '}' && --depth === 0) {
      return rules.slice(start, i + 1).replace(/\/\/.*$/gm, '')
    }
  }
  throw new Error('unterminated invitations block')
}

describe('firestore.rules — invitations', () => {
  const block = invitationsBlock()

  it('refuses every client write, admin or not', () => {
    expect(block).toMatch(/allow write:\s*if false;/)
  })

  it('grants no create, update or delete anywhere else in the block', () => {
    const allows = [...block.matchAll(/allow ([\w, ]+):/g)].map(m => m[1]!.trim())
    expect(allows).toEqual(['read', 'write'])
  })

  it('keeps the reads /admin/invitations and the invitee rely on', () => {
    expect(block).toMatch(/allow read:\s*if isAdmin\(\)\s*\|\|/)
    expect(block).toMatch(/resource\.data\.email == request\.auth\.token\.email/)
  })

  it('takes the address of a token only when it is verified, in the emergency rules too', () => {
    const er1 = readFileSync(resolve(__dirname, '../../rules/emergency/er-1.rules'), 'utf8').replace(/\/\/.*$/gm, '')
    for (const source of [rules.replace(/\/\/.*$/gm, ''), er1]) {
      const uses = source.split('\n').filter(l => /request\.auth\.token\.email\b/.test(l))
      expect(uses).toHaveLength(1)
      expect(uses[0]).toContain('request.auth.token.email_verified == true && resource.data.email == request.auth.token.email')
    }
  })
})
