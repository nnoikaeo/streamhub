/**
 * Tests for the production invitation routes (server/api/invitations/*).
 *
 * Before fix/invitation-admin-guard every route here trusted the request:
 * create, bulk, PUT and reactivate checked only that *a* Firebase token was
 * attached — anyone who signs in with Google once has one — so any account
 * could invite itself as admin; `check` and `accept` were public and took the
 * caller's email / uid from the query and body. These pin the opposite: the
 * actor and the accepting identity come from the verified token, refused
 * requests leave nothing behind, and acceptance is one transaction.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { H3Event } from 'h3'
import { createFakeDb, type ArrayOp, type FakeDb } from './fakeFirestore'
import { logActivity } from '../../server/utils/auditLog'
import { sendInvitationEmail } from '../../server/utils/emailService'
import createHandler from '../../server/api/invitations/index.post'
import bulkHandler from '../../server/api/invitations/bulk.post'
import putHandler from '../../server/api/invitations/[id].put'
import reactivateHandler from '../../server/api/invitations/reactivate.post'
import checkHandler from '../../server/api/invitations/check.get'
import acceptHandler from '../../server/api/invitations/accept.post'
import verifyHandler from '../../server/api/invitations/verify.get'

let fake: FakeDb

vi.mock('firebase-admin/firestore', () => ({
  FieldValue: {
    arrayUnion: (...values: unknown[]): ArrayOp => ({ __arrayOp: 'union', values }),
    arrayRemove: (...values: unknown[]): ArrayOp => ({ __arrayOp: 'remove', values }),
  },
}))

vi.mock('../../server/utils/firestoreAdmin', () => ({
  isFirestoreMode: () => true,
  getAdminDb: () => fake.db,
  fsQuery: async (db: FakeDb['db'], collection: string, field: string, value: unknown) =>
    (await db.collection(collection).where(field, '==', value).get()).docs.map(d => ({ ...d.data(), id: d.id })),
}))

// activityDocument stays real: reactivate commits its audit doc in the
// transaction, so it shows up in the fake's `audit-log` collection
vi.mock('../../server/utils/auditLog', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/auditLog')>(),
  logActivity: vi.fn(async () => {}),
}))
vi.mock('../../server/utils/emailService', () => ({ sendInvitationEmail: vi.fn(async () => true) }))

// ── fixtures ────────────────────────────────────────────────────────────────

const FUTURE = '2099-01-01T00:00:00.000Z'
const PAST = '2000-01-01T00:00:00.000Z'

function user(uid: string, role: string, isActive = true, extra: Record<string, unknown> = {}) {
  return { uid, email: `${uid}@gmail.com`, firstName: uid, lastName: '', role, company: 'STTH', groups: [], isActive, ...extra }
}

function invitation(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    email: 'invitee@gmail.com',
    firstName: 'ทดสอบ',
    lastName: 'เชิญ',
    role: 'moderator',
    company: 'STTH',
    status: 'pending',
    invitedBy: 'admin_active',
    invitedByName: 'admin_active',
    message: '',
    assignedFolders: ['folder_a'],
    assignedGroups: ['analytics'],
    invitationCode: `code-${id}`,
    expiresAt: FUTURE,
    createdAt: PAST,
    updatedAt: PAST,
    ...extra,
  }
}

function seed(extra: Record<string, Record<string, Record<string, unknown>>> = {}) {
  fake = createFakeDb({
    users: {
      admin_active: user('admin_active', 'admin'),
      admin_inactive: user('admin_inactive', 'admin', false),
      admin_other: user('admin_other', 'admin'),
      plain_user: user('plain_user', 'user'),
      gone_user: user('gone_user', 'user', false, { email: 'gone@gmail.com' }),
      ...extra.users,
    },
    groups: { analytics: { name: 'Analytics', members: [] }, finance: { name: 'Finance', members: ['gone_user'] } },
    folders: { folder_a: { name: 'A', assignedModerators: [] } },
    invitations: { ...extra.invitations },
  })
}

/** An event as the auth middleware leaves it: `auth` only when a token verified */
function makeEvent(auth: Record<string, unknown> | null): H3Event {
  return { context: auth ? { auth } : {}, node: { req: {}, res: {} } } as unknown as H3Event
}
const tokenFor = (uid: string, email = `${uid}@gmail.com`, extra: Record<string, unknown> = {}) =>
  makeEvent({ uid, email, emailVerified: true, name: 'Google Name', picture: null, ...extra })

