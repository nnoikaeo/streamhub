/**
 * What /admin/users tells an admin about a disabled account's sessions (T11),
 * and that the list is reloaded whatever the server answered.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { ref } from 'vue'
import { sessionErrorNotice, sessionNotice, useAdminUsers, RELOAD_BUDGET_MS, type SessionReport } from '../../app/composables/useAdminUsers'

interface Row { uid: string, isActive?: boolean }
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

  it('T61 — a list that loads later clears the mark, whoever loaded it', async () => {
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
    await u.fetchUsers()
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

  it('a reload that never answers is given up on, and still counts if it lands later', async () => {
    vi.useFakeTimers()
    try {
      const u = useAdminUsers()
      $fetch.mockResolvedValue(report('revoked'))
      let land = () => {}
      reload.mockImplementationOnce(() => new Promise((resolve) => { land = () => { items.value = [{ uid: 'me' }]; resolve() } }))
      const answer = u.setUserActive('u', false)
      await vi.advanceTimersByTimeAsync(RELOAD_BUDGET_MS)
      expect(await answer).toEqual(report('revoked'))
      expect(u.listStale.value).toBe(true)
      expect(u.accountRequest.value).toBeNull()
      land()
      expect(u.listStale.value).toBe(false)
    } finally { vi.useRealTimers() }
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
    expect(page.match(/:loading="busy( \|\| loading)?"/g)).toHaveLength(2)
  })
})
