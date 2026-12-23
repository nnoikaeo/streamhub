/**
 * Effective-access and folder-integrity audit — the analysis, with no I/O
 * (P0-1 PR-0c, Technical Design v2 § 7.1).
 *
 * Input: the four collections as read by readOnlySource.ts (projected fields
 * only). Output: a report of counts. No email, uid, name or URL is in it; a
 * dashboard or folder is a label (D01, F01) unless the caller asks for ids.
 *
 * Every access answer comes from `checkDashboardAccess` in
 * shared/utils/dashboardAccess.ts — the server's view decision — per dashboard
 * and per user. The admin management listing (`filterAccessibleDashboards`) is
 * never used to count: it lists dashboards a revoked admin cannot open.
 *
 * Who counts as able to open a dashboard today mirrors POST /api/embed/request:
 * the profile exists, `isActive === true`, and the view decision allows. That
 * route does not read `isArchived` (C3, fixed in PR-1a), so archived
 * dashboards are reported on their own rather than dropped. Users whose
 * status is false or missing are counted apart: they hold a grant the server
 * does not honour today.
 *
 * Where the data cannot be decided — a role that is not admin/moderator/user,
 * a malformed field that makes the check throw — the cell is UNDETERMINED and
 * counted as an anomaly, never as allow or deny. A folder cycle is a decision
 * (FOLDER_CYCLE, approved 2026-12-23) but is also reported as bad data.
 *
 * StreamHub policy only: who can reach a Looker report or a Google Sheet by
 * its own URL is set on Google's side and is not measured here.
 */

import {
  checkDashboardAccess,
  walkFolderChain,
  type AccessDecision,
  type AccessDenyCode,
  type AccessAllowCode,
  type AccessFolder,
  type AccessUser,
} from '../../shared/utils/dashboardAccess'
import { isExpired } from '../../shared/utils/dates'
import { clientViewModel, type ClientAnswer } from './clientModel'
import type { RawDoc } from './readOnlySource'
import type { AccessControl, AccessRestrictions, User } from '../../app/types/dashboard'

// ─── Input normalisation ─────────────────────────────────────────────────

export interface AuditSnapshot {
  users: RawDoc[]
  groups: RawDoc[]
  folders: RawDoc[]
  dashboards: RawDoc[]
}

type Role = User['role']
const ROLES: readonly Role[] = ['admin', 'moderator', 'user']
type Status = 'active' | 'disabled' | 'unknown'

interface AuditUser {
  access: AccessUser
  role: Role | null
  status: Status
  /** Why the access check cannot be run for this user, if it cannot */
  invalid: string | null
}

interface AuditDashboard {
  id: string
  label: string
  type: string
  archived: boolean
  folderId: string
  access?: AccessControl
  restrictions?: AccessRestrictions
  /** folderId missing or not a string */
  noFolderField: boolean
}

interface AuditFolder extends AccessFolder {
  label: string
  isActive: unknown
}

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
const asObject = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined

function toUser(doc: RawDoc): AuditUser {
  const d = doc.data
  const role = ROLES.includes(d.role as Role) ? d.role as Role : null
  const status: Status = d.isActive === true ? 'active' : d.isActive === false ? 'disabled' : 'unknown'
  let invalid: string | null = null
  if (!role) invalid = 'role'
  else if (d.groups !== undefined && !isStringArray(d.groups)) invalid = 'groups'
  else if (d.company !== undefined && typeof d.company !== 'string') invalid = 'company'
  return {
    access: {
      uid: doc.id,
      role: role ?? 'user',
      company: typeof d.company === 'string' ? d.company : '',
      groups: isStringArray(d.groups) ? d.groups : [],
    },
    role,
    status,
    invalid,
  }
}

const pad = (n: number, width: number) => String(n).padStart(width, '0')

function labelled<T extends { id: string }>(docs: T[], prefix: string): Array<T & { label: string }> {
  const width = Math.max(2, String(docs.length).length)
  return [...docs].sort((a, b) => a.id.localeCompare(b.id)).map((d, i) => ({ ...d, label: `${prefix}${pad(i + 1, width)}` }))
}

// ─── Report shape ────────────────────────────────────────────────────────

type StatusCounts = Record<Status, number>
type ViewCode = AccessAllowCode | AccessDenyCode

