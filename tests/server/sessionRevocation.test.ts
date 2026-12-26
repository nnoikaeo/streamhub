/**
 * Ending a disabled account's sessions: PUT /api/users/:uid/active after its
 * commit, and POST /api/users/:uid/revoke-sessions (PR-1b). Test ids (T4, T33…)
 * are those of the approved PR-1b test matrix.
 *
 * The fake Firestore can store a commit and then report an error, as a real one
 * does when only the answer is lost. Time is vitest's: nothing here waits.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import type { H3Event } from 'h3'
import { createFakeDb, type FakeDb } from './fakeFirestore'
import { revokeUserTokens } from '../../server/utils/firebaseAdmin'
import { isDevRuntime } from '../../server/utils/authRoutes'
import { decideAuthMutation, REQUEST_DEADLINE_MS } from '../../server/utils/sessionRevocation'
import putActive from '../../server/api/users/[uid]/active.put'
import retryRevoke from '../../server/api/users/[uid]/revoke-sessions.post'

let fake: FakeDb
let firestoreMode = true
const getAdminDb = vi.fn(() => fake.db)

vi.mock('../../server/utils/firestoreAdmin', () => ({
  isFirestoreMode: () => firestoreMode,
  getAdminDb: () => getAdminDb(),
}))
vi.mock('../../server/utils/firebaseAdmin', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/firebaseAdmin')>(),
  revokeUserTokens: vi.fn(),
}))
vi.mock('../../server/utils/authRoutes', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/authRoutes')>(),
  isDevRuntime: vi.fn(() => false),
}))

const revoke = vi.mocked(revokeUserTokens)
const sdkError = (code: string) => Object.assign(new Error(`SENTINEL-SDK ${code}`), { code })

const user = (uid: string, role: string, isActive: unknown = true) =>
  ({ uid, email: `${uid}@sentinel.test`, firstName: uid, lastName: '', role, company: 'STTH', groups: [], isActive })

interface Answer {
  status: number
  code?: string
  changed?: boolean
  data?: { uid?: string, isActive?: boolean, updatedAt?: string }
  revoke?: { outcome: string, reason?: string }
  warnings?: string[]
}

/** What the client gets, whether the handler returned or threw */
async function call(
  handler: (event: H3Event) => Promise<unknown>,
  actor: string | null,
  target: string,
  body: unknown = undefined,
  elapsedMs = 0,
): Promise<Answer> {
  vi.mocked(getRouterParam).mockReturnValue(target)
  vi.stubGlobal('readBody', vi.fn(async () => body))
  const auth = actor ? { uid: actor, email: `${actor}@sentinel.test`, emailVerified: true } : undefined
  const event = {
    context: { ...(auth ? { auth } : {}), requestStartedAt: performance.now() - elapsedMs },
    node: { req: {}, res: {} },
  } as unknown as H3Event
  try {
    return { status: 200, ...await handler(event) as object }
  } catch (e: unknown) {
    const { data } = e as { data?: object }
    return { status: getErrorStatus(e) ?? -1, ...data }
  }
}
const put = (target: string, isActive: boolean, actor = 'admin', elapsedMs = 0) =>
  call(putActive, actor, target, { isActive }, elapsedMs)
const retry = (target: string, actor: string | null = 'admin', elapsedMs = 0) =>
  call(retryRevoke, actor, target, undefined, elapsedMs)

const entries = (match: 'account' | 'revoke') =>
  fake.all('audit-log').filter(a => String(a.action).includes('REVOKE') === (match === 'revoke'))

const logged: string[] = []

