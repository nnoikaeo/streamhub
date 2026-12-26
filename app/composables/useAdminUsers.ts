/**
 * Admin Users Management Composable
 *
 * Wrapper around the generic useAdminResource composable for managing users
 *
 * Usage:
 * const { items: users, loading, fetch, create, update, setUserActive, revokeSessions } = useAdminUsers()
 */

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
const AUDIT_MISSING = 'บันทึกประวัติการยกเลิก session (audit) ไม่สำเร็จ'

/**
 * The notice for a request that answered, or null when there is nothing to
 * tell. `self`: an admin who turned themself off can no longer retry.
 */
export function sessionNotice(report: SessionReport, name: string, self = false): SessionNotice | null {
  const outcome = report.revoke?.outcome
  const auditFailed = report.warnings?.includes('AUDIT_WRITE_FAILED') ?? false
  const notice = (title: string, lines: string[], canRetry: boolean): SessionNotice => ({
    title,
    message: [...lines, ...(auditFailed ? [AUDIT_MISSING] : [])].join(' — '),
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
  return auditFailed ? { title: 'บันทึกประวัติไม่สำเร็จ', message: `ยกเลิก session ของ ${name} แล้ว แต่${AUDIT_MISSING}`, canRetry: false } : null
}

/**
 * The notice for a request that failed, or null for a plain refusal (4xx).
 * `action` is what was asked: turning the account on or off, or only ending its
 * sessions. A failure the server did not explain may have happened after the
 * change was saved, so it is reported as "not known", never as "not done".
 */
export function sessionErrorNotice(error: unknown, action: 'status' | 'revoke', name: string): SessionNotice | null {
  const body = (error as { data?: unknown } | null)?.data as { code?: string, data?: SessionReport & { code?: string } } | undefined
  // A thrown error nests its fields under `data`; the auth middleware answers flat
  const code = body?.data?.code ?? body?.code
  const status = getErrorStatus(error)

  switch (code) {
    case 'SESSION_REVOKE_FAILED':
      return sessionNotice(body?.data ?? {}, name)
        ?? { title: 'ยกเลิก session ไม่สำเร็จ', message: BEFORE_REACTIVATING, canRetry: true }
    case 'ACCOUNT_NOT_DISABLED':
      return { title: 'บัญชีไม่ได้ปิดใช้งานอยู่', message: `ไม่ได้ยกเลิก session เพราะ ${name} ไม่ได้อยู่ในสถานะปิดใช้งาน อาจมีผู้เปิดบัญชีกลับแล้ว โหลดรายการล่าสุดให้แล้ว`, canRetry: false }
    case 'REQUEST_DEADLINE_EXCEEDED':
      return { title: 'ใช้เวลานานเกินไป', message: 'ระบบหยุดก่อนเริ่มดำเนินการ ยังไม่มีการเปลี่ยนแปลง ลองใหม่อีกครั้ง', canRetry: action === 'revoke' }
    case 'AUTH_CHECK_UNAVAILABLE':
      return { title: 'ตรวจสอบตัวตนไม่ได้ชั่วคราว', message: 'ยังไม่มีการเปลี่ยนแปลง รอสักครู่แล้วลองใหม่', canRetry: action === 'revoke' }
    case 'AUTH_MUTATION_DISABLED':
      return { title: 'ใช้ไม่ได้ในสภาพแวดล้อมนี้', message: 'ปิดบัญชีและยกเลิก session ได้เฉพาะระบบจริงหรือ emulator (npm run dev:emulator) ยังไม่มีการเปลี่ยนแปลง', canRetry: false }
  }
  if (code !== 'COMMIT_OUTCOME_UNKNOWN' && status !== undefined && status < 500) return null
  return action === 'revoke'
    ? { title: 'ยังไม่ทราบผลการยกเลิก session', message: `ยังยืนยันไม่ได้ว่ายกเลิก session ของ ${name} สำเร็จ — ${BEFORE_REACTIVATING}`, canRetry: true }
    : {
        title: 'ยังไม่ทราบผลการเปลี่ยนสถานะ',
        message: `ยืนยันไม่ได้ว่าบันทึกสถานะของ ${name} แล้วหรือไม่ โหลดรายการล่าสุดให้แล้ว ตรวจสถานะในตาราง — ถ้าบัญชีปิดอยู่ ให้กด "ยกเลิก session" ในแถวนั้น ถ้ายังไม่เปลี่ยน ให้สั่งใหม่`,
        canRetry: false,
      }
}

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
   *
   * Turning an account off also ends its sessions, which can fail while the
   * account is off: the answer says so, and `sessionNotice` puts it in words.
   */
  const setUserActive = async (uid: string, isActive: boolean): Promise<SessionReport> => {
    if (!isFirestore) {
      await resource.update(uid, { isActive })
      return {}
    }
    return await callThenReload(`/api/users/${encodeURIComponent(uid)}/active`, 'PUT', { isActive })
  }

  /** End a disabled account's sessions again (revoke-sessions.post.ts). */
  const revokeSessions = async (uid: string): Promise<SessionReport> =>
    await callThenReload(`/api/users/${encodeURIComponent(uid)}/revoke-sessions`, 'POST')

  /**
   * Reloads the list whatever the answer: a request that failed may still have
   * changed the account. A reload that fails does not turn a change that was
   * saved into an error.
   */
  const callThenReload = async (url: string, method: 'PUT' | 'POST', body?: object): Promise<SessionReport> => {
    const token = await useAuth().getIdToken()
    if (!token) throw new Error('Not signed in')
    try {
      return await $fetch<SessionReport>(url, { method, headers: { Authorization: `Bearer ${token}` }, body })
    } finally {
      await resource.fetch().catch(() => { /* resource.error has it */ })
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
  }
}
