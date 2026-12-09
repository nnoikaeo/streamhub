import type { Invitation, InvitationUpdateResponse } from '~/types/invitation'
import { useAdminResource } from './useAdminResource'

export function useAdminInvitations() {
  const { apiBase: getApiBase } = useServiceMode()
  const apiBase = getApiBase('invitations')

  const resource = useAdminResource<Invitation>({
    resourceName: 'invitations',
    idKey: 'id',
    displayKey: 'email',
    idPrefix: 'inv_',
    defaults: {
      status: 'pending',
      assignedFolders: [],
      assignedGroups: []
    }
  })

  const invitations = resource.items
  const fetchInvitations = resource.fetch

  const getAuthHeaders = async (): Promise<Record<string, string>> => {
    try {
      const { getIdToken } = useAuth()
      const token = await getIdToken()
      return token ? { Authorization: `Bearer ${token}` } : {}
    } catch {
      return {}
    }
  }

  // The server records who did it from the token, and sets the new expiry
  // itself — PUT accepts exactly these two bodies (parseInvitationChange)
  const cancelInvitation = async (id: string) => {
    const headers = await getAuthHeaders()
    await $fetch<InvitationUpdateResponse>(`${apiBase}/${id}`, {
      method: 'PUT',
      headers,
      body: { status: 'cancelled' }
    })
    await resource.fetch()
  }

  const resendInvitation = async (id: string) => {
    const headers = await getAuthHeaders()
    const response = await $fetch<InvitationUpdateResponse>(`${apiBase}/${id}`, {
      method: 'PUT',
      headers,
      body: { status: 'pending', resend: true }
    })
    await resource.fetch()
    return { emailSent: response?.emailSent === true }
  }

  // Read side only. useAdminResource's create/update/delete write to Firestore
  // straight from the browser; every invitation write goes through the server
  // (it checks the caller, sends the mail, writes the audit), and
  // firestore.rules refuses client writes to this collection.
  return {
    invitations,
    fetchInvitations,
    loading: resource.loading,
    error: resource.error,
    cancelInvitation,
    resendInvitation
  }
}