function withBody(body: unknown) {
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

beforeEach(() => {
  vi.clearAllMocks()
  seed()
})

// ── admin-only routes ───────────────────────────────────────────────────────

const ADMIN_ROUTES = [
  {
    name: 'POST /api/invitations',
    run: (e: H3Event) => createHandler(e),
    body: { email: 'new@gmail.com', role: 'user', company: 'STTH' },
  },
  {
    name: 'POST /api/invitations/bulk',
    run: (e: H3Event) => bulkHandler(e),
    body: { items: [{ email: 'new@gmail.com', role: 'user', company: 'STTH' }] },
  },
  {
    name: 'PUT /api/invitations/:id',
    run: (e: H3Event) => putHandler(e),
    body: { status: 'cancelled' },
  },
  {
    name: 'POST /api/invitations/reactivate',
    run: (e: H3Event) => reactivateHandler(e),
    body: { email: 'gone@gmail.com', role: 'user', company: 'STTH' },
  },
]

describe.each(ADMIN_ROUTES)('$name — admin only', ({ run, body }) => {
  beforeEach(() => {
    seed({ invitations: { inv_1: invitation('inv_1') } })
    vi.mocked(getRouterParam).mockReturnValue('inv_1')
    withBody(body)
  })

  const assertNothingHappened = () => {
    expect(fake.commits()).toBe(0)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
    expect(fake.all('invitations')).toHaveLength(1)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(false)
    expect(sendInvitationEmail).not.toHaveBeenCalled()
    expect(logActivity).not.toHaveBeenCalled()
    expect(fake.all('audit-log')).toHaveLength(0)
  }

  it('401 without a verified identity', async () => {
    expect(await statusOf(run(makeEvent(null)))).toBe(401)
    assertNothingHappened()
  })

  it('403 for a token whose account has no profile', async () => {
    expect(await statusOf(run(tokenFor('uid_stranger')))).toBe(403)
    assertNothingHappened()
  })

  it('403 for a role user', async () => {
    expect(await statusOf(run(tokenFor('plain_user')))).toBe(403)
    assertNothingHappened()
  })

  it('403 for an admin whose account is disabled', async () => {
    expect(await statusOf(run(tokenFor('admin_inactive')))).toBe(403)
    assertNothingHappened()
  })

  it('goes through for an active admin', async () => {
    expect(await statusOf(run(tokenFor('admin_active')))).toBe('ok')
  })
})

describe('POST /api/invitations', () => {
  it('records the verified admin, not the body, as inviter and in the audit', async () => {
    withBody({ email: 'New@Gmail.com', role: 'moderator', company: 'STTH', invitedBy: 'someone_else', invitedByName: 'Fake', expiresInDays: 9999 })
    const res = await createHandler(tokenFor('admin_active')) as { data: { id: string } }

    const stored = fake.doc('invitations', res.data.id)!
    expect(stored.email).toBe('new@gmail.com')
    expect(stored.invitedBy).toBe('admin_active')
    expect(stored.invitedByName).toBe('admin_active')
    // expiresInDays from the body is ignored — always 14 days
    const days = (new Date(stored.expiresAt as string).getTime() - Date.now()) / 86_400_000
    expect(days).toBeGreaterThan(13.9)
    expect(days).toBeLessThan(14.1)
    expect(vi.mocked(logActivity).mock.calls[0]![0]).toMatchObject({ action: 'INVITE_USER', performedBy: 'admin_active', performedByEmail: 'admin_active@gmail.com' })
  })

  it('400 for a role outside admin/moderator/user, before writing', async () => {
    withBody({ email: 'new@gmail.com', role: 'owner', company: 'STTH' })
    expect(await statusOf(createHandler(tokenFor('admin_active')))).toBe(400)
    expect(fake.all('invitations')).toHaveLength(0)
  })
})

describe('POST /api/invitations/bulk', () => {
  it('skips a row with an unknown role and records the verified admin on the rest', async () => {
    withBody({
      items: [
        { email: 'a@gmail.com', role: 'user', company: 'STTH' },
        { email: 'b@gmail.com', role: 'root', company: 'STTH' },
      ],
      invitedBy: 'someone_else',
    })
    const res = await bulkHandler(tokenFor('admin_active')) as { data: { created: { email: string, invitedBy: string }[], skipped: { email: string }[] } }

    expect(res.data.created.map(c => c.email)).toEqual(['a@gmail.com'])
    expect(res.data.created[0]!.invitedBy).toBe('admin_active')
    expect(res.data.skipped.map(s => s.email)).toEqual(['b@gmail.com'])
    expect(vi.mocked(logActivity).mock.calls[0]![0]).toMatchObject({ action: 'BULK_INVITE', performedBy: 'admin_active' })
  })
})

describe('PUT /api/invitations/:id', () => {
  beforeEach(() => {
    vi.mocked(getRouterParam).mockReturnValue('inv_1')
  })

  it('cancel writes only the status, whatever else the body carries', async () => {
    seed({ invitations: { inv_1: invitation('inv_1') } })
    withBody({ status: 'cancelled', role: 'admin', email: 'evil@gmail.com', invitationCode: 'mine' })
    await putHandler(tokenFor('admin_active'))

    const stored = fake.doc('invitations', 'inv_1')!
    expect(stored.status).toBe('cancelled')
    expect(stored.role).toBe('moderator')
    expect(stored.email).toBe('invitee@gmail.com')
    expect(stored.invitationCode).toBe('code-inv_1')
    expect(vi.mocked(logActivity).mock.calls[0]![0]).toMatchObject({ action: 'CANCEL_INVITATION', performedBy: 'admin_active' })
  })

  it.each([
    [{ status: 'accepted' }],
    [{ role: 'admin' }],
    [{ status: 'pending' }],
    [{ status: 'pending', resend: 'yes' }],
  ])('400 for a body that is neither cancel nor resend: %j', async (body) => {
    seed({ invitations: { inv_1: invitation('inv_1') } })
    withBody(body)
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(400)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
  })

  it('409 cancelling an invitation that is not pending', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { status: 'accepted' }) } })
    withBody({ status: 'cancelled' })
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(409)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('accepted')
  })

  it('resend issues a new code and a server-set expiry, and mails the new code', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { status: 'cancelled' }) } })
    withBody({ status: 'pending', resend: true, expiresAt: '2199-01-01T00:00:00.000Z' })
    const res = await putHandler(tokenFor('admin_active')) as { emailSent: boolean }

    const stored = fake.doc('invitations', 'inv_1')!
    expect(stored.status).toBe('pending')
    expect(stored.invitationCode).not.toBe('code-inv_1')
    expect(stored.expiresAt).not.toBe('2199-01-01T00:00:00.000Z')
    expect(vi.mocked(sendInvitationEmail).mock.calls[0]![0].invitationCode).toBe(stored.invitationCode)
    expect(res.emailSent).toBe(true)
    expect(vi.mocked(logActivity).mock.calls[0]![0]).toMatchObject({ action: 'RESEND_INVITATION', performedBy: 'admin_active' })
  })

  it('409 resending an accepted invitation', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { status: 'accepted' }) } })
    withBody({ status: 'pending', resend: true })
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(409)
    expect(sendInvitationEmail).not.toHaveBeenCalled()
  })

  it('409 reviving a cancelled invitation while another is pending for the address', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { status: 'cancelled' }), inv_2: invitation('inv_2') } })
    withBody({ status: 'pending', resend: true })
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(409)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('cancelled')
  })
})

