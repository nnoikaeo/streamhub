/**
 * Admin Users Management Composable
 *
 * Wrapper around the generic useAdminResource composable for managing users
 *
 * Usage:
 * const { items: users, loading, fetch, create, update, setUserActive, revokeSessions, listStale } = useAdminUsers()
 */

import { collection, getDocsFromServer } from 'firebase/firestore'
import { readonly, ref, shallowRef, watch } from 'vue'
import { useAdminResource } from './useAdminResource'
import type { User } from '~/types/dashboard'

/** How ending the sessions went — server/utils/sessionRevocation.ts */
export interface SessionReport {
  revoke?: {
    outcome: 'revoked' | 'failed' | 'unknown' | 'not-attempted' | 'auth-user-not-found'
    reason?: 'deadline' | 'account-reactivated'
  }
  warnings?: ('SESSION_REVOKE_FAILED' | 'AUDIT_WRITE_FAILED')[]
}

/** What the admin is told, in a dialog that stays until they close it */
export interface SessionNotice {
  title: string
  message: string
  /** Offer to end the sessions again */
  canRetry: boolean
}

const BEFORE_REACTIVATING = 'ต้องยกเลิก session ให้สำเร็จก่อนเปิดบัญชีกลับ ไม่เช่นนั้น session เดิมอาจใช้งานต่อได้'
const ASK_ANOTHER_ADMIN = 'คุณปิดบัญชีของตัวเองแล้ว ให้ผู้ดูแลคนอื่นกด "ยกเลิก session" ในหน้านี้แทน'
const LIST_IS_STALE = 'โหลดรายการล่าสุดไม่ได้ ตารางอาจยังเป็นข้อมูลเดิม ให้กด "โหลดรายการใหม่" ก่อนดำเนินการต่อ'
const AUDIT_MISSING = 'บันทึกประวัติการยกเลิก session (audit) ไม่สำเร็จ'

const withStale = (notice: SessionNotice, stale: boolean): SessionNotice =>
  stale ? { ...notice, message: `${notice.message} — ${LIST_IS_STALE}` } : notice

/**
 * The notice for a request that answered, or null when there is nothing to
 * tell. `self`: an admin who turned themself off can no longer retry.
 * `stale`: the reload that followed failed, so the table proves nothing.
 */
export function sessionNotice(report: SessionReport, name: string, self = false, stale = false): SessionNotice | null {
  const outcome = report.revoke?.outcome
  const auditFailed = report.warnings?.includes('AUDIT_WRITE_FAILED') ?? false
  const notice = (title: string, lines: string[], canRetry: boolean): SessionNotice => ({
    title,
    message: [...lines, ...(auditFailed ? [AUDIT_MISSING] : []), ...(stale ? [LIST_IS_STALE] : [])].join(' — '),
    canRetry: canRetry && !self,
  })
  const next = self ? ASK_ANOTHER_ADMIN : BEFORE_REACTIVATING

  if (outcome === 'failed') {
    return notice('ยกเลิก session ไม่สำเร็จ', [`${name} ปิดใช้งานแล้ว แต่ยกเลิก session ไม่สำเร็จ`, next], true)
  }
  if (outcome === 'unknown') {
    return notice('ยังไม่ทราบผลการยกเลิก session', [`${name} ปิดใช้งานแล้ว แต่ยังยืนยันไม่ได้ว่ายกเลิก session สำเร็จ`, next], true)
  }
  if (outcome === 'not-attempted' && report.revoke?.reason === 'account-reactivated') {
    return notice('บัญชีถูกเปิดกลับแล้ว', [
      `ปิดใช้งาน ${name} สำเร็จ แต่มีผู้เปิดบัญชีกลับก่อนที่จะยกเลิก session จึงไม่ได้ยกเลิก`,
      'ถ้าต้องการตัด session เดิม ให้ปิดใช้งานอีกครั้ง รอจนยกเลิก session สำเร็จ แล้วจึงเปิดกลับ',
    ], false)
  }
  if (outcome === 'not-attempted') {
    return notice('ยังไม่ได้ยกเลิก session', [`${name} ปิดใช้งานแล้ว แต่เวลาไม่พอสำหรับยกเลิก session`, next], true)
  }
  if (outcome === 'auth-user-not-found') {
    return notice('ไม่พบบัญชี Firebase Auth', [
      `${name} ปิดใช้งานอยู่ และไม่พบบัญชี Firebase Auth จึงไม่มี session ให้ยกเลิก`,
      'ถ้าผู้ใช้รายนี้เคยเข้าสู่ระบบ ให้ตรวจว่า uid ในโปรไฟล์ถูกต้อง',
    ], false)
  }
  return auditFailed ? withStale({ title: 'บันทึกประวัติไม่สำเร็จ', message: `ยกเลิก session ของ ${name} แล้ว แต่${AUDIT_MISSING}`, canRetry: false }, stale) : null
}

