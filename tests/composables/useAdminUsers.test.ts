/**
 * What /admin/users tells an admin about a disabled account's sessions (T11),
 * and that the list is reloaded whatever the server answered.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { effectScope, ref } from 'vue'
import { sessionErrorNotice, sessionNotice, useAdminUsers, RELOAD_BUDGET_MS, type SessionReport } from '../../app/composables/useAdminUsers'

interface Row { uid: string, isActive?: boolean, role?: string, firstName?: string }
const items = ref<Row[]>([])
/** What the server holds, read past Firestore's cache */
let server: Row[] = []
const fromServer = vi.fn(async () => ({ docs: server.map(u => ({ id: u.uid, data: () => u })) }))
vi.mock('firebase/firestore', () => ({ collection: () => ({}), getDocsFromServer: () => fromServer() }))
vi.stubGlobal('useNuxtApp', () => ({ $firebase: { db: {} } }))
/** As resource.fetch: a list that loads is a new array */
const reload = vi.fn(async () => { items.value = [{ uid: 'me' }] })
const update = vi.fn(async () => {})
vi.mock('../../app/composables/useAdminResource', () => ({ useAdminResource: () => ({ fetch: reload, update, items }) }))
const $fetch = vi.fn()
vi.stubGlobal('$fetch', $fetch)
vi.stubGlobal('useAuth', () => ({ getIdToken: async () => 'token' }))
let isFirestore = true
vi.stubGlobal('useServiceMode', () => ({ isFirestore }))

beforeEach(() => { vi.clearAllMocks(); isFirestore = true; items.value = [{ uid: 'me' }]; server = [{ uid: 'me' }] })

const failed = 'SESSION_REVOKE_FAILED' as const
const audit = 'AUDIT_WRITE_FAILED' as const
const report = (outcome: NonNullable<SessionReport['revoke']>['outcome'], ...warnings: SessionReport['warnings'] & object): SessionReport => ({ revoke: { outcome }, warnings })
/** As ofetch raises it: the body of a thrown h3 error, whose fields sit under `data` */
const thrown = (statusCode: number, data?: object) => Object.assign(new Error('x'), { statusCode, data: { statusCode, data } })

describe('sessionNotice — the request answered', () => {
  it('nothing to say when all went well, or when nothing was revoked', () => {
    expect(sessionNotice(report('revoked'), 'A')).toBeNull()
    expect(sessionNotice({}, 'A')).toBeNull()
  })

  it('each outcome has its own title; only the ones worth repeating offer it', () => {
    const notices = [
      sessionNotice(report('failed', failed), 'A')!,
      sessionNotice(report('unknown', failed), 'A')!,
      sessionNotice(report('not-attempted', failed), 'A')!,
      sessionNotice({ revoke: { outcome: 'not-attempted', reason: 'account-reactivated' }, warnings: [failed] }, 'A')!,
      sessionNotice(report('auth-user-not-found'), 'A')!,
      sessionNotice(report('revoked', audit), 'A')!,
    ]
    expect(new Set(notices.map(n => n.title)).size).toBe(6)
    expect(notices.map(n => n.canRetry)).toEqual([true, true, true, false, false, false])
    // The recovery rule goes with every one that can be retried
    for (const n of notices.slice(0, 3)) {
      expect(n.message).toContain('ปิดใช้งานแล้ว')
      expect(n.message).toContain('ก่อนเปิดบัญชีกลับ')
    }
  })

  it('both warnings at once: both are said', () => {
    const n = sessionNotice(report('failed', failed, audit), 'A')!
    expect(n.message).toContain('ยกเลิก session ไม่สำเร็จ')
    expect(n.message).toContain('audit')
  })

  it('an admin who turned themself off is sent to another admin, not to a button that answers 403', () => {
    const n = sessionNotice(report('failed', failed), 'A', true)!
    expect(n.canRetry).toBe(false)
    expect(n.message).toContain('ผู้ดูแลคนอื่น')
  })
})

