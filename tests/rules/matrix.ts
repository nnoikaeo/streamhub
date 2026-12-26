/**
 * What firestore.rules allows TODAY, collection × operation × principal: the R0
 * baseline, with the PR-A2 change applied (delete of users, dashboards and
 * folders is denied to everyone).
 *
 * This is a baseline, not an endorsement. Every cell that is wider than it
 * should be carries a known-risk code; every cell that P0-1 plans to change for
 * another reason carries a change code. Each PR that closes a risk flips the
 * expected values here, so its review shows exactly which cells moved — R1 for
 * most, the migration for KR-3 and B / R2 for KR-5 (see CLOSED_BY).
 *
 * The codes are explained in KNOWN_RISKS / PLANNED_CHANGES below and in
 * docs/REFERENCE/firestore-rules-tests.md.
 */

import type { PrincipalId } from './fixtures'

export type Op = 'get' | 'list' | 'create' | 'update' | 'delete'
export const OPS: Op[] = ['get', 'list', 'create', 'update', 'delete']

export const KNOWN_RISKS = {
  'KR-1': 'Reads need only a signed-in account: no profile, a deleted profile or a disabled one still reads',
  'KR-2': 'isAdmin() / isModerator() / isAdminOrMod() read `role` only: a disabled admin or moderator keeps its powers',
  'KR-3': 'Dashboard docs carry lookerEmbedUrl / sheetEmbedUrl, so every reader gets every embed URL',
  'KR-4': 'Moderator scope: create in any folder, create a sub-folder under any parent',
  'KR-5': 'Every moderator reads every user profile (emails), across companies',
  'KR-6': 'isManagedFolder stops at the grandparent; the server\'s managesFolder walks the whole chain',
  'KR-7': 'A moderator can move what it manages out of its scope, or change who moderates a folder',
} as const

/**
 * Where each risk is closed. R1 alone does not close all of them: KR-3 needs
 * the migration (the fields leave the docs), and KR-5 needs B (reads through
 * the server, then R2). Until then the matching cells stay as they are in R1.
 */
export const CLOSED_BY: Record<keyof typeof KNOWN_RISKS, string> = {
  'KR-1': 'R1 — reads require an active profile (users/{self} stays readable for sign-in and invitation acceptance)',
  'KR-2': 'R1 for Firestore (the server routes that checked role only, /api/audit* and /api/health, were closed by PR-1a)',
  'KR-3': 'Migration — the URL fields leave dashboards docs. R1 only stops accounts without an active profile from reading them',
  'KR-4': 'R1 (client writes denied) + the server write routes, which check scope',
  'KR-5': 'B — a scoped users API, then R2. R1 closes only the disabled-moderator part (KR-2)',
  'KR-6': 'R1 + server routes — moderator writes leave the rules; managesFolder is the only walk (depth: D7)',
  'KR-7': 'R1 + server field whitelist — grants admin-only (D4), no moderator folder moves or inheritance/restriction edits (D5)',
}

export const PLANNED_CHANGES = {
  'CH-1': 'Client creates and updates of dashboards and folders move to server routes (D1); R1 denies them for everyone',
  // CH-2 (users delete from the client) is done: PR-A2 closed it. The code is not reused
  'CH-3': 'Reading an invitation by one\'s own email: no client uses it (the accept page calls the API)',
} as const

export type NoteCode = keyof typeof KNOWN_RISKS | keyof typeof PLANNED_CHANGES

const SIGNED_IN: PrincipalId[] = [
  'no_profile', 'deleted', 'user_disabled', 'mod_disabled', 'admin_disabled', 'user', 'mod_in', 'mod_out', 'admin',
]
const NO_ACTIVE_PROFILE: PrincipalId[] = ['no_profile', 'deleted', 'user_disabled', 'mod_disabled', 'admin_disabled']
const ROLE_ADMIN: PrincipalId[] = ['admin', 'admin_disabled']
const ROLE_MOD: PrincipalId[] = ['mod_in', 'mod_out', 'mod_disabled']
const DISABLED_PRIVILEGED: PrincipalId[] = ['admin_disabled', 'mod_disabled']

type Notes = Partial<Record<PrincipalId, NoteCode[]>>

const notesFor = (...pairs: [PrincipalId[], NoteCode[]][]): Notes => {
  const out: Notes = {}
  for (const [ids, codes] of pairs) for (const id of ids) out[id] = [...(out[id] ?? []), ...codes]
  return out
}

export interface CollectionSpec {
  collection: string
  /** Doc read by `get`, changed by `update`, removed by `delete` */
  getId: string
  updateId: string
  updateData: Record<string, unknown>
  deleteId: string
  /** New doc written by `create`; the id is made unique per principal */
  createData: (uid: string | null) => Record<string, unknown>
  /** Principals the rules let through, per operation */
  allow: Record<Op, PrincipalId[]>
  notes: Partial<Record<Op, Notes>>
}

