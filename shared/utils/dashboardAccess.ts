/**
 * Who may do what with a dashboard — the one decision module (P0-1 PR-0b).
 *
 * Moved from `server/utils/companyAccess.ts` so the server, the client (PR-3b)
 * and the tests read one implementation (Technical Design v2 § 4.6). It has no
 * server-only or browser-only dependency: plain data in, a decision out.
 *
 * Decisions carry a typed `code` (amendment A7). Callers branch on `code` or
 * `allowed`, never on `reason` — `reason` is display text, and is kept
 * word-for-word what it was so existing 403 messages do not change.
 *
 * Five actions are decided separately (A7):
 *
 * - `view`        — open the dashboard. The OR-merge below. In use on the server.
 * - `source`      — read or change the embed URL (Design v2 § 4.6). Admin as
 *                   for view (a revoke still applies); a moderator only through
 *                   their folder scope, with restrictions checked first.
 * - `manage`      — metadata, move, archive (D5). Admin always — an admin
 *                   named in a revoke still manages, but view and source
 *                   stay denied; a moderator in scope, restrictions first,
 *                   as for source. `manage` never implies `source`: callers
 *                   check `source` separately. Whether an admin may lift a
 *                   revoke on themselves, or edit a source they cannot view,
 *                   is a policy for PR-2b/2e to set — not decided here.
 * - `permissions` — grants, restrictions, inheritance. Admin only (D4, A8).
 * - `delete`      — admin only: moderators archive instead (D3, D5).
 *
 * Server routes call `checkDashboardAccess()` directly (the `view` decision).
 * `decideDashboardAction()` is the action API prepared for the write routes
 * (PR-2b onward) and has no caller yet; its answers are pinned by tests so
 * those PRs inherit one reviewed answer instead of each writing its own.
 * Approved 2026-12-23: FOLDER_CYCLE fails closed for non-admins; a revoked
 * admin keeps `manage` and loses `view`/`source`; moderator `delete` is
 * ADMIN_ONLY (D3/D4/D5) — the client and the rules are not changed by this.
 *
 * Opening the report itself is one step more than `view`: `canOpenEmbed()` is
 * the view decision, then the archive check (PR-1a). `view` does not read
 * `isArchived`, because the effective-access audit counts archived dashboards
 * apart from it.
 *
 * Account state is the caller's job: every function assumes the user's
 * profile was found and `isActive === true` was checked first, as
 * `POST /api/embed/request` and `validateCompanyAccess` do.
 *
 * Auto-imported in both `app/` and `server/`.
 */

import type { AccessControl, AccessRestrictions, User } from '~/types/dashboard'
import { isExpired } from './dates'

// ─── Input shapes ────────────────────────────────────────────────────────

/**
 * The folder fields the access walk actually reads.
 *
 * A shape rather than `Folder`: handlers hand over raw store records, whose
 * timestamps are ISO strings (JSON) or Firestore `Timestamp`s, not the `Date`
 * that `Folder` declares. `id` is required, so this is not a weak type.
 */
export interface AccessFolder {
  id: string
  name?: string
  parentId?: string | null
  assignedModerators?: string[]
  inheritPermissions?: boolean
  access?: AccessControl
  restrictions?: AccessRestrictions
}

/** The dashboard fields the access check actually reads — same reasoning. */
export interface AccessDashboard {
  folderId: string
  access?: AccessControl
  restrictions?: AccessRestrictions
}

/**
 * What `canOpenEmbed` reads on top. `unknown` because a raw record can hold
 * anything here, and any truthy value counts as archived — as every list in
 * the client reads it, and the safe side for bad data.
 */
export interface EmbedDashboard extends AccessDashboard {
  isArchived?: unknown
}

/** The four user fields the permission rules read. `role` keeps its union. */
export type AccessUser = Pick<User, 'uid' | 'role' | 'company' | 'groups'>

// ─── Decisions ───────────────────────────────────────────────────────────

export type DashboardAction = 'view' | 'source' | 'manage' | 'permissions' | 'delete'

