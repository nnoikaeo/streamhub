/**
 * What the two emergency rules files have to allow and refuse, as single
 * requests with the answer each must get.
 *
 * The answers come from the requirements in docs/REFERENCE/emergency-rules.md
 * (ER-REQ-n), not from the rules files. If a probe fails, either the rules are
 * wrong or the requirement changed; do not adjust an answer to fit the rules.
 *
 * R-new has no column here. What it answers is measured on the emulator, and the
 * emergency files are compared with that: neither may allow what it refuses.
 */

import type { RulesTestContext } from '@firebase/rules-unit-testing'
// The contexts hand out compat Firestore instances; FieldValue lives there
import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'
import { PRINCIPALS, type Principal, type PrincipalId } from './fixtures'
import { MATRIX, OPS, type Op } from './matrix'

export type Emergency = 'ER-1' | 'ER-2'
export type Verdict = 'ALLOW' | 'DENY'
type Db = ReturnType<RulesTestContext['firestore']>

// ── who asks ────────────────────────────────────────────────────────────────

const edge = (id: string, label: string, profile: Record<string, unknown>) => ({
  id, label, uid: id, email: `${id}@example.com`, profile: { email: `${id}@example.com`, company: 'STTH', groups: [], ...profile },
})

/** Profiles whose `isActive` is anything but the boolean true. Two roles: what would be lost, and the scope check */
const NOT_BOOLEAN_TRUE: [string, Record<string, unknown>][] = [
  ['missing', {}],
  ['null', { isActive: null }],
  ['string', { isActive: 'true' }],
  ['one', { isActive: 1 }],
  ['map', { isActive: { value: true } }],
  ['list', { isActive: [true] }],
]
const INACTIVE_EDGE = NOT_BOOLEAN_TRUE.flatMap(([kind, field]) => [
  edge(`admin_${kind}`, `Admin, isActive ${kind}`, { role: 'admin', ...field }),
  edge(`mod_${kind}`, `Moderator of f_mod, isActive ${kind}`, { role: 'moderator', ...field }),
  edge(`user_${kind}`, `User, isActive ${kind}`, { role: 'user', ...field }),
])
/** isActive is true, the role is not one of the three words */
const ODD_ROLE = [
  edge('role_missing', 'Active, no role field', { isActive: true }),
  edge('role_case', 'Active, role "Admin"', { isActive: true, role: 'Admin' }),
  edge('role_list', 'Active, role ["admin"]', { isActive: true, role: ['admin'] }),
]
const EMPTY = { ...edge('empty_profile', 'Profile without any field', {}), profile: {} }

export type AnyPrincipal = Omit<Principal, 'id'> & { id: string }
export const EVERYONE: AnyPrincipal[] = [...PRINCIPALS, ...INACTIVE_EDGE, ...ODD_ROLE, EMPTY]

const ACTIVE: PrincipalId[] = ['user', 'mod_in', 'mod_out', 'admin']
const ODD = ODD_ROLE.map(p => p.id)
export const isActiveId = (id: string) => (ACTIVE as string[]).includes(id)

/** On top of seedDocs(): the profiles above, two folders of their moderators, and what the scenarios point at */
export function emergencyDocs(): Record<string, Record<string, unknown>> {
  const docs: Record<string, Record<string, unknown>> = {}
  for (const p of [...INACTIVE_EDGE, ...ODD_ROLE, EMPTY]) docs[`users/${p.uid}`] = p.profile
  docs['folders/f_edge'] = {
    name: 'folder', parentId: 'f_root', isActive: true, createdBy: 'admin',
    assignedModerators: ['mod_in', ...INACTIVE_EDGE.map(p => p.uid), ...ODD],
  }
  docs['dashboards/d_edge'] = { name: 'dashboard', folderId: 'f_edge', type: 'looker', isArchived: false, owner: 'admin' }
  docs['dashboards/d_c2'] = { name: 'dashboard', folderId: 'f_c2', type: 'looker', isArchived: true, owner: 'mod_in' }
  docs['invitations/inv_user'] = { email: 'user@example.com', status: 'pending' }
  docs['invitations/inv_user_disabled'] = { email: 'user_disabled@example.com', status: 'pending' }
  docs['audit-log/log_2'] = { action: 'view', targetId: 'd_mod', timestamp: 1 }
  docs['system/maintenance'] = { on: true }
  docs['dashboards/d_mod/history/h_1'] = { name: 'sub' }
  return docs
}

