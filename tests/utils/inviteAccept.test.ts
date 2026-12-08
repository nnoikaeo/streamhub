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

import { describe, it, expect } from 'vitest'
import { acceptedSessionUser, createAttemptGuard, POPUP_HINT_DELAY_MS } from '../../app/utils/inviteAccept'
import type { StoredUser } from '../../app/types/invitation'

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