export interface DashboardAccessRow {
  label: string
  id?: string
  type: string
  archived: boolean
  /** Active users the view decision allows — who can open it today */
  viewers: { admin: number, moderator: number, user: number, total: number }
  /** The same active viewers by the code that let them in (each user once) */
  viewersBy: Partial<Record<AccessAllowCode, number>>
  /** Active users refused, by code */
  deniedBy: Partial<Record<AccessDenyCode, number>>
  /** Allowed by the view decision but not active — not honoured by the server today */
  grantedButDisabled: number
  grantedButStatusUnknown: number
  undetermined: number
  grants: {
    public: boolean
    directUsers: number
    directGroups: number
    companies: number
    /** Inheriting ancestor folders (inheritPermissions + access) above it */
    inheritingFolders: number
  }
  restrictions: {
    revoked: number
    expiryPast: number
    expiryFuture: number
    /** Inheriting ancestors that carry a revoke or an expiry */
    restrictingFolders: number
  }
  folder: 'ok' | 'none' | 'missing' | 'missing-ancestor' | 'cycle'
}

export interface Distribution { users: number, zero: number, min: number, median: number, max: number }

export interface FolderIntegrity {
  total: number
  inactive: number
  roots: number
  selfParent: string[]
  onCycle: string[]
  /** Folders whose walk up meets a cycle without being on it */
  aboveCycle: number
  missingParent: string[]
  depth: { max: number | null, histogram: Record<string, number>, undetermined: number }
  subtrees: Array<{ root: string, folders: number, dashboards: number, height: number }>
  dashboardsWithoutFolder: number
  dashboardsInMissingFolder: number
  moderators: {
    assignments: number
    missingUser: number
    notModeratorRole: Partial<Record<Role | 'invalid', number>>
    notActive: number
    /** Also assigned on an ancestor — harmless, but a sign of drift */
    redundant: number
  }
}

export type CompareCell = 'ALLOW/ALLOW' | 'DENY/DENY' | 'ALLOW/DENY' | 'DENY/ALLOW' | 'HANG'

export interface AccessReport {
  inventory: {
    dashboards: { total: number, active: number, archived: number, byType: Record<string, number> }
    folders: number
    groups: number
    users: Record<Role | 'invalidRole', StatusCounts>
  }
  dashboards: DashboardAccessRow[]
  perUser: Record<Role, Distribution>
  highlights: {
    effectiveWithoutOwnGrant: Array<{ label: string, via: Partial<Record<AccessAllowCode, number>> }>
    noRoleUserViewer: string[]
    noNonAdminViewer: string[]
    revokedAdminCells: number
    folderCycleCells: number
  }
  folders: FolderIntegrity
  /** Client first, server second: "ALLOW/DENY" = the client allows, the server denies */
  clientVsServer: {
    scope: string
    cells: Record<CompareCell, number>
    mismatchByServerCode: Partial<Record<`${'ALLOW/DENY' | 'DENY/ALLOW'}:${ViewCode}`, number>>
  }
  anomalies: {
    usersUndecidable: Partial<Record<string, number>>
    decisionThrew: number
    /**
     * Dashboards or folders whose grant or restriction lists are not lists of
     * strings. The server reads them as they are — a string `users` field
     * matches by substring — so their counts above are what the server does,
     * not what was meant.
     */
    malformedAccessFields: { dashboards: number, folders: number }
    grantsToMissingUsers: number
    grantsToMissingGroups: number
    userGroupsMissing: number
  }
}

// ─── Analysis ────────────────────────────────────────────────────────────

/** Whether every grant and restriction list that is present is a string list. */
function wellFormed(access: unknown, restrictions: unknown): boolean {
  const a = asObject(access)
  const r = asObject(restrictions)
  const direct = asObject(a?.direct)
  if (access !== undefined && !a) return false
  if (restrictions !== undefined && !r) return false
  if (a?.direct !== undefined && !direct) return false
  const lists = [direct?.users, direct?.groups, a?.company, r?.revoke]
  if (lists.some(l => l !== undefined && !isStringArray(l))) return false
  return r?.expiry === undefined || asObject(r.expiry) !== undefined
}

const count = <K extends string>(rec: Partial<Record<K, number>>, k: K) => { rec[k] = (rec[k] ?? 0) + 1 }

function distribution(values: number[]): Distribution {
  if (!values.length) return { users: 0, zero: 0, min: 0, median: 0, max: 0 }
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  const median = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
  return { users: s.length, zero: s.filter(v => v === 0).length, min: s[0]!, median, max: s[s.length - 1]! }
}