// ── what each file has to answer ────────────────────────────────────────────

/** ER-REQ-2, 4 and 6 to 9 for the plain matrix: who gets through. Whoever is not named is refused */
const none: string[] = []
const readers = [...ACTIVE, ...ODD]
const staff = ['mod_in', 'mod_out', 'admin']
type Row = Record<Op, string[]>
const reference: Record<Emergency, Row> = {
  'ER-1': { get: readers, list: readers, create: ['admin'], update: ['admin'], delete: ['admin'] },
  'ER-2': { get: ['admin'], list: ['admin'], create: none, update: none, delete: none },
}
const closed: Row = { get: none, list: none, create: none, update: none, delete: none }

export const REQUIRED: Record<string, Record<Emergency, Row>> = {
  'users': {
    'ER-1': { get: staff, list: staff, create: none, update: ['admin'], delete: none },
    'ER-2': reference['ER-2'],
  },
  'folders': {
    'ER-1': { get: readers, list: readers, create: staff, update: ['admin', 'mod_in'], delete: none },
    'ER-2': reference['ER-2'],
  },
  'dashboards': {
    'ER-1': { get: readers, list: readers, create: staff, update: ['admin', 'mod_in'], delete: none },
    'ER-2': reference['ER-2'],
  },
  'companies': reference,
  'regions': reference,
  'groups': reference,
  'tags': { 'ER-1': reference['ER-1'], 'ER-2': closed },
  'invitations': { 'ER-1': { ...closed, get: ['admin'], list: ['admin'] }, 'ER-2': closed },
  'audit-log': { 'ER-1': { ...closed, get: ['admin'], list: ['admin'] }, 'ER-2': closed },
}

export interface Probe {
  /** Probes with the same group are shown as one test */
  group: string
  name: string
  who: AnyPrincipal
  writes: boolean
  ask: (db: Db, who: AnyPrincipal) => Promise<unknown>
  want: Record<Emergency, Verdict>
}

const verdict = (ok: boolean): Verdict => ok ? 'ALLOW' : 'DENY'

const matrixProbes: Probe[] = MATRIX.flatMap(spec => OPS.flatMap(op => EVERYONE.map((who): Probe => ({
  group: `${spec.collection}: ${op}`,
  name: who.id,
  who,
  writes: op === 'create' || op === 'update' || op === 'delete',
  ask: (db) => {
    const col = db.collection(spec.collection)
    switch (op) {
      case 'get': return col.doc(spec.getId).get()
      case 'list': return col.get()
      case 'create': return col.doc(`new_${who.id}`).set(spec.createData(who.uid))
      case 'update': return col.doc(spec.updateId).update(spec.updateData)
      case 'delete': return col.doc(spec.deleteId).delete()
    }
  },
  want: {
    'ER-1': verdict(REQUIRED[spec.collection]!['ER-1'][op].includes(who.id)),
    'ER-2': verdict(REQUIRED[spec.collection]!['ER-2'][op].includes(who.id)),
  },
}))))

const byId = (id: string) => EVERYONE.find(p => p.id === id)!
const signedIn = EVERYONE.filter(p => p.uid).map(p => p.id)
const all = EVERYONE.map(p => p.id)

/** One request asked by several principals; `er1` and `er2` name the ones that get through */
function each(group: string, ids: string[], ask: Probe['ask'], er1: string[], er2: string[] = none, writes = false): Probe[] {
  return ids.map(id => ({ group, name: id, who: byId(id), writes, ask, want: { 'ER-1': verdict(er1.includes(id)), 'ER-2': verdict(er2.includes(id)) } }))
}
const write = (group: string, ids: string[], ask: Probe['ask'], er1: string[], er2: string[] = none) => each(group, ids, ask, er1, er2, true)