beforeEach(() => {
  vi.clearAllMocks()
  vi.unstubAllEnvs()
  vi.stubEnv('K_SERVICE', 'server')
  firestoreMode = true
  vi.mocked(isDevRuntime).mockReturnValue(false)
  revoke.mockReset().mockResolvedValue(undefined)
  logged.length = 0
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(a => (a instanceof Error ? `${a.message} ${a.stack}` : typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
    })
  }
  fake = createFakeDb({
    users: {
      admin: user('admin', 'admin'),
      admin2: user('admin2', 'admin'),
      admin_off: user('admin_off', 'admin', false),
      mod: user('mod', 'moderator'),
      plain: user('plain', 'user'),
      off: user('off', 'user', false),
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  // T29 — whatever a case did, no email, SDK message or provider text is logged
  expect(logged.join('\n')).not.toMatch(/SENTINEL|sentinel\.test/)
  vi.restoreAllMocks()
})

describe('PUT: the revoke follows the commit', () => {
  it('T4/T9 — success: outcome in the answer, one account entry, one revoke entry', async () => {
    let atRevoke: unknown
    revoke.mockImplementation(async () => { atRevoke = [fake.doc('users', 'plain')!.isActive, entries('account').length] })
    const res = await put('plain', false)

    expect(res).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' }, warnings: [] })
    // The account and its audit were already stored when the revoke was made
    expect(atRevoke).toEqual([false, 1])
    expect(res.data!.updatedAt).toBe(fake.doc('users', 'plain')!.updatedAt)

    const [entry] = entries('revoke')
    // Exactly these keys: a success has no errorCode, not an undefined one
    expect(Object.keys(entry!).sort()).toEqual(['action', 'id', 'metadata', 'performedBy', 'performedByEmail', 'target', 'timestamp'])
    expect(entry).toMatchObject({ action: 'REVOKE_SESSIONS', performedBy: 'admin', target: 'plain@sentinel.test' })
    expect(entry!.metadata).toStrictEqual({ uid: 'plain', trigger: 'deactivate', outcome: 'revoked' })
  })

  it.each([
    ['auth/insufficient-permission', 'failed'],
    ['app/invalid-credential', 'failed'],
    ['app/network-error', 'unknown'],
    ['app/network-timeout', 'unknown'],
    ['auth/internal-error', 'unknown'],
  ])('T4 — %s: still 200 and off, outcome %s', async (code, outcome) => {
    revoke.mockRejectedValue(sdkError(code))
    const res = await put('plain', false)
    expect(res).toMatchObject({ status: 200, changed: true, revoke: { outcome }, warnings: ['SESSION_REVOKE_FAILED'] })
    expect(fake.doc('users', 'plain')!.isActive).toBe(false)
    expect(entries('revoke')).toMatchObject([{ action: 'REVOKE_SESSIONS_FAILED', metadata: { uid: 'plain', trigger: 'deactivate', outcome, errorCode: code } }])
    // The provider's code is for the audit, not the browser
    expect(JSON.stringify(res)).not.toContain(code)
  })

  it('an error that carries no usable code is recorded as unclassified, never quoted', async () => {
    revoke.mockRejectedValue(sdkError('SENTINEL odd code'))
    expect((await put('plain', false)).revoke).toEqual({ outcome: 'unknown' })
    expect(entries('revoke')[0]!.metadata).toMatchObject({ errorCode: 'unclassified' })
  })

  it('no Auth account: nothing to end, so no warning', async () => {
    revoke.mockRejectedValue(sdkError('auth/user-not-found'))
    expect(await put('plain', false)).toMatchObject({ status: 200, revoke: { outcome: 'auth-user-not-found' }, warnings: [] })
    expect(entries('revoke')).toMatchObject([{ action: 'REVOKE_SESSIONS', metadata: { outcome: 'auth-user-not-found' } }])
  })

  it('T10 — only the audit fails', async () => {
    fake.onSet(async () => { throw sdkError('SENTINEL') })
    expect(await put('plain', false)).toMatchObject({ status: 200, revoke: { outcome: 'revoked' }, warnings: ['AUDIT_WRITE_FAILED'] })
  })

  it('T23 — both fail: both warnings', async () => {
    revoke.mockRejectedValue(sdkError('app/network-error'))
    fake.onSet(async () => { throw sdkError('SENTINEL') })
    expect((await put('plain', false)).warnings).toEqual(['SESSION_REVOKE_FAILED', 'AUDIT_WRITE_FAILED'])
  })

  it('T31 — an admin who turned themself off gets the warning, and cannot retry', async () => {
    revoke.mockRejectedValueOnce(sdkError('app/network-error'))
    expect(await put('admin', false)).toMatchObject({ status: 200, warnings: ['SESSION_REVOKE_FAILED'] })
    expect((await retry('admin')).status).toBe(403)
    expect((await retry('admin', 'admin2')).status).toBe(200)
  })

  it('T34 — a callback that runs again revokes once, after the commit that landed', async () => {
    // Something else on the target changes between the reads and the commit
    fake.beforeNextCommit(async () => { await fake.db.collection('users').doc('plain').update({ company: 'OTHER' }) })
    let committed = 0
    revoke.mockImplementation(async () => { committed = entries('account').length })
    const res = await put('plain', false)
    expect(res).toMatchObject({ status: 200, changed: true })
    expect(fake.attempts()).toBe(2)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(committed).toBe(1)
    expect(entries('account')).toHaveLength(1)
  })
})

describe('time', () => {
  const never = () => new Promise<never>(() => {})

  it('T25 — a revoke that answers after its 8 s: unknown, and the late answer changes nothing', async () => {
    vi.useFakeTimers()
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    revoke.mockImplementation(() => new Promise((_, reject) => { setTimeout(() => reject(sdkError('SENTINEL')), 20_000) }))
    const pending = put('plain', false)
    await vi.advanceTimersByTimeAsync(7_900)
    expect(entries('revoke')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(200)
    const res = await pending
    expect(res).toMatchObject({ status: 200, revoke: { outcome: 'unknown' }, warnings: ['SESSION_REVOKE_FAILED'] })
    const before = structuredClone(fake.all('audit-log'))
    await vi.advanceTimersByTimeAsync(30_000)
    vi.useRealTimers()
    await new Promise(r => setTimeout(r, 0))
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    expect(fake.all('audit-log')).toEqual(before)
  })

  it('T43 — an audit retried after a first write of unknown outcome lands on the same id, however late the first is', async () => {
    vi.useFakeTimers()
    const ids: string[] = []
    fake.onSet(async (_name, id, apply) => {
      ids.push(id)
      // The first write hangs past its share of the budget, then lands after all
      if (ids.length === 1) await new Promise(r => setTimeout(r, 9_000))
      apply()
    })
    const pending = put('plain', false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await pending).toMatchObject({ status: 200, warnings: [] })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ids).toHaveLength(2)
    expect(ids[0]).toBe(ids[1])
    expect(entries('revoke')).toHaveLength(1)
  })

  it('an audit that never answers is given up on within 5 s', async () => {
    vi.useFakeTimers()
    fake.onSet(never)
    const pending = put('plain', false)
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await pending).warnings).toEqual(['AUDIT_WRITE_FAILED'])
  })

  /** Moves the request's clock on, as a slow commit would */
  const slowCommit = (ms: number) => {
    vi.useFakeTimers()
    fake.beforeNextCommit(async () => { vi.advanceTimersByTime(ms) })
  }

  it('T44 — too little time after the commit: not attempted, but never reported as a failed change', async () => {
    slowCommit(REQUEST_DEADLINE_MS - 7_500)
    const res = await put('plain', false)
    expect(res).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'not-attempted', reason: 'deadline' }, warnings: ['SESSION_REVOKE_FAILED'] })
    expect(revoke).not.toHaveBeenCalled()
    expect(fake.doc('users', 'plain')!.isActive).toBe(false)
    expect(entries('revoke')).toMatchObject([{ action: 'REVOKE_SESSIONS_FAILED', metadata: { outcome: 'not-attempted', reason: 'deadline' } }])
  })

  it('T44 — past the deadline altogether: 200 with both warnings', async () => {
    slowCommit(REQUEST_DEADLINE_MS + 1_000)
    expect(await put('plain', false)).toMatchObject({ status: 200, changed: true, warnings: ['SESSION_REVOKE_FAILED', 'AUDIT_WRITE_FAILED'] })
    expect(revoke).not.toHaveBeenCalled()
  })

  it.each([true, false])('T46 — under 30 s left before the transaction (isActive %s): 503, nothing touched', async (wanted) => {
    vi.useFakeTimers()
    const target = wanted ? 'off' : 'plain'
    expect(await put(target, wanted, 'admin', 20_001)).toMatchObject({ status: 503, code: 'REQUEST_DEADLINE_EXCEEDED' })
    expect(fake.attempts()).toBe(0)
    expect(fake.commits()).toBe(0)
    expect(fake.all('audit-log')).toHaveLength(0)
    expect(revoke).not.toHaveBeenCalled()
    // Exactly 30 s left is enough
    expect((await put(target, wanted, 'admin', 20_000)).status).toBe(200)
  })

  it('T46 — retry: under 15 s left is 503 with no revoke; more is enough', async () => {
    expect(await retry('off', 'admin', 35_001)).toMatchObject({ status: 503, code: 'REQUEST_DEADLINE_EXCEEDED' })
    expect(revoke).not.toHaveBeenCalled()
    expect((await retry('off', 'admin', 34_000)).status).toBe(200)
  })

  it('retry: reads that never answer end in 503, not in a revoke', async () => {
    vi.useFakeTimers()
    getAdminDb.mockReturnValueOnce(fake.db).mockReturnValueOnce({ ...fake.db, runTransaction: never })
    const pending = retry('off')
    await vi.advanceTimersByTimeAsync(35_000)
    expect(await pending).toMatchObject({ status: 503, code: 'REQUEST_DEADLINE_EXCEEDED' })
    expect(revoke).not.toHaveBeenCalled()
  })
})