describe('POST /api/invitations/reactivate', () => {
  const audits = () => fake.all('audit-log')

  it('reactivates and records the verified admin, ignoring performedBy in the body', async () => {
    withBody({ email: 'gone@gmail.com', role: 'user', company: 'STTH', groups: ['analytics'], performedBy: 'someone_else' })
    await reactivateHandler(tokenFor('admin_active'))

    expect(fake.doc('users', 'gone_user')!.isActive).toBe(true)
    expect(fake.doc('groups', 'analytics')!.members).toEqual(['gone_user'])
    // finance named the uid while the account was off; the new groups[] does not
    expect(fake.doc('groups', 'finance')!.members).toEqual([])
    expect(audits()).toHaveLength(1)
    expect(audits()[0]).toMatchObject({ action: 'REACTIVATE_USER', performedBy: 'admin_active', performedByEmail: 'admin_active@gmail.com' })
    // the audit is committed with the change, never through logActivity afterwards
    expect(logActivity).not.toHaveBeenCalled()
  })

  it('answers with the stored user merged with the update, as before', async () => {
    withBody({ email: 'gone@gmail.com', role: 'moderator', company: 'STSB', firstName: 'ใหม่', lastName: 'ชื่อ' })
    const res = await reactivateHandler(tokenFor('admin_active'))

    expect(res.success).toBe(true)
    expect(res.data).toMatchObject({
      id: 'gone_user', uid: 'gone_user', email: 'gone@gmail.com', isActive: true,
      role: 'moderator', company: 'STSB', firstName: 'ใหม่', lastName: 'ชื่อ',
    })
    expect(fake.doc('users', 'gone_user')).toMatchObject({ isActive: true, role: 'moderator', company: 'STSB', firstName: 'ใหม่', lastName: 'ชื่อ' })
  })

  it('audits before/after like ACTIVATE_USER, keeping the REACTIVATE_USER event', async () => {
    withBody({ email: 'gone@gmail.com', role: 'user', company: 'STTH' })
    await reactivateHandler(tokenFor('admin_active'))

    expect(audits()).toHaveLength(1)
    expect(audits()[0]).toMatchObject({
      action: 'REACTIVATE_USER',
      target: 'gone@gmail.com',
      metadata: { uid: 'gone_user', role: 'user', company: 'STTH', before: false, after: true },
    })
  })

  it('records before: null for a profile that never had isActive', async () => {
    const { isActive: _dropped, ...legacy } = user('legacy_user', 'user', false, { email: 'legacy@gmail.com' })
    seed({ users: { legacy_user: legacy } })
    withBody({ email: 'legacy@gmail.com' })
    await reactivateHandler(tokenFor('admin_active'))

    expect(fake.doc('users', 'legacy_user')!.isActive).toBe(true)
    expect(audits()[0]).toMatchObject({ metadata: { uid: 'legacy_user', before: null, after: true } })
  })

  it('400 for an unknown role, account left disabled', async () => {
    withBody({ email: 'gone@gmail.com', role: 'superadmin', company: 'STTH' })
    expect(await statusOf(reactivateHandler(tokenFor('admin_active')))).toBe(400)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(false)
  })

  it('404 for an account that is already active, with no write and no audit', async () => {
    seed({ users: { on_user: user('on_user', 'user', true, { email: 'on@gmail.com' }) } })
    withBody({ email: 'on@gmail.com', role: 'user', company: 'STTH' })
    expect(await statusOf(reactivateHandler(tokenFor('admin_active')))).toBe(404)
    expect(fake.commits()).toBe(0)
    expect(audits()).toHaveLength(0)
  })

  it('a failed commit leaves the account disabled, the groups untouched and no audit', async () => {
    withBody({ email: 'gone@gmail.com', role: 'user', company: 'STTH', groups: ['analytics'] })
    fake.failNextCommits(1)
    expect(await statusOf(reactivateHandler(tokenFor('admin_active')))).toBe(500)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(false)
    expect(fake.doc('groups', 'analytics')!.members).toEqual([])
    expect(fake.doc('groups', 'finance')!.members).toEqual(['gone_user'])
    expect(audits()).toHaveLength(0)
  })

  it.each([
    { name: 'disabled', change: { isActive: false } },
    { name: 'demoted', change: { role: 'user' } },
  ])('an admin $name while the request is in flight gets 403, with no write or audit', async ({ change }) => {
    withBody({ email: 'gone@gmail.com', role: 'user', company: 'STTH', groups: ['analytics'] })
    // requireActiveAdmin has already passed; the actor changes between the
    // transaction's reads and its commit, so the retry reads the new state
    fake.beforeNextCommit(async () => {
      await fake.db.collection('users').doc('admin_active').update(change)
    })
    expect(await statusOf(reactivateHandler(tokenFor('admin_active')))).toBe(403)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(false)
    expect(fake.doc('groups', 'analytics')!.members).toEqual([])
    expect(audits()).toHaveLength(0)
  })

  it('two concurrent reactivates of the same address: one succeeds, the other 404s, one audit', async () => {
    withBody({ email: 'gone@gmail.com', role: 'user', company: 'STTH', groups: ['analytics'] })
    let second: number | 'ok' | undefined
    // The second request runs to completion between the first one's reads and
    // its commit — both read the account inactive before either wrote
    fake.beforeNextCommit(async () => {
      second = await statusOf(reactivateHandler(tokenFor('admin_other')))
    })
    const first = await statusOf(reactivateHandler(tokenFor('admin_active')))

    expect(second).toBe('ok')
    expect(first).toBe(404)
    expect(fake.doc('users', 'gone_user')!.isActive).toBe(true)
    expect(fake.doc('groups', 'analytics')!.members).toEqual(['gone_user'])
    expect(audits()).toHaveLength(1)
    expect(audits()[0]).toMatchObject({ action: 'REACTIVATE_USER', performedBy: 'admin_other' })
  })

  it('a reactivate racing the status switch finds the account already on: 404, no audit', async () => {
    withBody({ email: 'gone@gmail.com', role: 'user', company: 'STTH' })
    fake.beforeNextCommit(async () => {
      await fake.db.collection('users').doc('gone_user').update({ isActive: true })
    })
    expect(await statusOf(reactivateHandler(tokenFor('admin_active')))).toBe(404)
    expect(audits()).toHaveLength(0)
  })
})

