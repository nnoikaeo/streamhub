/**
 * The shared access-matrix fixture (Technical Design v2 § 6, amendment A10).
 *
 * One set of principals, folders and dashboards, with the expected result kept
 * **per layer**, because the layers are not meant to agree everywhere:
 *
 * - `server` — the view decision of `checkDashboardAccess`
 *   (`shared/utils/dashboardAccess.ts`), as `POST /api/embed/request` and the
 *   JSON routes use it. One typed code per principal (A7).
 * - `client` — what the browser's `FirestoreService.canAccessDashboard` answers
 *   today. It still runs its own `checkAccess`, which reads no folder
 *   inheritance and no folder restrictions, and lets an admin past a revoke
 *   (Design v2 § 3, C2). Kept so the gap is written down and visible; the
 *   client moves to the shared module in PR-3b, after the PR-0c audit.
 * - Firestore rules are not a column yet: under R0 every signed-in account
 *   reads every dashboard doc (tests/rules, KR-1). The rules column joins when
 *   R1 does (PR-4), and a direct client write stays denied even where the
 *   server allows it.
 *
 * Every id here is made up. No production data.
 */

import type { AccessControl, AccessRestrictions, User } from '~/types/dashboard'

const PAST = '2020-01-01T00:00:00.000Z'
const FUTURE = '2099-01-01T00:00:00.000Z'

// ─── Principals ──────────────────────────────────────────────────────────

export const PRINCIPAL_IDS = ['admin', 'mod_in', 'mod_out', 'user_stth', 'user_oray', 'user_grp'] as const
export type PrincipalId = typeof PRINCIPAL_IDS[number]

export interface MatrixPrincipal {
  uid: PrincipalId
  role: User['role']
  company: string
  groups: string[]
}

export const principals: Record<PrincipalId, MatrixPrincipal> = {
  admin: { uid: 'admin', role: 'admin', company: 'STTH', groups: [] },
  // Assigned to f_root, so in scope for f_root and everything under it.
  mod_in: { uid: 'mod_in', role: 'moderator', company: 'STTH', groups: [] },
  // Assigned to f_other only.
  mod_out: { uid: 'mod_out', role: 'moderator', company: 'STTH', groups: [] },
  user_stth: { uid: 'user_stth', role: 'user', company: 'STTH', groups: [] },
  user_oray: { uid: 'user_oray', role: 'user', company: 'ORAY', groups: [] },
  user_grp: { uid: 'user_grp', role: 'user', company: 'ORAY', groups: ['g_fin'] },
}

// ─── Folders ─────────────────────────────────────────────────────────────

export interface MatrixFolder {
  id: string
  name: string
  parentId?: string | null
  assignedModerators?: string[]
  inheritPermissions?: boolean
  access?: AccessControl
  restrictions?: AccessRestrictions
}

const grant = (over: Partial<AccessControl> & { users?: string[], groups?: string[] } = {}): AccessControl => ({
  direct: { users: over.users ?? [], groups: over.groups ?? [] },
  company: over.company ?? [],
  ...(over.public === undefined ? {} : { public: over.public }),
})

// The stored expiry is an ISO string in the JSON store and a Timestamp in
// Firestore; the type says Date. The access check reads all three.
const restrict = (revoke: string[] = [], expiry: Record<string, string> = {}): AccessRestrictions => ({
  revoke,
  expiry: expiry as unknown as Record<string, Date>,
})

export const folders: MatrixFolder[] = [
  // Moderator scope: f_root ← f_l1 ← f_l2 ← f_l3. The rules' isManagedFolder
  // stops at the grandparent (KR-6); the server walks the whole chain.
  { id: 'f_root', name: 'Root', parentId: null, assignedModerators: ['mod_in'] },
  { id: 'f_l1', name: 'Level 1', parentId: 'f_root' },
  { id: 'f_l2', name: 'Level 2', parentId: 'f_l1' },
  { id: 'f_l3', name: 'Level 3', parentId: 'f_l2' },
  { id: 'f_other', name: 'Other', parentId: null, assignedModerators: ['mod_out'] },

  // Inheritance: a company and a group grant on an inheriting folder, and a
  // child that does not inherit itself but sits under one that does.
  { id: 'f_inh', name: 'Inheriting', parentId: null, inheritPermissions: true, access: grant({ company: ['STTH'], groups: ['g_fin'] }) },
  { id: 'f_inh_child', name: 'Inheriting child', parentId: 'f_inh', inheritPermissions: false },

  // Folder restrictions: a revoke and a past expiry on an inheriting folder.
  { id: 'f_restr', name: 'Restricted', parentId: null, inheritPermissions: true, access: grant(), restrictions: restrict(['user_stth'], { user_grp: PAST }) },

  // A grant on a folder that does not inherit grants nobody.
  { id: 'f_noinh', name: 'Not inheriting', parentId: null, inheritPermissions: false, access: grant({ company: ['STTH'] }) },

  // Broken data: a parent that does not exist, and a two-folder cycle.
  { id: 'f_orphan', name: 'Orphan', parentId: 'f_missing', inheritPermissions: true, access: grant({ users: ['user_oray'] }) },
  { id: 'f_cyc_a', name: 'Cycle A', parentId: 'f_cyc_b', inheritPermissions: true, access: grant({ users: ['user_oray'] }) },
  { id: 'f_cyc_b', name: 'Cycle B', parentId: 'f_cyc_a' },
]

