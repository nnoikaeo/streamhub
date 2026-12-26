/**
 * What /admin/users tells an admin about a disabled account's sessions (T11),
 * and that the list is reloaded whatever the server answered.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { sessionErrorNotice, sessionNotice, useAdminUsers, type SessionReport } from '../../app/composables/useAdminUsers'

const reload = vi.fn(async () => {})
const update = vi.fn(async () => {})
vi.mock('../../app/composables/useAdminResource', () => ({ useAdminResource: () => ({ fetch: reload, update }) }))
const $fetch = vi.fn()
vi.stubGlobal('$fetch', $fetch)
vi.stubGlobal('useAuth', () => ({ getIdToken: async () => 'token' }))
let isFirestore = true
vi.stubGlobal('useServiceMode', () => ({ isFirestore }))

beforeEach(() => { vi.clearAllMocks(); isFirestore = true })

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

describe('/admin/users', () => {
  const page = readFileSync(new URL('../../app/pages/admin/users/index.vue', import.meta.url), 'utf8')
  it('the button is on rows whose isActive is exactly false, and a second click is ignored', () => {
    expect(page).toMatch(/#cell-session[\s\S]{0,120}v-if="item\.isActive === false"/)
    expect(page).toContain('if (endingSessionsOf.value) return')
    expect(page).toContain('if (!userToToggle.value || switching.value) return')
  })
})
