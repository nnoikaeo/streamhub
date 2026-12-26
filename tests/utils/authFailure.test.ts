/** app/utils/authFailure.ts — what a failed call means, and what the audit log hears (PR-1c) */
import { describe, expect, it, vi } from 'vitest'
import {
  classifyAuthFailure, createReportVisit, endReasonFor, parseEndReason, requestEmbedUrl, tokenInvalid, type EmbedOutcome,
} from '../../app/utils/authFailure'
import { SESSION_NOTICES, embedFailureMessage } from '../../app/utils/errorMessages'
import { active, authError, httpError, networkDown, openTab, person, settle } from '../fixtures/fakeSession'

describe('classifyAuthFailure', () => {
  it('T26: reads the code flat (middleware) and nested (a thrown error)', () => {
    expect(classifyAuthFailure(httpError(401, { code: 'TOKEN_REVOKED' }))).toEqual({ kind: 'unauthorized', status: 401, code: 'TOKEN_REVOKED' })
    expect(classifyAuthFailure(httpError(503, { statusCode: 503, data: { code: 'AUTH_CHECK_UNAVAILABLE' } }))).toEqual({ kind: 'unavailable', status: 503, code: 'AUTH_CHECK_UNAVAILABLE' })
  })
  it.each([[401, 'unauthorized'], [403, 'forbidden'], [404, 'not-found'], [408, 'unavailable'], [500, 'unavailable'], [503, 'unavailable'], [400, 'other']])(
    '%i with no code is %s and ends nothing', (status, kind) => {
      const failure = classifyAuthFailure(httpError(status, { message: 'x' }))
      expect(failure).toEqual({ kind, status, code: undefined })
      expect(endReasonFor(failure)).toBeNull()
    })
  it('a dropped connection is "unavailable", a Firebase error is "no-token"', () => {
    expect(classifyAuthFailure(networkDown()).kind).toBe('unavailable')
    expect(classifyAuthFailure({ code: 'auth/network-request-failed' })).toEqual({ kind: 'no-token' })
    expect(classifyAuthFailure(null).kind).toBe('unavailable')
  })
})

it('D3: only three codes end a session', () => {
  const codes = ['AUTH_MISSING', 'TOKEN_INVALID', 'TOKEN_EXPIRED', 'TOKEN_REVOKED', 'AUTH_USER_DISABLED', 'AUTH_USER_NOT_FOUND', 'AUTH_CHECK_UNAVAILABLE']
  expect(codes.filter(code => endReasonFor({ kind: 'unauthorized', status: 401, code }))).toEqual(['TOKEN_REVOKED', 'AUTH_USER_DISABLED', 'AUTH_USER_NOT_FOUND'])
})

it('T15: a reason from the URL is one of the list, or nothing', () => {
  expect(parseEndReason('revoked')).toBe('revoked')
  for (const bad of ['<b>x</b>', 'constructor', '', undefined, null, ['revoked'], 'REVOKED']) expect(parseEndReason(bad)).toBeNull()
})

describe('F136: TOKEN_INVALID asks for a new token on retry only as a 401', () => {
  it.each([[401, true], [400, false], [403, false], [500, false], [undefined, false]])('%s: %s', (status, expected) => {
    expect(tokenInvalid({ kind: 'other', status, code: 'TOKEN_INVALID' })).toBe(expected)
  })
})

describe('messages', () => {
  it('C2: a sign-out that failed never says it worked, nor that closing the browser is enough', () => {
    const { title, message } = SESSION_NOTICES['sign-out-pending']
    expect(title).toBe('ยังออกจากระบบไม่สำเร็จ')
    expect(message).toBe('ยังออกจากระบบไม่สำเร็จ กรุณาลองอีกครั้ง หากใช้เครื่องร่วมกับผู้อื่น อย่าส่งต่อเครื่องจนกว่าจะออกจากระบบสำเร็จ')
    expect(message).not.toMatch(/ปิดเบราว์เซอร์|ปิด browser/i)
  })
  it('a 404 names both causes', () => {
    expect(embedFailureMessage({ kind: 'not-found' })).toMatch(/ไม่พบแดชบอร์ด หรือยังไม่ได้ตั้งค่า URL/)
  })
})

