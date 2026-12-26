/**
 * The access-matrix fixture against today's client check (A10, C2).
 *
 * `FirestoreService.canAccessDashboard` runs the browser's own `checkAccess`,
 * which PR-0b leaves alone. This pins what it answers now — including where it
 * disagrees with the server (no folder inheritance, no folder restrictions,
 * an admin let past a revoke) — so the switch to the shared module in PR-3b
 * shows up as a reviewed change to `expected.client`, not a silent one.
 *
 * Firestore is replaced by an in-memory read of the fixture; nothing here
 * touches a network or an emulator.
 */

import { describe, it, expect, vi, beforeAll } from 'vitest'
import {
  PRINCIPAL_IDS,
  dashboards,
  folders,
  principals,
} from '../fixtures/accessMatrix'
import { canOpenEmbed, isArchiveBlocked } from '../../shared/utils/dashboardAccess'
import { clientViewModel } from '../../scripts/audit/clientModel'

interface FakeRef { path: string }

const docs = new Map<string, Record<string, unknown>>()

vi.mock('firebase/firestore', () => {
  class Timestamp {
    toDate() { return new Date(0) }
  }
  const snap = (path: string) => {
    const data = docs.get(path)
    return { id: path.split('/').pop(), exists: () => data !== undefined, data: () => data }
  }
  return {
    Timestamp,
    doc: (_db: unknown, col: string, id: string): FakeRef => ({ path: `${col}/${id}` }),
    collection: (_db: unknown, col: string): FakeRef => ({ path: col }),
    query: (ref: FakeRef) => ref,
    where: () => ({}),
    orderBy: () => ({}),
    limit: () => ({}),
    getDoc: async (ref: FakeRef) => snap(ref.path),
    getDocs: async (ref: FakeRef) => ({
      docs: [...docs.keys()]
        .filter(k => k.startsWith(`${ref.path}/`))
        .map(k => ({ id: k.split('/').pop(), data: () => docs.get(k) })),
    }),
    setDoc: vi.fn(),
    updateDoc: vi.fn(),
    deleteDoc: vi.fn(),
  }
})

// Only the write paths use it, and plain Vitest has no `~` alias to resolve it.
vi.mock('~/utils/expiryWrite', () => ({ toExpiryTimestamps: vi.fn() }))

vi.stubGlobal('useNuxtApp', () => ({ $firebase: { db: {} } }))

const { FirestoreService } = await import('../../app/composables/useFirestoreService')

beforeAll(() => {
  for (const p of PRINCIPAL_IDS) {
    const { uid, ...rest } = principals[p]
    docs.set(`users/${uid}`, { ...rest, isActive: true })
  }
  for (const { id, ...rest } of folders) docs.set(`folders/${id}`, { ...rest, isActive: true })
  for (const { id, expected: _expected, covers: _covers, changedFrom: _changed, ...rest } of dashboards) {
    docs.set(`dashboards/${id}`, rest)
  }
  for (const f of extraFolders) docs.set(`folders/${f.id}`, { ...f, isActive: true })
  docs.set(`dashboards/${extraDashboard.id}`, extraDashboard)
  for (const d of malformedDashboards) docs.set(`dashboards/${d.id}`, d)
})

// Malformed access fields (review F2). The client never asks Array.isArray:
// a string company is matched with String.includes. Only used by the model
// check below.
const malformedDashboards = [
  { id: 'd_str_company', folderId: 'f_other', access: { direct: { users: [], groups: [] }, company: 'STTH' } },
  { id: 'd_str_users', folderId: 'f_other', access: { direct: { users: 'user_oray', groups: [] }, company: [] } },
]

// A cycle with mod_in assigned inside it: the client meets the assignment
// before it repeats a folder, so it answers true rather than hanging — the
// server refuses with FOLDER_CYCLE. Only used by the model check below.
const extraFolders = [
  { id: 'f_cyc_m1', name: 'Cycle M1', parentId: 'f_cyc_m2', assignedModerators: ['mod_in'] },
  { id: 'f_cyc_m2', name: 'Cycle M2', parentId: 'f_cyc_m1' },
]
const extraDashboard = { id: 'd_cyc_mod', folderId: 'f_cyc_m1', access: { direct: { users: [], groups: [] }, company: [] } }

const cells = dashboards.flatMap(d => PRINCIPAL_IDS.map(p => ({ d, p, want: d.expected.client[p] })))

describe('access matrix — client canAccessDashboard (unchanged in PR-0b)', () => {
  const service = new FirestoreService()

  it.each(cells.filter(c => c.want !== 'hangs'))('$d.id × $p → $want', async ({ d, p, want }) => {
    expect(await service.canAccessDashboard(d.id, p)).toBe(want)
  })

  // KNOWN ISSUE — not run: the client's moderator folder walk has no cycle
  // guard and never returns. Listed so the count of known hangs is visible in
  // the output. These two must be turned into real, passing tests in PR-3b
  // (the client moves to the shared module), or sooner if the PR-0c audit
  // finds a folder cycle in real data.
  // Expected then: d_cycle × mod_in / mod_out → false (FOLDER_CYCLE).
  it.skip.each(cells.filter(c => c.want === 'hangs'))('$d.id × $p → hangs — KNOWN ISSUE, run for real in PR-3b (client walk loops on a cycle)', () => {})
})