// ── check ───────────────────────────────────────────────────────────────────

describe('GET /api/invitations/check', () => {
  beforeEach(() => seed({ invitations: { inv_1: invitation('inv_1') } }))

  it('401 without a token, and for a token without a verified email', async () => {
    expect(await statusOf(checkHandler(makeEvent(null)))).toBe(401)
    expect(await statusOf(checkHandler(makeEvent({ uid: 'x' })))).toBe(401)
    expect(await statusOf(checkHandler(makeEvent({ uid: 'x', email: 'invitee@gmail.com', emailVerified: false })))).toBe(401)
  })

  it('answers for the token email only, with just the code and status', async () => {
    const res = await checkHandler(tokenFor('uid_new', 'Invitee@gmail.com'))
    expect(res).toEqual({ success: true, found: true, data: { invitationCode: 'code-inv_1', status: 'pending' } })
  })

  it('finds nothing for another caller, whatever the query says', async () => {
    const res = await checkHandler(tokenFor('uid_other', 'other@gmail.com'))
    expect(res.found).toBe(false)
    expect(res.data).toBeNull()
  })
})

// ── verify ──────────────────────────────────────────────────────────────────

describe('GET /api/invitations/verify', () => {
  it('returns only what the accept page shows', async () => {
    seed({ invitations: { inv_1: invitation('inv_1') } })
    vi.stubGlobal('getQuery', vi.fn(() => ({ code: 'code-inv_1' })))
    const res = await verifyHandler(makeEvent(null)) as { data: Record<string, unknown> }
    expect(Object.keys(res.data).sort()).toEqual(['company', 'email', 'message', 'role'])
  })
})

