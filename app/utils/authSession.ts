/**
 * The client's session rules (PR-1c), with nothing of Vue, Nuxt or Firebase in
 * them: `useAuth` passes those in, and the tests pass fakes.
 *
 * Four ideas carry the file.
 *
 * 1. A result belongs to the session that asked for it. A session is a uid, an
 *    `auth_time` and a `generation` this document counts. Whatever comes back
 *    for another one is dropped: no store, no navigation, no audit, no sign-out.
 * 2. Clearing the store and signing out of Firebase are separate. Not being
 *    sure closes the app but keeps the Firebase session; only a definite answer
 *    ends it.
 * 3. A sign-out that did not finish is a state of its own. The SDK forgets the
 *    user before it deletes the stored session, so `currentUser === null` proves
 *    nothing — only the promise resolving does.
 * 4. The refresh token is a hint. A changed one never proves a new sign-in, but
 *    an answer asked for before it changed signs nobody out: the question is
 *    asked again first. It is never stored or logged.
 *
 * Design: docs/OPERATIONS/technical-design-v2.md § PR-1c as built.
 */

import type { UserData } from '~/stores/auth'
import type { InvitationAcceptResponse, InvitationCheckResponse } from '~/types/invitation'
import { acceptedSessionUser, type AuthIdentity } from './inviteAccept'
import { classifyAuthFailure, endReasonFor, tokenExpired, type AuthFailure, type EndReason } from './authFailure'
import { resolveDisplayName } from './displayName'

/** How long the first page waits before it treats "no answer" as signed out */
export const READY_TIMEOUT_MS = 5_000
/** How long a sign-out may take before the user is told it has not finished. It is not cancelled. */
export const SIGN_OUT_TIMEOUT_MS = 3_000
export const PROFILE_TIMEOUT_MS = 15_000
/**
 * An event that arrives while a Google popup is open is usually that popup's
 * own. If the popup has not claimed it by then, another tab signed in.
 */
export const POPUP_CLAIM_MS = 1_000

/** The fields of the Firebase user this reads */
export interface SessionUser extends AuthIdentity {
  refreshToken: string
}

export interface TokenInfo {
  token: string
  uid: string
  /** Seconds. Kept by a refresh, new for a new sign-in. */
  authTime: number
}

/** The fields the auth flow reads off a stored user profile. */
export interface UserProfile {
  uid?: string
  role?: string
  company?: string
  isActive?: boolean
  firstName?: string
  lastName?: string
  email?: string
  groups?: string[]
}

/** `missing` only when the server said so; everything unclear is `unavailable` */
export type ProfileRead =
  | { kind: 'found', profile: UserProfile }
  | { kind: 'missing' }
  | { kind: 'unavailable' }

export type SessionPhase =
  | 'initializing'
  | 'signed-out'
  | 'loading'
  | 'active'
  /** Signed in to Google on the invite page, no profile yet */
  | 'pending-invite'
  /** Signed in to Google, but who they are here could not be read */
  | 'unavailable'
  | 'ending'
  /** The sign-out has not been confirmed: the app stays closed */
  | 'end-failed'

/** Why the last sign-in did not get in; `errorMessages.ts` has the words */
export type SessionNotice = EndReason | 'not-registered' | 'unavailable' | 'accept-unresolved' | 'sign-out-pending'

export interface SessionView {
  phase: SessionPhase
  user: UserData | null
  pendingIdentity: AuthIdentity | null
  notice: SessionNotice | null
}

export interface SessionContext {
  uid: string
  generation: number
  authTime: number | null
  refreshToken: string
}

/** `uncertain`: same uid, `auth_time` and generation, but another refresh token */
export type Verdict = 'current' | 'uncertain' | 'stale'

export type SessionPlace = 'login' | 'invite' | 'app'

export interface SessionDeps {
  currentUser: () => SessionUser | null
  readToken: (user: SessionUser, forceRefresh: boolean) => Promise<TokenInfo>
  signOut: () => Promise<void>
  readProfile: (user: SessionUser, token: string | null) => Promise<ProfileRead>
  checkInvitation: (token: string, user: SessionUser) => Promise<InvitationCheckResponse>
  acceptInvitation: (token: string, user: SessionUser, code: string) => Promise<InvitationAcceptResponse>
  render: (view: SessionView) => void
  place: () => SessionPlace
  /** Load a new document, at /login or on this page, so nothing of this session stays in memory or on screen */
  leave: (reason: LeaveReason) => void
  /** Go to /login inside this document */
  showLogin: () => void
}

