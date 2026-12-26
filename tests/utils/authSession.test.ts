/**
 * app/utils/authSession.ts — the session rules of PR-1c, by the scenario
 * numbers (T01–T46) of the approved scope.
 *
 * What this cannot show: the SDK's own behaviour (tests/emulator/authClient),
 * real storage and two real tabs, and the `.vue` files that call this.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  POPUP_CLAIM_MS, PROFILE_TIMEOUT_MS, READY_TIMEOUT_MS, SIGN_OUT_TIMEOUT_MS, type ProfileRead, type SessionUser,
} from '../../app/utils/authSession'
import {
  active, authError, created, deferred, httpError, missing, networkDown, noInvitation, openTab, pendingInvitation, person, settle, unavailable, type Tab,
} from '../fixtures/fakeSession'
import type { InvitationAcceptResponse } from '../../app/types/invitation'

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

const A = person('a')
const B = person('b')

/** A tab with A signed in and inside the app */
async function signedIn(user = A, profile: ProfileRead = active()): Promise<Tab> {
  const tab = openTab()
  tab.profiles[user.uid] = profile
  await tab.load(user)
  expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: user.uid } })
  return tab
}
/** A tab on the invite page, signed in to Google with no profile */
async function invited(user = A): Promise<Tab> {
  const tab = openTab({ place: 'invite' })
  await tab.load(null)
  expect(await tab.session.signIn(tab.popup(user), { alive: () => true })).toEqual({ kind: 'pending' })
  expect(tab.view()).toMatchObject({ phase: 'pending-invite', user: null, pendingIdentity: { uid: user.uid } })
  return tab
}

describe('starting up', () => {
  it('T01: many callers share one listener and one promise', async () => {
    const tab = openTab()
    const starts = [1, 2, 3, 4].map(() => tab.session.start(tab.listen))
    expect(new Set(starts).size).toBe(1)
    expect(tab.listen).toHaveBeenCalledTimes(1)
    tab.emit(null)
    await Promise.all(starts)
    await tab.session.start(tab.listen)
    expect(tab.listen).toHaveBeenCalledTimes(1)
  })

  it('T02: a first event after the wait ran out still signs in', async () => {
    const tab = openTab()
    tab.profiles.a = active()
    let done = false
    void tab.session.start(tab.listen).then(() => { done = true })
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
    expect(tab.view()).toMatchObject({ phase: 'signed-out', user: null })

    tab.emit(A)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'a' } })
  })

  it('T03: a profile slower than the wait lets nobody in early, and in when it comes', async () => {
    const tab = openTab()
    const slow = deferred<ProfileRead>()
    tab.readProfile.mockReturnValueOnce(slow.promise)
    let done = false
    void tab.session.start(tab.listen).then(() => { done = true })
    tab.emit(A)
    await vi.advanceTimersByTimeAsync(READY_TIMEOUT_MS - 1)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(done).toBe(true)
    expect(tab.view()).toMatchObject({ phase: 'loading', user: null })

    slow.resolve(active())
    await settle()
    expect(tab.view().user?.uid).toBe('a')
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('a token event during the profile read does not count as the decision', async () => {
    const tab = openTab()
    const slow = deferred<ProfileRead>()
    tab.readProfile.mockReturnValueOnce(slow.promise)
    let done = false
    void tab.session.start(tab.listen).then(() => { done = true })
    tab.emit(A)
    await settle()
    tab.emit(A)
    await settle()
    expect(done).toBe(false)
    slow.resolve(active())
    await settle()
    expect(done).toBe(true)
    expect(tab.readProfile).toHaveBeenCalledTimes(1)
  })

  it('a profile read that never answers becomes "try again", not a spinner', async () => {
    const tab = openTab()
    tab.readProfile.mockReturnValueOnce(new Promise(() => {}))
    void tab.session.start(tab.listen)
    tab.emit(A)
    await vi.advanceTimersByTimeAsync(PROFILE_TIMEOUT_MS)
    expect(tab.view()).toMatchObject({ phase: 'unavailable', notice: 'unavailable' })
  })
})

describe('who gets in, and who is signed out', () => {
  it.each<[string, () => ProfileRead | Promise<ProfileRead>]>([
    ['an unavailable profile', () => unavailable],
    ['a read that throws', () => Promise.reject(networkDown())],
    ['a 503', () => Promise.reject(httpError(503))],
  ])('T04: %s closes the app and keeps the Google session', async (_, read) => {
    const tab = openTab()
    tab.readProfile.mockImplementationOnce(async () => read())
    await tab.load(A)
    expect(tab.view()).toMatchObject({ phase: 'unavailable', user: null, pendingIdentity: null })
    expect(tab.signOut).not.toHaveBeenCalled()

    tab.profiles.a = active()
    expect(await tab.session.retry()).toEqual({ kind: 'active', newDocument: false })
  })

  it('AC6: no profile on a reload outside the invite page signs out once, and says why', async () => {
    const tab = openTab()
    await tab.load(A)
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.view()).toMatchObject({ phase: 'signed-out', user: null, notice: 'not-registered' })
    // The middleware is already on its way to /login
    expect(tab.left).toEqual([])
  })

  it('a turned-off account is signed out once, and the reason stays', async () => {
    const tab = openTab()
    tab.profiles.a = active({ isActive: false })
    await tab.load(A)
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.view()).toMatchObject({ phase: 'signed-out', notice: 'disabled' })
  })

  it.each([['missing', undefined], ['the text "false"', 'false'], ['null', null], ['0', 0]])(
    'T17: isActive %s still signs in here — the server decides (F122)', async (_, isActive) => {
      await signedIn(A, active({ isActive: isActive as unknown as boolean }))
    })

  it('T16: closing the popup changes nothing, and leaves a late event to be heard', async () => {
    const tab = await signedIn()
    const closed = Object.assign(new Error('closed'), { code: 'auth/popup-closed-by-user' })
    await expect(tab.session.signIn(() => Promise.reject(closed))).rejects.toBe(closed)
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'a' } })
    expect(tab.signOut).not.toHaveBeenCalled()

    // Another tab signs in while a popup here never settles (BUG-045)
    void tab.session.signIn(() => new Promise(() => {}))
    tab.emit(B)
    await vi.advanceTimersByTimeAsync(POPUP_CLAIM_MS - 1)
    expect(tab.left).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(tab.left).toEqual(['account-changed'])
  })

  it('T27: signing in as somebody else never leaves the first account showing', async () => {
    const tab = await signedIn()
    tab.place = 'login'
    const slow = deferred<ProfileRead>()
    tab.readProfile.mockReturnValueOnce(slow.promise)
    const result = tab.session.signIn(tab.popup(B))
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'loading', user: null })
    slow.resolve(missing)
    expect(await result).toEqual({ kind: 'refused', notice: 'not-registered' })
    expect(tab.view().user).toBeNull()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('T27: a second account goes on with a page load, so the first one\'s data goes', async () => {
    const tab = await signedIn()
    tab.place = 'login'
    tab.profiles.b = active()
    expect(await tab.session.signIn(tab.popup(B))).toEqual({ kind: 'active', newDocument: true })
    expect(tab.session.needsNewDocument()).toBe(true)
  })
})

