/**
 * Regression tests for shared/utils/dashboardAccess.ts — checkDashboardAccess
 * (moved from server/utils/companyAccess.ts in P0-1 PR-0b)
 *
 * DESIGN-001 (v6.1, Looker-style visibility):
 * - Default is PRIVATE: no public flag, no grants, no company → only admin.
 * - access.public === true → every logged-in user can access.
 * - direct users / groups / company grants restrict to those.
 */

import { describe, it, expect } from 'vitest'
import {
  checkDashboardAccess,
  decideDashboardAction,
  filterAccessibleDashboards,
  getInheritingAncestors,
  managesFolder,
  walkFolderChain,
  type AccessDecision,
  type DashboardAction,
} from '../../shared/utils/dashboardAccess'
import { dashboards, folders as matrixFolders, principals, type PrincipalId } from '../fixtures/accessMatrix'
import type { AccessControl, User } from '~/types/dashboard'

interface TestUser {
  uid: string
  // The union, not `string` — checkDashboardAccess reads role as User['role']
  role: User['role']
  company: string
  groups: string[]
}

const user = (over: Partial<TestUser> = {}): TestUser => ({
  uid: 'u1',
  role: 'user',
  company: 'ORAY',
  groups: [],
  ...over,
})

const dash = (access: AccessControl) => ({
  id: 'd1',
  folderId: 'f1',
  access,
  restrictions: { revoke: [], expiry: {} },
})

describe('checkDashboardAccess — Looker-style visibility (DESIGN-001)', () => {
  it('no grants + no public → PRIVATE (denied for non-admin)', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: [] })
    expect(checkDashboardAccess(d, user()).allowed).toBe(false)
  })

  it('public:true → everyone allowed', () => {
    const d = dash({ public: true, direct: { users: [], groups: [] }, company: [] })
    expect(checkDashboardAccess(d, user()).allowed).toBe(true)
    expect(checkDashboardAccess(d, user({ uid: 'zzz', company: 'X' })).allowed).toBe(true)
  })

  it('direct users → only granted users', () => {
    const d = dash({ direct: { users: ['u1'], groups: [] }, company: [] })
    expect(checkDashboardAccess(d, user({ uid: 'u1' })).allowed).toBe(true)
    expect(checkDashboardAccess(d, user({ uid: 'u2' })).allowed).toBe(false)
  })

  it('direct groups → only members', () => {
    const d = dash({ direct: { users: [], groups: ['finance'] }, company: [] })
    expect(checkDashboardAccess(d, user({ groups: ['finance'] })).allowed).toBe(true)
    expect(checkDashboardAccess(d, user({ groups: ['sales'] })).allowed).toBe(false)
  })

  it('company → only matching company', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: ['STTH'] })
    expect(checkDashboardAccess(d, user({ company: 'STTH' })).allowed).toBe(true)
    expect(checkDashboardAccess(d, user({ company: 'ORAY' })).allowed).toBe(false)
  })

  it('removing the last grant makes a dashboard private (not public)', () => {
    const granted = dash({ direct: { users: ['u1'], groups: [] }, company: [] })
    expect(checkDashboardAccess(granted, user({ uid: 'u1' })).allowed).toBe(true)
    const cleared = dash({ direct: { users: [], groups: [] }, company: [] })
    expect(checkDashboardAccess(cleared, user({ uid: 'u1' })).allowed).toBe(false)
  })

  it('admin always allowed even on a private dashboard', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: [] })
    expect(checkDashboardAccess(d, user({ role: 'admin' })).allowed).toBe(true)
  })

  it('explicit revoke overrides public', () => {
    const d = {
      id: 'd1',
      folderId: 'f1',
      access: { public: true, direct: { users: [], groups: [] }, company: [] },
      restrictions: { revoke: ['u1'], expiry: {} },
    }
    expect(checkDashboardAccess(d, user({ uid: 'u1' })).allowed).toBe(false)
  })
})