// ── accept ──────────────────────────────────────────────────────────────────

describe('POST /api/invitations/accept', () => {
  type AcceptRes = { success: boolean, error?: string, data?: { user: Record<string, unknown> } }
  const accept = (event: H3Event, body: unknown = { invitationCode: 'code-inv_1' }) => {
    withBody(body)
    return acceptHandler(event) as Promise<AcceptRes>
  }

  beforeEach(() => seed({ invitations: { inv_1: invitation('inv_1') } }))

  it('401 without a token, or with one lacking a verified email', async () => {
    expect(await statusOf(accept(makeEvent(null)))).toBe(401)
    expect(await statusOf(accept(makeEvent({ uid: 'uid_new' })))).toBe(401)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
  })

  it('creates the user under the token uid, mirrors membership, marks accepted, audits once', async () => {
    const res = await accept(tokenFor('uid_new', 'invitee@gmail.com'), {
      invitationCode: 'code-inv_1', uid: 'attacker_uid', email: 'attacker@gmail.com',
    })

    expect(res.success).toBe(true)
    expect(fake.doc('users', 'attacker_uid')).toBeUndefined()
    expect(fake.doc('users', 'uid_new')).toMatchObject({
      email: 'invitee@gmail.com', firstName: 'ทดสอบ', lastName: 'เชิญ', role: 'moderator',
      groups: ['analytics'], assignedFolders: ['folder_a'], isActive: true,
    })
    expect(fake.doc('groups', 'analytics')!.members).toEqual(['uid_new'])
    expect(fake.doc('folders', 'folder_a')!.assignedModerators).toEqual(['uid_new'])
    expect(fake.doc('invitations', 'inv_1')).toMatchObject({ status: 'accepted', acceptedByUid: 'uid_new' })
    expect(logActivity).toHaveBeenCalledTimes(1)
    expect(vi.mocked(logActivity).mock.calls[0]![0]).toMatchObject({ action: 'ACCEPT_INVITATION', performedBy: 'uid_new' })
  })

  it('falls back to the Google name from the token when the invitation has none', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { firstName: '', lastName: '' }) } })
    await accept(tokenFor('uid_new', 'invitee@gmail.com', { name: 'Engineering Control' }))
    expect(fake.doc('users', 'uid_new')).toMatchObject({ firstName: 'Engineering', lastName: 'Control' })
  })

  it('refuses a token for another address, even if the body names the invited one', async () => {
    const res = await accept(tokenFor('uid_new', 'other@gmail.com'), { invitationCode: 'code-inv_1', email: 'invitee@gmail.com' })
    expect(res).toMatchObject({ success: false, error: 'Email mismatch' })
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
  })

  it('marks an expired invitation expired and creates nothing', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { expiresAt: PAST }) } })
    const res = await accept(tokenFor('uid_new', 'invitee@gmail.com'))
    expect(res).toMatchObject({ success: false, error: 'Expired' })
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('expired')
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
    expect(logActivity).not.toHaveBeenCalled()
  })

  it('refuses a cancelled invitation', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { status: 'cancelled' }) } })
    const res = await accept(tokenFor('uid_new', 'invitee@gmail.com'))
    expect(res).toMatchObject({ success: false, error: 'Already processed' })
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
  })

  it('lets only the first of two accepts win', async () => {
    const first = await accept(tokenFor('uid_new', 'invitee@gmail.com'))
    const second = await accept(tokenFor('uid_new', 'invitee@gmail.com'))
    expect(first.success).toBe(true)
    expect(second).toMatchObject({ success: false, error: 'Already processed' })
    expect(logActivity).toHaveBeenCalledTimes(1)
  })

  it('never overwrites an existing profile for the uid', async () => {
    seed({ users: { uid_new: user('uid_new', 'user', true, { email: 'invitee@gmail.com', company: 'OAYT' }) }, invitations: { inv_1: invitation('inv_1') } })
    const res = await accept(tokenFor('uid_new', 'invitee@gmail.com'))
    expect(res).toMatchObject({ success: false, error: 'Profile exists' })
    expect(fake.doc('users', 'uid_new')).toMatchObject({ role: 'user', company: 'OAYT' })
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
  })

  it('refuses when another uid already holds the address', async () => {
    seed({ users: { someone: user('someone', 'user', true, { email: 'invitee@gmail.com' }) }, invitations: { inv_1: invitation('inv_1') } })
    const res = await accept(tokenFor('uid_new', 'invitee@gmail.com'))
    expect(res).toMatchObject({ success: false, error: 'Profile exists' })
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
  })

  it('a failed commit leaves no user, no membership, no accepted status and no audit', async () => {
    fake.failNextCommits()
    expect(await statusOf(accept(tokenFor('uid_new', 'invitee@gmail.com')))).toBe(500)
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
    expect(fake.doc('groups', 'analytics')!.members).toEqual([])
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
    expect(logActivity).not.toHaveBeenCalled()
  })

  it('400 without a code', async () => {
    expect(await statusOf(accept(tokenFor('uid_new', 'invitee@gmail.com'), {}))).toBe(400)
  })
})