describe('signing in with an invitation waiting', () => {
  async function atLogin() {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    return tab
  }

  it('accepts it, once, and takes name and groups from the answer (BUG-044)', async () => {
    const tab = await atLogin()
    tab.checkInvitation.mockResolvedValueOnce(pendingInvitation)
    expect(await tab.session.signIn(tab.popup(A))).toEqual({ kind: 'active', newDocument: false })
    expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
    expect(tab.view().user).toMatchObject({ uid: 'a', displayName: 'ชื่อ เชิญ', groups: ['g1'], role: 'moderator' })
    // D10: no second read of the profile
    expect(tab.readProfile).toHaveBeenCalledTimes(1)
  })

  it('no invitation: signed out, told to ask', async () => {
    const tab = await atLogin()
    expect(await tab.session.signIn(tab.popup(A))).toEqual({ kind: 'refused', notice: 'not-registered' })
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.acceptInvitation).not.toHaveBeenCalled()
  })

  it.each([['503', () => httpError(503)], ['500', () => httpError(500)], ['403', () => httpError(403)], ['the network', networkDown]])(
    'D9: a check that failed on %s keeps the session for another try', async (_, error) => {
      const tab = await atLogin()
      tab.checkInvitation.mockRejectedValueOnce(error())
      expect(await tab.session.signIn(tab.popup(A))).toEqual({ kind: 'refused', notice: 'unavailable' })
      expect(tab.view()).toMatchObject({ phase: 'unavailable', user: null })
      expect(tab.signOut).not.toHaveBeenCalled()

      tab.checkInvitation.mockResolvedValueOnce(pendingInvitation)
      expect((await tab.session.retry()).kind).toBe('active')
    })

  it('a lost accept, then accepted between the two reads on the next try', async () => {
    const tab = await atLogin()
    tab.checkInvitation.mockResolvedValueOnce(pendingInvitation)
    tab.acceptInvitation.mockRejectedValueOnce(networkDown())
    expect(await tab.session.signIn(tab.popup(A))).toEqual({ kind: 'refused', notice: 'accept-unresolved' })
    expect(tab.signOut).not.toHaveBeenCalled()

    // Still missing, then the check finds nothing pending because it just committed
    tab.checkInvitation.mockImplementationOnce(async () => { tab.profiles.a = active(); return noInvitation })
    expect((await tab.session.retry()).kind).toBe('active')
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
  })
})

