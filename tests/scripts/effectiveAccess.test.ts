/**
 * The effective-access analysis (P0-1 PR-0c) on synthetic data only.
 *
 * Part 1 runs the PR-0b access-matrix fixture through the audit and checks
 * every count against the fixture's own per-layer expectations. Part 2 covers
 * account status, duplicate grants, archive and folder shapes. Part 3 holds
 * one regression block per finding of review round 1 (F1–F6), each built so
 * it failed on the PR head before the fix (5fcf6ca). Every block also checks
 * the invariants: every user × dashboard cell is counted exactly once.
 */

import { describe, it, expect } from 'vitest'
import { analyzeEffectiveAccess, type AccessReport, type AuditSnapshot, type CompareCell } from '../../scripts/audit/effectiveAccess'
import { formatReport, type ReportMeta } from '../../scripts/audit/formatReport'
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
const META: ReportMeta = {
  target: 'test',
  startedAt: '2026-12-24T00:00:00.000Z',
  finishedAt: '2026-12-24T00:00:01.000Z',
  reads: { queries: 4, documentsReturned: 3, estimatedBilledReads: 4, readAt: {} },
}

// ─── Invariants, used by every block below ───────────────────────────────

/** Every user lands in exactly one bucket per dashboard, and every compare cell is counted. */
function expectInvariants(r: AccessReport, users: number) {
  for (const d of r.dashboards) {
    const denied = Object.values(d.deniedBy).reduce((a, b) => a + (b ?? 0), 0)
    const notActive = Object.values(d.notActive).reduce((a, o) => a + o.allowed + o.denied + o.undetermined, 0)
    expect(d.strictViewers.total + denied + d.undetermined + notActive, `${d.label} buckets`).toBe(users)
    expect(d.strictViewers.admin + d.strictViewers.moderator + d.strictViewers.user + d.strictViewers.otherRole).toBe(d.strictViewers.total)
    expect(Object.values(d.strictViewersBy).reduce((a, b) => a + (b ?? 0), 0)).toBe(d.strictViewers.total)
  }
  const cells = Object.values(r.clientVsServer.cells).reduce((a, b) => a + b, 0)
  expect(cells, 'client/server cells').toBe(r.clientVsServer.expectedCells)
  const active = Object.values(r.inventory.users).reduce((a, s) => a + s.active, 0)
  expect(r.clientVsServer.expectedCells).toBe(active * r.inventory.dashboards.active)
  const perUser = Object.values(r.perUser).reduce((a, s) => a + s.users + s.incomplete, 0)
  expect(perUser, 'per-user buckets').toBe(active)
}

// ─── Part 1: the PR-0b fixture as a snapshot ─────────────────────────────

function matrixSnapshot(): AuditSnapshot {
  return {
    users: PRINCIPAL_IDS.map(p => {
      const { uid, ...rest } = principals[p]
      return { id: uid, data: { ...rest, isActive: true } }
    }),
    groups: [{ id: 'g_fin', data: {} }],
    folders: matrixFolders.map(({ id, ...rest }) => ({ id, data: { ...rest, isActive: true } })),
    dashboards: matrixDashboards.map(({ id, expected: _e, covers: _c, changedFrom: _x, ...rest }) => ({ id, data: { ...rest, type: 'looker' } })),
  }
}

