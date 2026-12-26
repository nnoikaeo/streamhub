/**
 * Effective-access and folder-integrity audit — the analysis, with no I/O
 * (P0-1 PR-0c, Technical Design v2 § 7.1).
 *
 * Input: the four collections as read by readOnlySource.ts (projected fields
 * only). Output: a report of counts. No email, uid, name, URL or free-text
 * field value is in it; a dashboard or folder is a label (D01, F01) unless
 * the caller asks for ids, and a dashboard type outside the known list is
 * reported as `unknown`.
 *
 * **Decisions are the server's, on the data as stored.** Each record goes to
 * `checkDashboardAccess` (shared/utils/dashboardAccess.ts) exactly as
 * POST /api/embed/request hands it over — the raw Firestore fields, nothing
 * normalised — so a malformed field gives the answer the server would give
 * (a string `assignedModerators` matches by substring, a truthy
 * `inheritPermissions` inherits). Such records are listed under
 * `malformed`, and the cells decided on them are counted, so a reader can
 * tell the server's quirk from the intended policy. A check that throws is
 * UNDETERMINED: never allow, never deny.
 *
 * Strict viewers are the server's view decision for users whose `isActive === true`.
 * A non-boolean truthy status is counted apart, with what the view decision
 * says for it. That is an inventory of bad data and of who it would let in
 * under a route that refuses only on `!user.isActive`, as both embed routes did
 * before PR-1a. Since PR-1a they need `isActive === true`, so on a deployment
 * that has it those accounts get no embed. Disabled and status-less users are counted
 * apart too. Every user lands in exactly one bucket per dashboard.
 *
 * The admin management listing (`filterAccessibleDashboards`) is never used
 * to count. Archived dashboards are reported, not dropped: the view decision
 * does not read `isArchived`. The route does, after it (`canOpenEmbed`, PR-1a),
 * and opens an archived dashboard for admins only.
 *
 * StreamHub policy only: who can reach a Looker report or a Google Sheet by
 * its own URL is set on Google's side and is not measured here.
 */

import {
  checkDashboardAccess,
  getInheritingAncestors,
  walkFolderChain,
  type AccessAllowCode,
  type AccessDashboard,
  type AccessDecision,
  type AccessDenyCode,
  type AccessFolder,
  type AccessUser,
} from '../../shared/utils/dashboardAccess'
import { isExpired, toDate } from '../../shared/utils/dates'
import { clientViewModel, type ClientAnswer } from './clientModel'
import type { RawDoc } from './readOnlySource'
import type { DashboardType, User } from '../../app/types/dashboard'

// ─── Shapes ──────────────────────────────────────────────────────────────

export interface AuditSnapshot {
  users: RawDoc[]
  groups: RawDoc[]
  folders: RawDoc[]
  dashboards: RawDoc[]
}

type Role = User['role']
const ROLES: readonly Role[] = ['admin', 'moderator', 'user']
/** The roles a report row can carry; `otherRole` = stored role is none of the three (the server treats it as a user) */
export type RoleBucket = Role | 'otherRole'
const ROLE_BUCKETS: readonly RoleBucket[] = ['admin', 'moderator', 'user', 'otherRole']

const DASHBOARD_TYPES: readonly DashboardType[] = ['looker', 'sheet']

/**
 * `active` (=== true) · `disabled` (=== false) · `missing` (no field) ·
 * `malformedTruthy` / `malformedFalsy` — any other value, split by what the
 * truthiness, which is how the embed route read it before PR-1a.
 */
export type StatusBucket = 'active' | 'disabled' | 'missing' | 'malformedTruthy' | 'malformedFalsy'
type InactiveBucket = Exclude<StatusBucket, 'active'>

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
const asObject = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : undefined

interface AuditUser {
  /** What the server passes to the check: the stored fields plus uid */
  raw: AccessUser
  role: RoleBucket
  status: StatusBucket
  malformed: boolean
}

interface AuditDashboard {
  id: string
  label: string
  raw: AccessDashboard & Record<string, unknown>
  type: DashboardType | 'unknown'
  /** Truthy isArchived, as the client's lists read it */
  archived: boolean
  malformed: boolean
}