describe('checkDashboardAccess — moderator folder management (DESIGN-001)', () => {
  const mgrFolders = [
    { id: 'f1', name: 'Sales', parentId: null, assignedModerators: ['mod1'], access: { direct: { users: [], groups: [] }, company: [] }, restrictions: { revoke: [], expiry: {} } },
    { id: 'f1a', name: 'Sub', parentId: 'f1', assignedModerators: [], access: { direct: { users: [], groups: [] }, company: [] }, restrictions: { revoke: [], expiry: {} } },
  ]

  it('moderator sees a private dashboard in a folder they manage', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: [] }) // folderId f1
    expect(checkDashboardAccess(d, user({ uid: 'mod1', role: 'moderator' }), mgrFolders).allowed).toBe(true)
  })

  it('moderator sees a private dashboard in a SUBfolder of a managed folder', () => {
    const d = { ...dash({ direct: { users: [], groups: [] }, company: [] }), folderId: 'f1a' }
    expect(checkDashboardAccess(d, user({ uid: 'mod1', role: 'moderator' }), mgrFolders).allowed).toBe(true)
  })

  it('moderator does NOT see a private dashboard in a folder they do not manage', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: [] })
    expect(checkDashboardAccess(d, user({ uid: 'mod2', role: 'moderator' }), mgrFolders).allowed).toBe(false)
  })

  it('revoke overrides moderator folder management', () => {
    const d = {
      ...dash({ direct: { users: [], groups: [] }, company: [] }),
      restrictions: { revoke: ['mod1'], expiry: {} },
    }
    expect(checkDashboardAccess(d, user({ uid: 'mod1', role: 'moderator' }), mgrFolders).allowed).toBe(false)
  })

  it('regular user gets nothing from folder management', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: [] })
    expect(checkDashboardAccess(d, user({ uid: 'mod1', role: 'user' }), mgrFolders).allowed).toBe(false)
  })
})

describe('checkDashboardAccess — access expiry (PR #364)', () => {
  const past = new Date(Date.now() - 86_400_000)
  const future = new Date(Date.now() + 86_400_000)

  /**
   * A Firestore Timestamp as it reaches the server: the admin SDK hands back a
   * Timestamp object, not a Date, and nothing converts it on this path. Only
   * `toDate()` is read, so the double stubs that much of the SDK type.
   */
  const timestamp = (date: Date) =>
    ({ seconds: Math.floor(date.getTime() / 1000), nanoseconds: 0, toDate: () => date }) as unknown as Date

  const granted = (expiry: Record<string, Date>) => ({
    id: 'd1',
    folderId: 'f1',
    access: { direct: { users: ['u1'], groups: [] }, company: [] },
    restrictions: { revoke: [], expiry },
  })

  it('a Timestamp expiry in the past denies a granted user', () => {
    const d = granted({ u1: timestamp(past) })
    const result = checkDashboardAccess(d, user({ uid: 'u1' }))
    expect(result.allowed).toBe(false)
    expect(result.reason).toBe('Access revoked or expired')
  })

  it('a Timestamp expiry in the future still allows', () => {
    const d = granted({ u1: timestamp(future) })
    expect(checkDashboardAccess(d, user({ uid: 'u1' })).allowed).toBe(true)
  })

  it('an ISO-string expiry (JSON store) behaves the same as a Timestamp', () => {
    const iso = (date: Date) => date.toISOString() as unknown as Date
    expect(checkDashboardAccess(granted({ u1: iso(past) }), user({ uid: 'u1' })).allowed).toBe(false)
    expect(checkDashboardAccess(granted({ u1: iso(future) }), user({ uid: 'u1' })).allowed).toBe(true)
  })

  it('an expiry on another user does not touch this one', () => {
    const d = granted({ u2: timestamp(past) })
    expect(checkDashboardAccess(d, user({ uid: 'u1' })).allowed).toBe(true)
  })

  it('an expiry inherited from an ancestor folder denies too', () => {
    const d = {
      id: 'd1',
      folderId: 'f1',
      access: { direct: { users: ['u1'], groups: [] }, company: [] },
      restrictions: { revoke: [], expiry: {} },
    }
    const folders = [
      {
        id: 'f1',
        name: 'Finance',
        inheritPermissions: true,
        access: { direct: { users: [], groups: [] }, company: [] },
        restrictions: { revoke: [], expiry: { u1: timestamp(past) } },
      },
    ]
    expect(checkDashboardAccess(d, user({ uid: 'u1' }), folders).reason).toBe('Restricted by folder: Finance')
  })

  it('an unreadable expiry does NOT deny — bad data must not lock a user out', () => {
    const d = granted({ u1: 'not a date' as unknown as Date })
    expect(checkDashboardAccess(d, user({ uid: 'u1' })).allowed).toBe(true)
  })
})

