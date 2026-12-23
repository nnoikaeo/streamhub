/**
 * What today's browser check (`FirestoreService.canAccessDashboard` →
 * private `checkAccess`) answers, without running it (P0-1 PR-0c).
 *
 * The real one cannot be called here: it is a private method of a Nuxt
 * composable, and on a folder cycle its moderator walk never returns. This
 * model is built from the shared module rather than a copy of either check,
 * and tests/composables/firestoreServiceAccess.test.ts pins it to the real
 * client on every fixture cell the client answers.
 *
 * The client, in order (Technical Design v2 § 3, C2):
 *   admin → allow, a revoke not read
 *   dashboard revoke / expiry → deny
 *   moderator assigned to the folder or an ancestor → allow
 *   the dashboard's own grants → allow; folder grants and folder restrictions are never read
 *
 * `checkDashboardAccess` with no folders is exactly the last two steps but
 * one: dashboard restrictions, then dashboard grants. The moderator walk uses
 * `walkFolderChain`, which visits the folders the client's loop visits, in the
 * same order, and stops where the client would loop: the client returns `true`
 * if it meets an assigned folder before repeating one, and otherwise hangs.
 */

import {
  checkDashboardAccess,
  walkFolderChain,
  type AccessDashboard,
  type AccessFolder,
  type AccessUser,
} from '../../shared/utils/dashboardAccess'

export type ClientAnswer = 'ALLOW' | 'DENY' | 'HANG'

export function clientViewModel(
  dashboard: AccessDashboard,
  user: AccessUser,
  folders: readonly AccessFolder[],
): ClientAnswer {
  if (user.role === 'admin') return 'ALLOW'

  const ownOnly = checkDashboardAccess(dashboard, user)
  if (ownOnly.code === 'REVOKED' || ownOnly.code === 'EXPIRED') return 'DENY'

  if (user.role === 'moderator') {
    const { chain, end } = walkFolderChain(dashboard.folderId, folders)
    if (chain.some(f => f.assignedModerators?.includes(user.uid))) return 'ALLOW'
    if (end === 'cycle') return 'HANG'
  }

  return ownOnly.allowed ? 'ALLOW' : 'DENY'
}