describe('results that come late', () => {
  it('T05: a profile that answers after logout opens nothing', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    const slow = deferred<ProfileRead>()
    tab.readProfile.mockReturnValueOnce(slow.promise)
    const result = tab.session.signIn(tab.popup(A))
    await settle()
    tab.emit(null)
    slow.resolve(active())
    expect(await result).toEqual({ kind: 'stale' })
    expect(tab.view().user).toBeNull()
  })

  it('T06, T36: B signed in while A\'s request was out: no retry, no end, nothing kept', async () => {
    const tab = openTab({ place: 'login' })
    tab.profiles.a = active()
    await tab.load(A)
    const send = vi.fn(async () => { tab.current = B; throw authError('TOKEN_EXPIRED') })
    expect(await tab.session.request(send, { retryExpired: true })).toEqual({ kind: 'stale' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('T05: A\'s profile that answers after B signed in is not put on B', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    const slow = deferred<ProfileRead>()
    tab.readProfile.mockReturnValueOnce(slow.promise)
    const result = tab.session.signIn(tab.popup(A))
    await settle()
    tab.profiles.b = active({ role: 'user' })
    tab.emit(B)
    await settle()
    slow.resolve(active({ role: 'admin' }))
    expect(await result).toEqual({ kind: 'stale' })
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'b', role: 'user' } })
  })

  it('T06: a failure for the session before is not shown to the one after', async () => {
    const tab = await signedIn()
    const outcome = await tab.session.request(async () => { tab.current = B; throw httpError(503) })
    expect(outcome).toEqual({ kind: 'stale' })
  })

  it('T19: a success for a session that is over is dropped too', async () => {
    const tab = await signedIn()
    const answer = deferred<string>()
    const outcome = tab.session.request(() => answer.promise)
    await settle()
    tab.emit(person('a', { authTime: 200 }))
    await settle()
    answer.resolve('for the old session')
    expect(await outcome).toEqual({ kind: 'stale' })
  })

  it.each(['TOKEN_REVOKED', 'TOKEN_EXPIRED', 'AUTH_USER_DISABLED'])(
    'T31: %s for the session before a new sign-in: no retry, no sign-out', async (code) => {
      const tab = await signedIn()
      const answer = deferred<never>()
      const send = vi.fn(() => answer.promise)
      const outcome = tab.session.request(send, { retryExpired: true })
      await settle()
      tab.emit(person('a', { authTime: 200 }))
      await settle()
      answer.reject(authError(code))
      expect(await outcome).toEqual({ kind: 'stale' })
      expect(send).toHaveBeenCalledTimes(1)
      expect(tab.signOut).not.toHaveBeenCalled()
      // Not ended: this document gives way to a new one for the new session
      expect(tab.left).toEqual(['signed-in-again'])
    })

  it('T07: another tab\'s new sign-in is seen in the token before any event', async () => {
    const tab = await signedIn()
    const send = vi.fn(async () => {
      // The SDK copies the new tokens onto the user it already has
      tab.current = person('a', { authTime: 200 })
      throw authError('TOKEN_REVOKED')
    })
    expect(await tab.session.request(send)).toEqual({ kind: 'stale' })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('T33: signed in again within the same second: the popup counts, not the clock', async () => {
    const tab = await signedIn()
    const context = tab.session.capture()!
    tab.place = 'login'
    await tab.session.signIn(tab.popup(person('a')))
    expect(tab.session.capture()).toMatchObject({ authTime: context.authTime, refreshToken: context.refreshToken })
    expect(tab.session.verdict(context)).toBe('stale')
  })

  it('T37: the account changes while the token is being fetched: nothing is sent', async () => {
    const tab = await signedIn()
    const send = vi.fn(async () => 'sent')
    tab.readToken.mockImplementationOnce(async () => { tab.current = B; return { token: 'token-a', uid: 'a', authTime: 100 } })
    expect(await tab.session.request(send)).toEqual({ kind: 'stale' })
    expect(send).not.toHaveBeenCalled()
  })

  it('T37: a token for a newer sign-in of the same account is not sent for the old one', async () => {
    const tab = await signedIn()
    const send = vi.fn(async () => 'sent')
    tab.readToken.mockResolvedValueOnce({ token: 'token-a', uid: 'a', authTime: 200 })
    expect(await tab.session.request(send)).toEqual({ kind: 'stale' })
    expect(send).not.toHaveBeenCalled()
  })

  it('page-level work stops with the page', async () => {
    const tab = await signedIn()
    let alive = true
    const send = vi.fn(async () => { alive = false; throw authError('TOKEN_EXPIRED') })
    expect(await tab.session.request(send, { alive: () => alive, retryExpired: true })).toEqual({ kind: 'stale' })
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('what an API answer does to the session', () => {
  it('an expired token is refreshed and sent once more, then left alone', async () => {
    const tab = await signedIn()
    const tokens: string[] = []
    const send = vi.fn(async (token: string) => { tokens.push(token); throw authError('TOKEN_EXPIRED') })
    expect(await tab.session.request(send, { retryExpired: true })).toMatchObject({ kind: 'failed', failure: { code: 'TOKEN_EXPIRED' } })
    expect(tokens).toEqual(['token-a-100', 'token-a-100-fresh'])
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('without asking for it, an expired token is not retried', async () => {
    const tab = await signedIn()
    const send = vi.fn(async () => { throw authError('TOKEN_EXPIRED') })
    await tab.session.request(send)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('T26: TOKEN_INVALID is not retried by itself; the user\'s retry asks for a fresh token', async () => {
    const tab = await signedIn()
    const send = vi.fn(async (_token: string) => { throw authError('TOKEN_INVALID') })
    expect(await tab.session.request(send, { retryExpired: true })).toMatchObject({ kind: 'failed' })
    expect(send).toHaveBeenCalledTimes(1)
    await tab.session.request(send, { retryExpired: true, forceRefresh: true })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith('token-a-100-fresh')
  })

  it.each([
    ['403', () => httpError(403)], ['404', () => httpError(404)], ['500', () => httpError(500)],
    ['503', () => authError('AUTH_CHECK_UNAVAILABLE', 503)], ['the network', networkDown],
    ['401 with no code', () => httpError(401, { success: false })], ['AUTH_MISSING', () => authError('AUTH_MISSING')],
  ])('AC5: %s is no reason to sign out, or to send again', async (_, error) => {
    const tab = await signedIn()
    const send = vi.fn(async () => { throw error() })
    expect(await tab.session.request(send, { retryExpired: true })).toMatchObject({ kind: 'failed' })
    expect(send).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view().phase).toBe('active')
  })

  it('no token because the network is down: nothing sent, session kept', async () => {
    const tab = await signedIn()
    const send = vi.fn(async () => 'sent')
    tab.readToken.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'auth/network-request-failed' }))
    expect(await tab.session.request(send)).toEqual({ kind: 'failed', failure: { kind: 'no-token' } })
    expect(send).not.toHaveBeenCalled()
    expect(tab.view().phase).toBe('active')
  })

  it.each([['TOKEN_REVOKED', 'revoked'], ['AUTH_USER_DISABLED', 'disabled'], ['AUTH_USER_NOT_FOUND', 'session']])(
    'D3: %s ends the current session, once', async (code, reason) => {
      const tab = await signedIn()
      expect(await tab.session.request(async () => { throw authError(code) })).toEqual({ kind: 'ended' })
      await settle()
      expect(tab.signOut).toHaveBeenCalledTimes(1)
      expect(tab.left).toEqual([reason])
      expect(tab.view().user).toBeNull()
    })

  it('an audit call never ends the session', async () => {
    const tab = await signedIn()
    await tab.session.request(async () => { throw authError('TOKEN_REVOKED') }, { endsSession: false })
    expect(tab.signOut).not.toHaveBeenCalled()
  })
})

describe('the refresh token is only a hint (C1)', () => {
  const rotated = person('a', { refreshToken: 'another' })

  it('T39: an ordinary refresh loads nothing and goes nowhere', async () => {
    const tab = await signedIn()
    const renders = tab.views.length
    tab.emit(person('a'))
    await settle()
    expect(tab.views.length).toBe(renders)
    expect(tab.readProfile).toHaveBeenCalledTimes(1)
    expect(tab.left).toEqual([])
  })

  it('T43: a refresh that also changes the refresh token: no sign-out, no reload, no loop', async () => {
    const tab = await signedIn()
    for (let i = 0; i < 3; i++) {
      tab.emit(person('a', { refreshToken: `rotated-${i}` }))
      await settle()
    }
    expect(tab.view().phase).toBe('active')
    expect(tab.readProfile).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.left).toEqual([])
  })

  it('T43: changed during a request: the answer still arrives', async () => {
    const tab = await signedIn()
    expect(await tab.session.request(async () => { tab.current = rotated; return 'value' })).toEqual({ kind: 'ok', value: 'value' })
  })

  it('T43: changed by our own refresh of an expired token: the one retry still goes', async () => {
    const tab = await signedIn()
    const send = vi.fn(async (_token: string) => 'value')
    send.mockRejectedValueOnce(authError('TOKEN_EXPIRED'))
    tab.readToken.mockImplementation(async (_user, force) => {
      if (force) tab.current = rotated
      return { token: 't', uid: 'a', authTime: 100 }
    })
    expect(await tab.session.request(send, { retryExpired: true })).toEqual({ kind: 'ok', value: 'value' })
  })

  it('T43: changed while a revoked answer was on its way: asks again rather than sign out', async () => {
    const tab = await signedIn()
    const outcome = await tab.session.request(async () => { tab.current = rotated; throw authError('TOKEN_REVOKED') })
    expect(outcome).toMatchObject({ kind: 'failed', failure: { code: 'TOKEN_REVOKED' } })
    expect(tab.signOut).not.toHaveBeenCalled()
    // Pressing again settles it: this time nothing changed under the request
    expect(await tab.session.request(async () => { throw authError('TOKEN_REVOKED') })).toEqual({ kind: 'ended' })
  })

  it('T43: a profile read during which it changes does not hang', async () => {
    const tab = openTab()
    tab.readProfile.mockImplementationOnce(async () => { tab.current = rotated; return active() })
    await tab.load(A)
    expect(tab.view().phase).toBe('active')
  })
})

describe('invitations', () => {
  it('T11: someone waiting to accept is not a user of the app', async () => {
    const tab = await invited()
    expect(tab.views.every(view => view.user === null)).toBe(true)
  })

  it('T09: a reload on the invite page keeps the session; anywhere else it ends', async () => {
    const tab = openTab({ place: 'invite' })
    await tab.load(A)
    expect(tab.view()).toMatchObject({ phase: 'pending-invite', pendingIdentity: { uid: 'a' }, user: null })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('T09: a reload after the accept went through finds the profile', async () => {
    const tab = openTab({ place: 'invite' })
    tab.profiles.a = active()
    await tab.load(A)
    expect(tab.view().phase).toBe('active')
  })

  it('T10: an admin who opens somebody else\'s invitation stays signed in, going in and out', async () => {
    const tab = openTab({ place: 'invite' })
    tab.profiles.a = active({ role: 'admin' })
    await tab.load(A)
    await tab.session.dropPending()
    tab.acceptInvitation.mockResolvedValueOnce({ success: false, error: 'Email mismatch' })
    expect(await tab.session.accept('code')).toEqual({ kind: 'refused', error: 'Email mismatch' })
    await tab.session.leaveInvite()
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'admin' } })
  })

  it('accepting is one request, and the answer is the profile (BUG-044)', async () => {
    const tab = await invited()
    expect(await tab.session.accept('code')).toEqual({ kind: 'accepted' })
    expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
    expect(tab.view()).toMatchObject({ phase: 'active', user: { groups: ['g1'] }, pendingIdentity: null })
  })

  it.each([['a lost answer', networkDown], ['a 500', () => httpError(500)], ['a 503', () => httpError(503)]])(
    'T08: %s after the commit: the profile says they are in; nothing is sent twice', async (_, error) => {
      const tab = await invited()
      tab.acceptInvitation.mockImplementationOnce(async () => { tab.profiles.a = active(); throw error() })
      expect(await tab.session.accept('code')).toEqual({ kind: 'registered' })
      expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
    })

  it.each([['nothing there yet', missing], ['no answer either', unavailable]])(
    'T08: a lost answer and %s: not known, session kept', async (_, read) => {
      const tab = await invited()
      tab.profiles.a = read
      tab.acceptInvitation.mockRejectedValueOnce(networkDown())
      expect(await tab.session.accept('code')).toEqual({ kind: 'unresolved' })
      expect(tab.view()).toMatchObject({ phase: 'unavailable', notice: 'accept-unresolved', user: null })
      expect(tab.signOut).not.toHaveBeenCalled()
      // Looking again is a read, and hands the button back
      tab.profiles.a = missing
      expect(await tab.session.retry()).toEqual({ kind: 'pending' })
      expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
    })

  it.each(['Already processed', 'Profile exists'])('T23: "%s" is never called accepted', async (error) => {
    const refuse = (tab: Tab) => tab.acceptInvitation.mockResolvedValueOnce({ success: false, error })

    let tab = await invited()
    refuse(tab)
    tab.profiles.a = active()
    expect(await tab.session.accept('code')).toEqual({ kind: 'registered' })

    tab = await invited()
    refuse(tab)
    expect(await tab.session.accept('code')).toEqual({ kind: 'refused', error })
    expect(tab.signOut).toHaveBeenCalledTimes(1)

    tab = await invited()
    refuse(tab)
    tab.profiles.a = active({ isActive: false })
    expect(await tab.session.accept('code')).toEqual({ kind: 'disabled' })
    expect(tab.view()).toMatchObject({ phase: 'signed-out', user: null })

    tab = await invited()
    refuse(tab)
    tab.profiles.a = unavailable
    expect(await tab.session.accept('code')).toEqual({ kind: 'unresolved' })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it.each(['TOKEN_EXPIRED', 'TOKEN_INVALID'])('%s on accept is not sent again by itself', async (code) => {
    const tab = await invited()
    tab.acceptInvitation.mockRejectedValueOnce(authError(code))
    expect(await tab.session.accept('code')).toMatchObject({ kind: 'not-sent' })
    expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
    expect(tab.view().phase).toBe('pending-invite')
  })

  it('T35: leaving before accepting ends a session with no profile, once', async () => {
    const tab = await invited()
    tab.place = 'login'
    await tab.session.leaveInvite()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.view()).toMatchObject({ phase: 'signed-out', pendingIdentity: null })
    expect(tab.left).toEqual([])
  })

  it('T24: leaving during an accept waits for the answer, and takes it without navigating', async () => {
    const tab = await invited()
    const answer = deferred<InvitationAcceptResponse>()
    tab.acceptInvitation.mockReturnValueOnce(answer.promise)
    const outcome = tab.session.accept('code')
    await settle()
    tab.place = 'login'
    await tab.session.leaveInvite()
    expect(tab.signOut).not.toHaveBeenCalled()
    answer.resolve(created(A))
    expect(await outcome).toEqual({ kind: 'accepted' })
    expect(tab.view().phase).toBe('active')
    expect(tab.left).toEqual([])
    expect(tab.showLogin).not.toHaveBeenCalled()
  })

  it('T24: left during an accept that was never looked at: then the session goes', async () => {
    const tab = await invited()
    const answer = deferred<InvitationAcceptResponse>()
    tab.acceptInvitation.mockReturnValueOnce(answer.promise)
    const outcome = tab.session.accept('code')
    await settle()
    tab.place = 'login'
    await tab.session.leaveInvite()
    answer.reject(authError('TOKEN_EXPIRED'))
    await outcome
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it.each<[string, (answer: ReturnType<typeof deferred<InvitationAcceptResponse>>) => void]>([
    ['yes', answer => answer.resolve(created(A))],
    ['no', answer => answer.resolve({ success: false, error: 'Expired' })],
    ['nothing', answer => answer.reject(networkDown())],
    ['revoked', answer => answer.reject(authError('TOKEN_REVOKED'))],
  ])('T36: A left during an accept and B signed in; A\'s answer (%s) does nothing to B', async (_, reply) => {
    const tab = await invited()
    const answer = deferred<InvitationAcceptResponse>()
    tab.acceptInvitation.mockReturnValueOnce(answer.promise)
    const outcome = tab.session.accept('code')
    await settle()
    tab.place = 'login'
    await tab.session.leaveInvite()
    tab.profiles.b = active()
    tab.emit(B)
    await settle()
    expect(tab.view().user?.uid).toBe('b')

    reply(answer)
    expect(await outcome).toEqual({ kind: 'stale' })
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'b' } })
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.left).toEqual([])
  })

  it('T42: the popup finishes after the page is gone: no accept, and no session without a profile', async () => {
    const tab = openTab({ place: 'invite' })
    await tab.load(null)
    const google = deferred<SessionUser>()
    let alive = true
    const result = tab.session.signIn(() => google.promise, { alive: () => alive })
    alive = false
    tab.place = 'login'
    await tab.session.leaveInvite()
    tab.current = A
    google.resolve(A)
    expect(await result).toEqual({ kind: 'refused', notice: 'not-registered' })
    expect(tab.acceptInvitation).not.toHaveBeenCalled()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('T42: the same, for someone who has a profile: they are signed in', async () => {
    const tab = openTab({ place: 'invite' })
    await tab.load(null)
    tab.place = 'login'
    tab.profiles.a = active()
    expect(await tab.session.signIn(tab.popup(A), { alive: () => false })).toMatchObject({ kind: 'active' })
  })
})

describe('ending a session', () => {
  it('logout loads a new document, once, and says no reason', async () => {
    const tab = await signedIn()
    await tab.session.logout()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.left).toEqual([null])
    expect(tab.view()).toMatchObject({ phase: 'signed-out', user: null })
  })

  it('T18: Firebase\'s own event during a sign-out neither changes the reason nor navigates again', async () => {
    const tab = await signedIn()
    await tab.session.request(async () => { throw authError('AUTH_USER_DISABLED') })
    await settle()
    tab.emit(null)
    await settle()
    expect(tab.left).toEqual(['disabled'])
  })

  it('AC9: ended from three places at once: one sign-out, one navigation, the first reason', async () => {
    const tab = await signedIn()
    await Promise.all([
      tab.session.request(async () => { throw authError('TOKEN_REVOKED') }),
      tab.session.request(async () => { throw authError('AUTH_USER_DISABLED') }),
      tab.session.request(async () => { throw authError('AUTH_USER_NOT_FOUND') }),
    ])
    await tab.session.logout()
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.left).toEqual(['revoked'])
  })

  it('T28: signed out in another tab', async () => {
    const tab = await signedIn()
    tab.emit(null)
    await settle()
    expect(tab.left).toEqual(['session'])
    expect(tab.view().user).toBeNull()
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('T28: another account in another tab: this one is closed and loaded again, nobody is signed out', async () => {
    const tab = await signedIn()
    tab.profiles.b = active()
    tab.emit(B)
    await settle()
    expect(tab.left).toEqual(['account-changed'])
    expect(tab.view().user).toBeNull()
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('T21: at /login nothing sends anybody to /login', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    tab.emit(null)
    await settle()
    tab.emit(A) // no profile: signed out in place
    await settle()
    tab.signOut.mockRejectedValueOnce(new Error('storage'))
    tab.emit(person('a', { authTime: 300 }))
    await settle()
    expect(tab.view().phase).toBe('end-failed')
    expect(tab.left).toEqual([])
    expect(tab.showLogin).not.toHaveBeenCalled()
  })

  it('T41: a page the browser brings back after it was left is left again', async () => {
    const tab = await signedIn()
    tab.session.onPageShow(true)
    expect(tab.left).toEqual([])
    await tab.session.logout()
    tab.session.onPageShow(false)
    expect(tab.left).toEqual([null])
    tab.session.onPageShow(true)
    expect(tab.left).toEqual([null, null])
    // And nothing opens it in between
    tab.emit(A)
    await settle()
    expect(tab.view().user).toBeNull()
  })
})

describe('a sign-out that did not finish', () => {
  /** What the SDK does: the user is out of memory, the promise says otherwise */
  const refuse = (tab: Tab) => tab.signOut.mockImplementationOnce(async () => { tab.current = null; throw new Error('storage refused') })
  function hold(tab: Tab) {
    const call = deferred()
    tab.signOut.mockImplementationOnce(() => { tab.current = null; return call.promise })
    return call
  }
  const neverSaidSignedOut = (tab: Tab, from: number) =>
    expect(tab.views.slice(from).some(view => view.phase === 'signed-out')).toBe(false)

  it('T12, T46: rejected: closed, at /login, no reload, and not called done', async () => {
    const tab = await signedIn()
    const from = tab.views.length
    refuse(tab)
    await tab.session.logout()
    expect(tab.view()).toMatchObject({ phase: 'end-failed', user: null, notice: 'sign-out-pending' })
    neverSaidSignedOut(tab, from)
    expect(tab.left).toEqual([])
    expect(tab.showLogin).toHaveBeenCalledTimes(1)
    expect(await tab.session.signIn(tab.popup(B))).toEqual({ kind: 'refused', notice: 'sign-out-pending' })
  })

  it('T12: the same session coming back from storage opens nothing', async () => {
    const tab = await signedIn()
    refuse(tab)
    await tab.session.request(async () => { throw authError('TOKEN_REVOKED') })
    await settle()
    tab.emit(A)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'end-failed', user: null })
    expect(tab.readProfile).toHaveBeenCalledTimes(1)
  })

  it('T46: after a reload with the stored session still there, an active account is back in (RR-2); a turned-off one is not', async () => {
    let tab = openTab()
    tab.profiles.a = active()
    await tab.load(A)
    expect(tab.view().phase).toBe('active')

    tab = openTab()
    tab.profiles.a = active({ isActive: false })
    await tab.load(A)
    expect(tab.view().user).toBeNull()
  })

  it.each([
    ['T32: another account with the same auth_time', person('b', { authTime: 100 })],
    ['T40: another account', person('b', { authTime: 500 })],
    ['T40: a new sign-in of the same account', person('a', { authTime: 500 })],
  ])('%s is not held back or signed out by the old lock', async (_, next) => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    refuse(tab)
    await tab.session.signIn(tab.popup(A)) // no profile: the sign-out is refused
    expect(tab.view().phase).toBe('end-failed')
    tab.signOut.mockClear()

    tab.profiles[next.uid] = active()
    tab.emit(next)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: next.uid } })
    await tab.session.retryEnd()
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('trying again works, then navigates once', async () => {
    const tab = await signedIn()
    refuse(tab)
    await tab.session.logout()
    await tab.session.retryEnd()
    expect(tab.signOut).toHaveBeenCalledTimes(2)
    expect(tab.view().phase).toBe('signed-out')
    expect(tab.left).toEqual([null])
  })

  it('T44: timed out, then tried again while the first call still runs: one call, never two', async () => {
    const tab = await signedIn()
    const from = tab.views.length
    const call = hold(tab)
    const first = tab.session.logout()
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS)
    await first
    expect(tab.view().phase).toBe('end-failed')

    const again = [tab.session.retryEnd(), tab.session.retryEnd()]
    expect(tab.view().phase).toBe('ending')
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS)
    await Promise.all(again)
    expect(tab.view().phase).toBe('end-failed')
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    neverSaidSignedOut(tab, from)

    // The late answer counts, with nobody waiting on it
    call.resolve()
    await settle()
    expect(tab.view().phase).toBe('signed-out')
    expect(tab.left).toEqual([null])
  })

  it('T44: a late refusal leaves "try again", which then makes a new call', async () => {
    const tab = await signedIn()
    const call = hold(tab)
    const first = tab.session.logout()
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS)
    await first
    call.reject(new Error('storage refused'))
    await settle()
    expect(tab.view().phase).toBe('end-failed')
    await tab.session.retryEnd()
    expect(tab.signOut).toHaveBeenCalledTimes(2)
    expect(tab.left).toEqual([null])
  })

  it.each([['done', true], ['refused', false]])(
    'T20, T45: timed out, B signed in, then the old call is %s: B keeps the page', async (_, works) => {
      const tab = openTab({ place: 'login' })
      await tab.load(null)
      const call = hold(tab)
      const result = tab.session.signIn(tab.popup(A))
      await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS)
      await result
      expect(tab.view().phase).toBe('end-failed')
      tab.profiles.b = active()
      tab.emit(B)
      await settle()
      const renders = tab.views.length

      if (works) call.resolve()
      else call.reject(new Error('storage refused'))
      await settle()
      expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'b' }, notice: null })
      expect(tab.views.length).toBe(renders)
      expect(tab.left).toEqual([])
      expect(tab.showLogin).not.toHaveBeenCalled()
    })

  it('T45: B\'s own logout is not finished by the call that was A\'s', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    const old = hold(tab)
    const result = tab.session.signIn(tab.popup(A))
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS)
    await result
    tab.profiles.b = active()
    tab.emit(B)
    await settle()

    const out = tab.session.logout(true)
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1) // still waiting its turn
    old.resolve()
    await out
    expect(tab.signOut).toHaveBeenCalledTimes(2)
    expect(tab.view().phase).toBe('signed-out')
  })

  it('T20: tried again after another account signed in, before its event: that session is not touched', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    refuse(tab)
    await tab.session.signIn(tab.popup(A))
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    tab.current = B
    const again = tab.session.retryEnd()
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    await again
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    tab.profiles.b = active()
    tab.emit(B)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'b' } })
  })

  it('T20: another account is there by the time the sign-out would start: it is not started', async () => {
    const tab = await signedIn()
    const context = tab.session.capture()!
    tab.current = B
    await tab.session.logout()
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.session.verdict(context)).toBe('stale')
  })
})