describe('audit over the PR-0b access-matrix fixture', () => {
  const report = analyzeEffectiveAccess(matrixSnapshot(), { showIds: true })
  const row = (id: string) => report.dashboards.find(r => r.id === id)!

  it('keeps the invariants', () => expectInvariants(report, PRINCIPAL_IDS.length))

  it.each(matrixDashboards.map(d => [d.id, d] as const))('%s: viewers match the fixture\'s server column', (_id, d) => {
    const expected = PRINCIPAL_IDS.filter(p => isAllowCode(d.expected.server[p]))
    const r = row(d.id)
    expect(r.strictViewers.total).toBe(expected.length)
    for (const role of ['admin', 'moderator', 'user'] as const) {
      expect(r.strictViewers[role]).toBe(expected.filter(p => principals[p].role === role).length)
    }
    for (const p of PRINCIPAL_IDS) {
      const code = d.expected.server[p]
      const bucket = isAllowCode(code) ? r.strictViewersBy : r.deniedBy
      expect((bucket as Record<string, number>)[code]).toBeGreaterThan(0)
    }
  })

  it('client vs server cells agree with the fixture\'s two columns (non-archived only)', () => {
    const expected: Record<CompareCell, number> = { 'ALLOW/ALLOW': 0, 'DENY/DENY': 0, 'ALLOW/DENY': 0, 'DENY/ALLOW': 0, 'HANG': 0, 'UNDETERMINED': 0 }
    for (const d of matrixDashboards.filter(x => !x.isArchived)) {
      for (const p of PRINCIPAL_IDS) {
        const c = d.expected.client[p]
        const s = isAllowCode(d.expected.server[p]) ? 'ALLOW' : 'DENY'
        const cell: CompareCell = c === 'hangs' ? 'HANG' : `${c ? 'ALLOW' : 'DENY'}/${s}`
        expected[cell]++
      }
    }
    expect(report.clientVsServer.cells).toEqual(expected)
    expect(report.clientVsServer.cells.HANG).toBe(2)
  })

  it('a revoked admin is denied, not counted from the admin listing', () => {
    expect(row('d_revoked').strictViewers.admin).toBe(0)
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
    expect(f.depth.max).toBe(4)
    expect(f.depth.undetermined).toBe(3)
    expect(f.subtrees[0]).toEqual({ root: 'f_root', folders: 4, dashboards: 3, height: 4 })
    expect(f.dashboardsInMissingFolder).toBe(1)
    expect(row('d_missing_folder').folder).toBe('missing')
    expect(row('d_orphan_parent').folder).toBe('missing-ancestor')
  })

  it('well-formed fixture data raises no anomaly', () => {
    expect(report.anomalies.malformed).toEqual({ users: {}, dashboards: {}, folders: {} })
    expect(report.anomalies.decisionThrew).toBe(0)
  })
})

// ─── Synthetic helpers ───────────────────────────────────────────────────

const user = (id: string, data: Record<string, unknown> = {}): RawDoc => ({ id, data: { role: 'user', isActive: true, company: 'STTH', groups: [], ...data } })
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

function run(over: Partial<AuditSnapshot>, opts?: { showIds?: boolean }) {
  const snap = snapshot(over)
  const r = analyzeEffectiveAccess(snap, opts)
  expectInvariants(r, snap.users.length)
  return r
}

// ─── Part 2: counting ────────────────────────────────────────────────────

