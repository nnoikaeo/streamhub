import type { UserData } from '~/stores/auth'
import type { InvitationVerifyResponse, StoredUser } from '~/types/invitation'
import type { AuthSession } from './authSession'
import { resolveDisplayName } from './displayName'

/** The Firebase Auth fields the session keeps — the Google account's own. */
export interface AuthIdentity {
  uid: string
  email: string | null
  displayName: string | null
  photoURL: string | null
}

/**
 * The session user right after an invitation is accepted.
 *
 * Both accept paths — the invite page and useAuth's auto-accept on sign-in —
 * build it here. The invite page used to keep the Google name and drop
 * `groups`, so the header said "Engineering Control" with no group badge until
 * a reload read the profile the server had already written (BUG-044).
 *
 * Name and groups come from the user the server just created; the Google name
 * is only the fallback for an invitation sent without a name.
 */
export function acceptedSessionUser(identity: AuthIdentity, created: StoredUser): UserData {
  return {
    uid: identity.uid,
    email: identity.email,
    displayName: resolveDisplayName(fullName(created), identity.displayName),
    photoURL: identity.photoURL,
    role: created.role,
    company: created.company,
    groups: created.groups
  }
}

/** The address on the account and the one invited, compared the way the server does */
export function matchesInvitation(signedIn: string | null | undefined, invited: string | undefined): boolean {
  return !!signedIn && !!invited && signedIn.toLowerCase() === invited.toLowerCase()
}

/**
 * Words for a refusal from the accept route. It answers in English, and none of
 * these answers says the invitation worked: "Already processed" covers accepted,
 * cancelled and expired, and "Profile exists" can be another account with the
 * same address.
 */
export function acceptErrorMessage(error: string): string {
  switch (error) {
    case 'Invitation not found': return 'ไม่พบคำเชิญหรือคำเชิญไม่ถูกต้อง'
    case 'Expired': return 'คำเชิญนี้หมดอายุแล้ว กรุณาติดต่อผู้ดูแลระบบเพื่อขอคำเชิญใหม่'
    case 'Already processed': return 'คำเชิญนี้ถูกดำเนินการไปแล้ว และไม่พบบัญชีของคุณในระบบ กรุณาติดต่อผู้ดูแลระบบ'
    case 'Profile exists': return 'อีเมลนี้มีบัญชีอยู่แล้ว แต่ไม่ใช่บัญชี Google ที่ใช้อยู่ กรุณาติดต่อผู้ดูแลระบบ'
    default: return 'ไม่สามารถยืนยันคำเชิญได้ กรุณาติดต่อผู้ดูแลระบบ'
  }
}

/**
 * How long the invite page waits on Google's popup before it says where the
 * popup might be. Firebase cannot see a popup close under Google's COOP, so a
 * popup hidden behind the window — or closed — leaves the page spinning with
 * nothing to go on (BUG-045). Ten seconds is past a normal account pick, short
 * of a new account's consent screen being read.
 */
export const POPUP_HINT_DELAY_MS = 10_000

/**
 * Lets only the newest of several overlapping attempts act on its result.
 *
 * Retrying the Google sign-in while the first popup is still open makes
 * Firebase cancel the first one, whose promise then settles *after* the retry
 * started — and would put the page back to "valid" underneath the new popup.
 */
export function createAttemptGuard() {
  let latest = 0
  return {
    start: () => ++latest,
    isCurrent: (attempt: number) => attempt === latest,
    /** Make every attempt in flight stale (the page is leaving that state). */
    reset: () => { latest++ }
  }
}

/** `failed`: could not be asked. Says nothing about the invitation, so nobody is signed out. */
export type InviteCheck = InvitationVerifyResponse | { success: false, status: 'no-code' | 'failed' }

const MAX_CHECKS = 3

/**
 * Looks an invitation up for the invite page, one check at a time.
 *
 * An invitation that cannot be used ends the session of whoever is waiting to
 * accept it (D1) — the person the check was made for. If somebody else signed
 * in while it was out, it is made again for them; the old answer ends nothing.
 * Nor does the answer about a link that has been replaced, up to the moment of
 * signing out. A usable invitation is handed back whoever is here: the answer is
 * about the link, and the page compares it with the person there now.
 */
export function createInviteCheck(
  session: Pick<AuthSession, 'capture' | 'verdict' | 'dropPending'>,
  read: (code: string) => Promise<InvitationVerifyResponse>,
) {
  const checks = createAttemptGuard()
  return {
    /** Another code, or the page is going: whatever is out no longer counts */
    reset: checks.reset,
    /** `null` when a newer check, or `reset`, took over */
    async run(code: string): Promise<InviteCheck | null> {
      const check = checks.start()
      for (let look = 1; ; look++) {
        const asked = session.capture()
        const answer: InviteCheck = code
          ? await read(code).catch((): InviteCheck => ({ success: false, status: 'failed' }))
          : { success: false, status: 'no-code' }
        if (!checks.isCurrent(check)) return null
        if (answer.success || answer.status === 'failed') return answer

        const someoneElse = session.capture() && (!asked || session.verdict(asked) === 'stale')
        if (someoneElse && look < MAX_CHECKS) continue
        await session.dropPending(asked, () => checks.isCurrent(check))
        return checks.isCurrent(check) ? answer : null
      }
    },
  }
}