describe('sessionErrorNotice — the request failed', () => {
  it('SESSION_REVOKE_FAILED: the notice of its outcome', () => {
    const e = thrown(503, { code: failed, revoke: { outcome: 'unknown' }, warnings: [failed, audit] })
    expect(sessionErrorNotice(e, 'revoke', 'A')).toEqual(sessionNotice(report('unknown', failed, audit), 'A'))
  })

  it('codes: own titles, retry only for a revoke that did not start', () => {
    const codes = ['ACCOUNT_NOT_DISABLED', 'REQUEST_DEADLINE_EXCEEDED', 'AUTH_CHECK_UNAVAILABLE', 'AUTH_MUTATION_DISABLED', 'COMMIT_OUTCOME_UNKNOWN']
    const of = (action: 'status' | 'revoke') => codes.map(code => sessionErrorNotice(thrown(code === 'ACCOUNT_NOT_DISABLED' ? 409 : 503, { code }), action, 'A')!)
    expect(new Set(of('status').map(n => n.title)).size).toBe(5)
    expect(of('status').map(n => n.canRetry)).toEqual([false, false, false, false, false])
    expect(of('revoke').slice(0, 4).map(n => n.canRetry)).toEqual([false, true, true, false])
  })

  it('reads the flat body of the auth middleware too', () => {
    const e = Object.assign(new Error('x'), { statusCode: 503, data: { code: 'AUTH_CHECK_UNAVAILABLE' } })
    expect(sessionErrorNotice(e, 'status', 'A')!.message).toContain('ยังไม่มีการเปลี่ยนแปลง')
  })

  it.each([['no answer at all', new Error('network')], ['a platform 504', thrown(504)], ['a bare 500', thrown(500)]])(
    '%s: not known, never "failed"', (_n, error) => {
      const n = sessionErrorNotice(error, 'status', 'A')!
      expect(n.title).toContain('ยังไม่ทราบผล')
      expect(n.message).toContain('โหลดรายการล่าสุด')
    })

  it('a plain refusal is left to the toast', () => {
    for (const status of [400, 401, 403, 404]) expect(sessionErrorNotice(thrown(status), 'status', 'A')).toBeNull()
  })
})

