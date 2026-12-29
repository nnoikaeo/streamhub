/**
 * firestore.rules asks for an active profile (KR-1, KR-2): the account's own
 * `users` doc has `isActive` set to the boolean true. The matrix covers the ten
 * plain accounts. This file covers profiles that are not well-formed, everything
 * the app sends, pages that are already open, and the emergency files next to it.
 *
 * "Before" is the same file with isActive() asking for a sign-in only, which is
 * what every read and every role asked for until then. So the comparison shows
 * exactly what that one condition takes away, and that it takes it from nobody else.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { EVERYONE, isActiveId, PROBES, type Emergency, type Probe } from './emergencyProbes'
import { Runner, type Answers } from './emergencyRunner'
import type { Principal } from './fixtures'
import { contextFor, replaceRules, rulesSource, startRulesEnv } from './harness'

const RULES = rulesSource('R-new')
const ACTIVE_CHECK = `return isSignedIn() &&
        get(/databases/$(database)/documents/users/$(request.auth.uid)).data.get('isActive', false) == true;`
const SIX = ['folders', 'dashboards', 'companies', 'regions', 'groups', 'tags']

const signedIn = EVERYONE.filter(p => p.uid).map(p => p.id)
/** The four plain accounts, and three whose role is not one of the words: active, without a role's powers */
const active = signedIn.filter(id => isActiveId(id) || id.startsWith('role_'))
const label = (p: Probe) => `${p.group} · ${p.name}`

/** One change to the file, inside one match block when `block` is given. Throws unless the text is there exactly once */
function changed(from: string, to: string, block?: string): string {
  const start = block ? RULES.indexOf(`match /${block}/{`) : 0
  const end = block ? RULES.indexOf('\n    }\n', start) : RULES.length
  const part = RULES.slice(start, end)
  if (start < 0 || part.split(from).length !== 2) throw new Error(`the text to change is not there exactly once: ${from}`)
  return RULES.slice(0, start) + part.replace(from, () => to) + RULES.slice(end)
}

let env: RulesTestEnvironment
let runner: Runner
const seen = {} as Record<'before' | 'now' | Emergency, Answers>
beforeAll(async () => {
  env = await startRulesEnv('R-new')
  runner = new Runner(env)
  const files = { before: changed(ACTIVE_CHECK, 'return isSignedIn();'), now: RULES, 'ER-1': rulesSource('ER-1'), 'ER-2': rulesSource('ER-2') }
  for (const [name, source] of Object.entries(files)) {
    await replaceRules(source)
    seen[name as keyof typeof seen] = await runner.run(PROBES)
  }
}, 240_000)
afterAll(async () => {
  await env?.cleanup()
})

const allowed = (file: keyof typeof seen, keep: (p: Probe) => boolean = () => true) => PROBES.filter(p => keep(p) && seen[file].get(p) === 'ALLOW')
const who = (probes: Probe[]) => [...new Set(probes.map(p => p.who.id))].sort()
const db = (id: string) => contextFor(env, EVERYONE.find(p => p.id === id) as unknown as Principal).firestore()

describe('who reads the six collections', () => {
  it.each(SIX.flatMap(c => ['get', 'list'].map(op => `${c}: ${op}`)))('%s: every active account and nobody else', (group) => {
    // Before, also without a profile, without isActive, and with isActive false, null, "true", 1, a map or a list
    expect(who(allowed('before', p => p.group === group))).toEqual([...signedIn].sort())
    expect(who(allowed('now', p => p.group === group))).toEqual([...active].sort())
  })
})

describe('what an account without an active profile has left', () => {
  const left = () => allowed('now', p => !active.includes(p.who.id))

  it('its own users doc, and an invitation to its own address: sign-in and the invited person need them', () => {
    expect([...new Set(left().map(p => p.group))].sort()).toEqual([
      'invitations: one\'s own, disabled account',
      'invitations: one\'s own, no profile, get',
      'invitations: one\'s own, no profile, list by email',
      'own profile: get',
      'own profile: list, filtered to oneself',
    ])
    expect(who(left().filter(p => p.group === 'own profile: get'))).toEqual(signedIn.filter(id => !active.includes(id)).sort())
  })
  it('no write at all, whatever its role says', () => expect(left().filter(p => p.writes).map(label)).toEqual([]))
  it('a disabled admin and a disabled moderator did write before', () => {
    expect(who(allowed('before', p => p.writes))).toEqual(expect.arrayContaining(['admin_disabled', 'admin_missing', 'mod_disabled', 'mod_missing']))
  })
})

