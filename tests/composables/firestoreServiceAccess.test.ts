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
})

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