describe('setUserActive / revokeSessions', () => {
  it('returns the report, then reloads', async () => {
    $fetch.mockResolvedValue(report('unknown', failed))
    expect(await useAdminUsers().setUserActive('u/1', false)).toEqual(report('unknown', failed))
    expect($fetch).toHaveBeenCalledWith('/api/users/u%2F1/active', { method: 'PUT', headers: { Authorization: 'Bearer token' }, body: { isActive: false } })
    await useAdminUsers().revokeSessions('u1')
    expect($fetch).toHaveBeenLastCalledWith('/api/users/u1/revoke-sessions', { method: 'POST', headers: { Authorization: 'Bearer token' }, body: undefined })
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('reloads after an error as well: the change may have been saved', async () => {
    $fetch.mockRejectedValue(thrown(503, { code: 'COMMIT_OUTCOME_UNKNOWN' }))
    await expect(useAdminUsers().setUserActive('u', false)).rejects.toMatchObject({ statusCode: 503 })
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('a reload that fails does not hide the result', async () => {
    $fetch.mockResolvedValue(report('revoked'))
    reload.mockRejectedValueOnce(new Error('offline'))
    expect(await useAdminUsers().setUserActive('u', false)).toEqual(report('revoked'))
  })

  it('JSON mode keeps to the mock route', async () => {
    isFirestore = false
    expect(await useAdminUsers().setUserActive('u', false)).toEqual({})
    expect(update).toHaveBeenCalledWith('u', { isActive: false })
    expect($fetch).not.toHaveBeenCalled()
  })
})

describe('F133 — the answer, and whether the list was loaded after it', () => {
  const offline = () => reload.mockRejectedValueOnce(new Error('offline'))
  const claimsLoaded = /โหลดรายการล่าสุดให้แล้ว/
  const saysStale = /โหลดรายการล่าสุดไม่ได้/

  it('T57 — the change was saved, the reload failed: same report, list marked', async () => {
    const u = useAdminUsers()
    $fetch.mockResolvedValue(report('revoked'))
    offline()
    expect(await u.setUserActive('u', false)).toEqual(report('revoked'))
    expect(u.listStale.value).toBe(true)
    // Nothing went wrong with the account, so there is no dialog: the page keeps its own notice
    expect(sessionNotice(report('revoked'), 'A', false, true)).toBeNull()
  })

  it.each([[true], [false]])('T58 — COMMIT_OUTCOME_UNKNOWN, reload worked: %s', async (works) => {
    const u = useAdminUsers()
    $fetch.mockRejectedValue(thrown(503, { code: 'COMMIT_OUTCOME_UNKNOWN' }))
    if (!works) offline()
    const error = await u.setUserActive('u', false).catch((e: unknown) => e)
    expect(u.listStale.value).toBe(!works)
    const n = sessionErrorNotice(error, 'status', 'A', false, u.listStale.value)!
    expect(n.title).toContain('ยังไม่ทราบผล')
    expect(claimsLoaded.test(n.message)).toBe(works)
    expect(saysStale.test(n.message)).toBe(!works)
  })

  it('T59 — 409 and a failed reload', async () => {
    const u = useAdminUsers()
    $fetch.mockRejectedValue(thrown(409, { code: 'ACCOUNT_NOT_DISABLED' }))
    offline()
    const error = await u.revokeSessions('u').catch((e: unknown) => e)
    const n = sessionErrorNotice(error, 'revoke', 'A', false, u.listStale.value)!
    expect(n.title).toBe('บัญชีไม่ได้ปิดใช้งานอยู่')
    expect(n.message).not.toMatch(claimsLoaded)
    expect(n.message).toMatch(saysStale)
  })

  it('T60 — revoke, audit and reload all fail: every one is told, and how to recover', async () => {
    const u = useAdminUsers()
    $fetch.mockResolvedValue(report('failed', failed, audit))
    offline()
    const answer = (await u.setUserActive('u', false))!
    expect(answer.warnings).toEqual([failed, audit])
    const fresh = sessionNotice(answer, 'A')!
    const n = sessionNotice(answer, 'A', false, u.listStale.value)!
    expect(n).toMatchObject({ title: fresh.title, canRetry: true })
    expect(n.message.startsWith(fresh.message)).toBe(true)
    expect(n.message).toMatch(/audit[\s\S]*โหลดรายการล่าสุดไม่ได้/)
    expect(n.message).toContain('ต้องยกเลิก session ให้สำเร็จก่อนเปิดบัญชีกลับ')
  })

  it('T61 — only a reload checked against the server clears the mark', async () => {
    const u = useAdminUsers()
    $fetch.mockResolvedValue(report('revoked'))
    offline(); await u.setUserActive('u', false)
    offline()
    expect(await u.reloadUsers()).toBe(false)
    expect(u.listStale.value).toBe(true)
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)

    offline(); await u.setUserActive('u', false)
    expect(u.listStale.value).toBe(true)
    // T69 — another caller loads a new array: nobody checked it, even if it is right
    await u.fetchUsers()
    expect(u.listStale.value).toBe(true)
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
    // Reloading never sends the change again
    expect($fetch).toHaveBeenCalledTimes(2)
  })

  it('a 403 that resource.fetch swallows, leaving an empty list, is not a reload', async () => {
    const u = useAdminUsers()
    $fetch.mockResolvedValue(report('revoked'))
    reload.mockImplementationOnce(async () => { items.value = [] })
    await u.setUserActive('u', false)
    expect(u.listStale.value).toBe(true)
  })

  it('offline, Firestore answers from its cache without an error: not a reload', async () => {
    const u = useAdminUsers()
    $fetch.mockResolvedValue(report('revoked'))
    fromServer.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }))
    await u.setUserActive('u', false)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(u.listStale.value).toBe(true)
  })

  it.each([
    ['another status', [{ uid: 'me', isActive: false }]],
    ['a missing status', [{ uid: 'me' }]],
    ['another account', [{ uid: 'other', isActive: true }]],
    ['one account more', [{ uid: 'me', isActive: true }, { uid: 'new', isActive: true }]],
  ])('the server holds %s: the list on screen is not the latest', async (_n, rows: Row[]) => {
    const u = useAdminUsers()
    reload.mockImplementation(async () => { items.value = [{ uid: 'me', isActive: true }] })
    server = rows
    expect(await u.reloadUsers()).toBe(false)
    expect(u.listStale.value).toBe(true)
    server = [{ uid: 'me', isActive: true }]
    expect(await u.reloadUsers()).toBe(true)
    reload.mockImplementation(async () => { items.value = [{ uid: 'me' }] })
  })

  it('JSON mode has no Firestore to ask', async () => {
    isFirestore = false
    expect(await useAdminUsers().reloadUsers()).toBe(true)
    expect(fromServer).not.toHaveBeenCalled()
    // The mock route's 403: resolved, with nothing in it
    reload.mockImplementationOnce(async () => { items.value = [] })
    expect(await useAdminUsers().reloadUsers()).toBe(false)
  })

  it('an account turned back on by somebody else: says so, and that the table may not', () => {
    const n = sessionNotice({ revoke: { outcome: 'not-attempted', reason: 'account-reactivated' }, warnings: [failed] }, 'A', false, true)!
    expect(n.title).toBe('บัญชีถูกเปิดกลับแล้ว')
    expect(n.message).toMatch(saysStale)
  })

  it('an admin who may have turned themself off is sent to another admin', () => {
    const e = thrown(503, { code: 'COMMIT_OUTCOME_UNKNOWN' })
    for (const stale of [true, false]) {
      expect(sessionErrorNotice(e, 'status', 'A', true, stale)!.message).toContain('ผู้ดูแลคนอื่น')
      expect(sessionErrorNotice(e, 'status', 'A', false, stale)!.message).not.toContain('ผู้ดูแลคนอื่น')
    }
  })

  it('no notice says the list was loaded when it was not', () => {
    const codes = ['ACCOUNT_NOT_DISABLED', 'REQUEST_DEADLINE_EXCEEDED', 'AUTH_CHECK_UNAVAILABLE', 'AUTH_MUTATION_DISABLED', 'COMMIT_OUTCOME_UNKNOWN', failed]
    for (const code of codes) for (const action of ['status', 'revoke'] as const) {
      const status = code === 'ACCOUNT_NOT_DISABLED' ? 409 : 503
      const n = sessionErrorNotice(thrown(status, { code }), action, 'A', false, true)!
      expect(n.message).not.toMatch(claimsLoaded)
      if (code !== 'AUTH_MUTATION_DISABLED') expect(n.message).toMatch(saysStale)
    }
  })
})

