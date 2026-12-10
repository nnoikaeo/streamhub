/**
 * Admin Users Management Composable
 *
 * Wrapper around the generic useAdminResource composable for managing users
 *
 * Usage:
 * const { items: users, loading, fetch, create, update, delete } = useAdminUsers()
 */

import { useAdminResource } from './useAdminResource'
import type { User } from '~/types/dashboard'

export function useAdminUsers(options?: { skipCompanyFilter?: boolean }) {
  const resource = useAdminResource<User>({
    resourceName: 'users',
    idKey: 'uid',
    displayKey: 'email',
    idPrefix: 'user_',
    // Permission pickers need every user (cross-company sharing), so callers can
    // opt out of the moderator company filter. [DESIGN-001]
    skipCompanyFilter: options?.skipCompanyFilter ?? false,
    defaults: {
      role: 'user',
      groups: [],
      isActive: true
    }
  })

  const { isFirestore } = useServiceMode()

  /**
   * Turn an account on or off — the status switch on /admin/users.
   *
   * In Firestore mode this goes through the server, which checks the caller is
   * an active admin and writes the change and its audit entry together
   * (server/api/users/[uid]/active.put.ts). A client `updateDoc` would change
   * `isActive` with no record of who did it. The JSON mock keeps its own route.
   */
  const setUserActive = async (uid: string, isActive: boolean): Promise<void> => {
    if (!isFirestore) {
      await resource.update(uid, { isActive })
      return
    }
    const token = await useAuth().getIdToken()
    if (!token) throw new Error('Not signed in')
    await $fetch(`/api/users/${encodeURIComponent(uid)}/active`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}` },
      body: { isActive },
    })
    await resource.fetch()
  }

  // Create backward-compatible aliases for existing page code
  return {
    // Generic API first so the aliases below win on any overlapping key
    ...resource,

    users: resource.items,
    loading: resource.loading,
    error: resource.error,
    fetchUsers: resource.fetch,
    createUser: resource.create,
    updateUser: resource.update,
    deleteUser: resource.delete,
    setUserActive,
  }
}