/**
 * The notice for a request that failed, or null for a plain refusal (4xx).
 * `action` is what was asked: turning the account on or off, or only ending its
 * sessions. A failure the server did not explain may have happened after the
 * change was saved, so it is reported as "not known", never as "not done".
 * `self` and `stale` as in sessionNotice: only a reload that worked may be
 * called one.
 */
export function sessionErrorNotice(error: unknown, action: 'status' | 'revoke', name: string, self = false, stale = false): SessionNotice | null {
  const body = (error as { data?: unknown } | null)?.data as { code?: string, data?: SessionReport & { code?: string } } | undefined
  // A thrown error nests its fields under `data`; the auth middleware answers flat
  const code = body?.data?.code ?? body?.code
  const status = getErrorStatus(error)

  switch (code) {
    case 'SESSION_REVOKE_FAILED':
      return sessionNotice(body?.data ?? {}, name, false, stale)
        ?? withStale({ title: 'ยกเลิก session ไม่สำเร็จ', message: BEFORE_REACTIVATING, canRetry: true }, stale)
    case 'ACCOUNT_NOT_DISABLED':
      return withStale({ title: 'บัญชีไม่ได้ปิดใช้งานอยู่', message: `ไม่ได้ยกเลิก session เพราะ ${name} ไม่ได้อยู่ในสถานะปิดใช้งาน อาจมีผู้เปิดบัญชีกลับแล้ว${stale ? '' : ' โหลดรายการล่าสุดให้แล้ว'}`, canRetry: false }, stale)
    case 'REQUEST_DEADLINE_EXCEEDED':
      return withStale({ title: 'ใช้เวลานานเกินไป', message: 'ระบบหยุดก่อนเริ่มดำเนินการ ยังไม่มีการเปลี่ยนแปลง ลองใหม่อีกครั้ง', canRetry: action === 'revoke' }, stale)
    case 'AUTH_CHECK_UNAVAILABLE':
      return withStale({ title: 'ตรวจสอบตัวตนไม่ได้ชั่วคราว', message: 'ยังไม่มีการเปลี่ยนแปลง รอสักครู่แล้วลองใหม่', canRetry: action === 'revoke' }, stale)
    case 'AUTH_MUTATION_DISABLED':
      return { title: 'ใช้ไม่ได้ในสภาพแวดล้อมนี้', message: 'ปิดบัญชีและยกเลิก session ได้เฉพาะระบบจริงหรือ emulator (npm run dev:emulator) ยังไม่มีการเปลี่ยนแปลง', canRetry: false }
  }
  if (code !== 'COMMIT_OUTCOME_UNKNOWN' && status !== undefined && status < 500) return null
  if (action === 'revoke') {
    return withStale({ title: 'ยังไม่ทราบผลการยกเลิก session', message: `ยังยืนยันไม่ได้ว่ายกเลิก session ของ ${name} สำเร็จ — ${BEFORE_REACTIVATING}`, canRetry: true }, stale)
  }
  const look = stale
    ? 'และโหลดรายการล่าสุดไม่ได้ ตารางอาจยังเป็นข้อมูลเดิม ให้กด "โหลดรายการใหม่" จนสำเร็จ แล้วจึงตรวจสถานะ'
    : 'โหลดรายการล่าสุดให้แล้ว ตรวจสถานะในตาราง'
  const endThem = self ? 'ให้ผู้ดูแลคนอื่นกด "ยกเลิก session" ในแถวนั้น' : 'ให้กด "ยกเลิก session" ในแถวนั้น'
  return {
    title: 'ยังไม่ทราบผลการเปลี่ยนสถานะ',
    message: `ยืนยันไม่ได้ว่าบันทึกสถานะของ ${name} แล้วหรือไม่ ${look} — ถ้าบัญชีปิดอยู่ ${endThem} ถ้ายังไม่เปลี่ยน ให้สั่งใหม่`,
    canRetry: false,
  }
}