describe('counting', () => {
  it('a user reached by several grants is counted once', () => {
    const r = run({
      users: [user('u1', { groups: ['g1'] })],
      folders: [{ id: 'root', data: { parentId: null, inheritPermissions: true, access: grant({ users: ['u1'] }) } }],
      dashboards: [dash('d1', { access: grant({ users: ['u1'], groups: ['g1'], company: ['STTH'], public: true }) })],
    })
    expect(r.dashboards[0]!.strictViewers.total).toBe(1)
    expect(r.dashboards[0]!.strictViewersBy).toEqual({ DASHBOARD_GRANT: 1 })
    expect(r.perUser.user).toMatchObject({ users: 1, min: 1, max: 1, incomplete: 0 })
  })

  it('disabled and status-missing accounts are counted apart, not as viewers', () => {
    const r = run({
      users: [user('on'), user('off', { isActive: false }), user('legacy', { isActive: undefined }), user('adminoff', { role: 'admin', isActive: false })],
      dashboards: [dash('d1', { access: grant({ public: true }) })],
    })
    const d = r.dashboards[0]!
    expect(d.strictViewers.total).toBe(1)
    expect(d.notActive.disabled).toEqual({ allowed: 2, denied: 0, undetermined: 0 })
    expect(d.notActive.missing).toEqual({ allowed: 1, denied: 0, undetermined: 0 })
    expect(r.inventory.users.user).toMatchObject({ active: 1, disabled: 1, missing: 1 })
  })

  it('expiry: past denies, future does not, and both are counted', () => {
    const r = run({
      users: [user('u1'), user('u2')],
      dashboards: [dash('d1', { access: grant({ users: ['u1', 'u2'] }), restrictions: { revoke: [], expiry: { u1: PAST, u2: FUTURE } } })],
    })
    const d = r.dashboards[0]!
    expect(d.strictViewers.total).toBe(1)
    expect(d.deniedBy).toEqual({ EXPIRED: 1 })
    expect(d.restrictions.expiry).toEqual({ past: 1, future: 1, invalid: 0 })
  })

  it('folder inheritance and a folder restriction', () => {
    const r = run({
      users: [user('u1'), user('u2')],
      folders: [{ id: 'root', data: { parentId: null, inheritPermissions: true, access: grant({ company: ['STTH'] }), restrictions: { revoke: ['u2'], expiry: {} } } }],
      dashboards: [dash('d1', {})],
    })
    const d = r.dashboards[0]!
    expect(d.strictViewersBy).toEqual({ FOLDER_GRANT: 1 })
    expect(d.deniedBy).toEqual({ FOLDER_RESTRICTED: 1 })
    expect(d.grants.inheritingFolders).toBe(1)
    expect(d.restrictions.restrictingFolders).toBe(1)
  })

  it('archived dashboards are reported, but left out of per-user counts and highlights', () => {
    const r = run({
      users: [user('u1')],
      dashboards: [dash('d1', { isArchived: true, access: grant({ public: true }) }), dash('d2', {})],
    })
    expect(r.inventory.dashboards).toMatchObject({ total: 2, active: 1, archived: 1 })
    expect(r.dashboards[0]!.strictViewers.total).toBe(1)
    expect(r.perUser.user).toMatchObject({ users: 1, zero: 1, max: 0 })
    expect(r.highlights.noStrictRoleUserViewer).toEqual(['D02'])
  })

  it('a dashboard nobody but admins can open', () => {
    const r = run({ users: [user('a', { role: 'admin' }), user('u1')], dashboards: [dash('d1', {})] })
    expect(r.highlights.noStrictNonAdminViewer).toEqual(['D01'])
    expect(r.dashboards[0]!.strictViewerStatus).toEqual({ nonAdmin: 'NO_VIEWERS', roleUser: 'NO_VIEWERS' })
  })

  it('grants naming users or groups that do not exist', () => {
    const r = run({
      users: [user('u1', { groups: ['gone'] })],
      dashboards: [dash('d1', { access: grant({ users: ['ghost'], groups: ['gone'] }) })],
    })
    expect(r.anomalies).toMatchObject({ grantsToMissingUsers: 1, grantsToMissingGroups: 1, userGroupsMissing: 1 })
  })
})

// ─── Part 3: review round 1 regressions ──────────────────────────────────

describe('F1 — undetermined is never reported as "no viewers"', () => {
  // users: 7 — the server's `users?.includes(uid)` throws on a number
  const throwing = { access: { direct: { users: 7, groups: [] }, company: [] } }

  it('a dashboard whose only non-admin cell threw is UNDETERMINED, not in "no non-admin viewer"', () => {
    const r = run({ users: [user('a', { role: 'admin' }), user('x')], dashboards: [dash('d1', throwing)] })
    const d = r.dashboards[0]!
    expect(d.undetermined).toBe(1)
    expect(d.strictViewerStatus).toEqual({ nonAdmin: 'UNDETERMINED', roleUser: 'UNDETERMINED' })
    expect(r.highlights.noStrictNonAdminViewer).toEqual([])
    expect(r.highlights.strictNonAdminViewerUndetermined).toEqual(['D01'])
    expect(r.highlights.strictRoleUserViewerUndetermined).toEqual(['D01'])
  })

  it('a user with an undetermined cell is "incomplete", not a user who opens nothing', () => {
    const r = run({ users: [user('x')], dashboards: [dash('d1', throwing), dash('d2', {})] })
    expect(r.perUser.user).toEqual({ users: 0, zero: 0, min: 0, median: 0, max: 0, incomplete: 1 })
  })

  it('undetermined compare cells are counted, not skipped', () => {
    const r = run({ users: [user('a', { role: 'admin' }), user('x')], dashboards: [dash('d1', throwing)] })
    expect(r.clientVsServer.cells.UNDETERMINED).toBe(1)
    expect(r.clientVsServer.expectedCells).toBe(2)
  })

  it('a viewer elsewhere still makes it HAS_VIEWERS even with an undetermined cell', () => {
    const r = run({
      users: [user('x'), user('y', { role: 'moderator', groups: 'g1' })],
      dashboards: [dash('d1', { access: grant({ users: ['x'], groups: ['g1'] }) })],
    })
    expect(r.dashboards[0]!.strictViewerStatus.nonAdmin).toBe('HAS_VIEWERS')
  })
})