function decide(d: AuditDashboard, u: AuditUser, folders: readonly AuditFolder[]): AccessDecision | 'THREW' {
  try {
    return checkDashboardAccess(d, u.access, folders)
  } catch {
    return 'THREW'
  }
}

export function analyzeEffectiveAccess(snapshot: AuditSnapshot, opts: { showIds?: boolean } = {}): AccessReport {
  const users = snapshot.users.map(toUser)
  const groupIds = new Set(snapshot.groups.map(g => g.id))
  const userIds = new Set(snapshot.users.map(u => u.id))
  const byUid = new Map(users.map(u => [u.access.uid, u]))

const anomalies: AccessReport['anomalies'] = { usersUndecidable: {}, decisionThrew: 0, malformedAccessFields: { dashboards: 0, folders: 0 }, grantsToMissingUsers: 0, grantsToMissingGroups: 0, userGroupsMissing: 0 }
  const folders: AuditFolder[] = labelled(snapshot.folders, 'F').map(f => ({
    id: f.id,
    label: f.label,
    parentId: typeof f.data.parentId === 'string' && f.data.parentId ? f.data.parentId : null,
    assignedModerators: isStringArray(f.data.assignedModerators) ? f.data.assignedModerators : undefined,
    inheritPermissions: f.data.inheritPermissions === true,
    access: asObject(f.data.access) as AccessControl | undefined,
    restrictions: asObject(f.data.restrictions) as AccessRestrictions | undefined,
    isActive: f.data.isActive,
  }))
  const folderById = new Map(folders.map(f => [f.id, f]))
  for (const f of snapshot.folders) if (!wellFormed(f.data.access, f.data.restrictions)) anomalies.malformedAccessFields.folders++
  const name = (f: { id: string, label: string }) => opts.showIds ? f.id : f.label

  for (const d of snapshot.dashboards) if (!wellFormed(d.data.access, d.data.restrictions)) anomalies.malformedAccessFields.dashboards++
  const dashboards: AuditDashboard[] = labelled(snapshot.dashboards, 'D').map(d => ({
    id: d.id,
    label: d.label,
    type: typeof d.data.type === 'string' ? d.data.type : '(none)',
    archived: d.data.isArchived === true,
    folderId: typeof d.data.folderId === 'string' ? d.data.folderId : '',
    access: asObject(d.data.access) as AccessControl | undefined,
    restrictions: asObject(d.data.restrictions) as AccessRestrictions | undefined,
    noFolderField: typeof d.data.folderId !== 'string' || !d.data.folderId,
  }))

  // Inventory
  const emptyStatus = (): StatusCounts => ({ active: 0, disabled: 0, unknown: 0 })
  const usersInv: AccessReport['inventory']['users'] = { admin: emptyStatus(), moderator: emptyStatus(), user: emptyStatus(), invalidRole: emptyStatus() }
  for (const u of users) usersInv[u.role ?? 'invalidRole'][u.status]++
  const byType: Record<string, number> = {}
  for (const d of dashboards) byType[d.type] = (byType[d.type] ?? 0) + 1

    for (const u of users) {
    if (u.invalid) count(anomalies.usersUndecidable, u.invalid)
    for (const g of u.access.groups) if (!groupIds.has(g)) anomalies.userGroupsMissing++
  }
  const decidable = users.filter(u => !u.invalid)

  // Per dashboard
  const perUserCount = new Map<AuditUser, number>()
  for (const u of decidable) if (u.status === 'active') perUserCount.set(u, 0)
  const compare: Record<CompareCell, number> = { 'ALLOW/ALLOW': 0, 'DENY/DENY': 0, 'ALLOW/DENY': 0, 'DENY/ALLOW': 0, 'HANG': 0 }
  const mismatch: AccessReport['clientVsServer']['mismatchByServerCode'] = {}
  const highlights: AccessReport['highlights'] = { effectiveWithoutOwnGrant: [], noRoleUserViewer: [], noNonAdminViewer: [], revokedAdminCells: 0, folderCycleCells: 0 }

  const rows: DashboardAccessRow[] = dashboards.map(d => {
    const walk = walkFolderChain(d.folderId, folders)
    const ancestors = walk.chain.filter(f => f.inheritPermissions && f.access)
    const folderState: DashboardAccessRow['folder'] = d.noFolderField
      ? 'none'
      : !folderById.has(d.folderId) ? 'missing'
      : walk.end === 'cycle' ? 'cycle'
      : walk.end === 'missing' ? 'missing-ancestor'
      : 'ok'

    const own = d.access
    const directUsers = isStringArray(own?.direct?.users) ? own.direct.users : []
    const directGroups = isStringArray(own?.direct?.groups) ? own.direct.groups : []
    const companies = isStringArray(own?.company) ? own.company : []
    for (const uid of directUsers) if (!userIds.has(uid)) anomalies.grantsToMissingUsers++
    for (const g of directGroups) if (!groupIds.has(g)) anomalies.grantsToMissingGroups++
    const expiry = asObject(d.restrictions?.expiry) ?? {}
    const expiryValues = Object.values(expiry)

    const row: DashboardAccessRow = {
      label: d.label,
      ...(opts.showIds ? { id: d.id } : {}),
      type: d.type,
      archived: d.archived,
      viewers: { admin: 0, moderator: 0, user: 0, total: 0 },
      viewersBy: {},
      deniedBy: {},
      grantedButDisabled: 0,
      grantedButStatusUnknown: 0,
      undetermined: 0,
      grants: {
        public: own?.public === true,
        directUsers: directUsers.length,
        directGroups: directGroups.length,
        companies: companies.length,
        inheritingFolders: ancestors.length,
      },
      restrictions: {
        revoked: isStringArray(d.restrictions?.revoke) ? d.restrictions.revoke.length : 0,
        expiryPast: expiryValues.filter(v => isExpired(v)).length,
        expiryFuture: expiryValues.filter(v => !isExpired(v) && v !== null && v !== undefined).length,
        restrictingFolders: ancestors.filter(f => (f.restrictions?.revoke?.length ?? 0) > 0 || Object.keys(asObject(f.restrictions?.expiry) ?? {}).length > 0).length,
      },
      folder: folderState,
    }

    for (const u of users) {
      if (u.invalid) { row.undetermined++; continue }
      const decision = decide(d, u, folders)
      if (decision === 'THREW') { row.undetermined++; anomalies.decisionThrew++; continue }

      if (decision.allowed) {
        if (u.status === 'disabled') { row.grantedButDisabled++; continue }
        if (u.status === 'unknown') { row.grantedButStatusUnknown++; continue }
        row.viewers[u.role!]++
        row.viewers.total++
        count(row.viewersBy, decision.code)
        if (!d.archived) perUserCount.set(u, (perUserCount.get(u) ?? 0) + 1)
      } else if (u.status === 'active') {
        count(row.deniedBy, decision.code)
        if (decision.code === 'ADMIN_REVOKED') highlights.revokedAdminCells++
        if (decision.code === 'FOLDER_CYCLE') highlights.folderCycleCells++
      }

      // Client vs server, active users on dashboards the client lists
      if (u.status === 'active' && !d.archived) {
        let client: ClientAnswer
        try {
          client = clientViewModel(d, u.access, folders)
        } catch {
          continue
        }
        const server = decision.allowed ? 'ALLOW' : 'DENY'
        const cell: CompareCell = client === 'HANG' ? 'HANG' : `${client}/${server}`
        compare[cell]++
        if (cell === 'ALLOW/DENY' || cell === 'DENY/ALLOW') count(mismatch, `${cell}:${decision.code}` as const)
      }
    }

    const hasOwnGrant = row.grants.public || row.grants.directUsers + row.grants.directGroups + row.grants.companies > 0
    const nonAdmin = row.viewers.moderator + row.viewers.user
    if (!d.archived) {
      if (!hasOwnGrant && nonAdmin > 0) {
        const via: Partial<Record<AccessAllowCode, number>> = {}
        for (const [k, v] of Object.entries(row.viewersBy) as Array<[AccessAllowCode, number]>) if (k !== 'ADMIN') via[k] = v
        highlights.effectiveWithoutOwnGrant.push({ label: name(d), via })
      }
      if (row.viewers.user === 0) highlights.noRoleUserViewer.push(name(d))
      if (nonAdmin === 0) highlights.noNonAdminViewer.push(name(d))
    }
    return row
  })

  const perUser = {} as Record<Role, Distribution>
  for (const role of ROLES) {
    perUser[role] = distribution([...perUserCount].filter(([u]) => u.role === role).map(([, n]) => n))
  }

  return {
    inventory: {
      dashboards: { total: dashboards.length, active: dashboards.filter(d => !d.archived).length, archived: dashboards.filter(d => d.archived).length, byType },
      folders: folders.length,
      groups: snapshot.groups.length,
      users: usersInv,
    },
    dashboards: rows,
    perUser,
    highlights,
    folders: folderIntegrity(folders, dashboards, byUid, name),
    clientVsServer: {
      scope: 'active users × non-archived dashboards; client = model of FirestoreService.canAccessDashboard',
      cells: compare,
      mismatchByServerCode: mismatch,
    },
    anomalies,
  }
}

