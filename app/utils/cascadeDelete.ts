/**
 * Delete-direction reference cleanup (BUG-005).
 *
 * Group membership is stored on both sides: `user.groups[]` ↔
 * `group.members[]`. Create and edit already sync both ways (see
 * groupSync.ts), but deleting a group left its id on every member — it kept
 * showing as a badge on the admin users table.
 *
 * The planner here answers "what else has to change" without touching
 * Firestore, so the count shown in the confirm dialog comes from the same
 * calculation that performs the cleanup.
 *
 * There is no user counterpart: deleting a user from the client is closed
 * (see hardDelete.ts), so nothing may strip a user's references on its own.
 */

import type { User } from '~/types/dashboard'

export interface GroupDeleteCascade {
  /** Users whose `groups[]` names the group being deleted */
  userIds: string[]
}

/**
 * Who loses membership when this group goes away.
 *
 * Reads `user.groups[]` rather than `group.members[]`: access control reads the
 * user side, so it is the one that must end up clean — and the two can already
 * disagree on legacy records.
 */
export function planGroupDeleteCascade(groupId: string, users: User[]): GroupDeleteCascade {
  return {
    userIds: users.filter(u => (u.groups ?? []).includes(groupId)).map(u => u.uid),
  }
}

/**
 * Strip the deleted group from every user that named it.
 * Returns the number of user writes performed.
 */
export async function applyGroupDeleteCascade(
  groupId: string,
  cascade: GroupDeleteCascade,
  users: User[],
  updateUser: (uid: string, data: Partial<User>) => Promise<User | undefined>
): Promise<number> {
  const writes: Promise<unknown>[] = []

  for (const uid of cascade.userIds) {
    const user = users.find(u => u.uid === uid)
    if (!user) continue
    writes.push(updateUser(uid, { groups: (user.groups ?? []).filter(g => g !== groupId) }))
  }

  await Promise.all(writes)
  return writes.length
}