describe('what changed, over every probe', () => {
  it('nothing for an active account: each query, read and write gets the answer it got before', () => {
    const own = PROBES.filter(p => active.includes(p.who.id))
    expect(own.length).toBeGreaterThan(300)
    expect(own.filter(p => seen.now.get(p) !== seen.before.get(p)).map(label)).toEqual([])
  })
  it('nothing became allowed', () => {
    expect(allowed('now', p => seen.before.get(p) === 'DENY').map(label)).toEqual([])
  })
})

describe('next to the emergency files', () => {
  it.each<Emergency>(['ER-1', 'ER-2'])('%s still allows nothing that the normal rules refuse', (variant) => {
    expect(allowed(variant, p => seen.now.get(p) === 'DENY').map(label)).toEqual([])
    expect(allowed(variant).length).toBeGreaterThan(20)
  })
  it('ER-1 now differs in two things only: a list of oneself, and one\'s own invitation without an active profile', () => {
    expect([...new Set(allowed('now', p => seen['ER-1'].get(p) === 'DENY').map(p => p.group))].sort()).toEqual([
      'invitations: one\'s own, disabled account',
      'invitations: one\'s own, no profile, get',
      'invitations: one\'s own, no profile, list by email',
      'own profile: list, filtered to oneself',
    ])
  })
})

describe('a page that is already open', () => {
  const behindTheRules = (path: string, data: Record<string, unknown>) => env.withSecurityRulesDisabled(async ctx => ctx.firestore().doc(path).update(data))
  const begin = async (source: string) => {
    await replaceRules(source)
    await runner.reset()
  }
  const listen = (id: string) => {
    const heard: string[] = []
    const stop = db(id).doc('dashboards/d_mod').onSnapshot(s => heard.push(String(s.get('name'))), e => heard.push(String(e.code)))
    return { heard, stop, until: async (n: number) => { for (const end = Date.now() + 5000; heard.length < n && Date.now() < end;) await new Promise(r => setTimeout(r, 20)) } }
  }

  it.each(['user', 'mod_in', 'admin'])('%s is turned off: refused from the next request on, but still finds out why', async (id) => {
    await begin(RULES)
    const fs = db(id)
    await assertSucceeds(fs.collection('dashboards').get())
    await behindTheRules(`users/${id}`, { isActive: false })
    for (const c of SIX) await assertFails(fs.collection(c).get({ source: 'server' }))
    await assertFails(fs.doc('tags/t_1').update({ name: 'x' }))
    expect((await assertSucceeds(fs.doc(`users/${id}`).get({ source: 'server' }))).get('isActive')).toBe(false)
    // Signing in again is another token for the same profile
    await assertFails(db(id).collection('dashboards').get())
  })

  it('an account that is turned on again reads and writes as before', async () => {
    await begin(RULES)
    await assertFails(db('admin_disabled').collection('dashboards').get())
    await behindTheRules('users/admin_disabled', { isActive: true })
    await assertSucceeds(db('admin_disabled').collection('dashboards').get())
    await assertSucceeds(db('admin_disabled').doc('tags/t_1').update({ name: 'x' }))
  })

  it('the first sign-in after an invitation: nothing is readable until the profile is there', async () => {
    await begin(RULES)
    const fs = db('no_profile')
    expect((await assertSucceeds(fs.doc('users/no_profile').get())).exists).toBe(false)
    await assertFails(fs.collection('dashboards').get())
    // What /api/invitations/accept writes with the Admin SDK
    await env.withSecurityRulesDisabled(async ctx => ctx.firestore().doc('users/no_profile').set({ role: 'user', isActive: true, company: 'STTH' }))
    await assertSucceeds(fs.collection('dashboards').get({ source: 'server' }))
  })

  it('[observed] an open listener of an account that is turned off ends at the next change; before, it went on', async () => {
    for (const [source, last] of [[changed(ACTIVE_CHECK, 'return isSignedIn();'), 'changed'], [RULES, 'permission-denied']] as const) {
      await begin(source)
      const l = listen('user')
      await l.until(1)
      await behindTheRules('users/user', { isActive: false })
      await behindTheRules('dashboards/d_mod', { name: 'changed' })
      await l.until(2)
      l.stop()
      expect(l.heard).toEqual(['dashboard', last])
    }
  })

  it('the day the rules change: an open page of an active account goes on, that of a disabled one stops', async () => {
    await begin(changed(ACTIVE_CHECK, 'return isSignedIn();'))
    const [good, bad] = [db('user'), db('user_disabled')]
    await assertSucceeds(good.collection('dashboards').get())
    await assertSucceeds(bad.collection('dashboards').get())
    await replaceRules(RULES)
    await assertSucceeds(good.collection('dashboards').get({ source: 'server' }))
    await assertFails(bad.collection('dashboards').get({ source: 'server' }))
  })
})