// ─── Folder integrity ────────────────────────────────────────────────────

function folderIntegrity(
  folders: AuditFolder[],
  dashboards: AuditDashboard[],
  byUid: Map<string, AuditUser>,
  name: (f: { id: string, label: string }) => string,
): FolderIntegrity {
  const byId = new Map(folders.map(f => [f.id, f]))
  const selfParent = folders.filter(f => f.parentId === f.id)
  const missingParent = folders.filter(f => f.parentId && !byId.has(f.parentId))

  const onCycle: AuditFolder[] = []
  let aboveCycle = 0
  const histogram: Record<string, number> = {}
  let undetermined = 0
  let maxDepth: number | null = null
  for (const f of folders) {
    const walk = walkFolderChain(f.id, folders)
    if (walk.end === 'root') {
      const depth = walk.chain.length
      histogram[depth] = (histogram[depth] ?? 0) + 1
      maxDepth = Math.max(maxDepth ?? 0, depth)
    } else {
      // A missing ancestor or a cycle: the depth is not knowable
      undetermined++
    }
    if (walk.end === 'cycle') {
      // On the cycle if walking up from its parent comes back to it
      const fromParent = walkFolderChain(f.parentId, folders)
      if (fromParent.chain.some(x => x.id === f.id)) onCycle.push(f)
      else aboveCycle++
    }
  }

  // Subtrees from each root, guarded against cycles by a visited set
  const children = new Map<string, AuditFolder[]>()
  for (const f of folders) {
    if (!f.parentId || f.parentId === f.id) continue
    const list = children.get(f.parentId) ?? []
    list.push(f)
    children.set(f.parentId, list)
  }
  const dashCount = new Map<string, number>()
  for (const d of dashboards) if (d.folderId) dashCount.set(d.folderId, (dashCount.get(d.folderId) ?? 0) + 1)

  const roots = folders.filter(f => !f.parentId)
  const subtrees = roots.map(root => {
    let size = 0
    let dashes = 0
    let height = 0
    const seen = new Set<string>()
    const stack: Array<[AuditFolder, number]> = [[root, 1]]
    while (stack.length) {
      const [f, depth] = stack.pop()!
      if (seen.has(f.id)) continue
      seen.add(f.id)
      size++
      dashes += dashCount.get(f.id) ?? 0
      height = Math.max(height, depth)
      for (const c of children.get(f.id) ?? []) stack.push([c, depth + 1])
    }
    return { root: name(root), folders: size, dashboards: dashes, height }
  }).sort((a, b) => b.height - a.height || b.folders - a.folders)

  // Moderator assignments
  const moderators: FolderIntegrity['moderators'] = { assignments: 0, missingUser: 0, notModeratorRole: {}, notActive: 0, redundant: 0 }
  for (const f of folders) {
    const above = walkFolderChain(f.parentId, folders).chain
    for (const uid of f.assignedModerators ?? []) {
      moderators.assignments++
      const u = byUid.get(uid)
      if (!u) { moderators.missingUser++; continue }
      if (u.role !== 'moderator') count(moderators.notModeratorRole, u.role ?? 'invalid')
      if (u.status !== 'active') moderators.notActive++
      if (above.some(a => a.assignedModerators?.includes(uid))) moderators.redundant++
    }
  }

  return {
    total: folders.length,
    inactive: folders.filter(f => f.isActive === false).length,
    roots: roots.length,
    selfParent: selfParent.map(name),
    onCycle: onCycle.map(name),
    aboveCycle,
    missingParent: missingParent.map(name),
    depth: { max: maxDepth, histogram, undetermined },
    subtrees,
    dashboardsWithoutFolder: dashboards.filter(d => d.noFolderField).length,
    dashboardsInMissingFolder: dashboards.filter(d => !d.noFolderField && !byId.has(d.folderId)).length,
    moderators,
  }
}