describe('checkDashboardAccess — folder inheritance', () => {
  it('private dashboard reachable via inheriting folder company grant', () => {
    const d = dash({ direct: { users: [], groups: [] }, company: [] })
    const folders = [
      {
        id: 'f1',
        name: 'Finance',
        inheritPermissions: true,
        access: { direct: { users: [], groups: [] }, company: ['STTH'] },
        restrictions: { revoke: [], expiry: {} },
      },
    ]
    expect(checkDashboardAccess(d, user({ uid: 'u2', company: 'STTH' }), folders).allowed).toBe(true)
    expect(checkDashboardAccess(d, user({ uid: 'u3', company: 'ORAY' }), folders).allowed).toBe(false)
  })
})

describe('walkFolderChain — malformed folder data (PR-0b)', () => {
  const f = (id: string, parentId: string | null) => ({ id, parentId })

  it('walks to the root', () => {
    const r = walkFolderChain('c', [f('a', null), f('b', 'a'), f('c', 'b')])
    expect(r.end).toBe('root')
    expect(r.chain.map(x => x.id)).toEqual(['c', 'b', 'a'])
  })

  it('stops at a missing parent and keeps what it found', () => {
    const r = walkFolderChain('c', [f('c', 'gone')])
    expect(r).toEqual({ chain: [f('c', 'gone')], end: 'missing' })
  })

  it('a missing start folder is an empty chain', () => {
    expect(walkFolderChain('gone', [])).toEqual({ chain: [], end: 'missing' })
  })

  it('no folder id is an empty chain at the root', () => {
    expect(walkFolderChain(null, [f('a', null)])).toEqual({ chain: [], end: 'root' })
  })

  it('ends on a self-parent instead of looping', () => {
    const r = walkFolderChain('a', [f('a', 'a')])
    expect(r.end).toBe('cycle')
    expect(r.chain.map(x => x.id)).toEqual(['a'])
  })

  it('ends on a longer cycle, visiting each folder once', () => {
    const r = walkFolderChain('a', [f('a', 'b'), f('b', 'c'), f('c', 'a')])
    expect(r.end).toBe('cycle')
    expect(r.chain.map(x => x.id)).toEqual(['a', 'b', 'c'])
  })

  it('a cycle above an ordinary start is still a cycle', () => {
    expect(walkFolderChain('x', [f('x', 'a'), f('a', 'b'), f('b', 'a')]).end).toBe('cycle')
  })

  it('the first record wins when an id appears twice, as folders.find did', () => {
    const r = walkFolderChain('a', [{ id: 'a', parentId: null, name: 'first' }, { id: 'a', parentId: null, name: 'second' }])
    expect(r.chain[0]?.name).toBe('first')
  })

  it('managesFolder: a cycle manages nothing, even with the moderator on it', () => {
    const cyc = [{ id: 'a', parentId: 'b', assignedModerators: ['m'] }, { id: 'b', parentId: 'a' }]
    expect(managesFolder('m', 'a', cyc)).toBe(false)
  })

  it('getInheritingAncestors returns, not hangs, on a cycle', () => {
    const cyc = [
      { id: 'a', parentId: 'b', inheritPermissions: true, access: { direct: { users: [], groups: [] }, company: [] } },
      { id: 'b', parentId: 'a' },
    ]
    expect(getInheritingAncestors('a', cyc).map(x => x.id)).toEqual(['a'])
  })
})