// ── Review round 1 ──────────────────────────────────────────────────────────

describe('F135: a new session of the same account starts with nothing', () => {
  const again = person('a', { authTime: 200 })

  /** The same, sitting on /login: nothing of the app is on screen, so this document goes on */
  async function atLogin(profile = active({ role: 'admin' })) {
    const tab = await signedIn(A, profile)
    tab.place = 'login'
    return tab
  }

  it.each([['app', ['signed-in-again']], ['login', []]] as const)(
    'on a page of the app the document is given up at once, before any answer (%s)', async (place, left) => {
      const tab = await signedIn(A, active({ role: 'admin' }))
      tab.place = place
      tab.readProfile.mockClear().mockReturnValueOnce(new Promise(() => {}))
      tab.emit(again)
      await settle()
      expect(tab.left).toEqual(left)
      expect(tab.view().user).toBeNull()
      expect(tab.readProfile).toHaveBeenCalledTimes(place === 'app' ? 0 : 1)
      expect(tab.signOut).not.toHaveBeenCalled()
    })

  it('and whatever the old document had out brings nothing back: read, request, event, retry', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    const answer = deferred<string>()
    const old = tab.session.request(() => answer.promise)
    await settle()
    tab.emit(again)
    await settle()
    answer.resolve('old data')
    expect(await old).toEqual({ kind: 'stale' })
    const send = vi.fn(async () => 'x')
    expect(await tab.session.request(send)).toEqual({ kind: 'stale' })
    expect(send).not.toHaveBeenCalled()
    tab.emit(person('a', { authTime: 200, refreshToken: 'later' }))
    await tab.session.retry()
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'loading', user: null })
    expect(tab.left).toEqual(['signed-in-again'])
  })

  it('brought back from the page cache, it is given up again', async () => {
    const tab = await signedIn()
    tab.emit(again)
    await settle()
    tab.session.onPageShow(true)
    expect(tab.left).toEqual(['signed-in-again', 'signed-in-again'])
  })

  it('a token refresh leaves the open page alone', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    tab.emit(person('a', { refreshToken: 'another' }))
    await settle()
    expect(tab.left).toEqual([])
    expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'admin' } })
  })

  it('while the profile is read, the old user and rights are gone', async () => {
    const tab = await atLogin()
    const slow = deferred<ProfileRead>()
    tab.readProfile.mockReturnValueOnce(slow.promise)
    tab.emit(again)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'loading', user: null })
    slow.resolve(active({ role: 'user' }))
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'user' } })
    expect(tab.left).toEqual([])
    // Lists loaded with the old rights are still in memory
    expect(tab.session.needsNewDocument()).toBe(true)
  })

  it.each<[string, () => Promise<ProfileRead>, number]>([
    ['unavailable', async () => unavailable, 0],
    ['a read that throws', async () => { throw httpError(503) }, 0],
    ['a timeout', () => new Promise(() => {}), PROFILE_TIMEOUT_MS],
  ])('new auth_time and %s: closed, session kept, and a way to try again', async (_, read, wait) => {
    const tab = await atLogin()
    tab.readProfile.mockImplementationOnce(read)
    tab.emit(again)
    await settle()
    await vi.advanceTimersByTimeAsync(wait)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'unavailable', user: null, notice: 'unavailable' })
    expect(tab.signOut).not.toHaveBeenCalled()

    tab.profiles.a = active({ role: 'user' })
    expect(await tab.session.retry()).toEqual({ kind: 'active', newDocument: true })
    expect(tab.view().user?.role).toBe('user')
  })

  it('the same through the popup', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    tab.place = 'login'
    tab.readProfile.mockResolvedValueOnce(unavailable)
    expect(await tab.session.signIn(tab.popup(person('a')))).toEqual({ kind: 'refused', notice: 'unavailable' })
    expect(tab.view()).toMatchObject({ phase: 'unavailable', user: null })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it.each([['turned off', active({ isActive: false }), 'disabled'], ['gone', missing, 'not-registered']])(
    'and the profile is %s: signed out, with the reason', async (_, read, notice) => {
      const tab = await atLogin()
      tab.profiles.a = read
      tab.emit(again)
      await settle()
      expect(tab.signOut).toHaveBeenCalledTimes(1)
      expect(tab.view()).toMatchObject({ phase: 'signed-out', user: null, notice })
    })
})