export type AccessAllowCode =
  | 'ADMIN' // an admin, and no revoke applies where one is checked
  | 'MODERATOR_SCOPE' // a moderator assigned to the dashboard's folder or an ancestor
  | 'DASHBOARD_GRANT' // public, direct user, group or company grant on the dashboard
  | 'FOLDER_GRANT' // the same, on an ancestor folder with inheritPermissions

export type AccessDenyCode =
  | 'ADMIN_REVOKED' // an admin named in the dashboard's revoke list
  | 'REVOKED' // named in the dashboard's revoke list
  | 'EXPIRED' // the dashboard's expiry for this user has passed
  | 'FOLDER_RESTRICTED' // revoked or expired on an inheriting ancestor folder
  | 'NO_GRANT' // nothing grants it — the default, private [DESIGN-001]
  | 'FOLDER_CYCLE' // the folder chain above the dashboard loops; refused, not walked
  | 'NOT_IN_SCOPE' // a moderator whose folder scope does not cover it
  | 'ADMIN_ONLY' // the action is admin-only at first (D3, D4)
  | 'ROLE_NOT_ALLOWED' // a user role never does this action

export type AccessDecision =
  | { allowed: true, code: AccessAllowCode, reason: string, folderId?: string }
  | { allowed: false, code: AccessDenyCode, reason: string, folderId?: string }

/** The view decision, or refused because the dashboard is archived. */
export type EmbedDecision =
  | AccessDecision
  | { allowed: false, code: 'ARCHIVED', reason: string, folderId?: undefined }

// ─── Folder walk ─────────────────────────────────────────────────────────

/**
 * How a walk up the folder tree ended. `missing` is ordinary — a root has no
 * parent, and a parent id naming a deleted folder stops the walk there, as it
 * always has. `cycle` means bad data: some folder was reached twice.
 */
export type FolderChainEnd = 'root' | 'missing' | 'cycle'

export interface FolderChain<T extends AccessFolder> {
  /** The folders from `folderId` upward, each at most once. */
  chain: T[]
  end: FolderChainEnd
}

/**
 * The folder named `folderId` and every ancestor above it, in order.
 *
 * Visits each folder at most once, so malformed data — a self-parent or a
 * loop — ends the walk instead of hanging the request (the walk before PR-0b
 * had no guard). No depth limit: that waits for the PR-0c audit (D7).
 */
export function walkFolderChain<T extends AccessFolder>(
  folderId: string | null | undefined,
  folders: readonly T[],
): FolderChain<T> {
  // First record per id wins, as the old `folders.find` did.
  const byId = new Map<string, T>()
  for (const f of folders) if (!byId.has(f.id)) byId.set(f.id, f)
  const seen = new Set<string>()
  const chain: T[] = []
  let currentId: string | null = folderId || null

  while (currentId) {
    if (seen.has(currentId)) return { chain, end: 'cycle' }
    seen.add(currentId)
    const folder = byId.get(currentId)
    if (!folder) return { chain, end: 'missing' }
    chain.push(folder)
    currentId = folder.parentId || null
  }
  return { chain, end: 'root' }
}

/**
 * Ancestor folders (the dashboard's own folder included) that pass their
 * grants and restrictions down: `inheritPermissions` set and `access` present.
 * Stops at a missing parent or a cycle.
 */
export function getInheritingAncestors<T extends AccessFolder>(
  folderId: string | null | undefined,
  folders: readonly T[],
): T[] {
  return walkFolderChain(folderId, folders).chain.filter(f => f.inheritPermissions && f.access)
}

/**
 * Whether `uid` is a moderator assigned to `folderId` or any ancestor of it —
 * the whole chain, not the grandparent the rules stop at (KR-6). A chain with
 * a cycle manages nothing: bad data must not hand out scope. [DESIGN-001]
 */
export function managesFolder(uid: string, folderId: string | null | undefined, folders: readonly AccessFolder[]): boolean {
  const { chain, end } = walkFolderChain(folderId, folders)
  if (end === 'cycle') return false
  return chain.some(f => f.assignedModerators?.includes(uid))
}

// ─── Grant and restriction checks ────────────────────────────────────────

