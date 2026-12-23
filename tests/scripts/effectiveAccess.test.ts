/**
 * The effective-access analysis (P0-1 PR-0c) on synthetic data only.
 *
 * Part 1 runs the PR-0b access-matrix fixture through the audit and checks
 * every count against the fixture's own per-layer expectations — the audit
 * and the fixture must agree on who can open what, and on where the client
 * differs. Part 2 adds the cases the fixture does not hold: account status,
 * duplicate grants, archive, malformed records and folder shapes.
 */

import { describe, it, expect } from 'vitest'
import { analyzeEffectiveAccess, type AuditSnapshot, type CompareCell } from '../../scripts/audit/effectiveAccess'
import { formatReport } from '../../scripts/audit/formatReport'
import type { RawDoc } from '../../scripts/audit/readOnlySource'
import {
  PRINCIPAL_IDS,
  dashboards as matrixDashboards,
  folders as matrixFolders,
  principals,
  isAllowCode,
} from '../fixtures/accessMatrix'

const PAST = '2020-01-01T00:00:00.000Z'
const FUTURE = '2099-01-01T00:00:00.000Z'

// ─── The PR-0b fixture as a snapshot ─────────────────────────────────────

function matrixSnapshot(): AuditSnapshot {
  const users: RawDoc[] = PRINCIPAL_IDS.map(p => {
    const { uid, ...rest } = principals[p]
    return { id: uid, data: { ...rest, isActive: true } }
  })
  // mod_in manages f_root, mod_out f_other — already on the folders
  return {
    users,
    groups: [{ id: 'g_fin', data: {} }],
    folders: matrixFolders.map(({ id, ...rest }) => ({ id, data: { ...rest, isActive: true } })),
    dashboards: matrixDashboards.map(({ id, expected: _e, covers: _c, changedFrom: _x, ...rest }) => ({ id, data: { ...rest, type: 'looker' } })),
  }
}