interface AuditFolder {
  id: string
  label: string
  raw: AccessFolder & Record<string, unknown>
  malformed: boolean
}

// ─── Report shape ────────────────────────────────────────────────────────

export interface Outcome { allowed: number, denied: number, undetermined: number }
export type ViewerStatus = 'HAS_VIEWERS' | 'NO_VIEWERS' | 'UNDETERMINED'

export interface DashboardAccessRow {
  label: string
  id?: string
  type: DashboardType | 'unknown'
  archived: boolean
  /**
   * Strict viewers: users with `isActive === true` the view decision allows —
   * who can open it by policy, archive aside. Accounts with a malformed
   * status are beside it, in `malformedStatusAllowed`.
   */
  strictViewers: Record<RoleBucket, number> & { total: number }
  /** The same strict viewers by the code that let them in (each user once) */
  strictViewersBy: Partial<Record<AccessAllowCode, number>>
  /** Active users refused, by code */
  deniedBy: Partial<Record<AccessDenyCode, number>>
  /** Active users whose check threw — neither allowed nor denied */
  undetermined: number
  /** Users that are not active, by status, with what the view decision says */
  notActive: Record<InactiveBucket, Outcome>
  /** Active-user cells decided on a record listed under `malformed` */
  decidedOnMalformedData: number
  /** Strict viewers only — an account with a malformed status does not count here */
  strictViewerStatus: { nonAdmin: ViewerStatus, roleUser: ViewerStatus }
  /**
   * Accounts whose isActive is a non-boolean truthy value, allowed by the view
   * decision, by role, outside the strict count. The view decision does not
   * read the status. The embed routes refuse these accounts since PR-1a;
   * without it they let them in.
   */
  malformedStatusAllowed: Record<RoleBucket, number> & { total: number }
  grants: {
    /** null: the dashboard's access field is malformed, so its own grants cannot be counted */
    own: { public: boolean, directUsers: number, directGroups: number, companies: number } | null
    /** Ancestor folders the server inherits from (inheritPermissions truthy + access) */
    inheritingFolders: number
  }
  restrictions: {
    revoked: number
    expiry: { past: number, future: number, invalid: number }
    /** Inheriting ancestors that carry a revoke or an expiry */
    restrictingFolders: number
  }
  /** By structure: a parent link of the wrong type is `malformed-ancestor`, even where the server walk treats it as a root */
  folder: 'ok' | 'none' | 'missing' | 'missing-ancestor' | 'malformed-ancestor' | 'cycle'
}

export interface Distribution { users: number, zero: number, min: number, median: number, max: number }

export interface FolderIntegrity {
  total: number
  inactive: number
  roots: number
  selfParent: string[]
  onCycle: string[]
  /** Folders whose walk up meets a cycle without being on it */
  belowCycle: number
  missingParent: string[]
  depth: { max: number | null, histogram: Record<string, number>, undetermined: number }
  subtrees: Array<{ root: string, folders: number, dashboards: number, height: number }>
  dashboardsWithoutFolder: number
  dashboardsInMissingFolder: number
  moderators: {
    assignments: number
    missingUser: number
    notModeratorRole: Partial<Record<RoleBucket, number>>
    notActive: number
    /** Also assigned on a real ancestor — harmless, but a sign of drift */
    redundant: number
    /** On a cycle: there is no ancestor chain to compare against */
    redundancyUndetermined: number
    /** Folders whose assignedModerators is not a list: assignments not counted */
    unreadableFolders: number
  }
}

export type CompareCell = 'ALLOW/ALLOW' | 'DENY/DENY' | 'ALLOW/DENY' | 'DENY/ALLOW' | 'HANG' | 'UNDETERMINED'

