/**
 * Tests for app/utils/inviteAccept.ts
 *
 * BUG-044: right after accepting on /invite/accept the header showed the
 * Google account's name ("Engineering Control") and no group badge, while the
 * profile the server had written held the invited name and groups.
 *
 * BUG-045: retrying the Google popup while the first one is still pending
 * makes Firebase fail the first promise after the retry began — the guard
 * keeps that late result from resetting the page.
 */

import { describe, it, expect, vi } from 'vitest'
import { acceptedSessionUser, createAttemptGuard, createInviteCheck, POPUP_HINT_DELAY_MS } from '../../app/utils/inviteAccept'
import type { InvitationVerifyResponse, StoredUser } from '../../app/types/invitation'
import { active, deferred, networkDown, openTab, person, settle } from '../fixtures/fakeSession'

const identity = {
  uid: 'eEatQFwDe9OQYFg3zJtxy2OFeeC3',
  email: 'enc.streamwash@gmail.com',
  displayName: 'Engineering Control',
  photoURL: 'https://lh3.googleusercontent.com/a/photo'
}

const created: StoredUser = {
  uid: identity.uid,
  email: identity.email,
  firstName: 'ทดสอบ',
  lastName: 'เชิญใหม่',
  role: 'moderator',
  company: 'STTH',
  groups: ['analytics'],
  isActive: true
}

describe('acceptedSessionUser', () => {
  it('names the session after the invitation, not the Google account', () => {
    expect(acceptedSessionUser(identity, created).displayName).toBe('ทดสอบ เชิญใหม่')
  })

  it('carries the groups the server just wrote', () => {
    expect(acceptedSessionUser(identity, created).groups).toEqual(['analytics'])
  })

  it('takes role and company from the created user', () => {
    const user = acceptedSessionUser(identity, created)
    expect(user.role).toBe('moderator')
    expect(user.company).toBe('STTH')
  })

  it('keeps the Firebase identity: uid, email and photo', () => {
    const user = acceptedSessionUser(identity, created)
    expect(user.uid).toBe(identity.uid)
    expect(user.email).toBe(identity.email)
    expect(user.photoURL).toBe(identity.photoURL)
  })

  it('falls back to the Google name for an invitation sent without a name', () => {
    const unnamed: StoredUser = { ...created, firstName: undefined, lastName: undefined }
    expect(acceptedSessionUser(identity, unnamed).displayName).toBe('Engineering Control')
  })

  it('uses a single name part on its own', () => {
    const firstOnly: StoredUser = { ...created, lastName: undefined }
    expect(acceptedSessionUser(identity, firstOnly).displayName).toBe('ทดสอบ')
  })
})

describe('createAttemptGuard', () => {
  it('treats the only attempt as current', () => {
    const guard = createAttemptGuard()
    const a = guard.start()
    expect(guard.isCurrent(a)).toBe(true)
  })

  it('makes the first attempt stale once a retry starts', () => {
    const guard = createAttemptGuard()
    const first = guard.start()
    const retry = guard.start()
    expect(guard.isCurrent(first)).toBe(false)
    expect(guard.isCurrent(retry)).toBe(true)
  })

  it('lets a late-settling first attempt be ignored after the retry', async () => {
    const guard = createAttemptGuard()
    let state = 'valid'
    let failFirst!: () => void
    const firstPopup = new Promise<void>((resolve) => { failFirst = resolve })

    const run = async (popup: Promise<void>, outcome: string) => {
      const attempt = guard.start()
      state = 'processing'
      await popup
      if (!guard.isCurrent(attempt)) return
      state = outcome
    }

    const first = run(firstPopup, 'valid')
    const retry = run(new Promise<void>(() => {}), 'success')
    failFirst() // Firebase cancels the first popup when the retry opens one
    await first
    void retry
    expect(state).toBe('processing')
  })

  it('reset makes every attempt in flight stale', () => {
    const guard = createAttemptGuard()
    const a = guard.start()
    guard.reset()
    expect(guard.isCurrent(a)).toBe(false)
  })
})

describe('POPUP_HINT_DELAY_MS', () => {
  it('waits long enough for a normal account pick, short of a minute', () => {
    expect(POPUP_HINT_DELAY_MS).toBeGreaterThanOrEqual(5_000)
    expect(POPUP_HINT_DELAY_MS).toBeLessThan(60_000)
  })
})