describe('F2 — the client model follows the client on a string company', () => {
  const stringCompany = { access: { direct: { users: [], groups: [] }, company: 'STTH' } }

  it('client allows by substring, server refuses: ALLOW/DENY', () => {
    const r = run({ users: [user('x')], dashboards: [dash('d1', stringCompany)] })
    expect(r.clientVsServer.cells).toMatchObject({ 'ALLOW/DENY': 1, 'DENY/DENY': 0 })
    expect(r.clientVsServer.mismatchByServerCode).toEqual({ 'ALLOW/DENY:NO_GRANT': 1 })
    expect(r.anomalies.malformed.dashboards).toEqual({ access: 1 })
  })

  it('another company: both deny', () => {
    const r = run({ users: [user('x', { company: 'ORAY' })], dashboards: [dash('d1', stringCompany)] })
    expect(r.clientVsServer.cells['DENY/DENY']).toBe(1)
  })

  it('a malformed shape the model is not pinned against is UNDETERMINED', () => {
    const r = run({ users: [user('x')], dashboards: [dash('d1', { access: { direct: { users: 'x', groups: [] }, company: [] } })] })
    expect(r.clientVsServer.cells.UNDETERMINED).toBe(1)
  })
})

describe('F3 — malformed data is decided as the server decides, and flagged', () => {
  it('string assignedModerators, truthy inheritPermissions and a truthy non-boolean status', () => {
    const r = run({
      users: [user('m', { role: 'moderator', company: 'X' }), user('t', { isActive: 'yes' })],
      folders: [{ id: 'root', data: { parentId: null, assignedModerators: 'm', inheritPermissions: 'yes', access: grant({ company: ['STTH'] }) } }],
      dashboards: [dash('d1', {})],
    })
    const d = r.dashboards[0]!
    // The server: 'm'.includes('m') → moderator scope; 'yes' inherits the folder grant
    expect(d.strictViewersBy).toEqual({ MODERATOR_SCOPE: 1 })
    expect(d.grants.inheritingFolders).toBe(1)
    // isActive 'yes': not a viewer by policy, but the view decision does not read the status — counted apart
    expect(d.notActive.malformedTruthy).toEqual({ allowed: 1, denied: 0, undetermined: 0 })
    expect(d.decidedOnMalformedData).toBe(1)
    expect(r.anomalies.malformed.folders).toEqual({ assignedModerators: 1, inheritPermissions: 1 })
    expect(r.anomalies.malformed.users).toEqual({ isActive: 1 })
    expect(r.folders.moderators.unreadableFolders).toBe(1)
  })

  it('a falsy non-boolean status, a non-string parentId, a non-boolean isArchived, a non-boolean folder isActive', () => {
    const r = run({
      users: [user('z', { isActive: 0 })],
      folders: [{ id: 'root', data: { parentId: 5, isActive: 'no' } }],
      dashboards: [dash('d1', { isArchived: 'true', access: grant({ public: true }) })],
    })
    expect(r.dashboards[0]!.notActive.malformedFalsy.allowed).toBe(1)
    expect(r.inventory.users.user.malformedFalsy).toBe(1)
    expect(r.dashboards[0]!.archived).toBe(true)
    expect(r.anomalies.malformed).toEqual({ users: { isActive: 1 }, dashboards: { isArchived: 1 }, folders: { parentId: 1, isActive: 1 } })
    expect(r.folders.missingParent).toEqual(['F01'])
  })

  it('a role outside admin/moderator/user is decided as a user (as the server does) and flagged', () => {
    const r = run({ users: [user('s', { role: 'superuser' })], dashboards: [dash('d1', { access: grant({ public: true }) })] })
    expect(r.dashboards[0]!.strictViewers).toMatchObject({ otherRole: 1, total: 1 })
    expect(r.anomalies.malformed.users).toEqual({ role: 1 })
  })
})