describe('audit over the PR-0b access-matrix fixture', () => {
  const report = analyzeEffectiveAccess(matrixSnapshot(), { showIds: true })
  const row = (id: string) => report.dashboards.find(r => r.id === id)!

  it.each(matrixDashboards.map(d => [d.id, d] as const))('%s: viewers match the fixture\'s server column', (_id, d) => {
    const expected = PRINCIPAL_IDS.filter(p => isAllowCode(d.expected.server[p]))
    const r = row(d.id)
    expect(r.viewers.total).toBe(expected.length)
    expect(r.viewers.admin).toBe(expected.filter(p => principals[p].role === 'admin').length)
    expect(r.viewers.moderator).toBe(expected.filter(p => principals[p].role === 'moderator').length)
    expect(r.viewers.user).toBe(expected.filter(p => principals[p].role === 'user').length)
    // Each active principal lands in exactly one bucket: allowed or denied
    const denied = Object.values(r.deniedBy).reduce((a, b) => a + (b ?? 0), 0)
    expect(r.viewers.total + denied).toBe(PRINCIPAL_IDS.length)
    for (const p of PRINCIPAL_IDS) {
      const code = d.expected.server[p]
      const bucket = isAllowCode(code) ? r.viewersBy : r.deniedBy
      expect((bucket as Record<string, number>)[code]).toBeGreaterThan(0)
    }
  })

  it('client vs server cells agree with the fixture\'s two columns (non-archived only)', () => {
    const expected: Record<CompareCell, number> = { 'ALLOW/ALLOW': 0, 'DENY/DENY': 0, 'ALLOW/DENY': 0, 'DENY/ALLOW': 0, 'HANG': 0 }
    for (const d of matrixDashboards.filter(x => !x.isArchived)) {
      for (const p of PRINCIPAL_IDS) {
        const c = d.expected.client[p]
        const s = isAllowCode(d.expected.server[p]) ? 'ALLOW' : 'DENY'
        const cell: CompareCell = c === 'hangs' ? 'HANG' : `${c ? 'ALLOW' : 'DENY'}/${s}`
        expected[cell]++
      }
    }
    expect(report.clientVsServer.cells).toEqual(expected)
    // The two hangs are the fixture's known client cycle cases
    expect(report.clientVsServer.cells.HANG).toBe(2)
  })

  it('a revoked admin is denied, not counted from the admin listing', () => {
    expect(row('d_revoked').viewers.admin).toBe(0)
    expect(row('d_revoked').deniedBy.ADMIN_REVOKED).toBe(1)
    expect(report.highlights.revokedAdminCells).toBe(1)
  })

  it('inherited access shows up as "no grant of its own, yet opened"', () => {
    const labels = report.highlights.effectiveWithoutOwnGrant.map(e => e.label)
    expect(labels).toEqual(expect.arrayContaining(['d_inherited', 'd_inherited_deep', 'd_orphan_parent', 'd_private', 'd_mod_deep']))
    expect(report.highlights.effectiveWithoutOwnGrant.find(e => e.label === 'd_inherited')!.via).toEqual({ FOLDER_GRANT: 4 })
    expect(report.highlights.effectiveWithoutOwnGrant.find(e => e.label === 'd_private')!.via).toEqual({ MODERATOR_SCOPE: 1 })
    expect(labels).not.toContain('d_noinherit')
  })

  it('the cycle dashboard is reported as bad data, not as "no access"', () => {
    expect(row('d_cycle').folder).toBe('cycle')
    expect(row('d_cycle').deniedBy.FOLDER_CYCLE).toBe(5)
    expect(report.highlights.folderCycleCells).toBe(5)
  })

  it('folder integrity over the fixture', () => {
    const f = report.folders
    expect(f.onCycle.sort()).toEqual(['f_cyc_a', 'f_cyc_b'])
    expect(f.missingParent).toEqual(['f_orphan'])
    expect(f.selfParent).toEqual([])
    expect(f.depth.max).toBe(4) // f_root → f_l1 → f_l2 → f_l3
    expect(f.depth.undetermined).toBe(3) // f_orphan + the two cycle folders
    expect(f.subtrees[0]).toEqual({ root: 'f_root', folders: 4, dashboards: 3, height: 4 })
    expect(f.dashboardsInMissingFolder).toBe(1) // d_missing_folder
    expect(row('d_missing_folder').folder).toBe('missing')
    expect(row('d_orphan_parent').folder).toBe('missing-ancestor')
  })
})

// ─── Synthetic cases ─────────────────────────────────────────────────────

const user = (id: string, data: Record<string, unknown>): RawDoc => ({ id, data: { role: 'user', isActive: true, company: 'STTH', groups: [], ...data } })
const dash = (id: string, data: Record<string, unknown>): RawDoc => ({ id, data: { folderId: 'root', type: 'looker', ...data } })
const grant = (o: { users?: string[], groups?: string[], company?: string[], public?: boolean } = {}) =>
  ({ direct: { users: o.users ?? [], groups: o.groups ?? [] }, company: o.company ?? [], ...(o.public ? { public: true } : {}) })

function snapshot(over: Partial<AuditSnapshot>): AuditSnapshot {
  return {
    users: [],
    groups: [{ id: 'g1', data: {} }],
    folders: [{ id: 'root', data: { parentId: null, isActive: true } }],
    dashboards: [],
    ...over,
  }
}

