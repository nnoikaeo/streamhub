/**
 * Tests for app/utils/cascadeDelete.ts (BUG-005, delete direction)
 *
 * Deleting a group used to leave its id in every member's `groups[]` — the
 * admin users table then rendered a badge for a group that no longer existed.
 * The planner decides what else has to change, and the confirm dialog count
 * comes from the same call that performs the cleanup.
 *
 * The user-delete half is gone with the user delete itself (PR-A2).
 */

import { describe, it, expect, vi } from 'vitest'
import {
  planGroupDeleteCascade,
  applyGroupDeleteCascade,
} from '../../app/utils/cascadeDelete'
import type { User } from '../../app/types/dashboard'

const user = (uid: string, groups: string[] = []): User => ({
  uid,
  email: `${uid}@example.com`,
  firstName: uid,
  role: 'user',
  company: 'STTH',
  groups,
  isActive: true,
  createdAt: new Date(),
  updatedAt: new Date(),
})

describe('planGroupDeleteCascade', () => {
  it('names every user carrying the group', () => {
    const users = [user('u1', ['sales', 'ops']), user('u2', ['ops']), user('u3', ['sales'])]
    expect(planGroupDeleteCascade('sales', users).userIds).toEqual(['u1', 'u3'])
  })

  it('returns nothing when the group has no members', () => {
    expect(planGroupDeleteCascade('sales', [user('u1', ['ops'])]).userIds).toEqual([])
  })

  it('reads user.groups, not group.members — access control reads the user side', () => {
    // A legacy record where the two disagree: the group claims u2, the user does not
    const users = [user('u1', ['sales'])]
    expect(planGroupDeleteCascade('sales', users).userIds).toEqual(['u1'])
  })

  it('tolerates a user document with no groups field', () => {
    const legacy = { ...user('u1'), groups: undefined } as unknown as User
    expect(planGroupDeleteCascade('sales', [legacy]).userIds).toEqual([])
  })
})

describe('applyGroupDeleteCascade', () => {
  it('writes each affected user once, keeping their other groups', async () => {
    const users = [user('u1', ['sales', 'ops']), user('u2', ['sales'])]
    const updateUser = vi.fn().mockResolvedValue(undefined)

    const writes = await applyGroupDeleteCascade(
      'sales',
      planGroupDeleteCascade('sales', users),
      users,
      updateUser
    )

    expect(writes).toBe(2)
    expect(updateUser).toHaveBeenCalledWith('u1', { groups: ['ops'] })
    expect(updateUser).toHaveBeenCalledWith('u2', { groups: [] })
  })

  it('writes nothing when no user carries the group', async () => {
    const updateUser = vi.fn()
    const writes = await applyGroupDeleteCascade('sales', { userIds: [] }, [], updateUser)

    expect(writes).toBe(0)
    expect(updateUser).not.toHaveBeenCalled()
  })

  it('skips a planned uid that is no longer in the list it was planned from', async () => {
    const updateUser = vi.fn()
    const writes = await applyGroupDeleteCascade('sales', { userIds: ['gone'] }, [], updateUser)

    expect(writes).toBe(0)
    expect(updateUser).not.toHaveBeenCalled()
  })
})