describe('F135-B: an event whose token cannot be read', () => {
  const again = person('a', { authTime: 200 })
  const unreadable = (tab: Tab) => tab.readToken.mockRejectedValueOnce(networkDown())

  it.each([['the same refresh token', A], ['another refresh token', person('a', { refreshToken: 'another' })]])(
    '%s: neither signed out nor closed — it may be a refresh', async (_, user) => {
      const tab = await signedIn(A, active({ role: 'admin' }))
      unreadable(tab)
      tab.emit(user)
      await settle()
      expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'admin' } })
      expect(tab.signOut).not.toHaveBeenCalled()
      expect(tab.left).toEqual([])
    })

  it('several refreshes with the network down, then up: still signed in, nothing read again', async () => {
    const tab = await signedIn()
    tab.readProfile.mockClear()
    for (let i = 0; i < 3; i++) { unreadable(tab); tab.emit(A); await settle() }
    tab.emit(A)
    await settle()
    expect(tab.view().phase).toBe('active')
    expect(tab.readProfile).not.toHaveBeenCalled()
    expect(tab.left).toEqual([])
  })

  it('a new session behind it is taken up at the next event that can be read', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    unreadable(tab)
    tab.emit(again)
    await settle()
    expect(tab.view().phase).toBe('active') // the residual risk: nothing says so yet
    tab.emit(again)
    await settle()
    expect(tab.view().user).toBeNull()
    expect(tab.left).toEqual(['signed-in-again'])
  })

  it.each(['before sending', 'after an answer that would sign out'])(
    'or by the first API call that reads the token, with no event (%s): the call is dropped and the old rights are gone', async (when) => {
      const tab = await signedIn(A, active({ role: 'admin' }))
      const send = vi.fn(async () => { tab.current = again; throw authError('TOKEN_REVOKED') })
      if (when === 'before sending') {
        unreadable(tab)
        tab.emit(again)
        await settle()
      }
      expect(await tab.session.request(send)).toEqual({ kind: 'stale' })
      await settle()
      expect(send).toHaveBeenCalledTimes(when === 'before sending' ? 0 : 1)
      expect(tab.view().user).toBeNull()
      expect(tab.left).toEqual(['signed-in-again'])
      expect(tab.signOut).not.toHaveBeenCalled()
    })

  it('auth_time not known from the start: the first readable one is taken as its own, without a sign-out', async () => {
    const tab = openTab()
    tab.profiles.a = active()
    tab.readToken.mockRejectedValueOnce(networkDown())
    await tab.load(A)
    expect(tab.view().phase).toBe('active')
    tab.emit(A)
    await settle()
    expect(tab.left).toEqual([])
    // Known from here on
    tab.emit(again)
    await settle()
    expect(tab.left).toEqual(['signed-in-again'])
  })
})

