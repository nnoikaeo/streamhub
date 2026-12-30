/**
 * An invitation is readable by the person at its address, and an address counts
 * only when the sign-in provider says that it was verified. Before, the text of
 * the address in the token was enough. Anybody can sign up with a password for an
 * address that is not theirs, where that provider is switched on.
 *
 * Every case runs on firestore.rules, on ER-1 and ER-2, and on the first two as
 * they were before, so what the condition takes away is measured, not assumed.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { replaceRules, reseed, rulesSource, startRulesEnv } from './harness'

type Token = Record<string, unknown>
const VERIFIED = ' && request.auth.token.email_verified == true'
const without = (source: string) => {
  const parts = source.split(VERIFIED)
  if (parts.length !== 2) throw new Error('the condition is not there exactly once')
  return parts.join('')
}
const FILES = {
  'R-new': rulesSource('R-new'), 'ER-1': rulesSource('ER-1'), 'ER-2': rulesSource('ER-2'),
  'R-new before': without(rulesSource('R-new')), 'ER-1 before': without(rulesSource('ER-1')),
} as const
type File = keyof typeof FILES

let env: RulesTestEnvironment
beforeAll(async () => { env = await startRulesEnv() }, 60_000)
beforeEach(() => reseed(env, {
  'invitations/inv_user': { email: 'user@example.com', status: 'pending' },
  'invitations/inv_none': { status: 'pending' },
  'invitations/inv_null': { email: null, status: 'pending' },
}))
afterAll(async () => { await env?.cleanup() })

/** get and list, as [get, list]: 'yes' only for an answer, 'no' only for a refusal */
async function reads(file: File, uid: string | null, token: Token, id: string, email: string): Promise<string> {
  await replaceRules(FILES[file])
  const fs = (uid ? env.authenticatedContext(uid, token) : env.unauthenticatedContext()).firestore()
  const answer = (p: Promise<unknown>) => p.then(() => 'yes', (e: { code?: string }) => { if (e.code !== 'permission-denied') throw e; return 'no' })
  return `${await answer(fs.doc(`invitations/${id}`).get())} ${await answer(fs.collection('invitations').where('email', '==', email).get())}`
}
const NEW = 'no_profile@example.com'
const invited = (file: File, token: Token) => reads(file, 'no_profile', token, 'inv_no_profile', NEW)
const active = (file: File, token: Token) => reads(file, 'user', token, 'inv_user', 'user@example.com')

describe('the invited person, who has no profile yet', () => {
  it('reads the invitation to a verified address, as before', async () => {
    expect(await invited('R-new', { email: NEW, email_verified: true })).toBe('yes yes')
    expect(await invited('R-new before', { email: NEW, email_verified: true })).toBe('yes yes')
  })
  it.each<[string, Token]>([
    ['false', { email: NEW, email_verified: false }],
    ['missing', { email: NEW }],
    ['null', { email: NEW, email_verified: null }],
    ['the text "true"', { email: NEW, email_verified: 'true' }],
    ['the number 1', { email: NEW, email_verified: 1 }],
    ['a list', { email: NEW, email_verified: [true] }],
  ])('email_verified is %s: refused now, was readable', async (_name, token) => {
    expect(await invited('R-new before', token)).toBe('yes yes')
    expect(await invited('R-new', token)).toBe('no no')
  })
})

describe('an address that is not the one of the invitation', () => {
  it.each<[string, Token]>([
    ['another address', { email: 'someone_else@example.com', email_verified: true }],
    ['the same in capitals', { email: NEW.toUpperCase(), email_verified: true }],
    ['a space at the end', { email: `${NEW} `, email_verified: true }],
    ['no address, as with a phone', { phone_number: '+10000000000' }],
    ['no address, but a claim that says verified', { email_verified: true }],
    ['a list with the address', { email: [NEW], email_verified: true }],
  ])('%s', async (_name, token) => {
    for (const file of ['R-new', 'ER-1', 'ER-2'] as const) expect(await invited(file, token), file).toBe('no no')
  })
  it.each(['inv_none', 'inv_null'])('%s has no address, and nobody without one matches it', async (id) => {
    expect(await reads('R-new', 'no_profile', { email_verified: true }, id, '')).toBe('no no')
  })
  it('nobody signed in', async () => expect(await reads('R-new', null, {}, 'inv_no_profile', NEW)).toBe('no no'))
})