describe('F4 — no stored free text reaches the output', () => {
  it('an unknown dashboard type is "unknown", never echoed, in text or JSON', () => {
    const r = run({ users: [user('x')], dashboards: [dash('d1', { type: 'someone@example.com' })] })
    const out = JSON.stringify(r) + formatReport(r, META)
    expect(out).not.toContain('someone@example.com')
    expect(r.inventory.dashboards.byType).toEqual({ unknown: 1 })
    expect(r.anomalies.malformed.dashboards).toEqual({ type: 1 })
  })

  it('no uid, email, embed URL, folder name or free text — labels only unless ids are asked for', () => {
    const snap = snapshot({
      users: [user('uid_secret_1', { email: 'person@gmail.com', role: 'person2@gmail.com', company: 'Secret Co' })],
      folders: [{ id: 'folder_secret', data: { parentId: null, name: 'Finance Secret' } }],
      dashboards: [dash('dash_secret', { folderId: 'folder_secret', lookerEmbedUrl: 'https://lookerstudio.google.com/embed/reporting/xyz', access: grant({ users: ['uid_secret_1'] }), restrictions: { revoke: [], expiry: { uid_secret_1: 'not a date' } } })],
    })
    const r = analyzeEffectiveAccess(snap)
    const text = JSON.stringify(r) + formatReport(r, META)
    for (const s of ['uid_secret_1', 'person@gmail.com', 'person2@gmail.com', 'Secret Co', 'lookerstudio', 'dash_secret', 'folder_secret', 'Finance Secret', 'not a date']) {
      expect(text).not.toContain(s)
    }
    const withIds = JSON.stringify(analyzeEffectiveAccess(snap, { showIds: true }))
    expect(withIds).toContain('dash_secret')
    expect(withIds).not.toContain('uid_secret_1')
  })
})

describe('F5 — an unreadable expiry is invalid, not "still to come"', () => {
  it('past, future, invalid and empty values are told apart', () => {
    const r = run({
      users: [user('a'), user('b'), user('c'), user('d')],
      dashboards: [dash('d1', { access: grant({ users: ['a', 'b', 'c', 'd'] }), restrictions: { revoke: [], expiry: { a: PAST, b: FUTURE, c: 'invalid', d: null } } })],
    })
    const d = r.dashboards[0]!
    expect(d.restrictions.expiry).toEqual({ past: 1, future: 1, invalid: 1 })
    expect(r.anomalies.malformed.dashboards).toEqual({ expiry: 1 })
    // The server reads an unreadable expiry as no expiry: c keeps access
    expect(d.strictViewers.total).toBe(3)
  })

  it('an invalid expiry on a folder is flagged too', () => {
    const r = run({ folders: [{ id: 'root', data: { parentId: null, restrictions: { revoke: [], expiry: { u: 'soon' } } } }] })
    expect(r.anomalies.malformed.folders).toEqual({ expiry: 1 })
  })
})

describe('F6 — a folder is never its own ancestor', () => {
  const f = (id: string, parentId: string | null, mods?: string[]) => ({ id, data: { parentId, ...(mods ? { assignedModerators: mods } : {}) } })

  it('self-parent with one moderator: not redundant, redundancy undetermined', () => {
    const r = run({ users: [user('m', { role: 'moderator' })], folders: [f('s', 's', ['m'])] })
    expect(r.folders.moderators).toMatchObject({ assignments: 1, redundant: 0, redundancyUndetermined: 1 })
  })

  it('a multi-folder cycle: undetermined for folders on it', () => {
    const r = run({ users: [user('m', { role: 'moderator' })], folders: [f('a', 'b', ['m']), f('b', 'a', ['m'])] })
    expect(r.folders.moderators).toMatchObject({ assignments: 2, redundant: 0, redundancyUndetermined: 2 })
  })

  it('below a cycle: real ancestors are still compared', () => {
    const r = run({ users: [user('m', { role: 'moderator' })], folders: [f('x', 'a', ['m']), f('a', 'b', ['m']), f('b', 'a')] })
    expect(r.folders.moderators).toMatchObject({ redundant: 1, redundancyUndetermined: 1 })
  })

  it('an ordinary tree: a nested repeat is redundant', () => {
    const r = run({ users: [user('m', { role: 'moderator' })], folders: [f('root', null, ['m']), f('c', 'root', ['m'])] })
    expect(r.folders.moderators).toMatchObject({ redundant: 1, redundancyUndetermined: 0 })
  })
})