// ── concurrency ─────────────────────────────────────────────────────────────
//
// `fake.beforeNextCommit` runs the second request to completion between the
// first one's reads and its commit — the window a real race hits. Firestore
// serializes the two transactions; these pin which one wins and that the loser
// leaves nothing behind: no doc, no mail, no audit.

describe('accept racing accept, cancel and resend', () => {
  const INVITEE = () => tokenFor('uid_new', 'invitee@gmail.com')
  const acceptReq = () => {
    withBody({ invitationCode: 'code-inv_1' })
    return acceptHandler(INVITEE()) as Promise<{ success: boolean, error?: string }>
  }
  const putReq = (body: unknown) => {
    withBody(body)
    return putHandler(tokenFor('admin_active')) as Promise<{ emailSent: boolean }>
  }
  const actions = () => vi.mocked(logActivity).mock.calls.map(c => c[0].action)

  beforeEach(() => {
    seed({ invitations: { inv_1: invitation('inv_1') } })
    vi.mocked(getRouterParam).mockReturnValue('inv_1')
  })

  it('two accepts sent together: one user, one audit, the other is told it is done', async () => {
    const results = await Promise.all([acceptReq(), acceptReq()])
    expect(results.filter(r => r.success)).toHaveLength(1)
    expect(results.find(r => !r.success)).toMatchObject({ error: 'Already processed' })
    expect(fake.all('users').filter(u => u.id === 'uid_new')).toHaveLength(1)
    expect(fake.doc('groups', 'analytics')!.members).toEqual(['uid_new'])
    expect(actions()).toEqual(['ACCEPT_INVITATION'])
  })

  it('a second accept landing inside the first one\'s transaction makes the first retry and refuse', async () => {
    let inner: { success: boolean } | undefined
    fake.beforeNextCommit(async () => { inner = await acceptReq() })
    const outer = await acceptReq()
    expect(inner!.success).toBe(true)
    expect(outer).toMatchObject({ success: false, error: 'Already processed' })
    expect(fake.attempts()).toBe(3) // outer, inner, outer again
    expect(actions()).toEqual(['ACCEPT_INVITATION'])
  })

  it('cancel commits while accept is in flight: accept refuses, no user is created', async () => {
    fake.beforeNextCommit(async () => { await putReq({ status: 'cancelled' }) })
    const res = await acceptReq()
    expect(res).toMatchObject({ success: false, error: 'Already processed' })
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('cancelled')
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
    expect(fake.doc('groups', 'analytics')!.members).toEqual([])
    expect(actions()).toEqual(['CANCEL_INVITATION'])
  })

  it('accept commits while cancel is in flight: cancel gets 409 and writes no audit', async () => {
    fake.beforeNextCommit(async () => { await acceptReq() })
    expect(await statusOf(putReq({ status: 'cancelled' }))).toBe(409)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('accepted')
    expect(fake.doc('users', 'uid_new')).toBeDefined()
    expect(actions()).toEqual(['ACCEPT_INVITATION'])
  })

  it('resend commits while accept is in flight: the old code is dead, no user is created', async () => {
    fake.beforeNextCommit(async () => { await putReq({ status: 'pending', resend: true }) })
    const res = await acceptReq()
    expect(res).toMatchObject({ success: false, error: 'Invitation not found' })
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
    expect(fake.doc('invitations', 'inv_1')!.invitationCode).not.toBe('code-inv_1')
    expect(fake.doc('users', 'uid_new')).toBeUndefined()
    expect(sendInvitationEmail).toHaveBeenCalledTimes(1)
    expect(actions()).toEqual(['RESEND_INVITATION'])
  })

  it('accept commits while resend is in flight: resend gets 409, mails nothing', async () => {
    fake.beforeNextCommit(async () => { await acceptReq() })
    expect(await statusOf(putReq({ status: 'pending', resend: true }))).toBe(409)
    expect(fake.doc('invitations', 'inv_1')).toMatchObject({ status: 'accepted', invitationCode: 'code-inv_1' })
    expect(sendInvitationEmail).not.toHaveBeenCalled()
    expect(actions()).toEqual(['ACCEPT_INVITATION'])
  })
})