describe('a commit whose answer was lost', () => {
  const UNAVAILABLE = 14

  it.each([1, 2, 4, 13, 14])('T45 — applied, then gRPC %i: found by its own entry, revoked once', async (code) => {
    fake.nextCommits({ code, applied: true })
    const res = await put('plain', false)
    expect(res).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' }, warnings: [] })
    expect(res.data!.updatedAt).toBe(fake.doc('users', 'plain')!.updatedAt)
    expect(fake.attempts()).toBe(2)
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(entries('account')).toHaveLength(1)
  })

  it('T45 — an admin turning themself off is not told 403 by their own change', async () => {
    fake.nextCommits({ code: UNAVAILABLE, applied: true })
    expect(await put('admin', false)).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' } })
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(entries('account')).toHaveLength(1)
  })

  it('T45 — activating: confirmed the same way, and still no revoke', async () => {
    fake.nextCommits({ code: UNAVAILABLE, applied: true })
    expect(await put('off', true)).toMatchObject({ status: 200, changed: true })
    expect(entries('account')).toHaveLength(1)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('applied on the last attempt: confirmed by the read that follows', async () => {
    fake.nextCommits(...[1, 2, 3, 4].map(() => ({ code: UNAVAILABLE })), { code: UNAVAILABLE, applied: true })
    expect(await put('plain', false)).toMatchObject({ status: 200, changed: true, revoke: { outcome: 'revoked' } })
    expect(fake.attempts()).toBe(5)
    expect(entries('account')).toHaveLength(1)
  })

  it('a resent create that finds its own entry (ALREADY_EXISTS) is confirmed too', async () => {
    fake.nextCommits({ code: 6, applied: true })
    expect(await put('plain', false)).toMatchObject({ status: 200, changed: true })
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('R4 — the target was turned back on before the callback ran again: the change is confirmed, its new sessions are left alone', async () => {
    fake.nextCommits({
      code: UNAVAILABLE,
      applied: true,
      then: async () => { await fake.db.collection('users').doc('plain').update({ isActive: true }) },
    })
    expect(await put('plain', false)).toMatchObject({
      status: 200, changed: true, revoke: { outcome: 'not-attempted', reason: 'account-reactivated' }, warnings: ['SESSION_REVOKE_FAILED'],
    })
    expect(revoke).not.toHaveBeenCalled()
    // Not turned off a second time
    expect(fake.doc('users', 'plain')!.isActive).toBe(true)
    expect(entries('account')).toHaveLength(1)
  })

  it('R5 — not applied: the rerun checks actor and target as usual', async () => {
    fake.nextCommits({ code: UNAVAILABLE })
    expect(await put('plain', false)).toMatchObject({ status: 200, changed: true })
    expect(revoke).toHaveBeenCalledTimes(1)
    expect(entries('account')).toHaveLength(1)

    fake.nextCommits({ code: UNAVAILABLE, then: async () => { await fake.db.collection('users').doc('admin').update({ isActive: false }) } })
    revoke.mockClear()
    expect((await put('mod', false)).status).toBe(403)
    expect(fake.doc('users', 'mod')!.isActive).toBe(true)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('T47 — never confirmed: 503 COMMIT_OUTCOME_UNKNOWN, no revoke', async () => {
    fake.nextCommits(...Array.from({ length: 5 }, () => ({ code: UNAVAILABLE })))
    expect(await put('plain', false)).toEqual({ status: 503, code: 'COMMIT_OUTCOME_UNKNOWN' })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('T33 — five definite conflicts are a plain 500, not "unknown"', async () => {
    fake.nextCommits(...Array.from({ length: 5 }, () => ({ code: 10 })))
    const res = await put('plain', false)
    expect(res).toEqual({ status: 500 })
    expect(fake.doc('users', 'plain')!.isActive).toBe(true)
    expect(revoke).not.toHaveBeenCalled()
  })

  it.each([
    ['another actor', { performedBy: 'admin2' }],
    ['another action', { action: 'ACTIVATE_USER' }],
    ['another target', { metadata: { uid: 'mod', before: true, after: false } }],
    ['another status', { metadata: { uid: 'plain', before: true, after: true } }],
    ['no metadata', { metadata: null }],
  ])('R2 — an entry under our id that names %s is not our commit', async (_name, change) => {
    fake.nextCommits({
      code: UNAVAILABLE,
      applied: true,
      then: async () => {
        const [entry] = fake.all('audit-log')
        await fake.db.collection('audit-log').doc(entry!.id).update(change)
      },
    })
    expect(await put('plain', false)).toEqual({ status: 503, code: 'COMMIT_OUTCOME_UNKNOWN' })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('R3 — the entry cannot be read: unknown, whatever was stored', async () => {
    fake.nextCommits({ code: UNAVAILABLE, applied: true })
    fake.onRead((name) => { if (name === 'audit-log') throw Object.assign(new Error('SENTINEL'), { code: 7 }) })
    expect(await put('plain', false)).toEqual({ status: 503, code: 'COMMIT_OUTCOME_UNKNOWN' })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('no time to run the callback again, and no entry: stops without writing', async () => {
    vi.useFakeTimers()
    fake.nextCommits({ code: UNAVAILABLE, then: async () => { vi.advanceTimersByTime(36_000) } })
    expect(await put('plain', false)).toEqual({ status: 503, code: 'COMMIT_OUTCOME_UNKNOWN' })
    expect(fake.doc('users', 'plain')!.isActive).toBe(true)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('an entry that already exists under the id is never overwritten', () => {
    const source = readFileSync(new URL('../../server/api/users/[uid]/active.put.ts', import.meta.url), 'utf8')
    expect(source).toContain('tx.create(auditRef')
    expect(source).not.toMatch(/tx\.set\(/)
  })
})

describe('POST revoke-sessions', () => {
  it.each([
    ['nobody signed in', null, 401],
    ['a token with no profile', 'stranger', 403],
    ['a user', 'plain', 403],
    ['a moderator', 'mod', 403],
    ['a disabled admin', 'admin_off', 403],
  ])('T5 — %s is refused', async (_name, actor, status) => {
    expect((await retry('off', actor)).status).toBe(status)
    expect(revoke).not.toHaveBeenCalled()
    expect(fake.all('audit-log')).toHaveLength(0)
  })

  it('T7/T8 — an active admin: revoked and audited, every time it is asked', async () => {
    expect(await retry('off')).toEqual({ status: 200, success: true, data: { uid: 'off' }, revoke: { outcome: 'revoked' }, warnings: [] })
    await Promise.all([retry('off'), retry('off', 'admin2')])
    expect(revoke.mock.calls).toEqual([['off'], ['off'], ['off']])
    expect(entries('revoke')).toHaveLength(3)
    expect(entries('revoke')[0]!.metadata).toStrictEqual({ uid: 'off', trigger: 'retry', outcome: 'revoked' })
    // The account itself is not touched
    expect(fake.doc('users', 'off')).toEqual(user('off', 'user', false))
  })

  it.each([['true', true], ['missing', undefined], ['null', null], ['"false"', 'false'], ['0', 0]])(
    'T6/T28 — isActive %s is not disabled: 409, no revoke', async (_name, value) => {
      const { isActive: _drop, ...rest } = user('off', 'user')
      await fake.db.collection('users').doc('off').set(value === undefined ? rest : { ...rest, isActive: value })
      expect(await retry('off')).toEqual({ status: 409, code: 'ACCOUNT_NOT_DISABLED' })
      expect(revoke).not.toHaveBeenCalled()
      expect(fake.all('audit-log')).toHaveLength(0)
    })

  it('T38 — after the account is turned back on: 409, and nothing is revoked', async () => {
    await put('plain', false)
    await put('plain', true)
    revoke.mockClear()
    expect(await retry('plain')).toMatchObject({ status: 409 })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('T24 — turned on before the read: 409. Turned on after it: revoked anyway, the accepted race', async () => {
    fake.onRead((name, id) => {
      // Between requireActiveAdmin and the target read: the read must see it
      if (id === 'admin') { fake.onRead(null); void fake.db.collection('users').doc('off').update({ isActive: true }) }
      void name
    })
    expect((await retry('off')).status).toBe(409)
    expect(revoke).not.toHaveBeenCalled()

    await fake.db.collection('users').doc('off').update({ isActive: false })
    revoke.mockImplementationOnce(async () => { await fake.db.collection('users').doc('off').update({ isActive: true }) })
    expect((await retry('off')).status).toBe(200)
    expect(revoke).toHaveBeenCalledTimes(1)
  })

  it('an admin disabled after the first check is refused by the second', async () => {
    getAdminDb.mockReturnValueOnce(fake.db).mockImplementationOnce(() => {
      void fake.db.collection('users').doc('admin').update({ isActive: false })
      return fake.db
    })
    expect((await retry('off')).status).toBe(403)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('400 and 404', async () => {
    for (const bad of ['', 'a/b', 'x'.repeat(129)]) expect((await retry(bad)).status).toBe(400)
    expect((await retry('nobody')).status).toBe(404)
    expect(revoke).not.toHaveBeenCalled()
  })

  it('T39 — no Auth account: 200, and the audit says so', async () => {
    revoke.mockRejectedValue(sdkError('auth/user-not-found'))
    expect(await retry('off')).toMatchObject({ status: 200, revoke: { outcome: 'auth-user-not-found' }, warnings: [] })
    expect(entries('revoke')).toMatchObject([{ action: 'REVOKE_SESSIONS', metadata: { trigger: 'retry', outcome: 'auth-user-not-found' } }])
  })

  it.each([['auth/insufficient-permission', 'failed'], ['app/network-error', 'unknown']])(
    '%s: 503 SESSION_REVOKE_FAILED with the outcome', async (code, outcome) => {
      revoke.mockRejectedValue(sdkError(code))
      expect(await retry('off')).toEqual({ status: 503, code: 'SESSION_REVOKE_FAILED', revoke: { outcome }, warnings: ['SESSION_REVOKE_FAILED'] })
      expect(entries('revoke')).toHaveLength(1)
    })

  it('T40 — revoke and audit both fail: 503 says both', async () => {
    revoke.mockRejectedValue(sdkError('app/network-error'))
    fake.onSet(async () => { throw sdkError('SENTINEL') })
    expect(await retry('off')).toEqual({
      status: 503, code: 'SESSION_REVOKE_FAILED', revoke: { outcome: 'unknown' }, warnings: ['SESSION_REVOKE_FAILED', 'AUDIT_WRITE_FAILED'],
    })
  })

  it('only the audit fails: 200 with the warning', async () => {
    fake.onSet(async () => { throw sdkError('SENTINEL') })
    expect(await retry('off')).toMatchObject({ status: 200, warnings: ['AUDIT_WRITE_FAILED'] })
  })

  it('a Firestore error is 500 and quotes nothing', async () => {
    getAdminDb.mockReturnValueOnce(fake.db).mockReturnValueOnce({ ...fake.db, runTransaction: async () => { throw sdkError('SENTINEL') } })
    expect(await retry('off')).toEqual({ status: 500 })
  })
})

describe('where Auth accounts may be changed', () => {
  const nothingHappened = () => {
    expect(fake.commits()).toBe(0)
    expect(fake.all('audit-log')).toHaveLength(0)
    expect(revoke).not.toHaveBeenCalled()
  }
  const disabled = { status: 503, code: 'AUTH_MUTATION_DISABLED' }

  it('T20/T21 — JSON mode: both routes refuse before Firestore is opened', async () => {
    firestoreMode = false
    expect(await put('plain', false)).toEqual(disabled)
    expect(await put('off', true)).toEqual(disabled)
    expect(await retry('off')).toEqual(disabled)
    expect(getAdminDb).not.toHaveBeenCalled()
    nothingHappened()
  })

  it.each([
    ['dev on a real backend', true, {}],
    ['dev on a real backend with K_SERVICE set by hand', true, { K_SERVICE: 'server' }],
    ['a production build run by hand', false, {}],
    ['half an emulator setup', true, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080' }],
    ['emulators outside dev', false, { K_SERVICE: 'server', NUXT_PUBLIC_USE_EMULATORS: 'true', GCLOUD_PROJECT: 'demo-x', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' }],
  ])('T51 — %s: turning off and retrying are refused, with nothing written', async (_name, dev, env) => {
    vi.unstubAllEnvs()
    for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v)
    vi.mocked(isDevRuntime).mockReturnValue(dev)
    expect(await put('plain', false)).toEqual(disabled)
    expect(await retry('off')).toEqual(disabled)
    nothingHappened()
    // Turning an account on changes no Auth account, and works as before
    expect(await put('off', true)).toMatchObject({ status: 200, changed: true })
    expect(revoke).not.toHaveBeenCalled()
  })

  it('both emulators in dev: allowed', async () => {
    vi.unstubAllEnvs()
    for (const [k, v] of Object.entries({ NUXT_PUBLIC_USE_EMULATORS: 'true', GCLOUD_PROJECT: 'demo-x', FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099' })) vi.stubEnv(k, v)
    vi.mocked(isDevRuntime).mockReturnValue(true)
    expect(await put('plain', false)).toMatchObject({ status: 200, revoke: { outcome: 'revoked' } })
  })

  it('the rule, every combination', () => {
    const allowed: string[] = []
    for (const dev of [true, false])
      for (const firestoreMode of [true, false])
        for (const emulator of ['off', 'emulator', 'refuse'] as const)
          for (const runtimeIndicator of [true, false])
            if (decideAuthMutation({ dev, firestoreMode, emulator, runtimeIndicator })) allowed.push(`${dev ? 'dev' : 'build'} ${firestoreMode ? 'firestore' : 'json'} ${emulator} ${runtimeIndicator}`)
    expect(allowed).toEqual(['dev firestore emulator true', 'dev firestore emulator false', 'build firestore off true'])
  })
})