describe('the embed request and the audit log', () => {
  const A = person('a')
  async function page() {
    const tab = openTab()
    tab.profiles.a = active()
    await tab.load(A)
    let alive = true
    const post = vi.fn(async (_action: string, _headers: Record<string, string>) => ({ success: true }))
    const visit = createReportVisit(tab.session, post, () => alive)
    const open = async (answer: () => unknown): Promise<EmbedOutcome> => {
      // The page's own wiring: the visit, and the service's request inside it
      const outcome = await visit.open(options => requestEmbedUrl(tab.session.request, async () => answer() as never, options), { alive: () => alive })
      await settle()
      return outcome
    }
    return { tab, visit, post, open, leave: () => { alive = false } }
  }
  const ok = () => ({ success: true, data: { proxyUrl: '/api/embed/t' } })
  const fail = (error: unknown) => () => { throw error }

  it('a proxy URL is one "view", with the token of whoever opened the page', async () => {
    const { open, post } = await page()
    expect(await open(ok)).toEqual({ kind: 'ok', url: '/api/embed/t' })
    expect(post.mock.calls).toEqual([['view', { Authorization: 'Bearer token-a-100' }]])
  })

  it('T13: a 403 is "denied", never "view"', async () => {
    const { open, post } = await page()
    expect(await open(fail(httpError(403)))).toMatchObject({ kind: 'failed', failure: { kind: 'forbidden' } })
    expect(post.mock.calls.map(c => c[0])).toEqual(['denied'])
  })

  it.each([
    ['503', httpError(503)], ['500', httpError(500)], ['404', httpError(404)], ['401', httpError(401)], ['the network', networkDown()],
  ])('T13: %s is neither, and comes back as a failure', async (_, error) => {
    const { open, post } = await page()
    expect(await open(fail(error))).toMatchObject({ kind: 'failed' })
    expect(post).not.toHaveBeenCalled()
  })

  it('T14: trying again until it works is still one "view"', async () => {
    const { open, post } = await page()
    await open(fail(httpError(503)))
    await open(ok)
    await open(ok)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('T25: refused twice is one "denied"; allowed later is a "view" as well', async () => {
    const { open, post } = await page()
    await open(fail(httpError(403)))
    await open(fail(httpError(403)))
    await open(ok)
    expect(post.mock.calls.map(c => c[0])).toEqual(['denied', 'view'])
  })

  it('T25: nothing is logged once another account, or a new sign-in, is there', async () => {
    for (const next of [person('b'), person('a', { authTime: 300 })]) {
      const { tab, visit, post } = await page()
      tab.emit(next)
      await settle()
      visit.record('view')
      await settle()
      expect(post).not.toHaveBeenCalled()
    }
  })

  it('T25: nor in a document that goes on with a new session: the entry was the old one\'s to make', async () => {
    const { tab, visit, post } = await page()
    tab.place = 'login'
    tab.emit(person('a', { authTime: 300 }))
    await settle()
    expect(tab.view().phase).toBe('active')
    visit.record('view')
    await settle()
    expect(post).not.toHaveBeenCalled()
  })

  it('nothing is logged after the page is left', async () => {
    const { visit, post, leave } = await page()
    leave()
    visit.record('view')
    await settle()
    expect(post).not.toHaveBeenCalled()
  })

  it('an audit call that fails is not sent again and ends nothing', async () => {
    const { tab, visit, post } = await page()
    post.mockRejectedValue(authError('TOKEN_REVOKED'))
    visit.record('view')
    await settle()
    visit.record('view')
    await settle()
    expect(post).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('an expired token is worth one more try', async () => {
    const { open } = await page()
    const answers = [fail(authError('TOKEN_EXPIRED')), ok]
    expect(await open(() => answers.shift()!())).toMatchObject({ kind: 'ok' })
  })

  it('a success with no URL in it is a failure', async () => {
    const { open, post } = await page()
    expect(await open(() => ({ success: true }))).toEqual({ kind: 'failed', failure: { kind: 'other' } })
    expect(post).not.toHaveBeenCalled()
  })

  describe('F138: trying again asks as the session that is here now', () => {
    const rotated = person('a', { refreshToken: 'another' })
    const revokedWhile = (tab: Awaited<ReturnType<typeof page>>['tab']) => () => { tab.current = rotated; throw authError('TOKEN_REVOKED') }

    it('revoked while the token changed: not signed out; revoked again on retry: signed out', async () => {
      const { tab, open, post } = await page()
      expect(await open(revokedWhile(tab))).toMatchObject({ kind: 'failed', failure: { code: 'TOKEN_REVOKED' } })
      expect(tab.signOut).not.toHaveBeenCalled()
      expect(await open(fail(authError('TOKEN_REVOKED')))).toEqual({ kind: 'ended' })
      await settle()
      expect(tab.signOut).toHaveBeenCalledTimes(1)
      expect(tab.left).toEqual(['revoked'])
      expect(post).not.toHaveBeenCalled()
    })

    it('and allowed on retry: one "view", still one after more tries', async () => {
      const { tab, open, post } = await page()
      await open(revokedWhile(tab))
      expect(await open(ok)).toMatchObject({ kind: 'ok' })
      await open(ok)
      expect(post.mock.calls.map(c => c[0])).toEqual(['view'])
    })

    it('a change of token does not start the audit over', async () => {
      const { tab, open, post } = await page()
      await open(ok)
      tab.current = rotated
      await open(ok)
      expect(post).toHaveBeenCalledTimes(1)
    })

    it('an earlier press that answers after a newer one tells the audit log nothing', async () => {
      const { tab, visit, post } = await page()
      let newest = true
      const answer = async () => { newest = false; return { success: true, data: { proxyUrl: '/embed/old' } } }
      await visit.open(options => requestEmbedUrl(tab.session.request, answer, options), { alive: () => newest })
      await visit.open(async () => { newest = false; return { kind: 'ok', url: '/embed/old' } }, { alive: () => newest })
      await settle()
      expect(post).not.toHaveBeenCalled()
    })

    it('a new sign-in or another account is another visit: nothing sent from the old one', async () => {
      for (const next of [person('a', { authTime: 300 }), person('b')]) {
        const { tab, visit, open, post } = await page()
        expect(visit.over()).toBe(false)
        tab.emit(next)
        await settle()
        const answer = vi.fn(ok)
        expect(await open(answer)).toEqual({ kind: 'stale' })
        expect(answer).not.toHaveBeenCalled()
        expect(visit.over()).toBe(true)
        expect(post).not.toHaveBeenCalled()
      }
    })
  })
})