// ─── Dashboards and the expected result per layer ────────────────────────

export const VIEW_ALLOW_CODES = ['ADMIN', 'MODERATOR_SCOPE', 'DASHBOARD_GRANT', 'FOLDER_GRANT'] as const
export const VIEW_DENY_CODES = ['ADMIN_REVOKED', 'REVOKED', 'EXPIRED', 'FOLDER_RESTRICTED', 'NO_GRANT', 'FOLDER_CYCLE'] as const
export type ExpectedViewCode = typeof VIEW_ALLOW_CODES[number] | typeof VIEW_DENY_CODES[number]

/** `'hangs'`: today's client never returns — its folder walk loops forever on a cycle. */
export type ExpectedClient = boolean | 'hangs'

export interface MatrixDashboard {
  id: string
  /** What the case is about, for the test name. */
  covers: string
  folderId: string
  isArchived?: boolean
  access?: AccessControl
  restrictions?: AccessRestrictions
  expected: {
    server: Record<PrincipalId, ExpectedViewCode>
    client: Record<PrincipalId, ExpectedClient>
  }
  /**
   * Set where the server's answer differs from what the code did before this
   * module existed — the only behaviour PR-0b changes. The old walk never
   * returned on a cycle, so the request hung until the function timed out.
   */
  changedFrom?: 'hang'
}