describe('PUT resend — checks that run on every resend', () => {
  beforeEach(() => {
    vi.mocked(getRouterParam).mockReturnValue('inv_1')
    withBody({ status: 'pending', resend: true })
  })

  it('409 for a pending invitation past its date while another is pending for the address', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { expiresAt: PAST }), inv_2: invitation('inv_2') } })
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(409)
    expect(fake.doc('invitations', 'inv_1')!.invitationCode).toBe('code-inv_1')
    expect(sendInvitationEmail).not.toHaveBeenCalled()
  })

  it('409 for a still-pending invitation once the address has a profile', async () => {
    seed({ users: { someone: user('someone', 'user', true, { email: 'invitee@gmail.com' }) }, invitations: { inv_1: invitation('inv_1') } })
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(409)
    expect(sendInvitationEmail).not.toHaveBeenCalled()
    expect(logActivity).not.toHaveBeenCalled()
  })

  it('renews a pending invitation past its date when nothing else stands in the way', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { expiresAt: PAST }) } })
    await putHandler(tokenFor('admin_active'))
    expect(new Date(fake.doc('invitations', 'inv_1')!.expiresAt as string).getTime()).toBeGreaterThan(Date.now())
    expect(sendInvitationEmail).toHaveBeenCalledTimes(1)
  })

  it('a failed write sends no mail and writes no audit', async () => {
    seed({ invitations: { inv_1: invitation('inv_1', { status: 'cancelled' }) } })
    fake.failNextCommits()
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(500)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('cancelled')
    expect(sendInvitationEmail).not.toHaveBeenCalled()
    expect(logActivity).not.toHaveBeenCalled()
  })

  it('a failed cancel writes no audit', async () => {
    seed({ invitations: { inv_1: invitation('inv_1') } })
    withBody({ status: 'cancelled' })
    fake.failNextCommits()
    expect(await statusOf(putHandler(tokenFor('admin_active')))).toBe(500)
    expect(fake.doc('invitations', 'inv_1')!.status).toBe('pending')
    expect(logActivity).not.toHaveBeenCalled()
  })
})
