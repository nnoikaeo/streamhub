/**
 * Who asks, and what is in the database when they do — shared by every rules
 * test in this folder.
 *
 * Ten principals cover every account state the rules can meet. The folder tree
 * is small on purpose but deep enough to show where `isManagedFolder` (three
 * levels: the folder, its parent, its grandparent) stops while the server's
 * `managesFolder` keeps walking.
 *
 *   f_root (no moderator)
 *   ├── f_mod     ← assigned: mod_in, mod_disabled, deleted (a uid with no profile)
 *   │   └── f_c1  ← created by mod_in
 *   │       └── f_c2
 *   │           └── f_c3   (great-grandchild: outside isManagedFolder)
 *   └── f_other   ← assigned: mod_out
 *
 * Companies: every principal with a profile belongs to STTH. `u_target` (STTH)
 * and `u_other_co` (XCO, a made-up company) are other people's profiles, so a
 * read of `u_other_co` by an STTH moderator is a read across companies.
 */

/** The made-up second company — nobody in the principal list belongs to it */
export const OTHER_COMPANY = 'XCO'

export type PrincipalId =
  | 'anon'
  | 'no_profile'
  | 'deleted'
  | 'user_disabled'
  | 'mod_disabled'
  | 'admin_disabled'
  | 'user'
  | 'mod_in'
  | 'mod_out'
  | 'admin'

export interface Principal {
  id: PrincipalId
  /** What the principal is, in the words the matrix uses */
  label: string
  /** `null` for the unauthenticated caller */
  uid: string | null
  email: string | null
  /** The `users/{uid}` doc, or `null` when the account has no profile */
  profile: Record<string, unknown> | null
}

const profile = (role: string, isActive: boolean, extra: Record<string, unknown> = {}) => ({
  role,
  isActive,
  email: '',
  firstName: 'Test',
  company: 'STTH',
  groups: [],
  ...extra,
})

function principal(id: PrincipalId, label: string, prof: Record<string, unknown> | null): Principal {
  if (id === 'anon') return { id, label, uid: null, email: null, profile: null }
  const email = `${id}@example.com`
  return { id, label, uid: id, email, profile: prof ? { ...prof, email } : null }
}

export const PRINCIPALS: Principal[] = [
  principal('anon', 'Anonymous (not signed in)', null),
  principal('no_profile', 'Signed in, no profile (never invited)', null),
  principal('deleted', 'Signed in, profile deleted (uid still named in a group and a folder)', null),
  principal('user_disabled', 'Disabled user', profile('user', false)),
  principal('mod_disabled', 'Disabled moderator (still assigned to f_mod)', profile('moderator', false)),
  principal('admin_disabled', 'Disabled admin', profile('admin', false)),
  principal('user', 'Active user', profile('user', true, { groups: ['g_sales'] })),
  principal('mod_in', 'Active moderator assigned to f_mod', profile('moderator', true)),
  principal('mod_out', 'Active moderator assigned to f_other only', profile('moderator', true)),
  principal('admin', 'Active admin', profile('admin', true)),
]

export const principalById = (id: PrincipalId): Principal => PRINCIPALS.find(p => p.id === id)!

const folder = (parentId: string | null, extra: Record<string, unknown> = {}) => ({
  name: 'folder',
  parentId,
  isActive: true,
  createdBy: 'admin',
  updatedBy: 'admin',
  ...extra,
})

const LOOKER = { type: 'looker', lookerEmbedUrl: 'https://lookerstudio.google.com/embed/reporting/fixture-secret' }
const SHEET = {
  type: 'sheet',
  sheetEmbedUrl: 'https://docs.google.com/spreadsheets/d/fixture-secret/edit',
  sheetEmbedMode: 'full',
}

const dashboard = (folderId: string, source: Record<string, unknown> = LOOKER) => ({
  name: 'dashboard',
  folderId,
  ...source,
  owner: 'admin',
  updatedBy: 'admin',
  tags: [],
  isArchived: false,
  access: { direct: { users: [], groups: [] }, company: [] },
  restrictions: { revoke: [], expiry: {} },
})

/** Every document seeded before each test, keyed by its path */
export function seedDocs(): Record<string, Record<string, unknown>> {
  const docs: Record<string, Record<string, unknown>> = {}
  for (const p of PRINCIPALS) {
    if (p.uid && p.profile) docs[`users/${p.uid}`] = p.profile
  }
  // Somebody else's profile — the target of the users matrix
  docs['users/u_target'] = profile('user', true, { email: 'target@example.com' })
  // Somebody in another company
  docs['users/u_other_co'] = profile('user', true, { email: 'other-co@example.com', company: OTHER_COMPANY })

  docs['folders/f_root'] = folder(null)
  docs['folders/f_mod'] = folder('f_root', { assignedModerators: ['mod_in', 'mod_disabled', 'deleted'] })
  docs['folders/f_c1'] = folder('f_mod', { createdBy: 'mod_in' })
  docs['folders/f_c2'] = folder('f_c1')
  docs['folders/f_c3'] = folder('f_c2')
  docs['folders/f_other'] = folder('f_root', { assignedModerators: ['mod_out'] })

  docs['dashboards/d_mod'] = dashboard('f_mod')
  docs['dashboards/d_sheet'] = dashboard('f_mod', SHEET)
  docs['dashboards/d_c3'] = dashboard('f_c3')
  docs['dashboards/d_other'] = dashboard('f_other')

  docs['companies/STTH'] = { code: 'STTH', name: 'Company', isActive: true }
  docs[`companies/${OTHER_COMPANY}`] = { code: OTHER_COMPANY, name: 'Other company (fixture)', isActive: true }
  docs['regions/NORTH'] = { code: 'NORTH', name: 'Region', isActive: true }
  docs['groups/g_sales'] = { name: 'Sales', members: ['user', 'deleted'], isActive: true }
  docs['tags/t_1'] = { name: 'Tag', isActive: true }

  docs['invitations/inv_other'] = { email: 'someone@example.com', status: 'pending', role: 'user', company: 'STTH' }
  // The invitation addressed to the account without a profile
  docs['invitations/inv_no_profile'] = { email: 'no_profile@example.com', status: 'pending', role: 'user', company: 'STTH' }

  docs['audit-log/log_1'] = { action: 'view', userId: 'admin', dashboardId: 'd_mod' }

  return docs
}