describe('counting', () => {
  it('a user reached by several grants is counted once', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', { groups: ['g1'] })],
      folders: [{ id: 'root', data: { parentId: null, inheritPermissions: true, access: grant({ users: ['u1'] }) } }],
      dashboards: [dash('d1', { access: grant({ users: ['u1'], groups: ['g1'], company: ['STTH'], public: true }) })],
    }))
    expect(r.dashboards[0]!.viewers).toEqual({ admin: 0, moderator: 0, user: 1, total: 1 })
    expect(r.dashboards[0]!.viewersBy).toEqual({ DASHBOARD_GRANT: 1 })
    expect(r.perUser.user).toMatchObject({ users: 1, min: 1, max: 1 })
  })

  it('disabled and status-missing accounts are counted apart, not as viewers', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('on', {}), user('off', { isActive: false }), user('legacy', { isActive: undefined }), user('adminoff', { role: 'admin', isActive: false })],
      dashboards: [dash('d1', { access: grant({ public: true }) })],
    }))
    const d = r.dashboards[0]!
    expect(d.viewers.total).toBe(1)
    expect(d.grantedButDisabled).toBe(2)
    expect(d.grantedButStatusUnknown).toBe(1)
    expect(r.inventory.users.user).toEqual({ active: 1, disabled: 1, unknown: 1 })
    expect(r.inventory.users.admin).toEqual({ active: 0, disabled: 1, unknown: 0 })
  })

  it('expiry: past denies, future does not, and both are counted', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', {}), user('u2', {})],
      dashboards: [dash('d1', { access: grant({ users: ['u1', 'u2'] }), restrictions: { revoke: [], expiry: { u1: PAST, u2: FUTURE } } })],
    }))
    const d = r.dashboards[0]!
    expect(d.viewers.total).toBe(1)
    expect(d.deniedBy).toEqual({ EXPIRED: 1 })
    expect(d.restrictions).toMatchObject({ expiryPast: 1, expiryFuture: 1 })
  })

  it('folder inheritance and a folder restriction', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', {}), user('u2', {})],
      folders: [{ id: 'root', data: { parentId: null, inheritPermissions: true, access: grant({ company: ['STTH'] }), restrictions: { revoke: ['u2'], expiry: {} } } }],
      dashboards: [dash('d1', {})],
    }))
    const d = r.dashboards[0]!
    expect(d.viewersBy).toEqual({ FOLDER_GRANT: 1 })
    expect(d.deniedBy).toEqual({ FOLDER_RESTRICTED: 1 })
    expect(d.grants.inheritingFolders).toBe(1)
    expect(d.restrictions.restrictingFolders).toBe(1)
  })

  it('archived dashboards are reported, but left out of per-user counts and highlights', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', {})],
      dashboards: [dash('d1', { isArchived: true, access: grant({ public: true }) }), dash('d2', {})],
    }))
    expect(r.inventory.dashboards).toMatchObject({ total: 2, active: 1, archived: 1 })
    expect(r.dashboards[0]!.viewers.total).toBe(1) // the server still opens it (C3)
    expect(r.perUser.user).toMatchObject({ users: 1, zero: 1, max: 0 })
    expect(r.highlights.noRoleUserViewer).toEqual(['D02'])
  })

  it('a dashboard nobody but admins can open', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('a', { role: 'admin' }), user('u1', {})],
      dashboards: [dash('d1', {})],
    }))
    expect(r.highlights.noNonAdminViewer).toEqual(['D01'])
    expect(r.dashboards[0]!.viewers).toEqual({ admin: 1, moderator: 0, user: 0, total: 1 })
  })
})

describe('data that cannot be decided is reported, not guessed', () => {
  it('an unknown role or malformed groups is UNDETERMINED for every dashboard', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', { role: 'superuser' }), user('u2', { groups: 'g1' }), user('u3', {})],
      dashboards: [dash('d1', { access: grant({ public: true }) }), dash('d2', { access: grant({ public: true }) })],
    }))
    expect(r.anomalies.usersUndecidable).toEqual({ role: 1, groups: 1 })
    expect(r.dashboards.map(d => d.undetermined)).toEqual([2, 2])
    expect(r.dashboards.map(d => d.viewers.total)).toEqual([1, 1])
    expect(r.inventory.users.invalidRole.active).toBe(1)
  })

  it('a grant field the server check throws on counts as undetermined, not allow or deny', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', {})],
      dashboards: [dash('d1', { access: { direct: { users: 7, groups: [] }, company: [] } })],
    }))
    expect(r.anomalies.malformedAccessFields.dashboards).toBe(1)
    expect(r.anomalies.decisionThrew).toBe(1)
    expect(r.dashboards[0]!.undetermined).toBe(1)
    expect(r.dashboards[0]!.viewers.total).toBe(0)
    expect(r.dashboards[0]!.deniedBy).toEqual({})
  })

  it('a string where a list belongs is flagged — the server matches it by substring', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', {})],
      folders: [{ id: 'root', data: { parentId: null, access: { direct: 'x' } } }],
      dashboards: [dash('d1', { access: { direct: { users: 'u1-and-more', groups: [] }, company: [] } })],
    }))
    expect(r.anomalies.malformedAccessFields).toEqual({ dashboards: 1, folders: 1 })
    // Reported as the server answers today, with the anomaly beside it
    expect(r.dashboards[0]!.viewers.total).toBe(1)
  })

  it('grants naming users or groups that do not exist', () => {
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('u1', { groups: ['gone'] })],
      dashboards: [dash('d1', { access: grant({ users: ['ghost'], groups: ['gone'] }) })],
    }))
    expect(r.anomalies).toMatchObject({ grantsToMissingUsers: 1, grantsToMissingGroups: 1, userGroupsMissing: 1 })
  })
})