export type SignInResult =
  /** `newDocument`: another account was loaded here before; navigate with a reload */
  | { kind: 'active', newDocument: boolean }
  | { kind: 'pending' }
  | { kind: 'refused', notice: SessionNotice }
  /** Another session took over, or the page that asked is gone */
  | { kind: 'stale' }

export type AcceptOutcome =
  | { kind: 'accepted' }
  /** A profile exists, so they can sign in. Not proof that this invitation did it. */
  | { kind: 'registered' }
  | { kind: 'refused', error: string }
  | { kind: 'disabled' }
  /** No answer, and no profile yet: the server may still be committing */
  | { kind: 'unresolved' }
  /** Turned away before the invitation was looked at */
  | { kind: 'not-sent', failure: AuthFailure }
  | { kind: 'stale' }

export type RequestOutcome<T> =
  | { kind: 'ok', value: T }
  | { kind: 'failed', failure: AuthFailure }
  | { kind: 'stale' }
  /** The answer ended this session */
  | { kind: 'ended' }

export interface RequestOptions {
  /** The session the caller started from; the one now, when left out */
  context?: SessionContext | null
  /** Page-level work: false once the page or the operation is gone */
  alive?: () => boolean
  /** One more try after a refresh, for an expired token only. Never for a write that is not safe to repeat. */
  retryExpired?: boolean
  /** The user pressed "try again" after TOKEN_INVALID */
  forceRefresh?: boolean
  /** Whether a revoked, disabled or deleted account ends the session. Default true. */
  endsSession?: boolean
}

/** Why this document is given up. `signed-in-again`: the same account, a new session; stay on the page. */
export type LeaveReason = EndReason | 'signed-in-again' | null

interface EndOptions {
  reason?: EndReason | null
  notice?: SessionNotice | null
  stay?: boolean
  /** Whether whoever asked for this still stands by it. Asked again right before Firebase signs out. */
  wanted?: () => boolean
}

const always = () => true
/** How often an answer that would sign out is asked for again when the token keeps changing */
const MAX_LOOKS = 3
const UNDECIDED = new Set<SessionPhase>(['initializing', 'loading', 'ending'])

/** Session user from a stored profile */
export function profileSessionUser(identity: AuthIdentity, profile: UserProfile): UserData {
  return {
    uid: identity.uid,
    email: identity.email,
    displayName: resolveDisplayName(fullName(profile), identity.displayName),
    photoURL: identity.photoURL,
    role: profile.role,
    company: profile.company,
    groups: profile.groups,
  }
}

const identityOf = (user: SessionUser): AuthIdentity =>
  ({ uid: user.uid, email: user.email, displayName: user.displayName, photoURL: user.photoURL })

function within<T>(work: Promise<T>, ms: number): Promise<{ done: true, value: T } | { done: false }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ done: false }), ms)
    work.then(
      (value) => { clearTimeout(timer); resolve({ done: true, value }) },
      (error: unknown) => { clearTimeout(timer); reject(toError(error)) },
    )
  })
}

