/**
 * PUT /api/users/:uid/active — the status switch on /admin/users.
 *
 * Before this route the switch was a client `updateDoc` of `isActive` with no
 * audit at all. These pin: only an active admin, named by the verified token,
 * can change the status; the user write and its audit entry land together or
 * not at all; and a call that finds the account already in the wanted state
 * writes nothing and logs nothing.
 *
 * Since PR-1b turning an account off also ends its sessions, after the commit.
 * Every case here counts the revokes too; how a revoke can go wrong is in
 * sessionRevocation.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { revokeUserTokens } from '../../server/utils/firebaseAdmin'
import type { H3Event } from 'h3'
import { createFakeDb, type FakeDb } from './fakeFirestore'
import handler from '../../server/api/users/[uid]/active.put'

let fake: FakeDb

vi.mock('../../server/utils/firestoreAdmin', () => ({
  isFirestoreMode: () => true,
  getAdminDb: () => fake.db,
}))

vi.mock('../../server/utils/firebaseAdmin', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/firebaseAdmin')>(),
  revokeUserTokens: vi.fn(async () => {}),
}))

function user(uid: string, role: string, isActive = true) {
  return { uid, email: `${uid}@gmail.com`, firstName: uid, lastName: '', role, company: 'STTH', groups: [], isActive, updatedAt: '2000-01-01T00:00:00.000Z' }
}

function seed() {
  fake = createFakeDb({
    users: {
      admin_active: user('admin_active', 'admin'),
      admin_other: user('admin_other', 'admin'),
      admin_inactive: user('admin_inactive', 'admin', false),
      mod_active: user('mod_active', 'moderator'),
      plain_user: user('plain_user', 'user'),
      gone_user: user('gone_user', 'user', false),
    },
  })
}

function makeEvent(auth: Record<string, unknown> | null): H3Event {
  return { context: auth ? { auth } : {}, node: { req: {}, res: {} } } as unknown as H3Event
}
const tokenFor = (uid: string) =>
  makeEvent({ uid, email: `${uid}@gmail.com`, emailVerified: true, name: 'Google Name', picture: null })

function request(target: string, body: unknown) {
  vi.mocked(getRouterParam).mockReturnValue(target)
  vi.stubGlobal('readBody', vi.fn(async () => body))
}

async function statusOf(promise: Promise<unknown>): Promise<number | 'ok'> {
  try {
    await promise
    return 'ok'
  } catch (e: unknown) {
    return getErrorStatus(e) ?? -1
  }
}

/** Entries about the account change; the revoke writes its own */
const audits = () => fake.all('audit-log').filter(a => !String(a.action).includes('REVOKE'))
const revokeAudits = () => fake.all('audit-log').filter(a => String(a.action).includes('REVOKE'))
const revokes = () => vi.mocked(revokeUserTokens).mock.calls.map(c => c[0])

beforeEach(() => {
  vi.clearAllMocks()
  // The deployed function: the only place outside the emulators that may revoke
  vi.stubEnv('K_SERVICE', 'server')
  seed()
})

describe('PUT /api/users/:uid/active — who may call it', () => {
  const refused = [
    { name: '401 without a verified identity', event: () => makeEvent(null), status: 401 },
    { name: '403 for a token whose account has no profile', event: () => tokenFor('uid_stranger'), status: 403 },
    { name: '403 for a role user', event: () => tokenFor('plain_user'), status: 403 },
    { name: '403 for a moderator', event: () => tokenFor('mod_active'), status: 403 },
    { name: '403 for an admin whose account is disabled', event: () => tokenFor('admin_inactive'), status: 403 },
  ]

  it.each(refused)('$name — deactivating', async ({ event, status }) => {
    request('plain_user', { isActive: false })
    expect(await statusOf(handler(event()))).toBe(status)
    expect(fake.commits()).toBe(0)
    expect(fake.doc('users', 'plain_user')!.isActive).toBe(true)
    expect(fake.all('audit-log')).toHaveLength(0)
    expect(revokes()).toEqual([])
  })

  it.each(refused)('$name — activating', async ({ event, status }) => {
    request('gone_user', { isActive: true })
    expect(await statusOf(handler(event()))).toBe(status)
    expect(fake.commits()).toBe(0)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(false)
    expect(audits()).toHaveLength(0)
  })
})

