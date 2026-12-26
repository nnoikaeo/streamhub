import { defineStore } from 'pinia'

import type { SessionNotice, SessionPhase } from '~/utils/authSession'
import type { AuthIdentity } from '~/utils/inviteAccept'

export interface UserData {
  uid: string
  email: string | null
  displayName: string | null
  photoURL: string | null
  role?: string
  company?: string  // Company code (e.g., 'STTH', 'STTN') - NEW for multi-company support
  /** Group ids from `users.groups[]` — shown in the user menu; access is decided server-side */
  groups?: string[]
}

/** What the pages may know about the session. Never a token. */
export interface SessionState {
  phase: SessionPhase
  notice: SessionNotice | null
}

export const useAuthStore = defineStore('auth', () => {
  const user = ref<UserData | null>(null)
  /**
   * Signed in to Google on the invite page, with no profile here yet. Kept out
   * of `user`, so nothing that asks `isAuthenticated` lets them in.
   */
  const pendingIdentity = ref<AuthIdentity | null>(null)
  const session = ref<SessionState>({ phase: 'initializing', notice: null })
  const loading = ref(true)
  const authError = ref<string | null>(null)
  const isAuthenticated = computed(() => !!user.value)
  const userCompany = computed(() => user.value?.company || null)

  const setUser = (newUser: UserData | null) => {
    user.value = newUser
  }

  const setPendingIdentity = (identity: AuthIdentity | null) => {
    pendingIdentity.value = identity
  }

  const setSession = (state: SessionState) => {
    session.value = state
  }

  const setLoading = (newLoading: boolean) => {
    loading.value = newLoading
  }

  const setCompany = (companyCode: string) => {
    if (user.value) {
      user.value.company = companyCode
    }
  }

  const setAuthError = (error: string | null) => {
    authError.value = error
  }

  const clearAuthError = () => {
    authError.value = null
  }

  return {
    user,
    pendingIdentity,
    session,
    loading,
    authError,
    isAuthenticated,
    userCompany,
    setUser,
    setPendingIdentity,
    setSession,
    setLoading,
    setCompany,
    setAuthError,
    clearAuthError
  }
})