describe('folder integrity on malformed trees — no infinite loop', () => {
  it('self-parent, long cycle, missing parent, depth and subtrees', () => {
    const f = (id: string, parentId: string | null, extra: Record<string, unknown> = {}) => ({ id, data: { parentId, ...extra } })
    const r = run({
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
    })
    const i = r.folders
    expect(i.selfParent).toEqual(['F07'])
    expect(i.onCycle.length).toBe(4)
    expect(i.belowCycle).toBe(1)
    expect(i.missingParent).toEqual(['F05'])
    expect(i.depth).toEqual({ max: 4, histogram: { 1: 1, 2: 1, 3: 1, 4: 1 }, undetermined: 6 })
    expect(i.subtrees).toEqual([{ root: 'F06', folders: 4, dashboards: 1, height: 4 }])
    expect(i.dashboardsWithoutFolder).toBe(1)
    expect(i.dashboardsInMissingFolder).toBe(1)
    expect(i.inactive).toBe(1)
    expect(i.moderators).toEqual({ assignments: 5, missingUser: 1, notModeratorRole: { user: 1 }, notActive: 1, redundant: 1, redundancyUndetermined: 0, unreadableFolders: 0 })
    expect(r.dashboards.find(d => d.label === 'D02')!.folder).toBe('cycle')
  })
})

describe('F9 — malformed-status accounts the view decision allows are shown beside the strict counts', () => {
  it('a public dashboard opened only by an isActive: "yes" user', () => {
    const r = run({ users: [user('u', { isActive: 'yes' })], dashboards: [dash('d1', { access: grant({ public: true }) })] })
    const d = r.dashboards[0]!
    // Strict metrics keep their meaning…
    expect(d.strictViewers.total).toBe(0)
    expect(d.strictViewerStatus).toEqual({ nonAdmin: 'NO_VIEWERS', roleUser: 'NO_VIEWERS' })
    expect(r.highlights.noStrictNonAdminViewer).toEqual(['D01'])
    // …and what the view decision allows the malformed status is reported beside them
    expect(d.malformedStatusAllowed).toEqual({ admin: 0, moderator: 0, user: 1, otherRole: 0, total: 1 })
    expect(r.highlights.onlyMalformedStatusNonAdminAccess).toEqual(['D01'])
    expect(r.highlights.onlyMalformedStatusRoleUserAccess).toEqual(['D01'])
    expect(r.malformedStatusAccess).toEqual({
      accounts: { admin: 0, moderator: 0, user: 1, otherRole: 0 },
      allowedCells: { admin: 0, moderator: 0, user: 1, otherRole: 0 },
      dashboards: 1,
    })
    const text = formatReport(r, META)
    expect(text).toMatch(/the view decision allows a malformed-status non-admin account: 1 D01/)
    // The text says which routes refuse it, and does not claim to know what is deployed
    expect(text).toMatch(/since PR-1a only isActive === true gets in; without PR-1a they refuse only on !isActive/)
    expect(text).toMatch(/cannot tell which version is deployed/)
    expect(text).toMatch(/Non-archived dashboard cells the view decision allows them: user 1 · dashboards reached: 1/)
  })

  it('by role: a malformed-status moderator is non-admin access but not role-user access', () => {
    const r = run({ users: [user('m', { role: 'moderator', isActive: 1 })], dashboards: [dash('d1', { access: grant({ public: true }) })] })
    expect(r.highlights.onlyMalformedStatusNonAdminAccess).toEqual(['D01'])
    expect(r.highlights.onlyMalformedStatusRoleUserAccess).toEqual([])
    expect(r.malformedStatusAccess.accounts.moderator).toBe(1)
  })

  it('not listed when a strict viewer exists, nor when the server refuses the account', () => {
    const r = run({
      users: [user('ok'), user('y', { isActive: 'yes' })],
      dashboards: [dash('d1', { access: grant({ public: true }) }), dash('d2', { access: grant({ users: ['ok'] }) })],
    })
    expect(r.highlights.onlyMalformedStatusNonAdminAccess).toEqual([])
    expect(r.dashboards[1]!.malformedStatusAllowed.total).toBe(0)
    expect(r.malformedStatusAccess.dashboards).toBe(1)
  })

  it('archived dashboards stay out of the malformed-status highlights and cell counts', () => {
    const r = run({ users: [user('y', { isActive: 'yes' })], dashboards: [dash('d1', { isArchived: true, access: grant({ public: true }) })] })
    expect(r.dashboards[0]!.malformedStatusAllowed.user).toBe(1)
    expect(r.malformedStatusAccess).toMatchObject({ allowedCells: { user: 0 }, dashboards: 0 })
    expect(r.highlights.onlyMalformedStatusNonAdminAccess).toEqual([])
  })
})