describe('PUT /api/users/:uid/active — changing the status', () => {
  it('deactivates and audits the verified admin, the target uid, before/after and the time', async () => {
    request('plain_user', { isActive: false, performedBy: 'someone_else', performedByEmail: 'fake@gmail.com' })
    const startedAt = Date.now()
    const res = await handler(tokenFor('admin_active')) as { success: boolean, changed: boolean, data: { isActive: boolean } }

    expect(res).toMatchObject({ success: true, changed: true, data: { isActive: false } })
    const stored = fake.doc('users', 'plain_user')!
    expect(stored.isActive).toBe(false)
    expect(stored.updatedAt).not.toBe('2000-01-01T00:00:00.000Z')

    expect(audits()).toHaveLength(1)
    const entry = audits()[0]!
    expect(entry).toMatchObject({
      action: 'DEACTIVATE_USER',
      performedBy: 'admin_active',
      performedByEmail: 'admin_active@gmail.com',
      target: 'plain_user@gmail.com',
      metadata: { uid: 'plain_user', before: true, after: false },
    })
    const at = new Date(String((entry as Record<string, unknown>).timestamp)).getTime()
    expect(at).toBeGreaterThanOrEqual(startedAt - 1000)
    expect(at).toBeLessThanOrEqual(Date.now() + 1000)
  })

  it('activates and audits ACTIVATE_USER with before false, after true', async () => {
    request('gone_user', { isActive: true })
    const res = await handler(tokenFor('admin_active')) as { changed: boolean }

    expect(res.changed).toBe(true)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(true)
    expect(audits()).toHaveLength(1)
    expect(audits()[0]).toMatchObject({
      action: 'ACTIVATE_USER',
      performedBy: 'admin_active',
      metadata: { uid: 'gone_user', before: false, after: true },
    })
    // T36 — turning an account on ends nobody's session
    expect(revokes()).toEqual([])
    expect(revokeAudits()).toHaveLength(0)
    expect(res).not.toHaveProperty('revoke')
  })

  it('writes only isActive and updatedAt, whatever else the body carries', async () => {
    request('plain_user', { isActive: false, role: 'admin', company: 'EVIL', email: 'evil@gmail.com' })
    await handler(tokenFor('admin_active'))

    const { isActive, updatedAt, ...rest } = fake.doc('users', 'plain_user')!
    const { isActive: _a, updatedAt: _u, ...original } = user('plain_user', 'user')
    expect(isActive).toBe(false)
    expect(typeof updatedAt).toBe('string')
    expect(rest).toEqual(original)
  })
})

describe('PUT /api/users/:uid/active — no change, no audit', () => {
  it('a repeated call finds the status already set: no second write or audit', async () => {
    request('plain_user', { isActive: false })
    await handler(tokenFor('admin_active'))
    const afterFirst = fake.doc('users', 'plain_user')!

    const again = await handler(tokenFor('admin_active')) as { changed: boolean, data: { isActive: boolean } }
    expect(again).toMatchObject({ changed: false, data: { isActive: false } })
    // An empty transaction still commits in the fake; the doc itself is untouched
    expect(fake.doc('users', 'plain_user')).toEqual(afterFirst)
    expect(audits()).toHaveLength(1)
    // T22 — the first call revoked; the repeat has no side effect of any kind
    expect(revokes()).toEqual(['plain_user'])
    expect(revokeAudits()).toHaveLength(1)
  })

  it('asking for the status the account already has writes and logs nothing', async () => {
    request('gone_user', { isActive: false })
    const res = await handler(tokenFor('admin_active')) as { changed: boolean }
    expect(res.changed).toBe(false)
    expect(fake.doc('users', 'gone_user')!.updatedAt).toBe('2000-01-01T00:00:00.000Z')
    expect(fake.all('audit-log')).toHaveLength(0)
    expect(revokes()).toEqual([]) // T22
  })

  it('two admins racing to the same status leave one change and one audit', async () => {
    request('plain_user', { isActive: false })
    fake.beforeNextCommit(async () => {
      await handler(tokenFor('admin_other'))
    })
    const res = await handler(tokenFor('admin_active')) as { changed: boolean }

    expect(res.changed).toBe(false)
    expect(fake.doc('users', 'plain_user')!.isActive).toBe(false)
    expect(audits()).toHaveLength(1)
    expect(audits()[0]).toMatchObject({ performedBy: 'admin_other' })
    // T37 — only the request that made the change revokes
    expect(revokes()).toEqual(['plain_user'])
    expect(revokeAudits()).toHaveLength(1)
  })
})