describe('decideDashboardAction — typed decisions per action (A7)', () => {
  const dash = (id: string) => {
    const d = dashboards.find(x => x.id === id)
    if (!d) throw new Error(`fixture has no ${id}`)
    return d
  }
  const decide = (action: DashboardAction, id: string, p: PrincipalId): AccessDecision =>
    decideDashboardAction(action, dash(id), principals[p], matrixFolders)
  const code = (action: DashboardAction, id: string, p: PrincipalId) => decide(action, id, p).code

  it('view is checkDashboardAccess', () => {
    for (const d of dashboards) {
      for (const p of Object.keys(principals) as PrincipalId[]) {
        expect(decide('view', d.id, p)).toEqual(checkDashboardAccess(d, principals[p], matrixFolders))
      }
    }
  })

  it('source: admin as for view — a revoke still applies', () => {
    expect(code('source', 'd_private', 'admin')).toBe('ADMIN')
    expect(code('source', 'd_revoked', 'admin')).toBe('ADMIN_REVOKED')
  })

  it('source: a moderator only through folder scope, at any depth', () => {
    expect(code('source', 'd_private', 'mod_in')).toBe('MODERATOR_SCOPE')
    expect(code('source', 'd_mod_deep', 'mod_in')).toBe('MODERATOR_SCOPE')
    expect(code('source', 'd_private', 'mod_out')).toBe('NOT_IN_SCOPE')
  })

  it('source: a grant that lets a moderator view does not let them read the source', () => {
    expect(code('view', 'd_inherited', 'mod_in')).toBe('FOLDER_GRANT')
    expect(code('source', 'd_inherited', 'mod_in')).toBe('NOT_IN_SCOPE')
    expect(code('view', 'd_public', 'mod_in')).toBe('DASHBOARD_GRANT')
    expect(code('source', 'd_public', 'mod_in')).toBe('NOT_IN_SCOPE')
  })

  it('source and manage: restrictions come before the moderator scope', () => {
    expect(code('source', 'd_mod_restricted', 'mod_in')).toBe('REVOKED')
    expect(code('manage', 'd_mod_restricted', 'mod_in')).toBe('REVOKED')
    expect(code('source', 'd_revoked', 'mod_out')).toBe('REVOKED')
  })

  it('source and manage: a folder cycle refuses a moderator', () => {
    expect(code('source', 'd_cycle', 'mod_in')).toBe('FOLDER_CYCLE')
    expect(code('manage', 'd_cycle', 'mod_in')).toBe('FOLDER_CYCLE')
  })

  it('manage: admin always — a revoke limits viewing, not administering', () => {
    expect(code('manage', 'd_revoked', 'admin')).toBe('ADMIN')
    expect(code('manage', 'd_cycle', 'admin')).toBe('ADMIN')
  })

  it('manage: moderator in scope only', () => {
    expect(code('manage', 'd_private', 'mod_in')).toBe('MODERATOR_SCOPE')
    expect(code('manage', 'd_direct', 'mod_out')).toBe('MODERATOR_SCOPE')
    expect(code('manage', 'd_direct', 'mod_in')).toBe('NOT_IN_SCOPE')
  })

  it('permissions and delete: admin only — moderators get ADMIN_ONLY even in scope (D3, D4)', () => {
    for (const action of ['permissions', 'delete'] as const) {
      expect(code(action, 'd_private', 'admin')).toBe('ADMIN')
      expect(code(action, 'd_revoked', 'admin')).toBe('ADMIN')
      expect(code(action, 'd_private', 'mod_in')).toBe('ADMIN_ONLY')
      expect(code(action, 'd_direct', 'mod_out')).toBe('ADMIN_ONLY')
    }
  })

  it('a user role never manages, reads the source, grants or deletes — even with a grant', () => {
    for (const action of ['source', 'manage', 'permissions', 'delete'] as const) {
      expect(code(action, 'd_public', 'user_stth')).toBe('ROLE_NOT_ALLOWED')
      expect(decide(action, 'd_public', 'user_stth').allowed).toBe(false)
    }
  })
})

describe('a revoked admin — listed for management, denied view and source', () => {
  const revoked = dashboards.find(d => d.id === 'd_revoked')!
  const admin = principals.admin

  it('the fixture names the admin in d_revoked\'s revoke list', () => {
    expect(revoked.restrictions?.revoke).toContain('admin')
  })

  it('filterAccessibleDashboards still lists it — a management listing, not a view grant', () => {
    expect(filterAccessibleDashboards(dashboards, admin, matrixFolders)).toContain(revoked)
  })

  it('checkDashboardAccess (view) denies it with ADMIN_REVOKED', () => {
    expect(checkDashboardAccess(revoked, admin, matrixFolders)).toMatchObject({ allowed: false, code: 'ADMIN_REVOKED' })
  })

  it('view and source deny it; manage allows it — manage does not stand in for source', () => {
    expect(decideDashboardAction('view', revoked, admin, matrixFolders)).toMatchObject({ allowed: false, code: 'ADMIN_REVOKED' })
    expect(decideDashboardAction('source', revoked, admin, matrixFolders)).toMatchObject({ allowed: false, code: 'ADMIN_REVOKED' })
    expect(decideDashboardAction('manage', revoked, admin, matrixFolders)).toMatchObject({ allowed: true, code: 'ADMIN' })
  })

  it('so counting viewers from the admin listing would overcount by exactly the revoked dashboards', () => {
    const listed = filterAccessibleDashboards(dashboards, admin, matrixFolders)
    const viewable = dashboards.filter(d => checkDashboardAccess(d, admin, matrixFolders).allowed)
    expect(listed.filter(d => !viewable.includes(d)).map(d => d.id)).toEqual(['d_revoked'])
  })
})
