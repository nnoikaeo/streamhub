/**
 * firestore.rules on the real emulator — R0 scenarios the matrix cannot show.
 *
 * The matrix asks one question per cell (may this principal do this one thing
 * to this one doc). These pin the paths that need a particular payload or
 * target: moderators leaving their scope, the folder depth where rules and
 * server disagree, the users.isActive guard, the embed URLs every reader gets,
 * and the one read that survives on an account with no profile — its own
 * users doc, which sign-in and invitation acceptance depend on.
 *
 * Same baseline rule as the matrix: `KR-n` marks a known risk that is still open.
 * What an account without an active profile gets is in activeProfile.rules.test.ts.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
// The contexts hand out compat Firestore instances; FieldValue lives there
import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'
import { PRINCIPALS, principalById, OTHER_COMPANY, type PrincipalId } from './fixtures'
import { startRulesEnv, reseed, contextFor } from './harness'

let env: RulesTestEnvironment

beforeAll(async () => {
  env = await startRulesEnv()
})

beforeEach(async () => {
  await reseed(env)
})

afterAll(async () => {
  await env?.cleanup()
})

const db = (id: PrincipalId) => contextFor(env, principalById(id)).firestore()

describe('users — own profile and the isActive guard', () => {
  it.each(PRINCIPALS.filter(p => p.uid).map(p => p.id))(
    '%s can read its own users doc (missing or not) — sign-in and invitation acceptance depend on it',
    async (id) => {
      await assertSucceeds(db(id).doc(`users/${id}`).get())
    },
  )

  it('anonymous cannot read any users doc', async () => {
    await assertFails(db('anon').doc('users/admin').get())
  })

  it.each<PrincipalId>(['no_profile', 'deleted'])('%s cannot create its own profile', async (id) => {
    await assertFails(db(id).doc(`users/${id}`).set({ role: 'admin', isActive: true }))
  })

  it('an active admin cannot change isActive on another profile', async () => {
    await assertFails(db('admin').doc('users/u_target').update({ isActive: false }))
  })

  it('an active admin cannot remove isActive', async () => {
    await assertFails(db('admin').doc('users/u_target').update({ isActive: firebase.firestore.FieldValue.delete() }))
  })

  it('a user cannot promote itself', async () => {
    await assertFails(db('user').doc('users/user').update({ role: 'admin' }))
  })

  it('a disabled admin neither updates users nor reads the profiles of others', async () => {
    await assertFails(db('admin_disabled').doc('users/u_target').update({ firstName: 'x' }))
    await assertFails(db('admin_disabled').collection('users').get())
  })
})

describe('users — profiles across companies [KR-5]', () => {
  // The moderators are STTH; u_other_co is XCO. A moderator reading other
  // companies' profiles ends with B (scoped user API + R2).
  it('the fixture really spans two companies', async () => {
    await env.withSecurityRulesDisabled(async (ctx) => {
      const fs = ctx.firestore()
      expect((await fs.doc('users/mod_in').get()).get('company')).toBe('STTH')
      expect((await fs.doc('users/u_other_co').get()).get('company')).toBe(OTHER_COMPANY)
    })
  })

  it.each<[PrincipalId, string]>([
    ['mod_in', 'KR-5'],
    ['mod_out', 'KR-5'],
    ['admin', 'intended: admins manage every account'],
  ])('%s gets and lists a profile from another company [%s]', async (id) => {
    const got = await assertSucceeds(db(id).doc('users/u_other_co').get())
    expect(got.get('company')).toBe(OTHER_COMPANY)
    expect(got.get('email')).toBe('other-co@example.com')

    const listed = await assertSucceeds(db(id).collection('users').get())
    const other = listed.docs.find(d => d.id === 'u_other_co')
    expect(other?.get('company')).toBe(OTHER_COMPANY)
    // …and every company's profiles come back in the one list
    expect(new Set(listed.docs.map(d => d.get('company')))).toEqual(new Set(['STTH', OTHER_COMPANY]))
  })

  it.each<PrincipalId>(['user', 'user_disabled', 'mod_disabled', 'admin_disabled', 'no_profile', 'deleted', 'anon'])(
    '%s can neither get nor list a profile from another company',
    async (id) => {
      await assertFails(db(id).doc('users/u_other_co').get())
      await assertFails(db(id).collection('users').get())
    },
  )
})

describe('dashboards — embed URLs reach every active account [KR-3]', () => {
  it.each<PrincipalId>(['no_profile', 'deleted', 'user_disabled'])('%s cannot read the docs that hold them', async (id) => {
    await assertFails(db(id).doc('dashboards/d_mod').get())
  })

  it.each<PrincipalId>(['user', 'mod_out'])(
    '%s reads lookerEmbedUrl and sheetEmbedUrl straight from the docs',
    async (id) => {
      const looker = await assertSucceeds(db(id).doc('dashboards/d_mod').get())
      const sheet = await assertSucceeds(db(id).doc('dashboards/d_sheet').get())
      expect(looker.get('lookerEmbedUrl')).toMatch(/^https:\/\/lookerstudio\.google\.com\//)
      expect(sheet.get('sheetEmbedUrl')).toMatch(/^https:\/\/docs\.google\.com\/spreadsheets\//)
    },
  )
})

describe('moderator scope', () => {
  it('[KR-4] mod_in creates a dashboard in f_other, a folder it does not manage', async () => {
    await assertSucceeds(db('mod_in').doc('dashboards/new_out').set({ name: 'x', folderId: 'f_other', type: 'looker' }))
  })

  it('[KR-4] mod_out creates a sub-folder under f_mod, a parent it does not manage', async () => {
    await assertSucceeds(db('mod_out').doc('folders/new_out').set({ name: 'x', parentId: 'f_mod', createdBy: 'mod_out' }))
  })

  it('…but cannot delete it afterwards, although it is the creator (closed by PR-A2)', async () => {
    await assertSucceeds(db('mod_out').doc('folders/new_out').set({ name: 'x', parentId: 'f_mod', createdBy: 'mod_out' }))
    await assertFails(db('mod_out').doc('folders/new_out').delete())
  })

  it('a moderator cannot create a root folder', async () => {
    await assertFails(db('mod_in').doc('folders/new_root').set({ name: 'x', parentId: null, createdBy: 'mod_in' }))
  })

  it('[KR-7] mod_in moves a managed dashboard into f_other', async () => {
    await assertSucceeds(db('mod_in').doc('dashboards/d_mod').update({ folderId: 'f_other' }))
  })

  it('[KR-7] mod_in re-parents a managed folder under f_other', async () => {
    await assertSucceeds(db('mod_in').doc('folders/f_c1').update({ parentId: 'f_other' }))
  })

  it('[KR-7] mod_in changes who moderates f_mod', async () => {
    await assertSucceeds(db('mod_in').doc('folders/f_mod').update({ assignedModerators: ['mod_in', 'mod_out'] }))
  })

  it('[KR-7] mod_in makes a managed dashboard public', async () => {
    await assertSucceeds(db('mod_in').doc('dashboards/d_mod').update({ 'access.public': true }))
  })

  it('mod_out cannot update or delete a dashboard in f_mod', async () => {
    await assertFails(db('mod_out').doc('dashboards/d_mod').update({ name: 'x' }))
    await assertFails(db('mod_out').doc('dashboards/d_mod').delete())
  })

  it('a user cannot write dashboards or folders', async () => {
    await assertFails(db('user').doc('dashboards/new_user').set({ name: 'x', folderId: 'f_mod' }))
    await assertFails(db('user').doc('folders/new_user').set({ name: 'x', parentId: 'f_mod' }))
  })
})

describe('folder depth: rules walk three levels, the server walks all [KR-6]', () => {
  it('mod_in updates f_c2 — its grandparent f_mod is assigned', async () => {
    await assertSucceeds(db('mod_in').doc('folders/f_c2').update({ name: 'x' }))
  })

  it('mod_in cannot update f_c3 — f_mod is its great-grandparent; managesFolder on the server would allow it', async () => {
    await assertFails(db('mod_in').doc('folders/f_c3').update({ name: 'x' }))
  })

  it('mod_in cannot update a dashboard in f_c3, for the same reason', async () => {
    await assertFails(db('mod_in').doc('dashboards/d_c3').update({ name: 'x' }))
  })
})

describe('invitations — the invitee may read its own [CH-3]', () => {
  it('no_profile gets the invitation addressed to its email', async () => {
    await assertSucceeds(db('no_profile').doc('invitations/inv_no_profile').get())
  })

  it('no_profile lists invitations filtered by its own email', async () => {
    await assertSucceeds(db('no_profile').collection('invitations').where('email', '==', 'no_profile@example.com').get())
  })

  it('no_profile cannot read somebody else\'s invitation', async () => {
    await assertFails(db('no_profile').doc('invitations/inv_other').get())
  })

  it('nobody writes invitations from a client, an active admin included', async () => {
    await assertFails(db('admin').doc('invitations/inv_other').update({ status: 'cancelled' }))
    await assertFails(db('no_profile').doc('invitations/inv_no_profile').update({ status: 'accepted' }))
  })
})

describe('collections not in firestore.rules are closed', () => {
  it.each<PrincipalId>(['admin', 'user', 'no_profile'])('%s cannot read or write an unlisted collection', async (id) => {
    await assertFails(db(id).doc('system/maintenance').get())
    await assertFails(db(id).doc('dashboardSources/d_mod').set({ x: 1 }))
  })
})