/** Which restriction, if any, applies to `uid`. */
function restrictionOn(restrictions: AccessRestrictions | undefined, uid: string): 'REVOKED' | 'EXPIRED' | null {
  if (!restrictions) return null
  // The optional chains stay: raw store records can be missing either field,
  // even though AccessRestrictions declares both as required.
  if (restrictions.revoke?.includes(uid)) return 'REVOKED'
  // expiry is declared as Date but stored as an ISO string / Timestamp
  if (isExpired(restrictions.expiry?.[uid])) return 'EXPIRED'
  return null
}

/** Whether one access block grants the user (public, direct, group, company). */
function matchesAccessRules(access: AccessControl | undefined, user: AccessUser): boolean {
  if (!access) return false
  // Explicit org-wide public
  if (access.public === true) return true
  // Layer 1: Direct access
  if (access.direct?.users?.includes(user.uid)) return true
  if (user.groups?.some(g => access.direct?.groups?.includes(g))) return true
  // Layer 2: Company-scoped — a list of codes, read with includes()
  if (Array.isArray(access.company) && access.company.includes(user.company)) return true
  // Default: private [DESIGN-001]
  return false
}

const folderLabel = (folder: AccessFolder) => folder.name || folder.id

// ─── View ────────────────────────────────────────────────────────────────

/**
 * Whether the user may open the dashboard.
 *
 *   Final = (DashboardPerms OR FolderPerms) AND NOT (DashboardRestrictions OR FolderRestrictions)
 *
 * Order: admin (a revoke still applies) → folder cycle → restrictions on the
 * dashboard, then on inheriting folders → moderator scope → grants on the
 * dashboard, then on inheriting folders → private.
 *
 * Without `folders` no folder is read: no inheritance, no folder
 * restrictions, no moderator scope.
 */
export function checkDashboardAccess(
  dashboard: AccessDashboard,
  user: AccessUser,
  folders?: readonly AccessFolder[],
): AccessDecision {
  // Admin bypass (still respect explicit revocation)
  if (user.role === 'admin') {
    if (dashboard.restrictions?.revoke?.includes(user.uid)) {
      return { allowed: false, code: 'ADMIN_REVOKED', reason: 'Access revoked' }
    }
    return { allowed: true, code: 'ADMIN', reason: 'Admin access' }
  }

  const walk = folders ? walkFolderChain(dashboard.folderId, folders) : { chain: [], end: 'root' as const }
  if (walk.end === 'cycle') {
    // Before PR-0b this walk never returned. Refusing is the closest safe
    // answer: no grant or scope is read from a chain that cannot be trusted.
    return { allowed: false, code: 'FOLDER_CYCLE', reason: 'Folder chain has a cycle' }
  }
  const ancestors = walk.chain.filter(f => f.inheritPermissions && f.access)

  // Restrictions first (dashboard, then folders) — deny overrides
  const own = restrictionOn(dashboard.restrictions, user.uid)
  if (own) return { allowed: false, code: own, reason: 'Access revoked or expired' }
  for (const folder of ancestors) {
    if (restrictionOn(folder.restrictions, user.uid)) {
      return { allowed: false, code: 'FOLDER_RESTRICTED', reason: `Restricted by folder: ${folderLabel(folder)}`, folderId: folder.id }
    }
  }

  // Moderator managing the dashboard's folder (or an ancestor) → allow [DESIGN-001]
  if (user.role === 'moderator' && walk.chain.some(f => f.assignedModerators?.includes(user.uid))) {
    return { allowed: true, code: 'MODERATOR_SCOPE', reason: 'Moderator-managed folder' }
  }

  // OR-merge: dashboard grants, then any inheriting ancestor's
  if (matchesAccessRules(dashboard.access, user)) {
    return { allowed: true, code: 'DASHBOARD_GRANT', reason: 'Dashboard access' }
  }
  for (const folder of ancestors) {
    if (matchesAccessRules(folder.access, user)) {
      return { allowed: true, code: 'FOLDER_GRANT', reason: `Inherited from folder: ${folderLabel(folder)}`, folderId: folder.id }
    }
  }

  return { allowed: false, code: 'NO_GRANT', reason: 'No matching access rule' }
}

// ─── Embed ───────────────────────────────────────────────────────────────