// The audit (scripts/audit/clientModel.ts) predicts the client without
// running it. Every cell the client answers must match that prediction, and
// every cell it hangs on must be predicted as HANG — so the audit's
// client/server comparison reports the real client, not a guess.
describe('the audit\'s client model matches the real client', () => {
  const service = new FirestoreService()
  const allFolders = [...folders, ...extraFolders]

  it.each(cells.filter(c => c.want !== 'hangs'))('$d.id × $p', async ({ d, p }) => {
    const real = await service.canAccessDashboard(d.id, p)
    expect(clientViewModel(d, principals[p], allFolders)).toBe(real ? 'ALLOW' : 'DENY')
  })

  it.each(cells.filter(c => c.want === 'hangs'))('$d.id × $p is predicted as HANG (not run)', ({ d, p }) => {
    expect(clientViewModel(d, principals[p], allFolders)).toBe('HANG')
  })

  it('a cycle with the moderator assigned inside it: the client allows, no hang', async () => {
    expect(await service.canAccessDashboard('d_cyc_mod', 'mod_in')).toBe(true)
    expect(clientViewModel(extraDashboard, principals.mod_in, allFolders)).toBe('ALLOW')
    // mod_out is not on that cycle: the real client would loop
    expect(clientViewModel(extraDashboard, principals.mod_out, allFolders)).toBe('HANG')
  })
})

describe('the client model on malformed access fields (review F2)', () => {
  const service = new FirestoreService()
  const allFolders = [...folders, ...extraFolders]
  const strCompany = malformedDashboards[0]! as unknown as Parameters<typeof clientViewModel>[0]
  const strUsers = malformedDashboards[1]! as unknown as Parameters<typeof clientViewModel>[0]

  it('a string company: the real client allows a matching company by substring, and the model says so', async () => {
    expect(await service.canAccessDashboard('d_str_company', 'user_stth')).toBe(true)
    expect(clientViewModel(strCompany, principals.user_stth, allFolders)).toBe('ALLOW')
  })

  it('a string company: another company is denied by both', async () => {
    expect(await service.canAccessDashboard('d_str_company', 'user_oray')).toBe(false)
    expect(clientViewModel(strCompany, principals.user_oray, allFolders)).toBe('DENY')
  })

  it('a string company: a moderator in scope still allowed first, admin always', async () => {
    expect(await service.canAccessDashboard('d_str_company', 'mod_out')).toBe(true)
    expect(clientViewModel(strCompany, principals.mod_out, allFolders)).toBe('ALLOW')
    expect(clientViewModel(strCompany, principals.admin, allFolders)).toBe('ALLOW')
  })

  it('a shape the model is not pinned against is UNDETERMINED, whatever the client happens to answer', async () => {
    // The real client matches 'user_oray'.includes('user_oray'): true. The model does not guess.
    expect(await service.canAccessDashboard('d_str_users', 'user_oray')).toBe(true)
    expect(clientViewModel(strUsers, principals.user_oray, allFolders)).toBe('UNDETERMINED')
  })
})

/**
 * KNOWN LIMIT, not the wanted behaviour. /dashboard/view/{id} shows "archived"
 * when its own check (canAccessDashboard) allows and the archive blocks the
 * role. Where that check is wider than the server's, the notice reaches
 * someone the server refuses for another reason. The report stays closed: the
 * server decides. Both lists must become empty when the page moves to the shared
 * decision; until then a new cell in either is a regression.
 */
describe('the archived notice against the server\'s answer, every cell archived', () => {
  const service = new FirestoreService()

  // The page lets a revoked admin on to the report frame, never to the notice,
  // which is for other roles. The server refuses the embed.
  it('a revoked admin: allowed by the page, no notice, refused by the server', async () => {
    const revoked = dashboards.filter(d => d.expected.server.admin === 'ADMIN_REVOKED')
    expect(revoked.length).toBeGreaterThan(0)
    for (const d of revoked) {
      const archived = { ...d, isArchived: true }
      expect(await service.canAccessDashboard(d.id, 'admin')).toBe(true)
      expect(isArchiveBlocked(archived, principals.admin)).toBe(false)
      expect(canOpenEmbed(archived, principals.admin, folders).code).toBe('ADMIN_REVOKED')
    }
  })

  it('names each cell where the page says "archived" but access itself is refused', async () => {
    const wrongNotice: string[] = []
    // The other way round: inherited grants the page does not read. It says "no access".
    const missedNotice: string[] = []
    for (const { d, p, want } of cells) {
      if (want === 'hangs') continue // the client's walk loops; it answers nothing
      const archived = { ...d, isArchived: true }
      const notice = await service.canAccessDashboard(d.id, p) && isArchiveBlocked(archived, principals[p])
      const server = canOpenEmbed(archived, principals[p], folders)
      const cell = `${d.id} × ${p}: ${server.code}`
      if (notice && server.code !== 'ARCHIVED') wrongNotice.push(cell)
      if (!notice && server.code === 'ARCHIVED') missedNotice.push(cell)
      if (notice) expect(server.allowed).toBe(false)
    }
    expect(wrongNotice).toEqual([
      'd_folder_restricted × user_stth: FOLDER_RESTRICTED',
      'd_folder_restricted × user_grp: FOLDER_RESTRICTED',
      'd_cycle × user_stth: FOLDER_CYCLE',
    ])
    expect(missedNotice).toEqual([
      'd_inherited × mod_in: ARCHIVED',
      'd_inherited × mod_out: ARCHIVED',
      'd_inherited × user_stth: ARCHIVED',
      'd_inherited × user_grp: ARCHIVED',
      'd_inherited_deep × mod_in: ARCHIVED',
      'd_inherited_deep × mod_out: ARCHIVED',
      'd_inherited_deep × user_stth: ARCHIVED',
      'd_inherited_deep × user_grp: ARCHIVED',
      'd_orphan_parent × user_oray: ARCHIVED',
    ])
  })
})
