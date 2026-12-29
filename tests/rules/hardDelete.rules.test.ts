/**
 * Hard delete of users, dashboards and folders is closed for every client
 * (PR-A2), on the real emulator.
 *
 * The matrix asks about one document per collection. This file adds what one
 * cell cannot show: empty folders, one's own documents, an archived dashboard,
 * and deletes hidden inside a batch or a transaction — where the whole commit
 * must be refused, so no reference cleanup lands without its delete.
 *
 * Every refusal is followed by a read with the rules off: denied is not enough,
 * the data has to be unchanged.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { PRINCIPALS, principalById, seedDocs, type PrincipalId } from './fixtures'
import { startRulesEnv, reseed, contextFor } from './harness'

let env: RulesTestEnvironment

/** On top of the shared fixtures: folders with nothing in them, an archived dashboard */
const EXTRA: Record<string, Record<string, unknown>> = {
  'folders/f_empty_root': { name: 'empty root', parentId: null, isActive: true, createdBy: 'admin' },
  'folders/f_empty_sub': { name: 'empty sub', parentId: 'f_mod', isActive: true, createdBy: 'mod_in' },
  'folders/f_empty_inactive': { name: 'retired', parentId: 'f_mod', isActive: false, createdBy: 'mod_in' },
  'dashboards/d_archived': { name: 'archived', folderId: 'f_mod', type: 'looker', isArchived: true, owner: 'mod_in' },
}

beforeAll(async () => {
  env = await startRulesEnv()
})

beforeEach(async () => {
  await reseed(env)
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const [path, data] of Object.entries(EXTRA)) await ctx.firestore().doc(path).set(data)
  })
})

afterAll(async () => {
  await env?.cleanup()
})

const db = (id: PrincipalId) => contextFor(env, principalById(id)).firestore()

/** Every document in the closed collections and in groups/tags, rules off */
async function snapshot(): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  await env.withSecurityRulesDisabled(async (ctx) => {
    for (const col of ['users', 'folders', 'dashboards', 'groups', 'tags']) {
      const snap = await ctx.firestore().collection(col).get()
      for (const d of snap.docs) out[`${col}/${d.id}`] = d.data()
    }
  })
  return out
}

const TARGETS = [
  ...Object.keys({ ...seedDocs(), ...EXTRA }).filter(p => /^(users|folders|dashboards)\//.test(p)),
]

describe('single deletes', () => {
  it.each(PRINCIPALS.map(p => p.id))('%s deletes no user, folder or dashboard at all', async (id) => {
    const before = await snapshot()
    // Each principal's own profile and the folders it created are among them
    expect(TARGETS).toEqual(expect.arrayContaining(['users/u_target', 'users/admin', 'folders/f_empty_root', 'folders/f_empty_sub', 'dashboards/d_archived']))
    for (const path of TARGETS) await assertFails(db(id).doc(path).delete())
    expect(await snapshot()).toEqual(before)
  })
})

describe('batches and transactions are refused whole', () => {
  // Each of these passes on its own for an active admin (last describe), so a
  // refusal here comes from the delete and takes the other writes with it
  it('batch: user delete plus its group and folder cleanup', async () => {
    const before = await snapshot()
    const fs = db('admin')
    const batch = fs.batch()
    batch.update(fs.doc('groups/g_sales'), { members: [] })
    batch.update(fs.doc('folders/f_mod'), { assignedModerators: [] })
    batch.delete(fs.doc('users/user'))
    await assertFails(batch.commit())
    expect(await snapshot()).toEqual(before)
  })

  it('transaction: user delete plus its group and folder cleanup', async () => {
    const before = await snapshot()
    const fs = db('admin')
    await assertFails(fs.runTransaction(async (tx) => {
      await tx.get(fs.doc('users/user'))
      tx.update(fs.doc('groups/g_sales'), { members: [] })
      tx.update(fs.doc('folders/f_mod'), { assignedModerators: [] })
      tx.delete(fs.doc('users/user'))
    }))
    expect(await snapshot()).toEqual(before)
  })

  it.each<PrincipalId>(['admin', 'mod_in'])('%s batch: dashboard moved out, then its folder deleted', async (id) => {
    const before = await snapshot()
    const fs = db(id)
    const batch = fs.batch()
    batch.update(fs.doc('dashboards/d_mod'), { folderId: 'f_c1' })
    batch.delete(fs.doc('folders/f_empty_sub'))
    await assertFails(batch.commit())
    expect(await snapshot()).toEqual(before)
  })

  it('batch: a delete that is allowed (tag) does not carry a closed one (dashboard)', async () => {
    const before = await snapshot()
    const fs = db('admin')
    const batch = fs.batch()
    batch.delete(fs.doc('tags/t_1'))
    batch.delete(fs.doc('dashboards/d_mod'))
    await assertFails(batch.commit())
    expect(await snapshot()).toEqual(before)
  })
})

describe('what PR-A2 leaves open', () => {
  it('group delete with its membership cleanup still commits for an admin', async () => {
    const fs = db('admin')
    const batch = fs.batch()
    batch.update(fs.doc('users/user'), { groups: [] })
    batch.delete(fs.doc('groups/g_sales'))
    await assertSucceeds(batch.commit())
  })

  it('moderator assignment (folder update) still works for an admin', async () => {
    await assertSucceeds(db('admin').doc('folders/f_mod').update({ assignedModerators: ['mod_out'] }))
  })

  it('the reference writes used above are allowed on their own', async () => {
    // First: mod_in loses f_mod when its moderators are cleared below
    await assertSucceeds(db('mod_in').doc('dashboards/d_mod').update({ folderId: 'f_c1' }))
    await assertSucceeds(db('admin').doc('groups/g_sales').update({ members: [] }))
    await assertSucceeds(db('admin').doc('folders/f_mod').update({ assignedModerators: [] }))
    await assertSucceeds(db('admin').doc('tags/t_1').delete())
  })

  it('archiving and unarchiving a dashboard are unchanged', async () => {
    await assertSucceeds(db('mod_in').doc('dashboards/d_mod').update({ isArchived: true }))
    await assertSucceeds(db('admin').doc('dashboards/d_mod').update({ isArchived: false }))
  })

  // Not a delete, but it empties the document all the same. R1 closes it
  it('[CH-1] an admin can still overwrite a dashboard or folder with an empty one', async () => {
    for (const path of ['dashboards/d_mod', 'folders/f_empty_root']) await assertSucceeds(db('admin').doc(path).set({}))
  })

  it('a disabled admin cannot', async () => {
    for (const path of ['dashboards/d_mod', 'folders/f_empty_root']) await assertFails(db('admin_disabled').doc(path).set({}))
  })

  // The rules judge a batch by each doc's final state, so this is the same
  // overwrite in another form: the folder stays, only its content is replaced
  it('[CH-1] delete plus re-create in one batch passes as an overwrite, not a delete', async () => {
    const fs = db('admin')
    const batch = fs.batch()
    batch.delete(fs.doc('folders/f_empty_root'))
    batch.set(fs.doc('folders/f_empty_root'), { name: 'again', parentId: null })
    await assertSucceeds(batch.commit())
    expect((await snapshot())['folders/f_empty_root']).toEqual({ name: 'again', parentId: null })
  })
})