describe('F135-B: a token that was read proves the new session, whatever the next read does', () => {
  const second = person('a', { authTime: 200 })
  const third = person('a', { authTime: 300 })
  const info = (user: typeof A) => ({ token: `token-${user.uid}-${user.authTime}`, uid: user.uid, authTime: user.authTime })
  /** Admin A inside the app; the same account has signed in again, and the event for it could not read the token */
  async function missedEvent(place: 'app' | 'login' = 'app') {
    const tab = await signedIn(A, active({ role: 'admin' }))
    tab.place = place
    tab.readToken.mockRejectedValueOnce(networkDown())
    tab.emit(second)
    await settle()
    // Never read: nothing says it is not a refresh
    expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'admin' } })
    return tab
  }
  const nextReads = {
    'fails (B1)': (tab: Tab) => { tab.readToken.mockRejectedValue(networkDown()) },
    'never answers (B2)': (tab: Tab) => { tab.readToken.mockReturnValue(new Promise(() => {})) },
  }

  describe.each(Object.keys(nextReads) as (keyof typeof nextReads)[])('the read after it %s', (how) => {
    const once = (tab: Tab, user = second) => { nextReads[how](tab); tab.readToken.mockResolvedValueOnce(info(user)) }

    it('before an API call: not sent, and the old user and page are gone', async () => {
      const tab = await missedEvent()
      once(tab)
      const send = vi.fn(async () => 'x')
      expect(await tab.session.request(send)).toEqual({ kind: 'stale' })
      expect(send).not.toHaveBeenCalled()
      // At once, not when some later read comes back
      expect(tab.view()).toMatchObject({ phase: 'loading', user: null })
      expect(tab.left).toEqual(['signed-in-again'])
      expect(tab.signOut).not.toHaveBeenCalled()
      await settle()
      expect(tab.view().user).toBeNull()
      expect(tab.left).toEqual(['signed-in-again'])
    })

    it('while confirming an answer that would sign out: the same, and the new session is not signed out', async () => {
      const tab = await signedIn(A, active({ role: 'admin' }))
      const outcome = await tab.session.request(async () => {
        tab.current = second
        once(tab)
        throw authError('TOKEN_REVOKED')
      })
      expect(outcome).toEqual({ kind: 'stale' })
      expect(tab.view().user).toBeNull()
      expect(tab.left).toEqual(['signed-in-again'])
      expect(tab.signOut).not.toHaveBeenCalled()
    })

    it('at /login: closed until the new session has its own profile', async () => {
      const tab = await missedEvent('login')
      const slow = deferred<ProfileRead>()
      tab.readProfile.mockReturnValue(slow.promise)
      once(tab)
      await tab.session.request(async () => 'x')
      await settle()
      expect(tab.view()).toMatchObject({ phase: 'loading', user: null })
      expect(tab.left).toEqual([])
      expect(tab.signOut).not.toHaveBeenCalled()
    })

    it('auth_time unknown from the start, then read once: a later one is told apart from it', async () => {
      const tab = openTab()
      tab.profiles.a = active({ role: 'admin' })
      tab.readToken.mockRejectedValue(networkDown())
      await tab.load(A)
      expect(tab.view().phase).toBe('active')
      // The first that can be read, by a call and not by an event, is this session's own
      tab.readToken.mockResolvedValueOnce(info(A))
      expect(await tab.session.request(async () => 'x')).toEqual({ kind: 'ok', value: 'x' })
      expect(tab.left).toEqual([])
      tab.current = second
      once(tab)
      expect(await tab.session.request(async () => 'x')).toEqual({ kind: 'stale' })
      expect(tab.view().user).toBeNull()
      expect(tab.left).toEqual(['signed-in-again'])
    })
  })

  it('a context from before auth_time was known is held to it as well', async () => {
    const tab = openTab()
    tab.profiles.a = active({ role: 'admin' })
    tab.readToken.mockRejectedValueOnce(networkDown()).mockRejectedValueOnce(networkDown())
    await tab.load(A)
    const context = tab.session.capture()!
    expect(context.authTime).toBeNull()
    tab.emit(A)
    await settle()
    tab.current = second
    const send = vi.fn(async () => 'x')
    expect(await tab.session.request(send, { context })).toEqual({ kind: 'stale' })
    expect(send).not.toHaveBeenCalled()
    expect(tab.left).toEqual(['signed-in-again'])
  })

  it.each(['missing', 'active'] as const)('B3: a third session in between, profile %s: only the last one decides', async (kind) => {
    const tab = await missedEvent('login')
    tab.profiles.a = kind === 'missing' ? unavailable : active({ role: 'moderator' })
    const old = tab.session.capture()!
    const late = deferred<ReturnType<typeof info>>()
    tab.readToken.mockReturnValueOnce(late.promise)
    const send = vi.fn(async () => 'x')
    const outcome = tab.session.request(send, { context: old })
    // The third arrives and is taken up while the read for the second is out
    tab.emit(third)
    await settle()
    const now = tab.session.capture()!
    expect(now.authTime).toBe(300)
    const phases = tab.views.length
    late.resolve(info(second))
    expect(await outcome).toEqual({ kind: 'stale' })
    await settle()
    expect(send).not.toHaveBeenCalled()
    expect(tab.session.capture()).toEqual(now)
    expect(tab.views).toHaveLength(phases)
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('B3: the same while an answer is being confirmed', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    tab.place = 'login'
    const late = deferred<ReturnType<typeof info>>()
    const outcome = tab.session.request(async () => {
      tab.readToken.mockReturnValueOnce(late.promise)
      throw authError('TOKEN_REVOKED')
    })
    await settle()
    tab.emit(third)
    await settle()
    const now = tab.session.capture()!
    const phases = tab.views.length
    late.resolve(info(second))
    expect(await outcome).toEqual({ kind: 'stale' })
    await settle()
    expect(now.authTime).toBe(300)
    expect(tab.session.capture()).toEqual(now)
    expect(tab.views).toHaveLength(phases)
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('B3: the second is read when the third is already there, with no event: the third is found too', async () => {
    const tab = await missedEvent('login')
    tab.profiles.a = active({ role: 'moderator' })
    tab.current = third
    tab.readToken.mockResolvedValueOnce(info(second))
    await tab.session.request(async () => 'x')
    await settle()
    expect(tab.session.capture()?.authTime).toBe(300)
    expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'moderator' } })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('B3: an event read from before the new session, answered after it, does not bring the old one back', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    tab.place = 'login'
    const slowEvent = deferred<ReturnType<typeof info>>()
    tab.readToken.mockReturnValueOnce(slowEvent.promise)
    tab.emit(A)
    await settle()
    tab.current = second
    tab.profiles.a = active({ role: 'user' })
    await tab.session.request(async () => 'x')
    await settle()
    expect(tab.session.capture()?.authTime).toBe(200)
    slowEvent.resolve(info(A))
    await settle()
    expect(tab.session.capture()?.authTime).toBe(200)
    expect(tab.view()).toMatchObject({ phase: 'active', user: { role: 'user' } })
  })

  it('B4: refreshes and calls with the network going up and down: never closed, signed out or loaded again', async () => {
    const tab = await signedIn(A, active({ role: 'admin' }))
    tab.readProfile.mockClear()
    const from = tab.views.length
    for (let i = 0; i < 6; i++) {
      const down = i % 2 === 0
      if (down) tab.readToken.mockRejectedValueOnce(networkDown())
      tab.emit(person('a', { refreshToken: `rotated-${i}` }))
      await settle()
      if (down) tab.readToken.mockRejectedValueOnce(networkDown())
      expect((await tab.session.request(async () => 'x')).kind).toBe(down ? 'failed' : 'ok')
    }
    // Nor when the token cannot be read to confirm an answer that would sign out
    expect(await tab.session.request(async () => {
      tab.readToken.mockRejectedValueOnce(networkDown())
      throw authError('TOKEN_REVOKED')
    })).toMatchObject({ kind: 'failed' })
    await settle()
    expect(tab.views).toHaveLength(from)
    expect(tab.left).toEqual([])
    expect(tab.readProfile).not.toHaveBeenCalled()
    expect(tab.signOut).not.toHaveBeenCalled()
  })
})