/** The queries of the app, as useFirestoreService, useAuth and useAdminResource send them */
const APP: [string, (db: Db) => Promise<unknown>, 'reader' | 'staff' | 'admin'][] = [
  ['folders where isActive == true (Discover)', db => db.collection('folders').where('isActive', '==', true).get(), 'reader'],
  ['folders where parentId == f_mod (Explorer)', db => db.collection('folders').where('parentId', '==', 'f_mod').get(), 'reader'],
  ['folders where parentId == null (Explorer)', db => db.collection('folders').where('parentId', '==', null).get(), 'reader'],
  ['dashboards where folderId == f_mod (Explorer)', db => db.collection('dashboards').where('folderId', '==', 'f_mod').get(), 'reader'],
  ['dashboards, one document (dashboard page)', db => db.doc('dashboards/d_sheet').get(), 'reader'],
  ['users, the whole list (admin pages, permissions)', db => db.collection('users').get(), 'staff'],
  ['audit-log by time', db => db.collection('audit-log').orderBy('timestamp', 'desc').limit(20).get(), 'admin'],
  ['audit-log of one dashboard', db => db.collection('audit-log').orderBy('timestamp', 'desc').where('targetId', '==', 'd_mod').limit(20).get(), 'admin'],
]
const ASKERS = ['anon', 'no_profile', 'user_disabled', 'admin_disabled', 'admin_missing', 'user', 'mod_in', 'admin']
const AUDIT = /^audit-log/