describe('F133 — a list that lands late', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  const on: Row = { uid: 'u', isActive: true }, off: Row = { uid: 'u', isActive: false }
  const tick = () => vi.advanceTimersByTimeAsync(0)
  const giveUp = () => vi.advanceTimersByTimeAsync(RELOAD_BUDGET_MS)

  /** The next resource.fetch waits: `land` writes these rows as it resolves, `fail` rejects */
  const holdList = () => {
    let land!: (rows: Row[]) => void, fail!: () => void
    reload.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      land = (rows) => { items.value = rows; resolve() }
      fail = () => reject(new Error('late'))
    }))
    return { land: async (rows: Row[]) => { land(rows); await tick() }, fail: async () => { fail(); await tick() } }
  }
  /** The next resource.fetch loads these rows at once */
  const loads = (rows: Row[]) => reload.mockImplementationOnce(async () => { items.value = rows })
  const unavailable = () => fromServer.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'unavailable' }))

  /** Reload A gives up; reload B is verified. Returns A, still to land. */
  const aThenB = async (rows: Row[]) => {
    const u = useAdminUsers()
    server = rows
    const a = holdList(), first = u.reloadUsers()
    await giveUp()
    expect(await first).toBe(false)
    loads(rows)
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
    return { u, a }
  }

  it.each([['the old rows', [on]], ['rows that happen to be right', [off]], ['nothing (403)', []]])(
    'T66 — the server read fails first, then the list lands with %s: still marked', async (_n, rows: Row[]) => {
      const u = useAdminUsers(), list = holdList()
      server = [off]
      $fetch.mockResolvedValue(report('revoked'))
      unavailable()
      expect(await u.setUserActive('u', false)).toEqual(report('revoked'))
      expect(u.listStale.value).toBe(true)
      await list.land(rows)
      expect(items.value).toEqual(rows)
      expect(u.listStale.value).toBe(true)
    })

  it('T67 — no list within the time: given up on, and still marked when it lands', async () => {
    const u = useAdminUsers(), list = holdList()
    server = [off]
    $fetch.mockResolvedValue(report('revoked'))
    const answer = u.setUserActive('u', false)
    await giveUp()
    expect(await answer).toEqual(report('revoked'))
    expect(u.accountRequest.value).toBeNull()
    expect(u.listStale.value).toBe(true)
    await list.land([off])
    expect(u.listStale.value).toBe(true)
  })

  it('a server read that never answers is given up on too', async () => {
    const u = useAdminUsers()
    fromServer.mockImplementationOnce(() => new Promise(() => {}))
    const reloaded = u.reloadUsers()
    await giveUp()
    expect(await reloaded).toBe(false)
    expect(u.listStale.value).toBe(true)
  })

  it.each([
    ['the old status', [on]],
    ['an old value in another column', [{ ...off, role: 'admin' }]],
    ['nothing (403)', []],
  ])('T68 — A gives up, B is verified, A lands with %s: marked again, until a verified reload', async (_n, rows: Row[]) => {
    const { u, a } = await aThenB([off])
    await a.land(rows)
    expect(u.listStale.value).toBe(true)
    loads([off])
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
  })

  it('T68 — A lands while B is still loading: B decides, on what is on screen', async () => {
    const u = useAdminUsers()
    server = [off]
    const a = holdList(), first = u.reloadUsers()
    await giveUp(); await first
    const b = holdList()
    let second = u.reloadUsers()
    await b.land([off])
    expect(await second).toBe(true)
    // The same, but A writes last, before the server read is in
    let read!: () => void
    fromServer.mockImplementationOnce(() => new Promise((resolve) => { read = () => resolve({ docs: [{ id: 'u', data: () => off }] }) }))
    loads([off])
    second = u.reloadUsers()
    await tick()
    await a.land([{ ...off, role: 'admin' }])
    read()
    expect(await second).toBe(false)
    expect(u.listStale.value).toBe(true)
  })

  it('an older reload that answers after a newer one says nothing about the table', async () => {
    const u = useAdminUsers()
    server = [off]
    fromServer.mockImplementationOnce(() => new Promise((_, reject) => { setTimeout(() => reject(new Error('late')), 1000) }))
    loads([off])
    const a = u.reloadUsers()
    loads([off])
    expect(await u.reloadUsers()).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(await a).toBe(false)
    expect(u.listStale.value).toBe(false)
  })

  /** Verified with these rows, and no warning */
  const verifiedWith = async (rows: Row[]) => {
    const u = useAdminUsers()
    server = rows
    loads(rows)
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
    return u
  }
  /** Another caller on the page loads these rows: from the cache or not, nobody checked them */
  const otherCaller = async (u: ReturnType<typeof useAdminUsers>, rows: Row[]) => { loads(rows); await u.fetchUsers() }
  const more: Row = { uid: 'new', isActive: true }

  it.each([
    ['another status', [on]],
    ['one account more', [off, more]],
    ['nothing (403)', []],
  ])('T69 — after a verified reload, another caller loads %s: marked', async (_n, rows: Row[]) => {
    const u = await verifiedWith([off])
    await otherCaller(u, rows)
    expect(u.listStale.value).toBe(true)
  })

  it('T73 — off is verified, another caller brings on, then off again: still marked', async () => {
    const u = await verifiedWith([off])
    await otherCaller(u, [on])
    expect(u.listStale.value).toBe(true)
    await otherCaller(u, [{ ...off }])
    expect(u.listStale.value).toBe(true)
    // Nobody asked the server again: the one read is that of the verified reload
    expect(fromServer).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['one more', [off, more]],
    ['one replaced', [more]],
    ['none', []],
  ])('T74 — the accounts change (%s) and come back: still marked', async (_n, rows: Row[]) => {
    const u = await verifiedWith([off])
    await otherCaller(u, rows)
    expect(u.listStale.value).toBe(true)
    await otherCaller(u, [{ ...off }])
    expect(u.listStale.value).toBe(true)
    expect(fromServer).toHaveBeenCalledTimes(1)
  })

  it('T75 — after a mismatch, only a reload that matches the server clears the mark; no account request', async () => {
    const u = await verifiedWith([off])
    await otherCaller(u, [on])
    await otherCaller(u, [off])
    expect(u.listStale.value).toBe(true)
    // Twice the server cannot be read: the right rows are on screen, and still not proven
    for (let i = 0; i < 2; i++) {
      loads([off]); unavailable()
      expect(await u.reloadUsers()).toBe(false)
      expect(u.listStale.value).toBe(true)
    }
    loads([off])
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
    expect($fetch).not.toHaveBeenCalled()
    // One list and one server read per reload, one list per other caller
    expect(reload).toHaveBeenCalledTimes(6)
    expect(fromServer).toHaveBeenCalledTimes(4)
    // And the table is watched again from here
    await otherCaller(u, [on])
    expect(u.listStale.value).toBe(true)
  })

  it('T76 — an edit of the role or name, with no mismatch before it: no mark', async () => {
    const u = await verifiedWith([off])
    await otherCaller(u, [{ ...off, role: 'moderator' }])
    expect(u.listStale.value).toBe(false)
    await otherCaller(u, [{ ...off, role: 'moderator', firstName: 'ก' }])
    expect(u.listStale.value).toBe(false)
  })

  it('T77 — after a mismatch, no later list clears the mark, whatever it holds', async () => {
    const u = await verifiedWith([off])
    await otherCaller(u, [on])
    for (const rows of [[off], [{ ...off, role: 'moderator' }], [off, more], [], [{ ...off }], [on], [off]]) {
      await otherCaller(u, rows)
      expect(u.listStale.value).toBe(true)
    }
    loads([off])
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
  })

  it('T77 — a mismatch that comes and goes within one tick, before anything reads the mark, is kept', async () => {
    const u = await verifiedWith([off])
    items.value = [on]
    items.value = [off]
    expect(u.listStale.value).toBe(true)
  })

  it('T77 — a late list differs, then the verified rows come back: still marked, also while the next reload runs', async () => {
    const { u, a } = await aThenB([off])
    await a.land([on])
    await otherCaller(u, [off])
    expect(u.listStale.value).toBe(true)
    const list = holdList(), next = u.reloadUsers()
    await tick()
    expect(u.listStale.value).toBe(true)
    await otherCaller(u, [off])
    expect(u.listStale.value).toBe(true)
    await list.land([off])
    expect(await next).toBe(true)
    expect(u.listStale.value).toBe(false)
  })

  it('T77 — an open recovery notice keeps its instruction and its warning through both changes', async () => {
    const u = useAdminUsers()
    server = [off]; loads([off])
    $fetch.mockResolvedValue(report('failed', failed))
    const answer = (await u.setUserActive('u', false))!
    const text = () => sessionNotice(answer, 'A', false, u.listStale.value)!
    expect(text().message).not.toMatch(/โหลดรายการล่าสุดไม่ได้/)
    for (const rows of [[on], [off]]) {
      await otherCaller(u, rows)
      expect(text()).toMatchObject({ title: 'ยกเลิก session ไม่สำเร็จ', canRetry: true })
      expect(text().message).toMatch(/ต้องยกเลิก session ให้สำเร็จก่อนเปิดบัญชีกลับ[\s\S]*โหลดรายการล่าสุดไม่ได้/)
    }
    expect($fetch).toHaveBeenCalledTimes(1)
  })

  it('leaving the page ends the watch on the table', async () => {
    const scope = effectScope()
    const u = scope.run(() => useAdminUsers())!
    server = [off]; loads([off])
    await u.reloadUsers()
    scope.stop()
    const calls = reload.mock.calls.length
    items.value = [on]
    await tick()
    expect(u.listStale.value).toBe(false)
    expect(reload).toHaveBeenCalledTimes(calls)
    expect(fromServer).toHaveBeenCalledTimes(1)
  })

  it('before any reload there is nothing to compare with, so no mark', async () => {
    const u = useAdminUsers()
    loads([on])
    await u.fetchUsers()
    expect(u.listStale.value).toBe(false)
  })

  it('T70 — the reload button: clears the mark and sends no account request', async () => {
    const u = useAdminUsers()
    server = [off]
    $fetch.mockResolvedValue(report('failed', failed))
    loads([on]); unavailable()
    await u.setUserActive('u', false)
    expect(u.listStale.value).toBe(true)
    loads([off])
    expect(await u.reloadUsers()).toBe(true)
    expect(u.listStale.value).toBe(false)
    expect($fetch).toHaveBeenCalledTimes(1)
  })

  it('T71 — a late list changes what is said of the table, never of the request', async () => {
    const u = useAdminUsers()
    server = [off]
    $fetch.mockResolvedValue(report('unknown', failed, audit))
    const list = holdList(), sent = u.setUserActive('u', false)
    await giveUp()
    const answer = (await sent)!
    await list.land([on])
    expect(answer).toEqual(report('unknown', failed, audit))
    const n = sessionNotice(answer, 'A', false, u.listStale.value)!
    expect(n.canRetry).toBe(true)
    for (const part of [/ยังยืนยันไม่ได้ว่ายกเลิก session/, /ต้องยกเลิก session ให้สำเร็จก่อนเปิดบัญชีกลับ/, /audit/, /โหลดรายการล่าสุดไม่ได้/]) expect(n.message).toMatch(part)

    // The same for a change nobody could confirm, on the admin's own account
    $fetch.mockRejectedValueOnce(thrown(503, { code: 'COMMIT_OUTCOME_UNKNOWN' }))
    const again = holdList(), failing = u.setUserActive('u', false).catch((e: unknown) => e)
    await giveUp()
    const error = await failing
    await again.land([off])
    const unknown = sessionErrorNotice(error, 'status', 'A', true, u.listStale.value)!
    expect(unknown.message).not.toMatch(/โหลดรายการล่าสุดให้แล้ว/)
    expect(unknown.message).toContain('ผู้ดูแลคนอื่น')
  })

  it('T72 — A fails late, or lands late with the verified rows: B stands', async () => {
    const failing = await aThenB([off])
    await failing.a.fail()
    expect(failing.u.listStale.value).toBe(false)
    const landing = await aThenB([off])
    await landing.a.land([{ ...off }])
    expect(landing.u.listStale.value).toBe(false)
  })

  it('JSON mode: a late list is marked as well, with no read of Firestore', async () => {
    isFirestore = false
    const u = useAdminUsers(), list = holdList()
    const first = u.reloadUsers()
    await giveUp(); await first
    expect(await u.reloadUsers()).toBe(true)
    await list.land([on])
    expect(u.listStale.value).toBe(true)
    await otherCaller(u, [off])
    expect(u.listStale.value).toBe(true)
    expect(fromServer).not.toHaveBeenCalled()
  })

  it('leaving the page: late answers and the timer end quietly', async () => {
    const scope = effectScope()
    const u = scope.run(() => useAdminUsers())!
    const list = holdList(), pending = u.reloadUsers()
    scope.stop()
    await giveUp()
    expect(await pending).toBe(false)
    await list.fail()
    expect(vi.getTimerCount()).toBe(0)
  })
})