/**
 * Whether the archive keeps this role out of the report. Only an admin opens
 * an archived dashboard. It says nothing about grants: ask it after the access
 * check, so someone without access never learns that a dashboard is archived.
 */
export function isArchiveBlocked(dashboard: Pick<EmbedDashboard, 'isArchived'>, user: { role: string }): boolean {
  return Boolean(dashboard.isArchived) && user.role !== 'admin'
}

/**
 * Whether the user may open the report in the iframe: the view decision
 * (`checkDashboardAccess`, unchanged — an admin's revoke still applies), then
 * the archive. Minting an embed token and redeeming one both ask this.
 */
export function canOpenEmbed(
  dashboard: EmbedDashboard,
  user: AccessUser,
  folders: readonly AccessFolder[],
): EmbedDecision {
  const view = checkDashboardAccess(dashboard, user, folders)
  if (view.allowed && isArchiveBlocked(dashboard, user)) {
    return { allowed: false, code: 'ARCHIVED', reason: 'Dashboard is archived' }
  }
  return view
}

/**
 * The dashboards to list for the user. Admins get the list unchanged.
 *
 * For an admin this is a management listing, **not** evidence that they can
 * open every dashboard on it: an admin named in a dashboard's revoke list is
 * still listed here, while `checkDashboardAccess` (view) and `source` deny
 * them. Anything that counts who can actually view a dashboard — the PR-0c
 * effective-access audit included — must use the per-dashboard view decision,
 * never this list.
 */
export function filterAccessibleDashboards<T extends AccessDashboard>(
  dashboards: T[],
  user: AccessUser,
  folders?: readonly AccessFolder[],
): T[] {
  if (user.role === 'admin') return dashboards
  return dashboards.filter(d => checkDashboardAccess(d, user, folders).allowed)
}

// ─── Source, manage, permissions, delete ─────────────────────────────────

/**
 * A moderator acts on a dashboard only through folder scope, with the view
 * order (cycle, then restrictions) ahead of it — Design v2 § 4.6.
 */
function moderatorScopeDecision(dashboard: AccessDashboard, user: AccessUser, folders: readonly AccessFolder[]): AccessDecision {
  const view = checkDashboardAccess(dashboard, user, folders)
  if (view.allowed && view.code !== 'MODERATOR_SCOPE') {
    return { allowed: false, code: 'NOT_IN_SCOPE', reason: 'Not in the moderator\'s folders' }
  }
  if (!view.allowed && view.code === 'NO_GRANT') {
    return { allowed: false, code: 'NOT_IN_SCOPE', reason: 'Not in the moderator\'s folders' }
  }
  return view
}

const ROLE_NOT_ALLOWED: AccessDecision = { allowed: false, code: 'ROLE_NOT_ALLOWED', reason: 'Not allowed for this role' }
const ADMIN_ONLY: AccessDecision = { allowed: false, code: 'ADMIN_ONLY', reason: 'Admins only' }
const ADMIN: AccessDecision = { allowed: true, code: 'ADMIN', reason: 'Admin access' }

/**
 * Decide one action. `view` is `checkDashboardAccess`; see the file header for
 * the other four. `folders` is required: scope cannot be decided without it.
 */
export function decideDashboardAction(
  action: DashboardAction,
  dashboard: AccessDashboard,
  user: AccessUser,
  folders: readonly AccessFolder[],
): AccessDecision {
  switch (action) {
    case 'view':
      return checkDashboardAccess(dashboard, user, folders)
    case 'source':
      if (user.role === 'admin') return checkDashboardAccess(dashboard, user, folders)
      if (user.role === 'moderator') return moderatorScopeDecision(dashboard, user, folders)
      return ROLE_NOT_ALLOWED
    case 'manage':
      if (user.role === 'admin') return ADMIN
      if (user.role === 'moderator') return moderatorScopeDecision(dashboard, user, folders)
      return ROLE_NOT_ALLOWED
    case 'permissions':
    case 'delete':
      if (user.role === 'admin') return ADMIN
      if (user.role === 'moderator') return ADMIN_ONLY
      return ROLE_NOT_ALLOWED
  }
}