const scenarios: Probe[] = [
  // ER-REQ-3: one's own profile
  ...each('own profile: get', signedIn, (db, who) => db.doc(`users/${who.uid}`).get(), signedIn, signedIn),
  ...each('own profile: list, filtered to oneself', signedIn, (db, who) => db.collection('users').where(firebase.firestore.FieldPath.documentId(), '==', who.uid).get(), staff, ['admin']),
  // `admin` replaces its profile with the same role and the same isActive: an edit it may make (ER-REQ-4)
  ...write('own profile: create or replace as an active admin', signedIn, (db, who) => db.doc(`users/${who.uid}`).set({ role: 'admin', isActive: true }), ['admin']),
  ...write('own profile: turn oneself on', signedIn, (db, who) => db.doc(`users/${who.uid}`).update({ isActive: 'x' }), none),
  ...write('own profile: take the admin role', signedIn.filter(id => id !== 'admin'), (db, who) => db.doc(`users/${who.uid}`).update({ role: 'admin' }), none),
  // ER-REQ-4: users, isActive stays with the server
  ...write('users: change isActive', all, db => db.doc('users/u_target').update({ isActive: false }), none),
  ...write('users: remove isActive', all, db => db.doc('users/u_target').update({ isActive: firebase.firestore.FieldValue.delete() }), none),
  ...write('users: add isActive where it is missing', all, db => db.doc('users/user_missing').update({ isActive: true }), none),
  ...write('users: edit a profile without touching isActive', all, db => db.doc('users/user_missing').update({ firstName: 'x' }), ['admin']),
  // Across companies: the rules do not look at the company, in no variant
  ...each('users: a profile of another company', all, db => db.doc('users/u_other_co').get(), staff, ['admin']),
  // ER-REQ-5: moderator scope as in R-new
  ...write('folders: a root folder', all, db => db.collection('folders').doc('new_root').set({ name: 'x', parentId: null }), ['admin']),
  ...write('folders: update the folder of the odd accounts', all, db => db.doc('folders/f_edge').update({ name: 'x' }), ['admin', 'mod_in']),
  ...write('folders: update, the parent is assigned', all, db => db.doc('folders/f_c1').update({ name: 'x' }), ['admin', 'mod_in']),
  ...write('folders: update, the grandparent is assigned', all, db => db.doc('folders/f_c2').update({ name: 'x' }), ['admin', 'mod_in']),
  ...write('folders: update, one level too deep', all, db => db.doc('folders/f_c3').update({ name: 'x' }), ['admin']),
  ...write('folders: update a folder of another moderator', all, db => db.doc('folders/f_other').update({ name: 'x' }), ['admin', 'mod_out']),
  ...write('dashboards: update, the folder of the odd accounts', all, db => db.doc('dashboards/d_edge').update({ name: 'x' }), ['admin', 'mod_in']),
  ...write('dashboards: update, two levels under the assigned folder', all, db => db.doc('dashboards/d_c2').update({ isArchived: false }), ['admin', 'mod_in']),
  ...write('dashboards: update, three levels under it', all, db => db.doc('dashboards/d_c3').update({ name: 'x' }), ['admin']),
  ...write('dashboards: update in a folder of another moderator', all, db => db.doc('dashboards/d_other').update({ name: 'x' }), ['admin', 'mod_out']),
  // ER-REQ-6: one's own invitation needs an active profile, and ER-2 shows none
  ...each('invitations: one\'s own, no profile, get', ['no_profile'], db => db.doc('invitations/inv_no_profile').get(), none),
  ...each('invitations: one\'s own, no profile, list by email', ['no_profile'], db => db.collection('invitations').where('email', '==', 'no_profile@example.com').get(), none),
  ...each('invitations: one\'s own, disabled account', ['user_disabled'], db => db.doc('invitations/inv_user_disabled').get(), none),
  ...each('invitations: one\'s own, active account', ['user'], db => db.doc('invitations/inv_user').get(), ['user']),
  ...each('invitations: one\'s own, active account, list by email', ['user'], db => db.collection('invitations').where('email', '==', 'user@example.com').get(), ['user']),
  // ER-REQ-8: whatever is not named is closed
  ...each('unlisted: get a document', all, db => db.doc('system/maintenance').get(), none),
  ...each('unlisted: get a document that does not exist', all, db => db.doc('nothing/here').get(), none),
  ...write('unlisted: create a document', all, db => db.doc('system/new').set({ x: 1 }), none),
  ...each('unlisted: a subcollection of a dashboard', all, db => db.collection('dashboards/d_mod/history').get(), none),
  ...each('unlisted: a collection group over dashboards', all, db => db.collectionGroup('dashboards').get(), none),
  ...write('unlisted: write under one\'s own profile', signedIn, (db, who) => db.doc(`users/${who.uid}/private/x`).set({ x: 1 }), none),
  // ER-REQ-9: the shapes of a write
  ...write('writes: replace a dashboard with an empty document', all, db => db.doc('dashboards/d_mod').set({}), ['admin', 'mod_in']),
  ...write('writes: merge into a group', all, db => db.doc('groups/g_sales').set({ members: [] }, { merge: true }), ['admin']),
  ...write('writes: delete and create again in one batch', all, async (db) => {
    const batch = db.batch()
    batch.delete(db.doc('folders/f_mod'))
    batch.set(db.doc('folders/f_mod'), { name: 'again', parentId: null })
    await batch.commit()
  }, ['admin', 'mod_in']),
  ...write('writes: a batch of an allowed write and a closed delete', all, async (db) => {
    const batch = db.batch()
    batch.update(db.doc('tags/t_1'), { name: 'x' })
    batch.delete(db.doc('dashboards/d_mod'))
    await batch.commit()
  }, none),
  ...write('writes: a transaction of two updates', all, db => db.runTransaction(async (tx) => {
    tx.update(db.doc('groups/g_sales'), { members: [] })
    tx.update(db.doc('folders/f_mod'), { assignedModerators: [] })
  }), ['admin']),
  ...write('writes: a transaction with a closed delete', all, db => db.runTransaction(async (tx) => {
    tx.update(db.doc('groups/g_sales'), { members: [] })
    tx.delete(db.doc('users/user'))
  }), none),
  // ER-REQ-10: the pages of the app
  ...APP.flatMap(([name, ask, level]) => each(
    `app query: ${name}`, ASKERS, ask,
    level === 'reader' ? ['user', 'mod_in', 'admin'] : level === 'staff' ? ['mod_in', 'admin'] : ['admin'],
    AUDIT.test(name) ? none : ['admin'],
  )),
]

/** ER-REQ-7: every user, folder and dashboard there is, deleted by everyone */
export const hardDeleteProbes = (paths: string[]): Probe[] =>
  paths.flatMap(path => write(`hard delete: ${path}`, all, db => db.doc(path).delete(), none))

export const PROBES: Probe[] = [...matrixProbes, ...scenarios]