export interface AccessReport {
  inventory: {
    dashboards: { total: number, active: number, archived: number, byType: Partial<Record<DashboardType | 'unknown', number>> }
    folders: number
    groups: number
    users: Record<RoleBucket, Record<StatusBucket, number>>
  }
  dashboards: DashboardAccessRow[]
  /**
   * Non-archived dashboards each active user can open. A user with any
   * undetermined cell is left out of the distribution and counted as
   * `incomplete` — never as a user who can open nothing.
   */
  perUser: Record<RoleBucket, Distribution & { incomplete: number }>
  highlights: {
    effectiveWithoutOwnGrant: Array<{ label: string, via: Partial<Record<AccessAllowCode, number>> }>
    noStrictNonAdminViewer: string[]
    strictNonAdminViewerUndetermined: string[]
    noStrictRoleUserViewer: string[]
    strictRoleUserViewerUndetermined: string[]
    /**
     * Non-archived dashboards with no strict non-admin (or role-user) viewer
     * where the view decision allows a malformed-status account of that kind.
     */
    onlyMalformedStatusNonAdminAccess: string[]
    onlyMalformedStatusRoleUserAccess: string[]
    revokedAdminCells: number
    folderCycleCells: number
  }
  /**
   * Accounts whose status is malformed truthy: how many there are, and what
   * the view decision, which does not read the status, allows them. Real access
   * only where the embed routes run without PR-1a.
   */
  malformedStatusAccess: {
    accounts: Record<RoleBucket, number>
    /** account × non-archived dashboard cells the view decision allows */
    allowedCells: Record<RoleBucket, number>
    /** non-archived dashboards the view decision allows at least one such account */
    dashboards: number
  }
  folders: FolderIntegrity
  /** Client first, server second: "ALLOW/DENY" = the client allows, the server denies */
  clientVsServer: {
    scope: string
    /** active users × non-archived dashboards — the cells below always sum to this */
    expectedCells: number
    cells: Record<CompareCell, number>
    mismatchByServerCode: Partial<Record<`${'ALLOW/DENY' | 'DENY/ALLOW'}:${AccessAllowCode | AccessDenyCode}`, number>>
  }
  anomalies: {
    /** Records with a field of the wrong type, by collection and field */
    malformed: {
      users: Partial<Record<'role' | 'groups' | 'company' | 'isActive', number>>
      dashboards: Partial<Record<'type' | 'folderId' | 'isArchived' | 'access' | 'restrictions' | 'expiry', number>>
      folders: Partial<Record<'parentId' | 'assignedModerators' | 'inheritPermissions' | 'isActive' | 'access' | 'restrictions' | 'expiry', number>>
    }
    /** Cells (any user status) where the server check threw */
    decisionThrew: number
    grantsToMissingUsers: number
    grantsToMissingGroups: number
    userGroupsMissing: number
  }
}

// ─── Field checks ────────────────────────────────────────────────────────

const count = <K extends string>(rec: Partial<Record<K, number>>, k: K, n = 1) => { rec[k] = (rec[k] ?? 0) + n }

/** Whether present grant and restriction lists are string lists (expiry checked apart). */
function accessWellFormed(access: unknown): boolean {
  if (access === undefined || access === null) return true
  const a = asObject(access)
  if (!a) return false
  if (a.public !== undefined && typeof a.public !== 'boolean') return false
  if (a.direct !== undefined) {
    const d = asObject(a.direct)
    if (!d) return false
    if (d.users !== undefined && !isStringArray(d.users)) return false
    if (d.groups !== undefined && !isStringArray(d.groups)) return false
  }
  return a.company === undefined || isStringArray(a.company)
}

function restrictionsWellFormed(restrictions: unknown): boolean {
  if (restrictions === undefined || restrictions === null) return true
  const r = asObject(restrictions)
  if (!r) return false
  if (r.revoke !== undefined && !isStringArray(r.revoke)) return false
  return r.expiry === undefined || asObject(r.expiry) !== undefined
}

/** Classify each expiry value: no value, unreadable, past, still to come. */
function expiryCounts(restrictions: unknown): { past: number, future: number, invalid: number } {
  const out = { past: 0, future: 0, invalid: 0 }
  const expiry = asObject(asObject(restrictions)?.expiry)
  for (const v of Object.values(expiry ?? {})) {
    if (v === undefined || v === null) continue
    if (!toDate(v)) out.invalid++
    else if (isExpired(v)) out.past++
    else out.future++
  }
  return out
}

function statusOf(value: unknown): StatusBucket {
  if (value === true) return 'active'
  if (value === false) return 'disabled'
  if (value === undefined || value === null) return 'missing'
  return value ? 'malformedTruthy' : 'malformedFalsy'
}