/** Longest the page waits for the list after a request. A list that arrives later is shown, but not trusted. */
export const RELOAD_BUDGET_MS = 15_000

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

  /** What the last verified reload read from the server, by uid. Null when there is none to compare with. */
  const verified = shallowRef<Map<string, Partial<User>> | null>(null)
  /**
   * May the table be out of date? Set by a reload that failed, a late list that
   * differs, or a table that stops matching `verified`. Only a reload checked
   * against the server clears it. A list on its own proves nothing, not even one
   * that matches `verified` again: it can come from Firestore's cache, from a
   * slow older request or from another caller (F133).
   */
  const listStale = ref(false)

  /** What the table shows of a user, and a late list could show wrongly */
  const SHOWN = ['isActive', 'email', 'firstName', 'lastName', 'role', 'company', 'groups'] as const satisfies readonly (keyof User)[]

  const matches = (server: Map<string, Partial<User>>, fields: readonly (keyof User)[]): boolean =>
    server.size === resource.items.value.length
    && resource.items.value.every((user) => {
      const there = server.get(user.uid)
      return there !== undefined && fields.every(f => JSON.stringify(there[f]) === JSON.stringify(user[f]))
    })

  /**
   * After a verified reload the table is held to it: rows with another status,
   * or another set of accounts, raise the warning. Other columns do not, since
   * an ordinary edit changes them. An account that really changed since raises
   * it too: the page cannot tell which one is newer. `sync`, so that a mismatch
   * gone again within the same tick still counts. Reads nothing, only sets the flag.
   */
  watch(() => verified.value !== null && !matches(verified.value, ['isActive']), (differs) => {
    if (differs) listStale.value = true
  }, { flush: 'sync' })

  /**
   * The list as the server holds it. Offline, Firestore answers `getDocs` from
   * its cache with the old rows and no error, so `resource.fetch` looks the same
   * either way. This read never uses the cache: it fails when there is no
   * connection. It costs one more read of the list, on a reload only.
   */
  const readFromServer = async (): Promise<Map<string, Partial<User>>> => {
    const { $firebase } = useNuxtApp()
    const snapshot = await getDocsFromServer(collection($firebase.db, 'users'))
    return new Map(snapshot.docs.map((d) => {
      const data = d.data() as Partial<User>
      return [data.uid ?? d.id, data]
    }))
  }

  let latestReload = 0

  /**
   * Load the list again and say whether that worked. `resource.fetch` resolves
   * on a 403 as well, with an empty list. An admin's list always holds at least
   * the admin, so empty is not loaded.
   *
   * Giving up does not stop the request, and nothing here can keep its answer
   * off the table: `resource.fetch` writes it. So an answer that lands after its
   * reload ended, or after a newer one started, is checked against what was
   * verified and raises the warning when it differs.
   */
  const reloadUsers = async (): Promise<boolean> => {
    const mine = ++latestReload
    let ended = false
    let timer: ReturnType<typeof setTimeout> | undefined
    verified.value = null

    const fetched = resource.fetch().then(() => {
      if (!ended && mine === latestReload) return
      if (!verified.value || !matches(verified.value, SHOWN)) listStale.value = true
    })
    const server = await Promise.race([
      Promise.all([fetched, isFirestore ? readFromServer() : null]).then(([, read]) => ({ read }), () => null),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), RELOAD_BUDGET_MS) }),
    ])
    clearTimeout(timer)
    ended = true

    // A newer reload speaks for the table now
    if (mine !== latestReload) return false
    const loaded = server !== null && resource.items.value.length > 0 && (!server.read || matches(server.read, SHOWN))
    verified.value = loaded ? server.read : null
    listStale.value = !loaded
    return loaded
  }

  /** The status change or session request in progress, reload included (F134) */
  const accountRequest = ref<{ uid: string, action: 'status' | 'revoke' } | null>(null)

  /**
   * One of either kind at a time: a retry must not still be running when the
   * account is turned back on, or it ends the new sessions. Returns null, with
   * nothing sent, while another is in progress.
   */
  const oneAtATime = async (uid: string, action: 'status' | 'revoke', send: () => Promise<SessionReport>): Promise<SessionReport | null> => {
    if (accountRequest.value) return null
    accountRequest.value = { uid, action }
    try {
      return await send()
    } finally {
      accountRequest.value = null
    }
  }

  /**
   * Turn an account on or off — the status switch on /admin/users.
   *
   * In Firestore mode this goes through the server, which checks the caller is
   * an active admin and writes the change and its audit entry together
   * (server/api/users/[uid]/active.put.ts). A client `updateDoc` would change
   * `isActive` with no record of who did it. The JSON mock keeps its own route.
   *
   * Turning an account off also ends its sessions, which can fail while the
   * account is off: the answer says so, and `sessionNotice` puts it in words.
   */
  const setUserActive = (uid: string, isActive: boolean) => oneAtATime(uid, 'status', async () => {
    if (!isFirestore) {
      await resource.update(uid, { isActive })
      return {}
    }
    return await callThenReload(`/api/users/${encodeURIComponent(uid)}/active`, 'PUT', { isActive })
  })

  /** End a disabled account's sessions again (revoke-sessions.post.ts). */
  const revokeSessions = (uid: string) => oneAtATime(uid, 'revoke', () =>
    callThenReload(`/api/users/${encodeURIComponent(uid)}/revoke-sessions`, 'POST'))

  /**
   * Reloads the list whatever the answer: a request that failed may still have
   * changed the account. A reload that fails does not change the answer; it
   * shows in `listStale`.
   */
  const callThenReload = async (url: string, method: 'PUT' | 'POST', body?: object): Promise<SessionReport> => {
    const token = await useAuth().getIdToken()
    if (!token) throw new Error('Not signed in')
    try {
      return await $fetch<SessionReport>(url, { method, headers: { Authorization: `Bearer ${token}` }, body })
    } finally {
      await reloadUsers()
    }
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
    setUserActive,
    revokeSessions,
    reloadUsers,
    listStale: readonly(listStale),
    accountRequest: readonly(accountRequest),
  }
}