describe('F136: a code means something only with its status', () => {
  const CODES = ['TOKEN_REVOKED', 'AUTH_USER_DISABLED', 'AUTH_USER_NOT_FOUND', 'TOKEN_EXPIRED', 'TOKEN_INVALID']
  const answers = [400, 403, 404, 408, 409, 500, 503, undefined].flatMap(status => CODES.flatMap(code => [
    [status, code, 'flat', { code }] as const, [status, code, 'nested', { data: { code } }] as const,
  ]))
  const failing = (status: number | undefined, data: unknown) =>
    status === undefined ? Object.assign(new Error('dropped'), { data }) : httpError(status, data)

  it.each(answers)('embed: %s with %s (%s) is sent once and ends nothing', async (status, _code, _shape, data) => {
    const tab = await signedIn()
    const send = vi.fn(async () => { throw failing(status, data) })
    expect(await tab.session.request(send, { retryExpired: true })).toMatchObject({ kind: 'failed' })
    await settle()
    expect(send).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view().phase).toBe('active')
  })

  it.each(answers)('accept: %s with %s (%s) is sent once and ends nothing', async (status, _code, _shape, data) => {
    const tab = await invited()
    tab.acceptInvitation.mockRejectedValueOnce(failing(status, data))
    await tab.session.accept('code')
    await settle()
    expect(tab.acceptInvitation).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it.each(CODES.slice(0, 3).flatMap(code => [[code, 'flat', { code }] as const, [code, 'nested', { data: { code } }] as const]))(
    'control: 401 with %s (%s) ends it, from embed and from accept', async (_code, _shape, data) => {
      const embed = await signedIn()
      expect(await embed.session.request(async () => { throw httpError(401, data) })).toEqual({ kind: 'ended' })
      await settle()
      expect(embed.signOut).toHaveBeenCalledTimes(1)

      const accept = await invited()
      accept.acceptInvitation.mockRejectedValueOnce(httpError(401, data))
      await accept.session.accept('code')
      expect(accept.signOut).toHaveBeenCalledTimes(1)
    })
})

describe('F137: an answer from a session that may have changed ends nothing by itself', () => {
  /** The refresh token changes once, while this read is out */
  const rotatesDuringRead = (tab: Tab, read: ProfileRead) =>
    tab.readProfile.mockImplementationOnce(async () => { tab.current = person('a', { refreshToken: 'another' }); return read })

  it.each([['missing', missing], ['inactive', active({ isActive: false })]])(
    '%s, then a second look finds an active profile: signed in, never signed out', async (_, first) => {
      const tab = openTab()
      rotatesDuringRead(tab, first)
      tab.profiles.a = active()
      await tab.load(A)
      expect(tab.readProfile).toHaveBeenCalledTimes(2)
      expect(tab.view().phase).toBe('active')
      expect(tab.signOut).not.toHaveBeenCalled()
    })

  it.each<[string, ProfileRead, string]>([['missing', missing, 'not-registered'], ['inactive', active({ isActive: false }), 'disabled']])(
    '%s twice: the second answer is for the session that is here, and ends it', async (_, read, notice) => {
      const tab = openTab()
      rotatesDuringRead(tab, read)
      tab.profiles.a = read
      await tab.load(A)
      expect(tab.signOut).toHaveBeenCalledTimes(1)
      expect(tab.view()).toMatchObject({ phase: 'signed-out', notice })
    })

  it('changing at every read: "try again", not a loop and not a sign-out', async () => {
    const tab = openTab()
    let n = 0
    tab.readProfile.mockImplementation(async () => {
      // Far past the limit, stop: a rule that loops should fail here, not exhaust the test runner
      if (n < 20) tab.current = person('a', { refreshToken: `r${n++}` })
      return missing
    })
    await tab.load(A)
    expect(tab.view()).toMatchObject({ phase: 'unavailable', user: null })
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(n).toBeLessThan(5)
  })

  it('recovery after a refused accept: looks again before it signs out', async () => {
    const tab = await invited()
    tab.acceptInvitation.mockResolvedValueOnce({ success: false, error: 'Already processed' })
    rotatesDuringRead(tab, missing)
    tab.profiles.a = active()
    expect(await tab.session.accept('code')).toEqual({ kind: 'registered' })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('no invitation at /login, from a check it changed under: not signed out', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    tab.checkInvitation.mockImplementationOnce(async () => { tab.current = person('a', { refreshToken: 'another' }); return noInvitation })
    expect(await tab.session.signIn(tab.popup(A))).toEqual({ kind: 'refused', notice: 'unavailable' })
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(await tab.session.retry()).toEqual({ kind: 'refused', notice: 'not-registered' })
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  const refuse = (tab: Tab) => tab.signOut.mockImplementationOnce(async () => { tab.current = null; throw new Error('storage refused') })

  it('trying the sign-out again when another token is there: looked at anew, not signed out', async () => {
    const tab = openTab({ place: 'login' })
    tab.profiles.a = active({ isActive: false })
    refuse(tab)
    await tab.load(A)
    expect(tab.view().phase).toBe('end-failed')
    tab.profiles.a = active()
    tab.current = person('a', { refreshToken: 'another' })
    await tab.session.retryEnd()
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.view().phase).toBe('active')
  })

  it('and when the token cannot be read: still not finished, nothing sent', async () => {
    const tab = openTab({ place: 'login' })
    tab.profiles.a = active({ isActive: false })
    refuse(tab)
    await tab.load(A)
    tab.current = A
    tab.readToken.mockRejectedValueOnce(networkDown())
    await tab.session.retryEnd()
    expect(tab.view().phase).toBe('end-failed')
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('changed at any step after the answer: signOut is never called on the changed session', async () => {
    let afterChange = 0
    let calls = 0
    for (let step = 0; step < 24; step++) {
      for (const answer of ['missing', 'inactive', 'revoked'] as const) {
        const tab = openTab()
        tab.profiles.a = active()
        const change = () => void (async () => {
          for (let i = 0; i < step; i++) await Promise.resolve()
          if (tab.current) tab.current = person('a', { refreshToken: 'another' })
        })()
        const signOut = tab.signOut.getMockImplementation()!
        tab.signOut.mockImplementation(async () => {
          calls++
          if (tab.current?.refreshToken === 'another') afterChange++
          await signOut()
        })
        if (answer === 'revoked') {
          await tab.load(A)
          await tab.session.request(async () => { change(); throw authError('TOKEN_REVOKED') })
        } else {
          tab.readProfile.mockImplementationOnce(async () => { change(); return answer === 'missing' ? missing : active({ isActive: false }) })
          await tab.load(A)
        }
        await settle()
      }
    }
    expect(afterChange).toBe(0)
    // The late steps, after everything was decided, do sign out
    expect(calls).toBeGreaterThan(0)
  })

  it('AC9: a call sent while the sign-out is running does not change its reason', async () => {
    const tab = await signedIn()
    const call = deferred()
    tab.signOut.mockImplementationOnce(() => call.promise) // the SDK still has its user
    await tab.session.request(async () => { throw authError('TOKEN_REVOKED') })
    await tab.session.request(async () => { throw authError('AUTH_USER_DISABLED') })
    tab.current = null
    call.resolve()
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.left).toEqual(['revoked'])
  })

  it('a logout the user asked for goes through, whatever the token does', async () => {
    const tab = await signedIn()
    refuse(tab)
    await tab.session.logout()
    tab.current = person('a', { refreshToken: 'another' })
    await tab.session.retryEnd()
    expect(tab.signOut).toHaveBeenCalledTimes(2)
    expect(tab.left).toEqual([null])
  })

  it('a sign-out that finishes late, with a session there again: that one is looked at, not closed', async () => {
    const tab = openTab({ place: 'login' })
    await tab.load(null)
    const call = deferred()
    tab.signOut.mockImplementationOnce(() => { tab.current = null; return call.promise })
    const result = tab.session.signIn(tab.popup(A)) // no profile
    await vi.advanceTimersByTimeAsync(SIGN_OUT_TIMEOUT_MS)
    await result
    tab.profiles.a = active()
    tab.current = person('a', { refreshToken: 'another' })
    call.resolve()
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'a' } })
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })
})

describe('F139: an old invitation operation leaves the next session alone', () => {
  it('an accept that ends after somebody else is waiting to accept', async () => {
    const tab = await invited()
    const answer = deferred<InvitationAcceptResponse>()
    tab.acceptInvitation.mockReturnValueOnce(answer.promise)
    const outcome = tab.session.accept('code')
    await settle()
    tab.emit(B)
    await settle()
    expect(tab.view()).toMatchObject({ phase: 'pending-invite', pendingIdentity: { uid: 'b' } })
    tab.place = 'login'
    answer.reject(networkDown())
    expect(await outcome).toEqual({ kind: 'stale' })
    await settle()
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('that next person leaves while the old accept is still out: their session ends, as D1 says', async () => {
    const tab = await invited()
    tab.acceptInvitation.mockReturnValueOnce(new Promise(() => {}))
    void tab.session.accept('code')
    await settle()
    tab.emit(B)
    await settle()
    tab.place = 'login'
    await tab.session.leaveInvite()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('a refusal of a link that has been replaced by another leaves the session for that one', async () => {
    const tab = await invited()
    tab.acceptInvitation.mockResolvedValueOnce({ success: false, error: 'Expired' })
    expect(await tab.session.accept('old', { wanted: () => false })).toEqual({ kind: 'refused', error: 'Expired' })
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view()).toMatchObject({ phase: 'pending-invite', pendingIdentity: { uid: 'a' } })
  })

  it('"cannot be used", found out for A, does not end B\'s session', async () => {
    const tab = await invited()
    const context = tab.session.capture()
    tab.emit(B)
    await settle()
    await tab.session.dropPending(context)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view().pendingIdentity?.uid).toBe('b')
  })

  it('and for a session whose token changed: the profile is read again first', async () => {
    const tab = await invited()
    const context = tab.session.capture()
    tab.current = person('a', { refreshToken: 'another' })
    tab.profiles.a = active()
    await tab.session.dropPending(context)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view().phase).toBe('active')
  })
})

describe('F139-B: another invitation is opened while the last one is being cleaned up', () => {
  /** Runs `change` in the middle of the token read that confirms the session, which is the last wait before signing out */
  const duringConfirm = (tab: Tab, change: () => void, skip = 0) => {
    const read = tab.readToken.getMockImplementation()!
    for (let i = 0; i < skip; i++) tab.readToken.mockImplementationOnce(read)
    tab.readToken.mockImplementationOnce(async (...args) => { const info = await read(...args); change(); return info })
  }
  const waiting = { phase: 'pending-invite', pendingIdentity: { uid: 'a' } }

  it('"cannot be used" or "not for you", confirmed too late: still waiting, for the new link', async () => {
    const tab = await invited()
    let wanted = true
    duringConfirm(tab, () => { wanted = false })
    await tab.session.dropPending(undefined, () => wanted)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view()).toMatchObject(waiting)
    // Not even closed for a moment: the page would show "signing out"
    expect(tab.views.map(view => view.phase)).not.toContain('ending')
  })

  it('and with the link still open, signed out once', async () => {
    const tab = await invited()
    await tab.session.dropPending(undefined, () => true)
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('the same when the token changed and the profile is read again', async () => {
    for (const at of ['profile', 'confirm', 'last confirm'] as const) {
      const tab = await invited()
      const context = tab.session.capture()
      let wanted = true
      tab.current = person('a', { refreshToken: 'another' })
      tab.readProfile.mockImplementationOnce(async () => {
        if (at === 'profile') wanted = false
        // Once for the profile that was read, and once more for the sign-out itself
        else duringConfirm(tab, () => { wanted = false }, at === 'confirm' ? 0 : 1)
        return missing
      })
      await tab.session.dropPending(context, () => wanted)
      expect(wanted).toBe(false)
      expect(tab.signOut).not.toHaveBeenCalled()
      expect(tab.view()).toMatchObject(waiting)
    }
  })

  it('at every step of the cleanup: signOut is never called once the link has changed', async () => {
    let late = 0
    let calls = 0
    for (let step = 0; step < 24; step++) {
      for (const by of ['drop', 'accept'] as const) {
        const tab = await invited()
        let wanted = true
        const signOut = tab.signOut.getMockImplementation()!
        tab.signOut.mockImplementation(async () => { calls++; if (!wanted) late++; await signOut() })
        const change = () => void (async () => { for (let i = 0; i < step; i++) await Promise.resolve(); wanted = false })()
        if (by === 'drop') {
          change()
          await tab.session.dropPending(undefined, () => wanted)
        } else {
          tab.acceptInvitation.mockImplementationOnce(async () => { change(); return { success: false, error: 'Expired' } })
          await tab.session.accept('old', { wanted: () => wanted })
        }
        await settle()
        if (!tab.signOut.mock.calls.length) expect(tab.view()).toMatchObject(waiting)
      }
    }
    expect(late).toBe(0)
    expect(calls).toBeGreaterThan(0)
  })

  it('an earlier sign-out was still running: asked again when its turn comes', async () => {
    const tab = await invited(B)
    const slow = deferred()
    tab.signOut.mockImplementationOnce(() => slow.promise)
    void tab.session.logout(true)
    await settle()
    tab.emit(A)
    await settle()
    expect(tab.view()).toMatchObject(waiting)
    let wanted = true
    const cleanup = tab.session.dropPending(undefined, () => wanted)
    await settle()
    wanted = false
    slow.resolve()
    await cleanup
    await settle()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
    expect(tab.view()).toMatchObject(waiting)
  })

  it('but a press on "sign out again" is the user\'s own', async () => {
    const tab = await invited()
    let wanted = true
    tab.signOut.mockRejectedValueOnce(new Error('storage refused'))
    await tab.session.dropPending(undefined, () => wanted)
    expect(tab.view().phase).toBe('end-failed')
    wanted = false
    await tab.session.retryEnd()
    expect(tab.signOut).toHaveBeenCalledTimes(2)
    expect(tab.view().phase).toBe('signed-out')
  })

  it('an accept whose answer was lost, for a replaced link: the wait for the new one goes on', async () => {
    const tab = await invited()
    tab.acceptInvitation.mockRejectedValueOnce(networkDown())
    expect(await tab.session.accept('old', { wanted: () => false })).toEqual({ kind: 'unresolved' })
    expect(tab.view()).toMatchObject(waiting)
  })

  it.each([
    ['accepted', async (tab: Tab) => { tab.acceptInvitation.mockResolvedValueOnce(created(A)) }, 'accepted'],
    ['accepted, and the answer was lost', async (tab: Tab) => { tab.acceptInvitation.mockRejectedValueOnce(networkDown()); tab.profiles.a = active() }, 'registered'],
  ])('%s for a replaced link: the account it made is signed in all the same', async (_, prepare, kind) => {
    const tab = await invited()
    await prepare(tab)
    expect((await tab.session.accept('old', { wanted: () => false })).kind).toBe(kind)
    expect(tab.view()).toMatchObject({ phase: 'active', user: { uid: 'a' } })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it.each<[string, (tab: Tab) => void]>([
    ['revoked', tab => { tab.acceptInvitation.mockRejectedValueOnce(authError('TOKEN_REVOKED')) }],
    ['turned off', tab => { tab.acceptInvitation.mockResolvedValueOnce({ success: false, error: 'Profile exists' }); tab.profiles.a = active({ isActive: false }) }],
  ])('%s is about the account, not the link: signed out whatever link is open', async (_, prepare) => {
    const tab = await invited()
    prepare(tab)
    await tab.session.accept('old', { wanted: () => false })
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })
})