describe('folder integrity on malformed trees — no infinite loop', () => {
  it('self-parent, long cycle, missing parent, depth and subtrees', () => {
    const f = (id: string, parentId: string | null, extra: Record<string, unknown> = {}) => ({ id, data: { parentId, ...extra } })
    const r = analyzeEffectiveAccess(snapshot({
      users: [user('m1', { role: 'moderator' }), user('m2', { role: 'user' }), user('m3', { role: 'moderator', isActive: false })],
      folders: [
        f('r', null, { assignedModerators: ['m1', 'ghost'] }),
        f('a', 'r', { assignedModerators: ['m1'] }),
        f('b', 'a', { assignedModerators: ['m2', 'm3'] }),
        f('c', 'b'),
        f('self', 'self'),
        f('x', 'y'), f('y', 'z'), f('z', 'x'),
        f('below', 'x'),
        f('lost', 'nowhere', { isActive: false }),
      ],
      dashboards: [dash('d1', { folderId: 'c' }), dash('d2', { folderId: 'below' }), dash('d3', { folderId: '' }), dash('d4', { folderId: 'nope' })],
    }))
    const i = r.folders
    expect(i.selfParent).toEqual(['F07'])
    expect(i.onCycle.length).toBe(4) // self, x, y, z
    expect(i.aboveCycle).toBe(1) // below
    expect(i.missingParent).toEqual(['F05'])
    expect(i.depth).toEqual({ max: 4, histogram: { 1: 1, 2: 1, 3: 1, 4: 1 }, undetermined: 6 })
    expect(i.subtrees).toEqual([{ root: 'F06', folders: 4, dashboards: 1, height: 4 }])
    expect(i.dashboardsWithoutFolder).toBe(1)
    expect(i.dashboardsInMissingFolder).toBe(1)
    expect(i.inactive).toBe(1)
    expect(i.moderators).toEqual({ assignments: 5, missingUser: 1, notModeratorRole: { user: 1 }, notActive: 1, redundant: 1 })
    expect(r.dashboards.find(d => d.label === 'D02')!.folder).toBe('cycle')
  })
})

describe('privacy of the output', () => {
  it('the report and its text name no user id, email, embed URL or token — only labels unless ids are asked for', () => {
    const snap = snapshot({
      users: [user('uid_secret_1', { email: 'person@gmail.com' })],
      folders: [{ id: 'folder_secret', data: { parentId: null, name: 'Finance Secret' } }],
      dashboards: [dash('dash_secret', { folderId: 'folder_secret', lookerEmbedUrl: 'https://lookerstudio.google.com/embed/reporting/xyz', access: grant({ users: ['uid_secret_1'] }) })],
    })
    const r = analyzeEffectiveAccess(snap)
    const text = JSON.stringify(r) + formatReport(r, { target: 'test', reads: 3 })
    for (const s of ['uid_secret_1', 'person@gmail.com', 'lookerstudio', 'dash_secret', 'folder_secret', 'Finance Secret']) {
      expect(text).not.toContain(s)
    }
    // --ids shows dashboard and folder ids, still never a user id
    const withIds = JSON.stringify(analyzeEffectiveAccess(snap, { showIds: true }))
    expect(withIds).toContain('dash_secret')
    expect(withIds).not.toContain('uid_secret_1')
  })
})