export function createAuthSession(deps: SessionDeps) {
  let generation = 0
  /** The session this document has taken up. Tokens never leave this closure. */
  let known: { uid: string, authTime: number | null } | null = null
  let view: SessionView = { phase: 'initializing', user: null, pendingIdentity: null, notice: null }
  /** An account was shown in this document, so its data may still be in memory */
  let loadedUid: string | null = null
  /** More than one was: go on with a page load, so none of the first is left behind */
  let mixed = false
  /** A new document has been asked for; this one is finished */
  let left: { reason: LeaveReason } | null = null
  let eventSeq = 0
  let popups = 0
  /** The session each accept still out belongs to */
  const accepts = new Set<SessionContext>()
  /** An accept went out and its answer never came */
  let acceptUnresolved = false

  let markReady!: () => void
  const ready = new Promise<void>((resolve) => { markReady = resolve })

  const show = (next: Partial<SessionView>) => {
    view = { ...view, ...next }
    deps.render(view)
    // Only a decision counts as ready — not a token event passing by mid-load
    if (!UNDECIDED.has(view.phase)) markReady()
  }
  const close = (phase: SessionPhase, notice: SessionNotice | null = null) =>
    show({ phase, user: null, pendingIdentity: null, notice })

  // ── Which session ─────────────────────────────────────────────────────────

  function capture(): SessionContext | null {
    const user = deps.currentUser()
    if (!user || !known || known.uid !== user.uid) return null
    return { uid: user.uid, generation, authTime: known.authTime, refreshToken: user.refreshToken }
  }

  function verdict(context: SessionContext): Verdict {
    const user = deps.currentUser()
    if (left || !user || user.uid !== context.uid || generation !== context.generation) return 'stale'
    if (known?.uid !== context.uid) return 'stale'
    if (context.authTime !== null && known.authTime !== null && known.authTime !== context.authTime) return 'stale'
    return user.refreshToken === context.refreshToken ? 'current' : 'uncertain'
  }

  /**
   * `verdict`, after asking the token itself. Another tab signing in to the same
   * account changes the token on the SDK's user before any event reaches us.
   */
  async function confirm(context: SessionContext): Promise<Verdict> {
    const user = deps.currentUser()
    if (!user || verdict(context) === 'stale') return 'stale'
    try {
      const info = await deps.readToken(user, false)
      if (verdict(context) === 'stale' || !isFrom(info, context, user)) return 'stale'
    } catch {
      // Not confirmed is not the same session for sure: nothing destructive
      return verdict(context) === 'stale' ? 'stale' : 'uncertain'
    }
    return verdict(context)
  }

  /**
   * Is this token of the session `context` is for? Ask only while `context` is
   * not stale, so a slow read cannot speak over a session taken up since.
   *
   * Another `auth_time` is proof of a later sign-in that no event told us
   * about. It is acted on here and now: reading the token again could fail or
   * hang, and would leave the last session's user and rights in place.
   */
  function isFrom(info: TokenInfo, context: SessionContext, user: SessionUser): boolean {
    if (info.uid !== context.uid || !known) return false
    const authTime = context.authTime ?? known.authTime
    if (authTime === null || info.authTime === authTime) {
      // The first that could be read is this session's own; a later one is told apart from it
      known.authTime ??= info.authTime
      return true
    }
    void arrive(user, info.authTime)
    // Outdates any event still being read, and finds a session later than this one
    void onSession(deps.currentUser())
    return false
  }

  function takeUp(user: SessionUser, authTime: number | null): SessionContext {
    generation++
    known = { uid: user.uid, authTime }
    return { uid: user.uid, generation, authTime, refreshToken: user.refreshToken }
  }

  /**
   * The same session with the refresh token it has now, for asking again. `null`
   * when that cannot be told.
   */
  async function renew(context: SessionContext): Promise<SessionContext | 'stale' | null> {
    try {
      const info = await tokenFor(context, false)
      const user = deps.currentUser()
      if (info === 'stale' || !user) return 'stale'
      return { ...context, authTime: info.authTime, refreshToken: user.refreshToken }
    } catch {
      return verdict(context) === 'stale' ? 'stale' : null
    }
  }

  /** The token for this session, checked again right before the caller sends it */
  async function tokenFor(context: SessionContext, forceRefresh: boolean): Promise<TokenInfo | 'stale'> {
    const user = deps.currentUser()
    if (!user || verdict(context) === 'stale') return 'stale'
    const info = await deps.readToken(user, forceRefresh)
    if (verdict(context) === 'stale' || !isFrom(info, context, user)) return 'stale'
    return info
  }

  // ── Ending ────────────────────────────────────────────────────────────────

  /** The session being ended. While set, that session cannot open the app again. */
  let lock: {
    id: number
    uid: string
    authTime: number | null
    refreshToken: string
    /** The user asked to sign out. Otherwise an answer said so, and it has to be about this session. */
    asked: boolean
    reason: EndReason | null
    notice: SessionNotice | null
    stay: boolean
    wanted: () => boolean
  } | null = null
  let lockId = 0
  /** The SDK call itself, which a timeout does not stop. Never more than one. */
  let signOutCall: { lockId: number, promise: Promise<void> } | null = null
  let ending: Promise<void> | null = null

  /** The session here is not the one the lock is for: let go, and look at it from the start */
  async function release(user: SessionUser): Promise<void> {
    lock = null
    known = null
    // The attempt that lets go is only on record as `ending` once it has
    // yielded. Cleared before that, a sign-out of this next session would wait
    // for the attempt it is part of.
    await Promise.resolve()
    ending = null
    await onUser(user, ++eventSeq)
  }

  function finishEnd(id: number) {
    if (lock?.id !== id) return
    // The SDK's user is gone once it has signed out, so this one came after
    const next = deps.currentUser()
    if (next) {
      void release(next)
      return
    }
    const { reason, notice, stay } = lock
    lock = null
    ending = null
    known = null
    acceptUnresolved = false
    if (stay) {
      close('signed-out', notice ?? reason)
      return
    }
    left = { reason }
    close('signed-out', reason)
    deps.leave(reason)
  }

  function failEnd(id: number) {
    if (lock?.id !== id || view.phase === 'end-failed') return
    show({ phase: 'end-failed', notice: 'sign-out-pending' })
    if (!lock.stay && deps.place() === 'app') deps.showLogin()
  }

  /** Is this user still the session the lock is for? `null`: the token could not be read. */
  async function isTarget(user: SessionUser, target: NonNullable<typeof lock>): Promise<boolean | null> {
    try {
      const read = await within(deps.readToken(user, false), SIGN_OUT_TIMEOUT_MS)
      if (!read.done) return null
      return read.value.uid === target.uid
        && (target.authTime === null || read.value.authTime === target.authTime)
        && user.refreshToken === target.refreshToken
    } catch {
      return null
    }
  }

  /**
   * One attempt for the current lock: starts the SDK call, or waits on its own
   * one still running. `again`: time has passed since the answer behind it.
   */
  async function attemptSignOut(id: number, again = false): Promise<void> {
    // A call for an earlier session says nothing about this one, and a second
    // may not run beside it: not finished yet, try again
    if (signOutCall && signOutCall.lockId !== id) {
      await within(signOutCall.promise, SIGN_OUT_TIMEOUT_MS).catch(() => {})
      if (signOutCall) { failEnd(id); return }
      again = true
    }
    if (lock?.id !== id) return
    if (!signOutCall) {
      const here = deps.currentUser()
      if (again && !lock.asked && here?.uid === lock.uid) {
        const same = await isTarget(here, lock)
        if (lock?.id !== id) return
        if (same === null) { failEnd(id); return }
        if (!same) { await release(here); return }
      }
      // Last look at the target. After this the SDK queues the call itself, and
      // a sign-in in another tab can still slip in between (RR-1).
      const user = deps.currentUser()
      if (user && user.uid !== lock.uid) return
      if (user && !lock.asked && (user.refreshToken !== lock.refreshToken || !lock.wanted())) { await release(user); return }
      const call = { lockId: id, promise: deps.signOut() }
      signOutCall = call
      // Outlives the timeout: a late answer still counts, for this lock only
      call.promise.then(
        () => { signOutCall = null; finishEnd(id) },
        () => { signOutCall = null; failEnd(id) },
      )
    }
    try {
      const result = await within(signOutCall.promise, SIGN_OUT_TIMEOUT_MS)
      if (!result.done) failEnd(id)
    } catch {
      failEnd(id)
    }
  }

  /**
   * End this session: the store first, then Firebase. The first caller's reason
   * stands; later callers get the same promise.
   *
   * Only `logout` calls this directly (`asked`). An answer goes through
   * `endFor`, which first makes sure whose answer it is.
   *
   * `stay` keeps the page (login, invite). Otherwise a finished sign-out loads
   * a new document at /login.
   */
  function end(context: SessionContext | null, options: EndOptions & { asked?: boolean } = {}): Promise<void> {
    if (ending) return ending
    if (lock || left) return Promise.resolve()
    if (context && verdict(context) === 'stale') return Promise.resolve()
    const user = deps.currentUser()
    if (!context && user) return Promise.resolve()

    generation++
    const id = ++lockId
    lock = {
      id,
      uid: context?.uid ?? '',
      authTime: context?.authTime ?? null,
      refreshToken: context?.refreshToken ?? '',
      asked: options.asked ?? false,
      reason: options.reason ?? null,
      notice: options.notice ?? null,
      stay: options.stay ?? false,
      wanted: options.wanted ?? always,
    }
    close('ending')
    return track(attemptSignOut(id))
  }

  /**
   * End this session because of an answer. False, and nothing ended, unless it
   * is surely the session here now and the answer is still `wanted`.
   */
  async function endFor(context: SessionContext, options: EndOptions): Promise<boolean> {
    if (await confirm(context) !== 'current' || verdict(context) !== 'current') return false
    if (options.wanted && !options.wanted()) return false
    await end(context, options)
    return true
  }

  function track(attempt: Promise<void>): Promise<void> {
    const mine = attempt.finally(() => { if (ending === mine) ending = null })
    ending = mine
    return mine
  }

  /** The user pressed "try again" after a sign-out that did not finish */
  function retryEnd(): Promise<void> {
    if (ending) return ending
    if (!lock || view.phase !== 'end-failed') return Promise.resolve()
    const id = lock.id
    // The user's own press now, whatever became of the page that asked first
    lock.wanted = always
    show({ phase: 'ending' })
    return track(attemptSignOut(id, true))
  }

  // ── Taking up a session ───────────────────────────────────────────────────

  function activate(user: UserData) {
    mixed ||= loadedUid !== null && loadedUid !== user.uid
    loadedUid = user.uid
    acceptUnresolved = false
    show({ phase: 'active', user, pendingIdentity: null, notice: null })
  }

  async function readProfile(context: SessionContext): Promise<ProfileRead | 'stale'> {
    const user = deps.currentUser()
    if (!user || verdict(context) === 'stale') return 'stale'
    let read: ProfileRead = { kind: 'unavailable' }
    try {
      const token = await deps.readToken(user, false).then(info => info.token, () => null)
      if (verdict(context) === 'stale') return 'stale'
      const result = await within(deps.readProfile(user, token), PROFILE_TIMEOUT_MS)
      if (result.done) read = result.value
    } catch {
      // Stays unavailable
    }
    return verdict(context) === 'stale' ? 'stale' : read
  }

  /**
   * `readProfile`, for an answer that may end the session. If the token changed
   * while it was out, that answer counts for nothing and the question is asked
   * again as the session here now; never answered twice alike means `unavailable`.
   */
  async function readSurely(context: SessionContext, ends: (read: ProfileRead) => boolean): Promise<{ read: ProfileRead, context: SessionContext } | 'stale'> {
    for (let look = 1; ; look++) {
      const read = await readProfile(context)
      if (read === 'stale') return 'stale'
      if (!ends(read)) return { read, context }
      const sure = await confirm(context)
      if (sure === 'stale') return 'stale'
      if (sure === 'current') return { read, context }
      const next = look < MAX_LOOKS ? await renew(context) : null
      if (next === 'stale') return 'stale'
      if (!next) return { read: { kind: 'unavailable' }, context }
      context = next
    }
  }
  const inactive = (read: ProfileRead) => read.kind === 'found' && read.profile.isActive === false

  /** Who they are here is not known: closed, session kept, "try again" */
  function setAside(context: SessionContext, notice: SessionNotice = 'unavailable'): SignInResult {
    if (verdict(context) === 'stale') return { kind: 'stale' }
    close('unavailable', notice)
    return { kind: 'refused', notice }
  }

  /** What to do with someone the server has no profile for */
  type OnMissing = 'pending' | 'invitation' | 'end'

  /** Every call is for a new session or a retry, never for a token refresh */
  async function evaluate(given: SessionContext, onMissing: () => OnMissing): Promise<SignInResult> {
    // What the last session was allowed says nothing about this one, not even
    // for the same account. Lists it loaded may still be in memory.
    mixed ||= loadedUid !== null
    close('loading')

    const looked = await readSurely(given, read => inactive(read) || (read.kind === 'missing' && onMissing() === 'end'))
    const user = deps.currentUser()
    if (looked === 'stale' || !user) return { kind: 'stale' }
    const { read, context } = looked

    if (read.kind === 'unavailable') return setAside(context)
    if (read.kind === 'found') {
      // `=== false` only: login lets a profile with no flag in, and the server
      // refuses it (F122). Changing that is the owner's decision.
      if (read.profile.isActive === false) {
        const ended = await endFor(context, { reason: 'disabled', stay: true })
        return ended ? { kind: 'refused', notice: 'disabled' } : setAside(context)
      }
      activate(profileSessionUser(user, read.profile))
      return { kind: 'active', newDocument: mixed }
    }

    switch (onMissing()) {
      case 'pending':
        return waitToAccept(user)
      case 'end':
        if (await endFor(context, { notice: 'not-registered', stay: true, wanted: () => onMissing() === 'end' })) {
          return { kind: 'refused', notice: 'not-registered' }
        }
        // Meanwhile another invitation was opened, and they may accept that one
        return onMissing() === 'pending' && verdict(context) !== 'stale' ? waitToAccept(user) : setAside(context)
      case 'invitation':
        return acceptPending(context)
    }
  }

  function waitToAccept(user: SessionUser): SignInResult {
    show({ phase: 'pending-invite', user: null, pendingIdentity: identityOf(user), notice: null })
    return { kind: 'pending' }
  }

  /** Sign-in at /login with no profile: take the invitation waiting for this address, if any */
  async function acceptPending(context: SessionContext): Promise<SignInResult> {
    const unavailable = () => setAside(context, acceptUnresolved ? 'accept-unresolved' : 'unavailable')
    let found: InvitationCheckResponse
    try {
      const token = await tokenFor(context, false)
      const user = deps.currentUser()
      if (token === 'stale' || !user) return { kind: 'stale' }
      found = await deps.checkInvitation(token.token, user)
    } catch {
      return unavailable()
    }
    if (verdict(context) === 'stale') return { kind: 'stale' }

    if (!found.found || found.data?.status !== 'pending') {
      if (acceptUnresolved) {
        // Accepted between our two reads: the profile is there by now
        const looked = await readSurely(context, inactive)
        if (looked === 'stale') return { kind: 'stale' }
        if (looked.read.kind === 'unavailable') return unavailable()
        if (looked.read.kind === 'found') return settleFound(looked.context, looked.read.profile)
      }
      return await endFor(context, { notice: 'not-registered', stay: true })
        ? { kind: 'refused', notice: 'not-registered' }
        : unavailable()
    }

    const outcome = await accept(found.data.invitationCode, { context })
    switch (outcome.kind) {
      case 'accepted':
      case 'registered':
        return { kind: 'active', newDocument: mixed }
      case 'stale':
        return { kind: 'stale' }
      case 'disabled':
        return { kind: 'refused', notice: 'disabled' }
      case 'refused':
        return { kind: 'refused', notice: 'not-registered' }
      case 'unresolved':
        return { kind: 'refused', notice: 'accept-unresolved' }
      case 'not-sent':
        return unavailable()
    }
  }

  async function settleFound(context: SessionContext, profile: UserProfile): Promise<SignInResult> {
    const user = deps.currentUser()
    if (!user) return { kind: 'stale' }
    if (profile.isActive === false) {
      return await endFor(context, { reason: 'disabled', stay: true })
        ? { kind: 'refused', notice: 'disabled' }
        : setAside(context)
    }
    activate(profileSessionUser(user, profile))
    return { kind: 'active', newDocument: mixed }
  }

  // ── Invitations ───────────────────────────────────────────────────────────

  /**
   * Accept an invitation. Belongs to the session, not to the page: the server
   * may commit after the page is gone, so the answer is still taken up — but
   * only by the session that asked, and without navigating.
   *
   * Sent once. A lost answer is looked for in the profile, never by sending again.
   *
   * `wanted` turns false when the page has moved on to another invitation:
   * what became of this one is then no reason to end, or to close, the session
   * waiting for that one. A profile it made still counts, and so does an
   * account that was turned off.
   */
  async function accept(code: string, { context = capture(), wanted = always }: { context?: SessionContext | null, wanted?: () => boolean } = {}): Promise<AcceptOutcome> {
    if (!context) return { kind: 'stale' }
    const holder = view.phase === 'active'
    accepts.add(context)
    try {
      let response: InvitationAcceptResponse | null = null
      let user: SessionUser | null
      try {
        const token = await tokenFor(context, false)
        user = deps.currentUser()
        if (token === 'stale' || !user) return { kind: 'stale' }
        response = await deps.acceptInvitation(token.token, user, code)
      } catch (error: unknown) {
        const failure = classifyAuthFailure(error)
        if (verdict(context) === 'stale') return { kind: 'stale' }
        const reason = endReasonFor(failure)
        if (reason && !await endFor(context, { reason, stay: true }) && verdict(context) === 'stale') return { kind: 'stale' }
        // Never sent, or refused before the invitation was read. Anything
        // else may have been committed.
        if (failure.kind !== 'unavailable') return { kind: 'not-sent', failure }
      }
      if (verdict(context) === 'stale') return { kind: 'stale' }

      if (response?.success) {
        activate(acceptedSessionUser(identityOf(user!), response.data.user))
        return { kind: 'accepted' }
      }
      // Whoever has a profile keeps their session whatever the invitation says
      if (holder) {
        return response && response.error !== 'Profile exists' && response.error !== 'Already processed'
          ? { kind: 'refused', error: response.error }
          : { kind: 'registered' }
      }
      return await recover(context, response ? response.error : null, wanted)
    } finally {
      accepts.delete(context)
      // The page left while this was out, and nothing came of it. For the
      // session that asked, not for whoever is waiting by now.
      if (deps.place() !== 'invite') void dropPending(context)
    }
  }

  /** One read of the person's own profile, after an accept that did not say yes */
  async function recover(context: SessionContext, refusal: string | null, wanted: () => boolean): Promise<AcceptOutcome> {
    const looked = await readSurely(context, read => inactive(read) || (read.kind === 'missing' && refusal !== null && wanted()))
    if (looked === 'stale') return { kind: 'stale' }
    const { read, context: now } = looked
    if (read.kind === 'found') {
      const settled = await settleFound(now, read.profile)
      if (settled.kind === 'active') return { kind: 'registered' }
      if (settled.kind === 'stale') return { kind: 'stale' }
      if (settled.kind === 'refused' && settled.notice === 'disabled') return { kind: 'disabled' }
    }
    if (read.kind === 'missing' && refusal !== null) {
      if (!wanted() || await endFor(now, { notice: 'not-registered', stay: true, wanted })) return { kind: 'refused', error: refusal }
    }
    if (read.kind !== 'found' && !wanted()) return verdict(now) === 'stale' ? { kind: 'stale' } : { kind: 'unresolved' }
    if (setAside(now, 'accept-unresolved').kind === 'stale') return { kind: 'stale' }
    acceptUnresolved = true
    return { kind: 'unresolved' }
  }

  // ── Events ────────────────────────────────────────────────────────────────

  function onSignedOut() {
    // Our own sign-out reports through its promise, which also knows if it failed
    if (lock) return
    const had = known !== null || view.phase === 'active'
    known = null
    generation++
    if (had && deps.place() === 'app' && loadedUid !== null) {
      left = { reason: 'session' }
      close('signed-out', 'session')
      deps.leave('session')
      return
    }
    close('signed-out', had ? 'session' : null)
  }

  async function onUser(user: SessionUser, seq: number) {
    const authTime = await deps.readToken(user, false).then(info => info.authTime, () => null)
    if (seq !== eventSeq || left || deps.currentUser()?.uid !== user.uid) return
    await arrive(user, authTime)
  }

  /** This user is here, with this `auth_time` (`null`: could not be read). Closes what is not theirs before it waits for anything. */
  async function arrive(user: SessionUser, authTime: number | null) {
    if (lock) {
      const same = user.uid === lock.uid && (authTime === null || lock.authTime === null || authTime === lock.authTime)
      // The session being ended came back from storage. It opens nothing.
      if (same) return
      // Somebody else's: the old sign-out has no say over it
      lock = null
      ending = null
      known = null
    }

    if (known?.uid === user.uid) {
      if (known.authTime === null || authTime === null || known.authTime === authTime) {
        // A token refresh. Nothing to load, nowhere to go.
        known.authTime ??= authTime
        return
      }
    }

    const context = takeUp(user, authTime)
    // A page of the app is open with what the last session loaded into it. A
    // new document closes all of that at once, and starts with this session.
    if (loadedUid !== null && (loadedUid !== user.uid || deps.place() === 'app')) {
      const reason = loadedUid === user.uid ? 'signed-in-again' : 'account-changed'
      left = { reason }
      close('loading')
      deps.leave(reason)
      return
    }
    await evaluate(context, startOver)
  }
  const startOver = (): OnMissing => deps.place() === 'invite' ? 'pending' : 'end'

  /** Firebase's one listener. Called for every sign-in, sign-out and token refresh. */
  async function onSession(user: SessionUser | null): Promise<void> {
    if (left) return
    const seq = ++eventSeq
    if (!user) {
      onSignedOut()
    } else {
      if (popups > 0 && user.uid !== known?.uid) {
        await new Promise(resolve => setTimeout(resolve, POPUP_CLAIM_MS))
        if (seq !== eventSeq) return
      }
      await onUser(user, seq)
    }
  }

  // ── What the pages call ───────────────────────────────────────────────────

  let started: Promise<void> | null = null
  /** Start listening, once. Resolves at the first decision, or after five seconds. */
  function start(listen: (onUser: (user: SessionUser | null) => void) => void): Promise<void> {
    if (!started) {
      started = within(ready, READY_TIMEOUT_MS).then((result) => {
        if (!result.done && view.phase === 'initializing') show({ phase: 'signed-out' })
      })
      listen((user) => { void onSession(user) })
    }
    return started
  }

  /**
   * `popup` opens Google's window. `invite` when the page handles acceptance
   * itself; its `alive` turns false once that page is gone.
   */
  async function signIn(popup: () => Promise<SessionUser>, invite?: { alive: () => boolean }): Promise<SignInResult> {
    if (lock) return { kind: 'refused', notice: 'sign-out-pending' }
    popups++
    let user: SessionUser
    try {
      user = await popup()
    } finally {
      popups--
    }
    // Ours: an event for this sign-in that is still waiting stands down
    eventSeq++
    if (left || deps.currentUser()?.uid !== user.uid) return { kind: 'stale' }
    // A finished popup is proof of a new sign-in, whatever the clock says
    const context = takeUp(user, null)
    const authTime = await deps.readToken(user, false).then(info => info.authTime, () => null)
    if (verdict(context) === 'stale') return { kind: 'stale' }
    known!.authTime ??= authTime
    context.authTime = known!.authTime
    return evaluate(context, () => {
      if (!invite) return 'invitation'
      return invite.alive() ? 'pending' : 'end'
    })
  }

  /** "Try again" after an answer that could not be had */
  async function retry(): Promise<SignInResult> {
    const context = capture()
    if (view.phase !== 'unavailable' || !context) return { kind: 'stale' }
    const invite = deps.place() === 'invite'
    return evaluate(context, () => invite ? 'pending' : 'invitation')
  }

  /** `stay` on the login and invite pages, to pick another account */
  async function logout(stay = false): Promise<void> {
    await end(capture(), { stay, asked: true })
  }

  /**
   * Not the person this invitation is for, or it cannot be used: no profile, no
   * session. `context` is the session that was found out about; a later one is
   * left alone. `wanted` turns false when the page has opened another
   * invitation: the same session may be the right one for that.
   */
  async function dropPending(context = capture(), wanted = always): Promise<void> {
    if (view.phase !== 'pending-invite' || !context || !wanted()) return
    if (await endFor(context, { stay: true, wanted }) || view.phase !== 'pending-invite') return
    // Same session, another token: look at the profile again before ending it
    const next = await renew(context)
    if (next && next !== 'stale' && wanted()) await evaluate(next, () => wanted() ? 'end' : 'pending')
  }

  /** The invite page is going away. An accept this session still has out decides for itself. */
  function leaveInvite(): Promise<void> {
    return [...accepts].some(context => verdict(context) !== 'stale') ? Promise.resolve() : dropPending()
  }

  /**
   * An API call as this session. The session is checked before the token, before
   * sending, on the answer, and again before the one retry.
   */
  async function request<T>(send: (token: string) => Promise<T>, options: RequestOptions = {}): Promise<RequestOutcome<T>> {
    const { alive = always, retryExpired = false, endsSession = true } = options
    const context = options.context ?? capture()
    if (!context) return { kind: 'stale' }
    let force = options.forceRefresh ?? false

    for (let attempt = 1; ; attempt++) {
      let failure: AuthFailure
      try {
        const token = await tokenFor(context, force)
        if (token === 'stale' || !alive()) return { kind: 'stale' }
        const value = await send(token.token)
        return verdict(context) === 'stale' || !alive() ? { kind: 'stale' } : { kind: 'ok', value }
      } catch (error: unknown) {
        failure = classifyAuthFailure(error)
      }
      const now = verdict(context)
      if (now === 'stale' || !alive()) return { kind: 'stale' }

      if (tokenExpired(failure) && retryExpired && attempt === 1 && now === 'current') {
        force = true
        continue
      }
      const reason = endReasonFor(failure)
      if (reason && endsSession) {
        const sure = await confirm(context)
        if (sure === 'stale' || !alive()) return { kind: 'stale' }
        if (sure === 'current' && verdict(context) === 'current') {
          void end(context, { reason, stay: deps.place() !== 'app' })
          return { kind: 'ended' }
        }
      }
      return { kind: 'failed', failure }
    }
  }

  /** Back into a document that was left: the browser may have kept it whole */
  function onPageShow(persisted: boolean) {
    if (persisted && left) deps.leave(left.reason)
  }

  return { start, onSession, signIn, retry, logout, retryEnd, accept, dropPending, leaveInvite, request, capture, verdict, onPageShow, view: () => view, needsNewDocument: () => mixed }
}

export type AuthSession = ReturnType<typeof createAuthSession>
