/**
 * What firestore.rules allows TODAY, collection × operation × principal: the R0
 * baseline with two changes applied. PR-A2: delete of users, dashboards and
 * folders is denied to everyone. KR-1: every read and every role needs an active
 * profile, which closed KR-1 and KR-2.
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
  // KR-1 (reads without an active profile) and KR-2 (a role without one) are closed. The codes are not reused
  'KR-3': 'Dashboard docs carry lookerEmbedUrl / sheetEmbedUrl, so every reader gets every embed URL',
  'KR-4': 'Moderator scope: create in any folder, create a sub-folder under any parent',
  'KR-5': 'Every moderator reads every user profile (emails), across companies',
  'KR-6': 'isManagedFolder stops at the grandparent; the server\'s managesFolder walks the whole chain',
  'KR-7': 'A moderator can move what it manages out of its scope, or change who moderates a folder',
} as const

/**
 * Where each risk is closed. R1 alone does not close all of them: KR-3 needs
 * the migration (the fields leave the docs), and KR-5 needs B (reads through
 * the server, then R2). Until then the matching cells stay as they are.
 */
export const CLOSED_BY: Record<keyof typeof KNOWN_RISKS, string> = {
  'KR-3': 'Migration — the URL fields leave dashboards docs. Only active accounts read them since KR-1 was closed',
  'KR-4': 'R1 (client writes denied) + the server write routes, which check scope',
  'KR-5': 'B — a scoped users API, then R2. Disabled moderators are out since KR-2 was closed',
  'KR-6': 'R1 + server routes — moderator writes leave the rules; managesFolder is the only walk (depth: D7)',
  'KR-7': 'R1 + server field whitelist — grants admin-only (D4), no moderator folder moves or inheritance/restriction edits (D5)',
}

export const PLANNED_CHANGES = {
  'CH-1': 'Client creates and updates of dashboards and folders move to server routes (D1); R1 denies them for everyone',
  // CH-2 (users delete from the client) is done: PR-A2 closed it. The code is not reused
  'CH-3': 'Reading an invitation by one\'s own email: no client uses it (the accept page calls the API)',
} as const

export type NoteCode = keyof typeof KNOWN_RISKS | keyof typeof PLANNED_CHANGES

const ACTIVE: PrincipalId[] = ['user', 'mod_in', 'mod_out', 'admin']
const MODS: PrincipalId[] = ['mod_in', 'mod_out']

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
  allow: { get: ACTIVE, list: ACTIVE, create: ['admin'], update: ['admin'], delete: ['admin'] },
  notes: {},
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
      get: ['admin', ...MODS],
      list: ['admin', ...MODS],
      create: [],
      update: ['admin'],
      // Closed by PR-A2, for every role (was: admin)
      delete: [],
    },
    notes: {
      get: notesFor([MODS, ['KR-5']]),
      list: notesFor([MODS, ['KR-5']]),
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
      get: ACTIVE,
      list: ACTIVE,
      create: ['admin', ...MODS],
      update: ['admin', 'mod_in'],
      // Closed by PR-A2, for every role (was: admin, admin_disabled, and mod_in as the creator of f_c1)
      delete: [],
    },
    notes: {
      create: notesFor([['mod_out'], ['KR-4']], [['admin', 'mod_in'], ['CH-1']]),
      update: notesFor([['admin', 'mod_in'], ['CH-1']]),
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
      get: ACTIVE,
      list: ACTIVE,
      create: ['admin', ...MODS],
      update: ['admin', 'mod_in'],
      // Closed by PR-A2, for every role (was: admin, admin_disabled, mod_in, mod_disabled)
      delete: [],
    },
    notes: {
      get: notesFor([['user', 'mod_out'], ['KR-3']]),
      list: notesFor([['user', 'mod_out'], ['KR-3']]),
      create: notesFor([['mod_out'], ['KR-4']], [['admin', 'mod_in'], ['CH-1']]),
      update: notesFor([['admin', 'mod_in'], ['CH-1']]),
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
    allow: { get: ['admin'], list: ['admin'], create: [], update: [], delete: [] },
    notes: {},
  },
  {
    collection: 'audit-log',
    getId: 'log_1',
    updateId: 'log_1',
    updateData: { action: 'edit' },
    deleteId: 'log_1',
    createData: () => ({ action: 'view' }),
    allow: { get: ['admin'], list: ['admin'], create: [], update: [], delete: [] },
    notes: {},
  },
]