/** The rule asks for the claim, never for the provider: this is what each of them puts there */
describe('sign-in providers', () => {
  it.each<[string, Token, string]>([
    ['Google, the one the app uses', { email: NEW, email_verified: true, firebase: { sign_in_provider: 'google.com' } }, 'yes yes'],
    ['a password, address not confirmed', { email: NEW, email_verified: false, firebase: { sign_in_provider: 'password' } }, 'no no'],
    ['a password, address confirmed', { email: NEW, email_verified: true, firebase: { sign_in_provider: 'password' } }, 'yes yes'],
    ['another provider that does not vouch for the address', { email: NEW, email_verified: false, firebase: { sign_in_provider: 'facebook.com' } }, 'no no'],
    ['a custom token without the claim', { firebase: { sign_in_provider: 'custom' } }, 'no no'],
  ])('%s', async (_name, token, expected) => expect(await invited('R-new', token)).toBe(expected))
})

describe('everybody else keeps what they had', () => {
  it.each<File>(['R-new', 'ER-1'])('%s: an active admin reads all of them, whatever the token says about the address', async (file) => {
    for (const token of [{ email: 'admin@example.com', email_verified: true }, { email: 'admin@example.com', email_verified: false }, {}] as Token[]) {
      expect(await reads(file, 'admin', token, 'inv_no_profile', NEW)).toBe('yes yes')
    }
  })
  it('a disabled admin with a verified address reads only its own', async () => {
    const token = { email: 'admin_disabled@example.com', email_verified: true }
    expect(await reads('R-new', 'admin_disabled', token, 'inv_no_profile', NEW)).toBe('no no')
  })
  it('an active account reads its own with a verified address, and not without', async () => {
    for (const file of ['R-new', 'ER-1'] as const) {
      expect(await active(file, { email: 'user@example.com', email_verified: true }), file).toBe('yes yes')
      expect(await active(file, { email: 'user@example.com', email_verified: false }), file).toBe('no no')
    }
  })
  it('signing in does not need it: one\'s own profile is read by uid', async () => {
    await replaceRules(FILES['R-new'])
    expect((await env.authenticatedContext('no_profile', { email: NEW }).firestore().doc('users/no_profile').get()).exists).toBe(false)
  })
})

describe('the emergency files stay inside the normal rules', () => {
  const TOKENS: Token[] = [true, false, undefined].flatMap(v => ['user@example.com', NEW].map(email => ({ email, ...(v === undefined ? {} : { email_verified: v }) })))
  it.each(['ER-1', 'ER-2'] as const)('%s allows nothing here that firestore.rules refuses', async (file) => {
    for (const token of TOKENS) for (const who of [active, invited]) {
      const [normal, emergency] = [await who('R-new', token), await who(file, token)].map(a => a.split(' '))
      emergency!.forEach((a, i) => { if (a === 'yes') expect(normal![i], JSON.stringify(token)).toBe('yes') })
    }
  })
  it('it would have: ER-1 without the condition is wider than firestore.rules with it', async () => {
    const token = { email: 'user@example.com', email_verified: false }
    expect([await active('ER-1 before', token), await active('R-new', token)]).toEqual(['yes yes', 'no no'])
  })
  it('ER-2 shows nobody an invitation', async () => {
    expect(await active('ER-2', { email: 'user@example.com', email_verified: true })).toBe('no no')
    expect(await reads('ER-2', 'admin', { email: 'admin@example.com', email_verified: true }, 'inv_user', 'user@example.com')).toBe('no no')
  })
})
