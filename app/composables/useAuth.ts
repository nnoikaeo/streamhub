import { getIdTokenResult, onIdTokenChanged, signInWithPopup, signOut, GoogleAuthProvider } from 'firebase/auth'
import type { User as FirebaseUser } from 'firebase/auth'
import { doc, getDocFromServer } from 'firebase/firestore'
import { useAuthStore } from '~/stores/auth'
import { usePermissionsStore } from '~/stores/permissions'
import type { InvitationAcceptResponse, InvitationCheckResponse } from '~/types/invitation'
import { createAuthSession, type AuthSession, type ProfileRead, type SessionPlace, type SessionUser, type UserProfile } from '~/utils/authSession'
import { SESSION_NOTICES } from '~/utils/errorMessages'
import { loginUrl } from '~/utils/returnTo'

export interface SignInOutcome {
  success: boolean
  error?: string
  /** Another account was open here before: go on with a page load, not the router */
  newDocument?: boolean
}

/** One session, and one Firebase listener, per tab — however many components call useAuth */
let shared: AuthSession | null = null

function createSharedSession(): AuthSession {
  const { $firebase } = useNuxtApp()
  const authStore = useAuthStore()
  const permissionsStore = usePermissionsStore()
  const { isFirestore, apiBase } = useServiceMode()
  const router = useRouter()
  const invitations = apiBase('invitations')

  const asSessionUser = (user: FirebaseUser | null) => user as SessionUser | null

  /** `missing` only when the server answered; a cached or failed read is `unavailable` */
  const readProfile = async (user: SessionUser, token: string | null): Promise<ProfileRead> => {
    if (isFirestore) {
      // From the server: a cached "not there" would sign the person out
      const snap = await getDocFromServer(doc($firebase.db, 'users', user.uid))
      return snap.exists() ? { kind: 'found', profile: { uid: snap.id, ...snap.data() } } : { kind: 'missing' }
    }
    return readMockProfile(user.uid, token)
  }

  const place = (): SessionPlace => {
    const path = window.location.pathname
    return path.startsWith('/invite/') ? 'invite' : path.startsWith('/login') ? 'login' : 'app'
  }
  const comeBackTo = () => place() === 'login'
    ? new URLSearchParams(window.location.search).get('returnTo') ?? undefined
    : window.location.pathname + window.location.search

  const session = createAuthSession({
    currentUser: () => asSessionUser($firebase.auth.currentUser),
    readToken: async (user, forceRefresh) => {
      const { token, claims } = await getIdTokenResult(user as FirebaseUser, forceRefresh)
      return { token, uid: String(claims.sub), authTime: Number(claims.auth_time) }
    },
    signOut: () => signOut($firebase.auth),
    readProfile,
    // The server reads who is asking from the token, not from the query or
    // body — the email/uid below only feed the JSON mock.
    // `retry: 0`: ofetch repeats a failed GET by itself, which could send it
    // again after the account has changed.
    checkInvitation: (token, user) => $fetch<InvitationCheckResponse>(`${invitations}/check`, {
      retry: 0,
      headers: { Authorization: `Bearer ${token}` },
      query: { email: user.email },
    }),
    acceptInvitation: (token, user, invitationCode) => $fetch<InvitationAcceptResponse>(`${invitations}/accept`, {
      method: 'POST',
      retry: 0,
      headers: { Authorization: `Bearer ${token}` },
      body: { invitationCode, uid: user.uid, email: user.email, displayName: user.displayName, photoURL: user.photoURL },
    }),
    render: ({ phase, user, pendingIdentity, notice }) => {
      if (toRaw(authStore.user) !== user) {
        authStore.setUser(user)
        permissionsStore.initializePermissions(user)
      }
      authStore.setPendingIdentity(pendingIdentity)
      authStore.setSession({ phase, notice })
      authStore.setAuthError(null)
    },
    place,
    leave: (reason) => {
      // This document is finished. Nothing in it may be read or pressed while
      // the next one loads.
      document.body.style.display = 'none'
      // The invite page keeps its own URL, code included, so nothing copies it.
      // Signed in again to the same account: the same page, from the start.
      if (place() === 'invite' || reason === 'signed-in-again') window.location.reload()
      else window.location.replace(reason ? loginUrl(reason, comeBackTo()) : loginUrl(null))
    },
    showLogin: () => { void router.replace('/login') },
  })
  window.addEventListener('pageshow', event => session.onPageShow(event.persisted))
  return session
}

/** The JSON store. A 404 is an answer; any other failure is not. */
export async function readMockProfile(uid: string, token: string | null, request: typeof fetch = fetch): Promise<ProfileRead> {
  const response = await request(`/api/mock/users/${uid}?${new URLSearchParams({ uid })}`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  })
  if (response.status === 404) return { kind: 'missing' }
  if (!response.ok) return { kind: 'unavailable' }
  const { data } = await response.json() as { data?: UserProfile }
  return data ? { kind: 'found', profile: data } : { kind: 'unavailable' }
}

export const useAuth = () => {
  const { $firebase } = useNuxtApp()
  const authStore = useAuthStore()
  const session = () => shared ??= createSharedSession()

  /**
   * Google's popup, then who they are here. `invite` when the invite page
   * handles acceptance itself; `alive` is false once that page is gone.
   */
  const signInWithGoogle = async (options?: { invite?: { alive: () => boolean } }): Promise<SignInOutcome> => {
    try {
      const popup = async () => (await signInWithPopup($firebase.auth, new GoogleAuthProvider())).user as SessionUser
      const result = await session().signIn(popup, options?.invite)
      switch (result.kind) {
        case 'active': return { success: true, newDocument: result.newDocument }
        case 'pending': return { success: true }
        case 'stale': return { success: false }
        case 'refused': return { success: false, error: SESSION_NOTICES[result.notice].message }
      }
    } catch (error: unknown) {
      const code = getErrorCode(error)
      // User closed the popup — treat as cancelled, not an error
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return { success: false }
      }
      const message = getErrorMessage(error, 'Sign-in failed')
      console.error('❌ Sign-in error:', code)
      return { success: false, error: message }
    }
  }

  /** Starts the one listener. Resolves at the first decision, or after five seconds; later events still count. */
  const initAuth = async (): Promise<FirebaseUser | null> => {
    // Firebase is client-only — resolve immediately on server
    if (!$firebase?.auth) {
      authStore.setLoading(false)
      return null
    }
    await session().start(listener => onIdTokenChanged($firebase.auth, user => listener(user as SessionUser | null)))
    authStore.setLoading(false)
    return $firebase.auth.currentUser
  }

  /**
   * Get the current user's Firebase ID token for API authorization.
   * Returns null if no user is signed in.
   */
  const getIdToken = async (): Promise<string | null> => {
    try {
      const currentUser = $firebase?.auth?.currentUser
      if (!currentUser) return null
      return await currentUser.getIdToken()
    } catch (error) {
      console.error('❌ [useAuth] Failed to get ID token:', error)
      return null
    }
  }

  return {
    user: computed(() => authStore.user),
    loading: computed(() => authStore.loading),
    isAuthenticated: computed(() => authStore.isAuthenticated),
    session,
    signInWithGoogle,
    logout: () => session().logout(),
    initAuth,
    getIdToken
  }
}