// ─── Structural folder walk ──────────────────────────────────────────────

/**
 * How a folder's parent link reads as *structure*, apart from what the server
 * does with it. The server walks `parentId || null`, so `false`, `0` and `''`
 * all end its walk as if at a root. Structurally only no value (`undefined`,
 * `null`, `''`) is a root; a string names a parent; any other type is a
 * malformed link that names no folder, so the folder's depth — and its
 * descendants' — cannot be known.
 */
type ParentLink = { kind: 'root' } | { kind: 'id', id: string } | { kind: 'malformed' }

function parentLink(value: unknown): ParentLink {
  if (value === undefined || value === null || value === '') return { kind: 'root' }
  if (typeof value === 'string') return { kind: 'id', id: value }
  return { kind: 'malformed' }
}

/** `missing`: a parent id names no folder · `malformed`: a parent link of the wrong type */
export type StructuralEnd = 'root' | 'missing' | 'malformed' | 'cycle'

/** The folder and its ancestors by structure, each at most once, and how the walk ended. */
function structuralChain(start: string | null, byId: Map<string, { id: string, raw: Record<string, unknown> }>): { chain: string[], end: StructuralEnd } {
  const chain: string[] = []
  const seen = new Set<string>()
  let current: string | null = start
  while (current !== null) {
    if (seen.has(current)) return { chain, end: 'cycle' }
    seen.add(current)
    const f = byId.get(current)
    if (!f) return { chain, end: 'missing' }
    chain.push(current)
    const link = parentLink(f.raw.parentId)
    if (link.kind === 'root') return { chain, end: 'root' }
    if (link.kind === 'malformed') return { chain, end: 'malformed' }
    current = link.id
  }
  return { chain, end: 'root' }
}

// ─── Analysis ────────────────────────────────────────────────────────────

const pad = (n: number, width: number) => String(n).padStart(width, '0')
function labelled(docs: RawDoc[], prefix: string): Array<RawDoc & { label: string }> {
  const width = Math.max(2, String(docs.length).length)
  return [...docs].sort((a, b) => a.id.localeCompare(b.id)).map((d, i) => ({ ...d, label: `${prefix}${pad(i + 1, width)}` }))
}

function distribution(values: number[]): Distribution {
  if (!values.length) return { users: 0, zero: 0, min: 0, median: 0, max: 0 }
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  const median = s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2
  return { users: s.length, zero: s.filter(v => v === 0).length, min: s[0]!, median, max: s[s.length - 1]! }
}

function decide(d: AuditDashboard, u: AuditUser, folders: readonly AccessFolder[]): AccessDecision | 'THREW' {
  try {
    return checkDashboardAccess(d.raw, u.raw, folders)
  } catch {
    return 'THREW'
  }
}

