/**
 * A browser tab for app/utils/authSession.ts: Firebase's user, its events and
 * its sign-out, the profile store, the invitation routes, and what the app
 * showed — all under the test's control.
 */
import { vi } from 'vitest'
import {
  createAuthSession, type ProfileRead, type SessionPlace, type SessionUser, type SessionView, type UserProfile,
} from '../../app/utils/authSession'
import type { EndReason } from '../../app/utils/authFailure'
import type { InvitationAcceptResponse, InvitationCheckResponse, StoredUser } from '../../app/types/invitation'

export interface FakeUser extends SessionUser { authTime: number }

export const person = (uid: string, over: Partial<FakeUser> = {}): FakeUser => ({
  uid, email: `${uid}@demo.test`, displayName: uid, photoURL: null, refreshToken: `refresh-${uid}`, authTime: 100, ...over,
})
export const active = (over: Partial<UserProfile> = {}): ProfileRead =>
  ({ kind: 'found', profile: { role: 'user', company: 'STTH', isActive: true, ...over } })
export const missing: ProfileRead = { kind: 'missing' }
export const unavailable: ProfileRead = { kind: 'unavailable' }

export const httpError = (status: number, data?: unknown) => Object.assign(new Error(`HTTP ${status}`), { statusCode: status, data })
/** As the auth middleware answers */
export const authError = (code: string, status = 401) => httpError(status, { success: false, code })
export const networkDown = () => new Error('fetch failed')

export function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}

/** Let every pending promise callback run, without moving the clock */
export async function settle() {
  for (let i = 0; i < 30; i++) await Promise.resolve()
}

export const created = (user: SessionUser): InvitationAcceptResponse => ({
  success: true,
  data: {
    invitation: {} as never,
    user: { uid: user.uid, email: user.email!, firstName: 'ชื่อ', lastName: 'เชิญ', role: 'moderator', company: 'STTH', groups: ['g1'], isActive: true } satisfies StoredUser,
  },
})
export const pendingInvitation: InvitationCheckResponse = { success: true, found: true, data: { invitationCode: 'code-1', status: 'pending' } }
export const noInvitation: InvitationCheckResponse = { success: true, found: false, data: null }

export function openTab(options: { place?: SessionPlace } = {}) {
  const tab = {
    current: null as FakeUser | null,
    place: options.place ?? 'app' as SessionPlace,
    profiles: {} as Record<string, ProfileRead>,
    views: [] as SessionView[],
    left: [] as (EndReason | null)[],
    listeners: [] as ((user: SessionUser | null) => void)[],
  }
  const readToken = vi.fn(async (user: SessionUser, force: boolean) => {
    const fake = user as FakeUser
    return { token: `token-${fake.uid}-${fake.authTime}${force ? '-fresh' : ''}`, uid: fake.uid, authTime: fake.authTime }
  })
  const readProfile = vi.fn(async (user: SessionUser, _token: string | null): Promise<ProfileRead> => tab.profiles[user.uid] ?? missing)
  const checkInvitation = vi.fn(async (_token: string, _user: SessionUser): Promise<InvitationCheckResponse> => noInvitation)
  const acceptInvitation = vi.fn(async (_token: string, user: SessionUser, _code: string): Promise<InvitationAcceptResponse> => created(user))
  const showLogin = vi.fn(() => { tab.place = 'login' })
  // As the SDK does it: out of memory first, then the event once the delete worked
  const signOut = vi.fn(async () => {
    const had = tab.current
    tab.current = null
    await Promise.resolve()
    if (had) emit(null)
  })

  const session = createAuthSession({
    currentUser: () => tab.current,
    readToken, signOut, readProfile, checkInvitation, acceptInvitation, showLogin,
    render: view => tab.views.push(view),
    place: () => tab.place,
    leave: reason => tab.left.push(reason),
  })
  const listen = vi.fn((listener: (user: SessionUser | null) => void) => { tab.listeners.push(listener) })
  function emit(user: FakeUser | null) {
    tab.current = user
    for (const listener of tab.listeners) listener(user)
  }

  return Object.assign(tab, {
    session, listen, emit, readToken, readProfile, checkInvitation, acceptInvitation, signOut, showLogin,
    view: () => session.view(),
    /** Page load with this account already signed in */
    async load(user: FakeUser | null) {
      tab.current = user
      const started = session.start(listen)
      emit(user)
      await started
      await settle()
    },
    /** Google's popup, finished as this account */
    popup: (user: FakeUser) => async () => { emit(user); return user },
  })
}
export type Tab = ReturnType<typeof openTab>