describe('createInviteCheck (F139)', () => {
  const A = person('a')
  const B = person('b')
  const expired: InvitationVerifyResponse = { success: false, status: 'expired' }
  const valid = { success: true, status: 'valid', data: { email: 'a@demo.test' } } as InvitationVerifyResponse

  /** The invite page with A signed in to Google and no profile */
  async function page() {
    const tab = openTab({ place: 'invite' })
    await tab.load(A)
    const read = vi.fn(async (_code: string) => expired)
    return { tab, read, check: createInviteCheck(tab.session, read) }
  }

  it.each(['expired', 'cancelled', 'not_found', 'already_accepted'] as const)('%s: the person waiting is signed out, once', async (status) => {
    const { tab, read, check } = await page()
    read.mockResolvedValueOnce({ success: false, status })
    expect(await check.run('code')).toEqual({ success: false, status })
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('no code in the link: nothing is asked, and the person waiting is signed out', async () => {
    const { tab, read, check } = await page()
    expect(await check.run('')).toEqual({ success: false, status: 'no-code' })
    expect(read).not.toHaveBeenCalled()
    expect(tab.signOut).toHaveBeenCalledTimes(1)
  })

  it('someone with a profile stays signed in', async () => {
    const { tab, check } = await page()
    tab.profiles.b = active()
    tab.emit(B)
    await settle()
    await check.run('code')
    await check.run('')
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('a check that failed says nothing: session kept', async () => {
    const { tab, read, check } = await page()
    read.mockRejectedValueOnce(networkDown())
    expect(await check.run('code')).toEqual({ success: false, status: 'failed' })
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it('the account changed while it was out: asked again for the one here now, who is not cut off by the old answer', async () => {
    const { tab, read, check } = await page()
    const old = deferred<InvitationVerifyResponse>()
    read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(valid)
    const result = check.run('code')
    tab.emit(B)
    await settle()
    old.resolve(expired)
    expect(await result).toEqual(valid)
    expect(read).toHaveBeenCalledTimes(2)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view().pendingIdentity?.uid).toBe('b')
  })

  it('somebody else at every look: gives up without signing anyone out', async () => {
    const { tab, read, check } = await page()
    let n = 0
    read.mockImplementation(async () => { tab.emit(person(`p${n++}`)); await settle(); return expired })
    await check.run('code')
    expect(n).toBe(3)
    expect(tab.signOut).not.toHaveBeenCalled()
  })

  it.each(['a newer check', 'reset'])('an old answer after %s changes nothing', async (how) => {
    const { tab, read, check } = await page()
    const old = deferred<InvitationVerifyResponse>()
    read.mockReturnValueOnce(old.promise).mockResolvedValueOnce(valid)
    const result = check.run('old')
    if (how === 'reset') check.reset()
    else expect(await check.run('new')).toEqual(valid)
    old.resolve(expired)
    expect(await result).toBeNull()
    expect(tab.signOut).not.toHaveBeenCalled()
  })
  // F139-A: looking a link up needs nobody signed in, and the answer names no
  // person. The page then compares the address with whoever is here.
  it('a usable link, answered after the account changed: the answer stands, and nobody is signed out for it', async () => {
    const { tab, read, check } = await page()
    const old = deferred<InvitationVerifyResponse>()
    read.mockReturnValueOnce(old.promise)
    const result = check.run('code')
    tab.emit(B)
    await settle()
    old.resolve(valid)
    expect(await result).toEqual(valid)
    expect(read).toHaveBeenCalledTimes(1)
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view().pendingIdentity?.uid).toBe('b')
  })

  // F139-B. `reset` is what the page does when its link changes, also to the same one again.
  it.each(['expired', 'cancelled'] as const)('%s, and the link is replaced while the session is being confirmed: not signed out', async (status) => {
    const { tab, read, check } = await page()
    read.mockResolvedValueOnce({ success: false, status })
    const token = deferred()
    const readToken = tab.readToken.getMockImplementation()!
    tab.readToken.mockImplementationOnce(async (...args) => { await token.promise; return readToken(...args) })
    const result = check.run('A')
    await settle()
    expect(tab.view().phase).toBe('pending-invite')
    check.reset() // to B
    check.reset() // and back to A
    read.mockResolvedValueOnce(valid)
    expect(await check.run('A')).toEqual(valid)
    token.resolve()
    expect(await result).toBeNull()
    expect(tab.signOut).not.toHaveBeenCalled()
    expect(tab.view()).toMatchObject({ phase: 'pending-invite', pendingIdentity: { uid: 'a' } })
  })
})