const reference = (collection: string, id: string): CollectionSpec => ({
  collection,
  getId: id,
  updateId: id,
  updateData: { name: 'changed' },
  deleteId: id,
  createData: () => ({ name: 'new', isActive: true }),
  allow: { get: SIGNED_IN, list: SIGNED_IN, create: ROLE_ADMIN, update: ROLE_ADMIN, delete: ROLE_ADMIN },
  notes: {
    get: notesFor([NO_ACTIVE_PROFILE, ['KR-1']]),
    list: notesFor([NO_ACTIVE_PROFILE, ['KR-1']]),
    create: notesFor([['admin_disabled'], ['KR-2']]),
    update: notesFor([['admin_disabled'], ['KR-2']]),
    delete: notesFor([['admin_disabled'], ['KR-2']]),
  },
})

export const MATRIX: CollectionSpec[] = [
  {
    collection: 'users',
    getId: 'u_target',
    updateId: 'u_target',
    updateData: { firstName: 'changed' },
    deleteId: 'u_target',
    createData: () => ({ role: 'user', isActive: true, email: 'new@example.com' }),
    allow: {
      get: [...ROLE_ADMIN, ...ROLE_MOD],
      list: [...ROLE_ADMIN, ...ROLE_MOD],
      create: [],
      update: ['admin'],
      // Closed by PR-A2, for every role (was: admin)
      delete: [],
    },
    notes: {
      get: notesFor([DISABLED_PRIVILEGED, ['KR-2']], [['mod_in', 'mod_out', 'mod_disabled'], ['KR-5']]),
      list: notesFor([DISABLED_PRIVILEGED, ['KR-2']], [['mod_in', 'mod_out', 'mod_disabled'], ['KR-5']]),
    },
  },
  {
    collection: 'folders',
    getId: 'f_mod',
    updateId: 'f_mod',
    updateData: { name: 'changed' },
    deleteId: 'f_c1',
    createData: uid => ({ name: 'new', parentId: 'f_mod', isActive: true, createdBy: uid ?? 'nobody' }),
    allow: {
      get: SIGNED_IN,
      list: SIGNED_IN,
      create: [...ROLE_ADMIN, ...ROLE_MOD],
      update: ['admin', 'admin_disabled', 'mod_in', 'mod_disabled'],
      // Closed by PR-A2, for every role (was: admin, admin_disabled, and mod_in as the creator of f_c1)
      delete: [],
    },
    notes: {
      get: notesFor([NO_ACTIVE_PROFILE, ['KR-1']]),
      list: notesFor([NO_ACTIVE_PROFILE, ['KR-1']]),
      create: notesFor([DISABLED_PRIVILEGED, ['KR-2']], [['mod_out'], ['KR-4']], [['admin', 'mod_in'], ['CH-1']]),
      update: notesFor([DISABLED_PRIVILEGED, ['KR-2']], [['admin', 'mod_in'], ['CH-1']]),
    },
  },
  {
    collection: 'dashboards',
    getId: 'd_mod',
    updateId: 'd_mod',
    updateData: { name: 'changed' },
    deleteId: 'd_mod',
    createData: uid => ({
      name: 'new',
      folderId: 'f_mod',
      type: 'looker',
      lookerEmbedUrl: 'https://lookerstudio.google.com/embed/reporting/new',
      owner: uid ?? 'nobody',
      isArchived: false,
      access: { direct: { users: [], groups: [] }, company: [] },
      restrictions: { revoke: [], expiry: {} },
    }),
    allow: {
      get: SIGNED_IN,
      list: SIGNED_IN,
      create: [...ROLE_ADMIN, ...ROLE_MOD],
      update: ['admin', 'admin_disabled', 'mod_in', 'mod_disabled'],
      // Closed by PR-A2, for every role (was: admin, admin_disabled, mod_in, mod_disabled)
      delete: [],
    },
    notes: {
      get: notesFor([NO_ACTIVE_PROFILE, ['KR-1', 'KR-3']], [['user', 'mod_out'], ['KR-3']]),
      list: notesFor([NO_ACTIVE_PROFILE, ['KR-1', 'KR-3']], [['user', 'mod_out'], ['KR-3']]),
      create: notesFor([DISABLED_PRIVILEGED, ['KR-2']], [['mod_out'], ['KR-4']], [['admin', 'mod_in'], ['CH-1']]),
      update: notesFor([DISABLED_PRIVILEGED, ['KR-2']], [['admin', 'mod_in'], ['CH-1']]),
    },
  },
  reference('companies', 'STTH'),
  reference('regions', 'NORTH'),
  reference('groups', 'g_sales'),
  reference('tags', 't_1'),
  {
    collection: 'invitations',
    getId: 'inv_other',
    updateId: 'inv_other',
    updateData: { status: 'cancelled' },
    deleteId: 'inv_other',
    createData: () => ({ email: 'new@example.com', status: 'pending' }),
    allow: { get: ROLE_ADMIN, list: ROLE_ADMIN, create: [], update: [], delete: [] },
    notes: {
      get: notesFor([['admin_disabled'], ['KR-2']]),
      list: notesFor([['admin_disabled'], ['KR-2']]),
    },
  },
  {
    collection: 'audit-log',
    getId: 'log_1',
    updateId: 'log_1',
    updateData: { action: 'edit' },
    deleteId: 'log_1',
    createData: () => ({ action: 'view' }),
    allow: { get: ROLE_ADMIN, list: ROLE_ADMIN, create: [], update: [], delete: [] },
    notes: {
      get: notesFor([['admin_disabled'], ['KR-2']]),
      list: notesFor([['admin_disabled'], ['KR-2']]),
    },
  },
]