describe('PUT /api/users/:uid/active — the actor is re-checked in the transaction', () => {
  it('an admin switched off while the request is in flight is refused, with no write or audit', async () => {
    request('plain_user', { isActive: false })
    // requireActiveAdmin has already passed; the actor is disabled between the
    // transaction's reads and its commit, so the retry reads them inactive
    fake.beforeNextCommit(async () => {
      await fake.db.collection('users').doc('admin_active').update({ isActive: false })
    })
    expect(await statusOf(handler(tokenFor('admin_active')))).toBe(403)
    expect(fake.doc('users', 'plain_user')!.isActive).toBe(true)
    expect(fake.all('audit-log')).toHaveLength(0)
    // T35 — the callback ran twice and revoked in neither run
    expect(fake.attempts()).toBe(2)
    expect(revokes()).toEqual([])
  })

  it('an admin demoted while the request is in flight is refused', async () => {
    request('gone_user', { isActive: true })
    fake.beforeNextCommit(async () => {
      await fake.db.collection('users').doc('admin_active').update({ role: 'user' })
    })
    expect(await statusOf(handler(tokenFor('admin_active')))).toBe(403)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(false)
    expect(audits()).toHaveLength(0)
  })

  it('self-deactivation still works, and is audited', async () => {
    request('admin_active', { isActive: false })
    const res = await handler(tokenFor('admin_active')) as { changed: boolean }
    expect(res.changed).toBe(true)
    expect(fake.doc('users', 'admin_active')!.isActive).toBe(false)
    expect(audits()[0]).toMatchObject({
      action: 'DEACTIVATE_USER',
      performedBy: 'admin_active',
      metadata: { uid: 'admin_active', before: true, after: false },
    })
    expect(revokes()).toEqual(['admin_active'])
  })
})

describe('PUT /api/users/:uid/active — a profile with no isActive field', () => {
  beforeEach(() => {
    const { isActive: _dropped, ...legacy } = user('legacy_user', 'user')
    fake = createFakeDb({ users: { admin_active: user('admin_active', 'admin'), legacy_user: legacy } })
  })

  it.each([true, false])('asking for %s writes it explicitly, audited with before: null', async (wanted) => {
    request('legacy_user', { isActive: wanted })
    const res = await handler(tokenFor('admin_active')) as { changed: boolean }

    expect(res.changed).toBe(true)
    expect(fake.doc('users', 'legacy_user')!.isActive).toBe(wanted)
    expect(audits()).toHaveLength(1)
    expect(audits()[0]).toMatchObject({
      action: wanted ? 'ACTIVATE_USER' : 'DEACTIVATE_USER',
      metadata: { uid: 'legacy_user', before: null, after: wanted },
    })
    expect(revokes()).toEqual(wanted ? [] : ['legacy_user'])
  })

  it('a second identical call is then a no-op', async () => {
    request('legacy_user', { isActive: false })
    await handler(tokenFor('admin_active'))
    const again = await handler(tokenFor('admin_active')) as { changed: boolean }
    expect(again.changed).toBe(false)
    expect(audits()).toHaveLength(1)
  })
})

describe('PUT /api/users/:uid/active — failures leave no audit', () => {
  it('a failed commit changes nothing and writes no audit', async () => {
    request('plain_user', { isActive: false })
    fake.failNextCommits(1)
    expect(await statusOf(handler(tokenFor('admin_active')))).toBe(500)
    expect(fake.doc('users', 'plain_user')!.isActive).toBe(true)
    expect(fake.all('audit-log')).toHaveLength(0)
    expect(revokes()).toEqual([]) // T33
  })

  it('404 for an unknown uid, with no audit', async () => {
    request('uid_missing', { isActive: false })
    expect(await statusOf(handler(tokenFor('admin_active')))).toBe(404)
    expect(fake.commits()).toBe(0)
    expect(audits()).toHaveLength(0)
  })

  it.each([
    { name: 'missing', body: {} },
    { name: 'a string', body: { isActive: 'false' } },
    { name: 'a number', body: { isActive: 0 } },
    { name: 'no body at all', body: null },
  ])('400 when isActive is $name', async ({ body }) => {
    request('plain_user', body)
    expect(await statusOf(handler(tokenFor('admin_active')))).toBe(400)
    expect(fake.commits()).toBe(0)
    expect(fake.doc('users', 'plain_user')!.isActive).toBe(true)
    expect(audits()).toHaveLength(0)
  })
})