describe('F10 — depth follows structure, not the server walk', () => {
  const f = (id: string, parentId: unknown) => ({ id, data: { parentId } })

  /** histogram + undetermined = all folders; subtree folders = folders with a known depth */
  function expectDepthConsistent(r: AccessReport) {
    const known = Object.values(r.folders.depth.histogram).reduce((a, b) => a + b, 0)
    expect(known + r.folders.depth.undetermined).toBe(r.folders.total)
    expect(r.folders.subtrees.reduce((a, s) => a + s.folders, 0)).toBe(known)
    expect(r.folders.subtrees.length).toBe(r.folders.roots)
    const heights = r.folders.subtrees.map(s => s.height)
    expect(r.folders.depth.max).toBe(heights.length ? Math.max(...heights) : null)
  }

  it.each([[false], [0], [5], [{ id: 'x' }], [['a']], [true]])('parentId %j: missing parent, no depth for it or its descendants', (bad) => {
    const r = run({ folders: [f('a', bad), f('b', 'a'), f('c', 'b')], dashboards: [dash('d1', { folderId: 'c' })] })
    expect(r.folders.missingParent).toEqual(['F01'])
    expect(r.folders.roots).toBe(0)
    expect(r.folders.depth).toEqual({ max: null, histogram: {}, undetermined: 3 })
    expect(r.folders.subtrees).toEqual([])
    expect(r.anomalies.malformed.folders).toEqual({ parentId: 1 })
    expect(r.dashboards[0]!.folder).toBe('malformed-ancestor')
    expectDepthConsistent(r)
  })

  it('null, undefined and "" are roots, beside a malformed sibling tree', () => {
    const r = run({ folders: [f('r1', null), f('r2', undefined), f('r3', ''), f('k', 'r1'), f('bad', false), f('under', 'bad')] })
    expect(r.folders.roots).toBe(3)
    expect(r.folders.depth).toEqual({ max: 2, histogram: { 1: 3, 2: 1 }, undetermined: 2 })
    expectDepthConsistent(r)
  })

  it('the server walk is unchanged: a false parentId still ends its walk like a root for access', () => {
    const r = run({
      users: [user('u1')],
      folders: [{ id: 'root', data: { parentId: false, inheritPermissions: true, access: grant({ users: ['u1'] }) } }],
      dashboards: [dash('d1', {})],
    })
    expect(r.dashboards[0]!.strictViewersBy).toEqual({ FOLDER_GRANT: 1 })
    expect(r.dashboards[0]!.folder).toBe('malformed-ancestor')
  })

  it('stays consistent on the fixture and on cycles', () => {
    expectDepthConsistent(analyzeEffectiveAccess(matrixSnapshot()))
    expectDepthConsistent(run({ folders: [f('a', 'b'), f('b', 'a'), f('s', 's'), f('r', null), f('x', 'r')] }))
  })
})