export const dashboards: MatrixDashboard[] = [
  {
    id: 'd_private', covers: 'no grant at all — private; the folder moderator still manages it', folderId: 'f_root',
    access: grant(),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'MODERATOR_SCOPE', mod_out: 'NO_GRANT', user_stth: 'NO_GRANT', user_oray: 'NO_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: true, mod_out: false, user_stth: false, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_public', covers: 'access.public — everyone', folderId: 'f_other',
    access: grant({ public: true }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'DASHBOARD_GRANT', mod_out: 'MODERATOR_SCOPE', user_stth: 'DASHBOARD_GRANT', user_oray: 'DASHBOARD_GRANT', user_grp: 'DASHBOARD_GRANT' },
      client: { admin: true, mod_in: true, mod_out: true, user_stth: true, user_oray: true, user_grp: true },
    },
  },
  {
    id: 'd_direct', covers: 'direct user grant', folderId: 'f_other',
    access: grant({ users: ['user_oray'] }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'NO_GRANT', mod_out: 'MODERATOR_SCOPE', user_stth: 'NO_GRANT', user_oray: 'DASHBOARD_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: false, mod_out: true, user_stth: false, user_oray: true, user_grp: false },
    },
  },
  {
    id: 'd_group', covers: 'group grant', folderId: 'f_other',
    access: grant({ groups: ['g_fin'] }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'NO_GRANT', mod_out: 'MODERATOR_SCOPE', user_stth: 'NO_GRANT', user_oray: 'NO_GRANT', user_grp: 'DASHBOARD_GRANT' },
      client: { admin: true, mod_in: false, mod_out: true, user_stth: false, user_oray: false, user_grp: true },
    },
  },
  {
    id: 'd_company', covers: 'company grant — the other company stays out', folderId: 'f_other',
    access: grant({ company: ['STTH'] }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'DASHBOARD_GRANT', mod_out: 'MODERATOR_SCOPE', user_stth: 'DASHBOARD_GRANT', user_oray: 'NO_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: true, mod_out: true, user_stth: true, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_revoked', covers: 'revoke — beats a grant, the moderator scope, and (server only) admin', folderId: 'f_other',
    access: grant({ users: ['user_oray', 'user_stth'] }),
    restrictions: restrict(['user_oray', 'admin', 'mod_out']),
    expected: {
      server: { admin: 'ADMIN_REVOKED', mod_in: 'NO_GRANT', mod_out: 'REVOKED', user_stth: 'DASHBOARD_GRANT', user_oray: 'REVOKED', user_grp: 'NO_GRANT' },
      // C2: the client lets an admin past a revoke.
      client: { admin: true, mod_in: false, mod_out: false, user_stth: true, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_expired', covers: 'expiry — past denies, future does not', folderId: 'f_other',
    access: grant({ users: ['user_oray', 'user_stth'] }),
    restrictions: restrict([], { user_oray: PAST, user_stth: FUTURE }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'NO_GRANT', mod_out: 'MODERATOR_SCOPE', user_stth: 'DASHBOARD_GRANT', user_oray: 'EXPIRED', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: false, mod_out: true, user_stth: true, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_inherited', covers: 'company and group grants inherited from the folder', folderId: 'f_inh',
    access: grant(),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'FOLDER_GRANT', mod_out: 'FOLDER_GRANT', user_stth: 'FOLDER_GRANT', user_oray: 'NO_GRANT', user_grp: 'FOLDER_GRANT' },
      // C2: the client reads no folder inheritance.
      client: { admin: true, mod_in: false, mod_out: false, user_stth: false, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_inherited_deep', covers: 'inherited through a child folder that does not inherit itself', folderId: 'f_inh_child',
    access: grant(),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'FOLDER_GRANT', mod_out: 'FOLDER_GRANT', user_stth: 'FOLDER_GRANT', user_oray: 'NO_GRANT', user_grp: 'FOLDER_GRANT' },
      client: { admin: true, mod_in: false, mod_out: false, user_stth: false, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_folder_restricted', covers: 'folder revoke and folder expiry beat a public dashboard', folderId: 'f_restr',
    access: grant({ public: true }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'DASHBOARD_GRANT', mod_out: 'DASHBOARD_GRANT', user_stth: 'FOLDER_RESTRICTED', user_oray: 'DASHBOARD_GRANT', user_grp: 'FOLDER_RESTRICTED' },
      // C2: the client reads no folder restrictions.
      client: { admin: true, mod_in: true, mod_out: true, user_stth: true, user_oray: true, user_grp: true },
    },
  },
  {
    id: 'd_noinherit', covers: 'a grant on a folder that does not inherit grants nothing', folderId: 'f_noinh',
    access: grant(),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'NO_GRANT', mod_out: 'NO_GRANT', user_stth: 'NO_GRANT', user_oray: 'NO_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: false, mod_out: false, user_stth: false, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_orphan_parent', covers: 'parent missing — the walk stops there and keeps what it found', folderId: 'f_orphan',
    access: grant(),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'NO_GRANT', mod_out: 'NO_GRANT', user_stth: 'NO_GRANT', user_oray: 'FOLDER_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: false, mod_out: false, user_stth: false, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_missing_folder', covers: 'the dashboard\'s own folder missing — only its own grants count', folderId: 'f_gone',
    access: grant({ users: ['user_stth'] }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'NO_GRANT', mod_out: 'NO_GRANT', user_stth: 'DASHBOARD_GRANT', user_oray: 'NO_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: false, mod_out: false, user_stth: true, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_mod_deep', covers: 'moderator scope three levels down (past the rules\' grandparent, KR-6)', folderId: 'f_l3',
    access: grant(),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'MODERATOR_SCOPE', mod_out: 'NO_GRANT', user_stth: 'NO_GRANT', user_oray: 'NO_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: true, mod_out: false, user_stth: false, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_mod_restricted', covers: 'a revoke beats the moderator scope (restrictions first)', folderId: 'f_l1',
    access: grant({ company: ['STTH'] }),
    restrictions: restrict(['mod_in']),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'REVOKED', mod_out: 'DASHBOARD_GRANT', user_stth: 'DASHBOARD_GRANT', user_oray: 'NO_GRANT', user_grp: 'NO_GRANT' },
      client: { admin: true, mod_in: false, mod_out: true, user_stth: true, user_oray: false, user_grp: false },
    },
  },
  {
    id: 'd_archived', covers: 'archived — the view decision does not read isArchived; canOpenEmbed does', folderId: 'f_other',
    isArchived: true,
    access: grant({ public: true }),
    expected: {
      server: { admin: 'ADMIN', mod_in: 'DASHBOARD_GRANT', mod_out: 'MODERATOR_SCOPE', user_stth: 'DASHBOARD_GRANT', user_oray: 'DASHBOARD_GRANT', user_grp: 'DASHBOARD_GRANT' },
      client: { admin: true, mod_in: true, mod_out: true, user_stth: true, user_oray: true, user_grp: true },
    },
  },
  {
    id: 'd_cycle', covers: 'folder cycle — denied for every non-admin instead of hanging', folderId: 'f_cyc_a',
    access: grant({ users: ['user_stth'] }),
    changedFrom: 'hang',
    expected: {
      server: { admin: 'ADMIN', mod_in: 'FOLDER_CYCLE', mod_out: 'FOLDER_CYCLE', user_stth: 'FOLDER_CYCLE', user_oray: 'FOLDER_CYCLE', user_grp: 'FOLDER_CYCLE' },
      // The client walks folders for moderators only, and that walk loops.
      client: { admin: true, mod_in: 'hangs', mod_out: 'hangs', user_stth: true, user_oray: false, user_grp: false },
    },
  },
]

export const isAllowCode = (code: ExpectedViewCode): boolean =>
  (VIEW_ALLOW_CODES as readonly string[]).includes(code)
