import type { H3Event } from 'h3'
import { getQuery } from 'h3'
import { findById } from './jsonDatabase'
import type { User } from '~/types/dashboard'

/**
 * `allowed: true` guarantees a user — every caller checks `allowed` first and
 * then reads `.user`, so the union saves them a redundant null check.
 */
export type CompanyAccessResult =
  | { allowed: true, user: User, reason: string }
  | { allowed: false, user: User | null, reason: string }

/**
 * ตรวจสอบว่า user มีสิทธิ์เข้าถึง resource ของ company ที่ร้องขอหรือไม่
 * - Admin: เข้าถึงได้ทุก company
 * - Moderator/User: เข้าถึงได้เฉพาะ company ของตัวเอง
 *
 * @param event - H3Event
 * @param requestedCompany - company code ที่ร้องขอ (optional — ถ้าไม่ส่งมาจะใช้ company ของ user)
 * @returns CompanyAccessResult
 */
export async function validateCompanyAccess(
  event: H3Event,
  requestedCompany?: string
): Promise<CompanyAccessResult> {
  // 1. ดึง uid จาก auth context (verified token) หรือ query params (fallback)
  const uid = event.context.auth?.uid || (getQuery(event).uid as string)

  if (!uid) {
    return { allowed: false, user: null, reason: 'Missing uid parameter' }
  }

  // 2. ค้นหา user จาก users.json
  const user = await findById<User>('users.json', uid)
  if (!user) {
    return { allowed: false, user: null, reason: 'User not found' }
  }

  // The boolean only, and before the admin bypass below
  if (user.isActive !== true) {
    return { allowed: false, user, reason: 'User is inactive' }
  }

  // 3. Admin bypass — admin เข้าถึงได้ทุก company
  if (user.role === 'admin') {
    return { allowed: true, user, reason: 'Admin access' }
  }

  // 4. ถ้าระบุ requestedCompany ให้เช็คว่าตรงกับ company ของ user
  if (requestedCompany && requestedCompany !== user.company) {
    return {
      allowed: false,
      user,
      reason: `User belongs to ${user.company}, cannot access ${requestedCompany}`
    }
  }

  return { allowed: true, user, reason: 'Company match' }
}

// checkDashboardAccess, managesFolder, getInheritingAncestors and
// filterAccessibleDashboards moved to shared/utils/dashboardAccess.ts (P0-1
// PR-0b) — one decision module for server, client and tests.