export function analyzeEffectiveAccess(snapshot: AuditSnapshot, opts: { showIds?: boolean } = {}): AccessReport {
  const malformed: AccessReport['anomalies']['malformed'] = { users: {}, dashboards: {}, folders: {} }
  const anomalies: AccessReport['anomalies'] = { malformed, decisionThrew: 0, grantsToMissingUsers: 0, grantsToMissingGroups: 0, userGroupsMissing: 0 }
  const groupIds = new Set(snapshot.groups.map(g => g.id))
  const userIds = new Set(snapshot.users.map(u => u.id))

  // Users — passed to the check as stored, flagged where a field is malformed
  const users: AuditUser[] = snapshot.users.map(doc => {
    const d = doc.data
    const bad: Array<keyof typeof malformed.users> = []
    if (!ROLES.includes(d.role as Role)) bad.push('role')
    if (d.groups !== undefined && !isStringArray(d.groups)) bad.push('groups')
    if (d.company !== undefined && typeof d.company !== 'string') bad.push('company')
    const status = statusOf(d.isActive)
    if (status === 'malformedTruthy' || status === 'malformedFalsy') bad.push('isActive')
    for (const f of bad) count(malformed.users, f)
    if (isStringArray(d.groups)) for (const g of d.groups) if (!groupIds.has(g)) anomalies.userGroupsMissing++
    return {
      raw: { ...d, uid: doc.id } as unknown as AccessUser,
      role: ROLES.includes(d.role as Role) ? d.role as Role : 'otherRole',
      status,
      malformed: bad.length > 0,
    }
  })
  const byUid = new Map(snapshot.users.map((doc, i) => [doc.id, users[i]!]))

  // Folders — same: raw to the check, flagged where malformed
  const folders: AuditFolder[] = labelled(snapshot.folders, 'F').map(doc => {
    const d = doc.data
    const bad: Array<keyof typeof malformed.folders> = []
    if (d.parentId !== undefined && d.parentId !== null && typeof d.parentId !== 'string') bad.push('parentId')
    if (d.assignedModerators !== undefined && !isStringArray(d.assignedModerators)) bad.push('assignedModerators')
    if (d.inheritPermissions !== undefined && typeof d.inheritPermissions !== 'boolean') bad.push('inheritPermissions')
    if (d.isActive !== undefined && typeof d.isActive !== 'boolean') bad.push('isActive')
    if (!accessWellFormed(d.access)) bad.push('access')
    if (!restrictionsWellFormed(d.restrictions)) bad.push('restrictions')
    if (expiryCounts(d.restrictions).invalid) bad.push('expiry')
    for (const f of bad) count(malformed.folders, f)
    return { id: doc.id, label: doc.label, raw: { ...d, id: doc.id } as AccessFolder & Record<string, unknown>, malformed: bad.length > 0 }
  })
  const rawFolders = folders.map(f => f.raw)
  const folderById = new Map(folders.map(f => [f.id, f]))
  const name = (x: { id: string, label: string }) => opts.showIds ? x.id : x.label

  // Dashboards
  const dashboards: AuditDashboard[] = labelled(snapshot.dashboards, 'D').map(doc => {
    const d = doc.data
    const bad: Array<keyof typeof malformed.dashboards> = []
    const type = DASHBOARD_TYPES.includes(d.type as DashboardType) ? d.type as DashboardType : 'unknown'
    if (type === 'unknown') bad.push('type')
    if (typeof d.folderId !== 'string' || !d.folderId) bad.push('folderId')
    if (d.isArchived !== undefined && typeof d.isArchived !== 'boolean') bad.push('isArchived')
    if (!accessWellFormed(d.access)) bad.push('access')
    if (!restrictionsWellFormed(d.restrictions)) bad.push('restrictions')
    if (expiryCounts(d.restrictions).invalid) bad.push('expiry')
    for (const f of bad) count(malformed.dashboards, f)
    return {
      id: doc.id,
      label: doc.label,
      raw: { ...d, id: doc.id } as unknown as AccessDashboard & Record<string, unknown>,
      type,
      archived: Boolean(d.isArchived),
      malformed: bad.length > 0,
    }
  })

  // Inventory
  const statusCounts = (): Record<StatusBucket, number> => ({ active: 0, disabled: 0, missing: 0, malformedTruthy: 0, malformedFalsy: 0 })
  const usersInv = Object.fromEntries(ROLE_BUCKETS.map(r => [r, statusCounts()])) as AccessReport['inventory']['users']
  for (const u of users) usersInv[u.role][u.status]++
  const byType: AccessReport['inventory']['dashboards']['byType'] = {}
  for (const d of dashboards) count(byType, d.type)

  const active = users.filter(u => u.status === 'active')
  const nonArchived = dashboards.filter(d => !d.archived)
  const perUserCount = new Map<AuditUser, number>(active.map(u => [u, 0]))
  const incompleteUsers = new Set<AuditUser>()
  const compare: Record<CompareCell, number> = { 'ALLOW/ALLOW': 0, 'DENY/DENY': 0, 'ALLOW/DENY': 0, 'DENY/ALLOW': 0, 'HANG': 0, 'UNDETERMINED': 0 }
  const mismatch: AccessReport['clientVsServer']['mismatchByServerCode'] = {}
  const highlights: AccessReport['highlights'] = {
    effectiveWithoutOwnGrant: [], noStrictNonAdminViewer: [], strictNonAdminViewerUndetermined: [],
    noStrictRoleUserViewer: [], strictRoleUserViewerUndetermined: [],
    onlyMalformedStatusNonAdminAccess: [], onlyMalformedStatusRoleUserAccess: [], revokedAdminCells: 0, folderCycleCells: 0,
  }

  const malformedCells: Record<RoleBucket, number> = { admin: 0, moderator: 0, user: 0, otherRole: 0 }
  let malformedDashboards = 0

  const rows: DashboardAccessRow[] = dashboards.map(d => {
    const folderId = typeof d.raw.folderId === 'string' ? d.raw.folderId : ''
    const walk = walkFolderChain(folderId, rawFolders)
    const ancestors = getInheritingAncestors(folderId, rawFolders)
    // Integrity is read from structure; the decisions above use the server's walk
    const structure = folderId ? structuralChain(folderId, folderById) : null
    const folderState: DashboardAccessRow['folder'] = !structure ? 'none'
      : !folderById.has(folderId) ? 'missing'
      : structure.end === 'cycle' ? 'cycle'
      : structure.end === 'missing' ? 'missing-ancestor'
      : structure.end === 'malformed' ? 'malformed-ancestor'
      : 'ok'
    const chainMalformed = walk.chain.some(f => folderById.get(f.id)?.malformed)

    // Own grants, counted only when the field is well formed
    let own: DashboardAccessRow['grants']['own'] = null
    if (accessWellFormed(d.raw.access)) {
      const a = asObject(d.raw.access)
      const dir = asObject(a?.direct)
      const usersList = (dir?.users as string[] | undefined) ?? []
      const groupsList = (dir?.groups as string[] | undefined) ?? []
      own = { public: a?.public === true, directUsers: usersList.length, directGroups: groupsList.length, companies: ((a?.company as string[] | undefined) ?? []).length }
      for (const uid of usersList) if (!userIds.has(uid)) anomalies.grantsToMissingUsers++
      for (const g of groupsList) if (!groupIds.has(g)) anomalies.grantsToMissingGroups++
    }
    const revoke = asObject(d.raw.restrictions)?.revoke

    const outcome = (): Outcome => ({ allowed: 0, denied: 0, undetermined: 0 })
    const row: DashboardAccessRow = {
      label: d.label,
      ...(opts.showIds ? { id: d.id } : {}),
      type: d.type,
      archived: d.archived,
      strictViewers: { admin: 0, moderator: 0, user: 0, otherRole: 0, total: 0 },
      malformedStatusAllowed: { admin: 0, moderator: 0, user: 0, otherRole: 0, total: 0 },
      strictViewersBy: {},
      deniedBy: {},
      undetermined: 0,
      notActive: { disabled: outcome(), missing: outcome(), malformedTruthy: outcome(), malformedFalsy: outcome() },
      decidedOnMalformedData: 0,
      strictViewerStatus: { nonAdmin: 'NO_VIEWERS', roleUser: 'NO_VIEWERS' },
      grants: { own, inheritingFolders: ancestors.length },
      restrictions: {
        revoked: isStringArray(revoke) ? revoke.length : 0,
        expiry: expiryCounts(d.raw.restrictions),
        restrictingFolders: ancestors.filter(f => {
          const r = asObject(f.restrictions)
          return (Array.isArray(r?.revoke) && r.revoke.length > 0) || Object.keys(asObject(r?.expiry) ?? {}).length > 0
        }).length,
      },
      folder: folderState,
    }
    const undeterminedRoles = new Set<RoleBucket>()

    for (const u of users) {
      const decision = decide(d, u, rawFolders)
      if (decision === 'THREW') anomalies.decisionThrew++

      if (u.status !== 'active') {
        const o = row.notActive[u.status]
        if (decision === 'THREW') o.undetermined++
        else if (decision.allowed) {
          o.allowed++
          if (u.status === 'malformedTruthy') {
            row.malformedStatusAllowed[u.role]++
            row.malformedStatusAllowed.total++
            if (!d.archived) malformedCells[u.role]++
          }
        } else o.denied++
        continue
      }

      // Active user
      if (decision === 'THREW') {
        row.undetermined++
        undeterminedRoles.add(u.role)
        if (!d.archived) incompleteUsers.add(u)
      } else {
        if (u.malformed || d.malformed || chainMalformed) row.decidedOnMalformedData++
        if (decision.allowed) {
          row.strictViewers[u.role]++
          row.strictViewers.total++
          count(row.strictViewersBy, decision.code)
          if (!d.archived) perUserCount.set(u, (perUserCount.get(u) ?? 0) + 1)
        } else {
          count(row.deniedBy, decision.code)
          if (decision.code === 'ADMIN_REVOKED') highlights.revokedAdminCells++
          if (decision.code === 'FOLDER_CYCLE') highlights.folderCycleCells++
        }
      }

      // Client vs server: every active user × non-archived dashboard lands in one cell
      if (!d.archived) {
        let client: ClientAnswer
        try {
          client = clientViewModel(d.raw, u.raw, rawFolders)
        } catch {
          client = 'UNDETERMINED'
        }
        if (decision === 'THREW' || client === 'UNDETERMINED') {
          compare.UNDETERMINED++
        } else if (client === 'HANG') {
          compare.HANG++
        } else {
          const cell = `${client}/${decision.allowed ? 'ALLOW' : 'DENY'}` as const
          compare[cell]++
          if (cell === 'ALLOW/DENY' || cell === 'DENY/ALLOW') count(mismatch, `${cell}:${decision.code}` as const)
        }
      }
    }

    // Viewer status: "none" only when every relevant active cell was decided
    const nonAdminViewers = row.strictViewers.moderator + row.strictViewers.user + row.strictViewers.otherRole
    row.strictViewerStatus = {
      nonAdmin: nonAdminViewers > 0 ? 'HAS_VIEWERS'
        : [...undeterminedRoles].some(r => r !== 'admin') ? 'UNDETERMINED' : 'NO_VIEWERS',
      roleUser: row.strictViewers.user > 0 ? 'HAS_VIEWERS'
        : undeterminedRoles.has('user') ? 'UNDETERMINED' : 'NO_VIEWERS',
    }

    if (!d.archived) {
      const hasOwnGrant = own !== null && (own.public || own.directUsers + own.directGroups + own.companies > 0)
      if (own !== null && !hasOwnGrant && nonAdminViewers > 0) {
        const via: Partial<Record<AccessAllowCode, number>> = {}
        for (const [k, v] of Object.entries(row.strictViewersBy) as Array<[AccessAllowCode, number]>) if (k !== 'ADMIN') via[k] = v
        highlights.effectiveWithoutOwnGrant.push({ label: name(d), via })
      }
      if (row.strictViewerStatus.nonAdmin === 'NO_VIEWERS') highlights.noStrictNonAdminViewer.push(name(d))
      if (row.strictViewerStatus.nonAdmin === 'UNDETERMINED') highlights.strictNonAdminViewerUndetermined.push(name(d))
      if (row.strictViewerStatus.roleUser === 'NO_VIEWERS') highlights.noStrictRoleUserViewer.push(name(d))
      if (row.strictViewerStatus.roleUser === 'UNDETERMINED') highlights.strictRoleUserViewerUndetermined.push(name(d))
      const m = row.malformedStatusAllowed
      if (m.total > 0) malformedDashboards++
      if (row.strictViewerStatus.nonAdmin === 'NO_VIEWERS' && m.moderator + m.user + m.otherRole > 0) highlights.onlyMalformedStatusNonAdminAccess.push(name(d))
      if (row.strictViewerStatus.roleUser === 'NO_VIEWERS' && m.user > 0) highlights.onlyMalformedStatusRoleUserAccess.push(name(d))
    }
    return row
  })

  const perUser = {} as AccessReport['perUser']
  for (const role of ROLE_BUCKETS) {
    const ofRole = active.filter(u => u.role === role)
    const complete = ofRole.filter(u => !incompleteUsers.has(u))
    perUser[role] = { ...distribution(complete.map(u => perUserCount.get(u) ?? 0)), incomplete: ofRole.length - complete.length }
  }

  return {
    inventory: {
      dashboards: { total: dashboards.length, active: nonArchived.length, archived: dashboards.length - nonArchived.length, byType },
      folders: folders.length,
      groups: snapshot.groups.length,
      users: usersInv,
    },
    dashboards: rows,
    perUser,
    highlights,
    malformedStatusAccess: {
      accounts: Object.fromEntries(ROLE_BUCKETS.map(r => [r, users.filter(u => u.role === r && u.status === 'malformedTruthy').length])) as Record<RoleBucket, number>,
      allowedCells: malformedCells,
      dashboards: malformedDashboards,
    },
    folders: folderIntegrity(folders, dashboards, byUid, name),
    clientVsServer: {
      scope: 'active users × non-archived dashboards; client = model of FirestoreService.canAccessDashboard',
      expectedCells: active.length * nonArchived.length,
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
  const link = (f: AuditFolder) => parentLink(f.raw.parentId)
  const selfParent = folders.filter(f => { const l = link(f); return l.kind === 'id' && l.id === f.id })
  // A link of the wrong type names no folder: it counts as a missing parent
  const missingParent = folders.filter(f => { const l = link(f); return l.kind === 'malformed' || (l.kind === 'id' && !byId.has(l.id)) })

  const onCycleIds = new Set<string>()
  let belowCycle = 0
  const histogram: Record<string, number> = {}
  let undetermined = 0
  let maxDepth: number | null = null
  for (const f of folders) {
    const walk = structuralChain(f.id, byId)
    if (walk.end === 'root') {
      const depth = walk.chain.length
      histogram[depth] = (histogram[depth] ?? 0) + 1
      maxDepth = Math.max(maxDepth ?? 0, depth)
    } else {
      // A missing or malformed ancestor link, or a cycle: the depth is not knowable
      undetermined++
    }
    if (walk.end === 'cycle') {
      const l = link(f)
      // On the cycle if walking up from its parent comes back to it
      if (l.kind === 'id' && structuralChain(l.id, byId).chain.includes(f.id)) onCycleIds.add(f.id)
      else belowCycle++
    }
  }

  // Subtrees from each structural root, guarded by a visited set
  const children = new Map<string, AuditFolder[]>()
  for (const f of folders) {
    const l = link(f)
    if (l.kind !== 'id' || l.id === f.id) continue
    children.set(l.id, [...(children.get(l.id) ?? []), f])
  }
  const dashCount = new Map<string, number>()
  for (const d of dashboards) {
    const fid = d.raw.folderId
    if (typeof fid === 'string' && fid) dashCount.set(fid, (dashCount.get(fid) ?? 0) + 1)
  }
  const roots = folders.filter(f => link(f).kind === 'root')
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
  const moderators: FolderIntegrity['moderators'] = {
    assignments: 0, missingUser: 0, notModeratorRole: {}, notActive: 0, redundant: 0, redundancyUndetermined: 0, unreadableFolders: 0,
  }
  for (const f of folders) {
    const assigned = f.raw.assignedModerators
    if (assigned === undefined) continue
    if (!isStringArray(assigned)) { moderators.unreadableFolders++; continue }
    const onCycle = onCycleIds.has(f.id)
    // Real ancestors only: a folder is never its own ancestor
    const l = link(f)
    const above = onCycle || l.kind !== 'id' ? [] : structuralChain(l.id, byId).chain.filter(id => id !== f.id).map(id => byId.get(id)!.raw)
    for (const uid of assigned) {
      moderators.assignments++
      const u = byUid.get(uid)
      if (!u) { moderators.missingUser++; continue }
      if (u.role !== 'moderator') count(moderators.notModeratorRole, u.role)
      if (u.status !== 'active') moderators.notActive++
      if (onCycle) moderators.redundancyUndetermined++
      else if (above.some(a => isStringArray(a.assignedModerators) && a.assignedModerators.includes(uid))) moderators.redundant++
    }
  }

  return {
    total: folders.length,
    inactive: folders.filter(f => f.raw.isActive === false).length,
    roots: roots.length,
    selfParent: selfParent.map(name),
    onCycle: folders.filter(f => onCycleIds.has(f.id)).map(name),
    belowCycle,
    missingParent: missingParent.map(name),
    depth: { max: maxDepth, histogram, undetermined },
    subtrees,
    dashboardsWithoutFolder: dashboards.filter(d => typeof d.raw.folderId !== 'string' || !d.raw.folderId).length,
    dashboardsInMissingFolder: dashboards.filter(d => typeof d.raw.folderId === 'string' && d.raw.folderId && !byId.has(d.raw.folderId)).length,
    moderators,
  }
}
