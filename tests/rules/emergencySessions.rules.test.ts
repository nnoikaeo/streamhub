/**
 * What happens to a page that is already open when the rules or the account
 * change, and what rules cannot reach at all: the client's own cache and the
 * Admin SDK.
 *
 * A test marked [observed] writes down what this emulator does. It is no promise
 * about production, where the time a deploy takes to arrive, the age of a token
 * and the life of a stream are different and are not tested here.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest'
import { assertFails, assertSucceeds, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { setLogLevel } from 'firebase/firestore'
import { deleteApp, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { principalById, type PrincipalId } from './fixtures'
import { emulatorTarget } from './emulatorTarget'
import { contextFor, replaceRules, reseed, rulesSource, startRulesEnv } from './harness'

setLogLevel('silent')
let env: RulesTestEnvironment
beforeAll(async () => {
  env = await startRulesEnv('ER-1')
})
beforeEach(async () => {
  await replaceRules(rulesSource('ER-1'))
  await reseed(env)
})
afterAll(async () => {
  await env?.cleanup()
})

const db = (id: PrincipalId) => contextFor(env, principalById(id)).firestore()
const behindTheRules = (path: string, data: Record<string, unknown>) =>
  env.withSecurityRulesDisabled(async ctx => ctx.firestore().doc(path).update(data))
const denied = { code: 'permission-denied' }
/** What the open listeners below heard on this emulator, measured before it was written here */
const REFUSED = 'error permission-denied'
const wait = (ms: number) => new Promise(done => setTimeout(done, ms))

/** What a listener was given, in order: document names, or the error that ended it */
function listen(fs: ReturnType<typeof db>, path: string) {
  const heard: string[] = []
  const stop = fs.doc(path).onSnapshot(s => heard.push(String(s.get('name'))), e => heard.push(`error ${e.code}`))
  const until = async (done: () => boolean, ms = 5000) => {
    for (const end = Date.now() + ms; !done() && Date.now() < end;) await wait(20)
  }
  return { heard, stop, until }
}

describe('an account turned off while its page is open', () => {
  it.each<PrincipalId>(['user', 'mod_in', 'admin'])('ER-1: %s is refused from its next request on, except its own profile', async (id) => {
    const fs = db(id)
    await assertSucceeds(fs.doc('dashboards/d_mod').get())
    await behindTheRules(`users/${id}`, { isActive: false })
    await assertFails(fs.doc('dashboards/d_mod').get({ source: 'server' }))
    await assertFails(fs.collection('dashboards').get({ source: 'server' }))
    await assertFails(fs.doc('tags/t_1').update({ name: 'x' }))
    await assertSucceeds(fs.doc(`users/${id}`).get({ source: 'server' }))
  })

  it('ER-2: an admin is refused from its next request on', async () => {
    await replaceRules(rulesSource('ER-2'))
    const fs = db('admin')
    await assertSucceeds(fs.collection('users').get())
    await behindTheRules('users/admin', { isActive: false })
    await assertFails(fs.collection('users').get({ source: 'server' }))
  })

  it('a role taken away counts from the next request on', async () => {
    const fs = db('admin')
    await behindTheRules('users/admin', { role: 'user' })
    await assertFails(fs.collection('audit-log').get())
    await assertFails(fs.doc('tags/t_1').update({ name: 'x' }))
  })

  it('[observed] an open listener is ended at the next change of its document', async () => {
    const l = listen(db('user'), 'dashboards/d_mod')
    await l.until(() => l.heard.length > 0)
    expect(l.heard).toEqual(['dashboard'])
    await behindTheRules('users/user', { isActive: false })
    await behindTheRules('dashboards/d_mod', { name: 'changed after the account was off' })
    await l.until(() => l.heard.length > 1, 3000)
    l.stop()
    expect(l.heard).toEqual(['dashboard', REFUSED])
  })
})

describe('the rules replaced while a page is open', () => {
  it('ER-1 to ER-2: the next read and write of a user and a moderator are refused', async () => {
    const user = db('user'), mod = db('mod_in')
    await assertSucceeds(user.collection('dashboards').get())
    await assertSucceeds(mod.doc('dashboards/d_mod').update({ name: 'x' }))
    await replaceRules(rulesSource('ER-2'))
    await assertFails(user.collection('dashboards').get({ source: 'server' }))
    await assertFails(mod.doc('dashboards/d_mod').update({ name: 'y' }))
  })

  it('[observed] an open listener is ended after ER-1 became ER-2', async () => {
    const l = listen(db('user'), 'dashboards/d_mod')
    await l.until(() => l.heard.length > 0)
    await replaceRules(rulesSource('ER-2'))
    await behindTheRules('dashboards/d_mod', { name: 'changed under ER-2' })
    await l.until(() => l.heard.length > 1, 3000)
    l.stop()
    expect(l.heard).toEqual(['dashboard', REFUSED])
  })

  it('a write queued offline is refused when it is sent, and the server keeps the old value', async () => {
    const fs = db('admin')
    await fs.doc('tags/t_1').get()
    await fs.disableNetwork()
    const queued = fs.doc('tags/t_1').update({ name: 'queued under ER-1' })
    queued.catch(() => {})
    // The page shows its own write at once, before any rule has seen it
    expect((await fs.doc('tags/t_1').get({ source: 'cache' })).get('name')).toBe('queued under ER-1')
    await replaceRules(rulesSource('ER-2'))
    await fs.enableNetwork()
    await expect(queued).rejects.toMatchObject(denied)
    await env.withSecurityRulesDisabled(async (ctx) => {
      expect((await ctx.firestore().doc('tags/t_1').get()).get('name')).toBe('Tag')
    })
  })

  it('LIMIT: what the client has read already stays readable in its cache', async () => {
    const fs = db('user')
    // A document leaves the memory cache when nothing listens to it, so a page that is open is a listener
    const l = listen(fs, 'dashboards/d_mod')
    await l.until(() => l.heard.length > 0)
    await fs.disableNetwork()
    await replaceRules(rulesSource('ER-2'))
    expect((await fs.doc('dashboards/d_mod').get({ source: 'cache' })).get('lookerEmbedUrl')).toMatch(/^https:/)
    // Back online the open page is told, so what it holds is no longer kept up to date
    await fs.enableNetwork()
    await l.until(() => l.heard.length > 1)
    l.stop()
    expect(l.heard).toEqual(['dashboard', REFUSED])
    // The emulator answers one clear with 500 ("Stream is already completed") when a
    // listener lost its connection. The reseed of the next test has to succeed
    await env.clearFirestore().catch(() => {})
  })
})

describe('LIMIT: rules do not apply to the Admin SDK', () => {
  it('under ER-2 it still reads and writes everything, so the API has to be closed separately', async () => {
    await replaceRules(rulesSource('ER-2'))
    const { projectId } = emulatorTarget(process.env)
    // No credential: with FIRESTORE_EMULATOR_HOST set, checked above, the SDK talks to the emulator only
    const app = initializeApp({ projectId }, 'emergency-admin-sdk')
    try {
      const admin = getFirestore(app)
      expect((await admin.collection('audit-log').get()).size).toBe(1)
      await admin.doc('dashboards/d_mod').update({ name: 'written by the Admin SDK' })
      await admin.doc('tags/t_1').delete()
      expect((await admin.doc('dashboards/d_mod').get()).get('name')).toBe('written by the Admin SDK')
    } finally {
      await deleteApp(app)
    }
  })
})