describe('still open: active accounts are not told apart by company [KR-3]', () => {
  it('a user reads a dashboard it has no access to, with its embed URL', async () => {
    await replaceRules(RULES)
    await runner.reset()
    expect((await assertSucceeds(db('user').doc('dashboards/d_other').get())).get('lookerEmbedUrl')).toMatch(/^https:/)
  })
})

/** The file broken on purpose, one change at a time. One that no probe notices is a hole in the tests */
const VALUE = `data.get('isActive', false) == true;\n    }\n\n    function userRole`
const MUTANTS: [string, string, string, string?][] = [
  ['active asks for a sign-in only', ACTIVE_CHECK, 'return isSignedIn();'],
  ['having a profile is enough', VALUE, `data != null;\n    }\n\n    function userRole`],
  ['a missing field counts as active', VALUE, `data.get('isActive', true) == true;\n    }\n\n    function userRole`],
  ['only the value false is inactive', VALUE, `data.get('isActive', true) != false;\n    }\n\n    function userRole`],
  ['the text "true" counts', ACTIVE_CHECK, `return isSignedIn() && string(get(/databases/$(database)/documents/users/$(request.auth.uid)).data.get('isActive', false)) == 'true';`],
  ['no profile counts as active', ACTIVE_CHECK, `return isSignedIn() && (!exists(/databases/$(database)/documents/users/$(request.auth.uid)) ||\n        get(/databases/$(database)/documents/users/$(request.auth.uid)).data.get('isActive', false) == true);`],
  ['nobody is active', ACTIVE_CHECK, 'return false;'],
  ['admin by role alone', `return isActive() && userRole() == 'admin';`, `return isSignedIn() && userRole() == 'admin';`],
  ['moderator by role alone', `return isActive() && userRole() == 'moderator';`, `return isSignedIn() && userRole() == 'moderator';`],
  ['no active account is an admin', `return isActive() && userRole() == 'admin';`, 'return false;'],
  ['no active account is a moderator', `return isActive() && userRole() == 'moderator';`, 'return false;'],
  ...SIX.map((c): [string, string, string, string] => [`${c}: read asks for a sign-in only`, 'allow read: if isActive();', 'allow read: if isSignedIn();', c]),
  ...SIX.map((c): [string, string, string, string] => [`${c}: list asks for a sign-in only`, 'allow read: if isActive();', 'allow get: if isActive();\n      allow list: if isSignedIn();', c]),
  ...SIX.map((c): [string, string, string, string] => [`${c}: users no longer read it`, 'allow read: if isActive();', 'allow read: if isAdminOrMod();', c]),
  ['one\'s own profile asks for an active one, so nobody finds out', 'isSignedIn() && (request.auth.uid == uid', 'isActive() && (request.auth.uid == uid', 'users'],
  ['one\'s own invitation asks for an active profile', '(isSignedIn() && resource', '(isActive() && resource', 'invitations'],
]
describe('broken on purpose', () => {
  it.each(MUTANTS)('noticed: %s', async (_name, from, to, block) => {
    await replaceRules(changed(from, to, block))
    const first = [...PROBES].sort((a, b) => Number(b.group.startsWith(block ?? 'dashboards')) - Number(a.group.startsWith(block ?? 'dashboards')))
    let noticed = ''
    await runner.run(first, (p, answer) => {
      if (answer !== seen.now.get(p)) noticed ||= label(p)
      return noticed !== ''
    })
    expect(noticed).not.toBe('')
  }, 60_000)
})
