/**
 * What today's browser check (`FirestoreService.canAccessDashboard` →
 * private `checkAccess`) answers, without running it (P0-1 PR-0c).
 *
 * The real one cannot be called here: it is a private method of a Nuxt
 * composable, and on a folder cycle its moderator walk never returns. This
 * model is built from the shared module rather than a copy of either check,
 * and tests/composables/firestoreServiceAccess.test.ts pins it to the real
 * client cell by cell.
 *
 * The client, in order (Technical Design v2 § 3, C2):
 *   admin → allow, a revoke not read
 *   dashboard revoke / expiry → deny
 *   moderator assigned to the folder or an ancestor → allow
 *   the dashboard's own grants → allow; folder grants and folder restrictions are never read
 *
 * On well-formed data, `checkDashboardAccess` with no folders is exactly the
 * restriction and grant steps; the moderator walk uses `walkFolderChain`,
 * which visits what the client's loop visits, in the same order, and stops
 * where the client would loop (allow if it met an assignment first, else hang).
 *
 * Malformed data: the two checks part ways, because the client never asks
 * `Array.isArray`. The one case modelled is a string `access.company`, which
 * the client matches with `String.includes` (a substring) and the server
 * refuses. Any other malformed field the model has not been pinned against
 * is `UNDETERMINED` — a guess would report a client answer nobody measured.
 */

import {
  checkDashboardAccess,
  walkFolderChain,
  type AccessDashboard,
  type AccessFolder,
  type AccessUser,
} from '../../shared/utils/dashboardAccess'

export type ClientAnswer = 'ALLOW' | 'DENY' | 'HANG' | 'UNDETERMINED'

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
const asObject = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined
const optional = (v: unknown, ok: (x: unknown) => boolean) => v === undefined || v === null || ok(v)

/** User fields the client reads, in a shape the model is pinned against. */
function userModelled(user: AccessUser): boolean {
  const u = user as unknown as Record<string, unknown>
  return typeof u.role === 'string' && optional(u.groups, isStringArray) && optional(u.company, x => typeof x === 'string')
}

/** Restrictions the model is pinned against: string revoke list, expiry map. */
function restrictionsModelled(r: unknown): boolean {
  if (r === undefined || r === null) return true
  const o = asObject(r)
  return !!o && optional(o.revoke, isStringArray) && optional(o.expiry, x => asObject(x) !== undefined)
}

/**
 * The dashboard's access field: `'ok'` when well formed, `'stringCompany'`
 * for the one malformed shape modelled, `null` for anything else.
 */
function accessShape(access: unknown): 'ok' | 'stringCompany' | null {
  if (access === undefined || access === null) return 'ok'
  const a = asObject(access)
  if (!a) return null
  if (!optional(a.public, x => typeof x === 'boolean')) return null
  if (a.direct !== undefined && a.direct !== null) {
    const d = asObject(a.direct)
    if (!d || !optional(d.users, isStringArray) || !optional(d.groups, isStringArray)) return null
  }
  if (optional(a.company, isStringArray)) return 'ok'
  return typeof a.company === 'string' ? 'stringCompany' : null
}

export function clientViewModel(
  dashboard: AccessDashboard,
  user: AccessUser,
  folders: readonly AccessFolder[],
): ClientAnswer {
  if (!userModelled(user)) return 'UNDETERMINED'
  if (user.role === 'admin') return 'ALLOW'

  const shape = accessShape(dashboard.access)
  if (shape === null || !restrictionsModelled(dashboard.restrictions)) return 'UNDETERMINED'

  // The server's own-dashboard check (no folders) equals the client's on a
  // well-formed field; for a string company, judge the rest without it.
  const stringCompany = shape === 'stringCompany' ? dashboard.access!.company as unknown as string : null
  const comparable = stringCompany === null ? dashboard : { ...dashboard, access: { ...dashboard.access!, company: [] } }
  const ownOnly = checkDashboardAccess(comparable, user)
  if (ownOnly.code === 'REVOKED' || ownOnly.code === 'EXPIRED') return 'DENY'

  if (user.role === 'moderator') {
    const { chain, end } = walkFolderChain(dashboard.folderId, folders)
    // The walk reads parentId and assignedModerators; off-shape values are not modelled
    for (const f of chain) {
      if (!optional(f.assignedModerators, isStringArray)) return 'UNDETERMINED'
      if (!optional(f.parentId, x => typeof x === 'string')) return 'UNDETERMINED'
      if (f.assignedModerators?.includes(user.uid)) return 'ALLOW'
    }
    if (end === 'cycle') return 'HANG'
  }

  if (ownOnly.allowed) return 'ALLOW'
  // Client: access.company.includes(user.company) — on a string, a substring test
  // (String.includes turns a missing company into the text "undefined", as the client's call does)
  if (stringCompany !== null && stringCompany.includes(user.company as string)) return 'ALLOW'
  return 'DENY'
}