describe('F134 — one account request at a time, of either kind', () => {
  /** A request that waits until it is let go */
  const hold = () => {
    let answer!: (r: SessionReport) => void, fail!: (e: unknown) => void
    $fetch.mockImplementationOnce(() => new Promise((resolve, reject) => { answer = resolve; fail = reject }))
    return { answer: (r: SessionReport) => answer(r), fail: (e: unknown) => fail(e) }
  }
  const settle = () => new Promise(resolve => setTimeout(resolve))

  it('T62 — a retry is running: turning the account on sends nothing', async () => {
    const u = useAdminUsers(), request = hold()
    const retry = u.revokeSessions('u')
    await settle()
    expect(u.accountRequest.value).toEqual({ uid: 'u', action: 'revoke' })
    expect(await u.setUserActive('u', true)).toBeNull()
    expect(await u.setUserActive('other', true)).toBeNull()
    expect($fetch).toHaveBeenCalledTimes(1)
    request.answer(report('revoked'))
    expect(await retry).toEqual(report('revoked'))
  })

  it('T63 — a status change is running, then its reload: a retry sends nothing', async () => {
    const u = useAdminUsers(), request = hold()
    let loaded = () => {}
    reload.mockImplementationOnce(() => new Promise((resolve) => { loaded = () => { items.value = [{ uid: 'me' }]; resolve() } }))
    const change = u.setUserActive('u', false)
    await settle()
    expect(await u.revokeSessions('u')).toBeNull()
    request.answer(report('revoked'))
    await settle()
    expect(reload).toHaveBeenCalledTimes(1)
    expect(await u.revokeSessions('u')).toBeNull()
    expect($fetch).toHaveBeenCalledTimes(1)
    loaded()
    await change
    expect(u.accountRequest.value).toBeNull()
  })

  it('T64 — a request that fails lets the next one through', async () => {
    const u = useAdminUsers()
    for (const send of [() => u.revokeSessions('u'), () => u.setUserActive('u', false)]) {
      const request = hold(), sent = send()
      await settle()
      request.fail(thrown(503))
      await expect(sent).rejects.toMatchObject({ statusCode: 503 })
      expect(u.accountRequest.value).toBeNull()
    }
    vi.stubGlobal('useAuth', () => ({ getIdToken: async () => null }))
    await expect(u.revokeSessions('u')).rejects.toThrow('Not signed in')
    vi.stubGlobal('useAuth', () => ({ getIdToken: async () => 'token' }))
    expect(u.accountRequest.value).toBeNull()
    $fetch.mockResolvedValueOnce(report('revoked'))
    expect(await u.revokeSessions('u')).toEqual(report('revoked'))
  })

  it('T65 — two clicks in the same tick send one request', async () => {
    const u = useAdminUsers()
    $fetch.mockResolvedValue(report('revoked'))
    expect(await Promise.all([u.revokeSessions('u'), u.revokeSessions('u')])).toEqual([report('revoked'), null])
    expect(await Promise.all([u.setUserActive('u', true), u.setUserActive('u', true)])).toEqual([report('revoked'), null])
    expect($fetch).toHaveBeenCalledTimes(2)
  })

  it('JSON mode: the mock route is guarded and released the same way', async () => {
    isFirestore = false
    const u = useAdminUsers()
    expect(await Promise.all([u.setUserActive('u', true), u.setUserActive('u', true)])).toEqual([{}, null])
    update.mockRejectedValueOnce(new Error('x'))
    await expect(u.setUserActive('u', true)).rejects.toThrow('x')
    expect(u.accountRequest.value).toBeNull()
  })
})

describe('/admin/users', () => {
  const page = readFileSync(new URL('../../app/pages/admin/users/index.vue', import.meta.url), 'utf8')
  it('the button is on rows whose isActive is exactly false, and a second click is ignored', () => {
    expect(page).toMatch(/#cell-session[\s\S]{0,120}v-if="item\.isActive === false"/)
    // One flag for both kinds of request, in every handler and on every control (F134)
    expect(page).toContain('const busy = computed(() => reloading.value || accountRequest.value !== null)')
    expect(page).toMatch(/const endSessions = async \(user: User\) => \{\s+if \(busy\.value\) return/)
    expect(page).toContain('if (!userToToggle.value || busy.value) return')
    expect(page).toMatch(/const askToggleActive = \(user: User\) => \{\s+if \(busy\.value\) \{/)
    expect(page).toContain('@toggle-active="askToggleActive"')
    expect(page.match(/:disabled="busy"/g)).toHaveLength(2)
    expect(page.match(/:loading="busy"/g)).toHaveLength(2)
    // The open dialog follows the state of the list (F133)
    expect(page).toContain('sessionNoticeOf.value?.text(listStale.value)')
  })
})
