/**
 * Tests for app/utils/csv.ts and app/utils/accessExport.ts
 *
 * The dashboard-access file is what a tool admin holds up against the PIC
 * sheet, so it has to name exactly the people who can open the dashboard —
 * pinned below against the server's own check, not just the page's bar.
 */

import { describe, it, expect } from 'vitest'
import { toCsv, csvDateStamp, fileNamePart } from '../../app/utils/csv'
import { usersCsv, dashboardAccessCsv, allDashboardsAccessCsv } from '../../app/utils/accessExport'
import { buildAccessEntries } from '../../app/utils/effectiveAccess'
import { checkDashboardAccess } from '../../shared/utils/dashboardAccess'
import { isExpired } from '../../shared/utils/dates'
import type { AccessControl, AccessRestrictions, User } from '~/types/dashboard'

/** Parse what toCsv wrote back into rows — every cell is quoted. */
function parse(csv: string): string[][] {
  expect(csv.startsWith('﻿')).toBe(true)
  return csv.slice(1).split('\r\n').map((line) =>
    [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => (m[1] ?? '').replace(/""/g, '"')),
  )
}

describe('toCsv', () => {
  it('quotes every cell and doubles embedded quotes', () => {
    expect(toCsv(['a'], [['say "hi", ok']])).toBe('﻿"a"\r\n"say ""hi"", ok"')
  })

  it('defuses cells Excel would run as a formula', () => {
    const rows = parse(toCsv(['x'], [['=HYPERLINK("http://x")'], ['+1'], ['-1'], ['@SUM(A1)'], ['ปกติ']]))
    expect(rows.slice(1).map((r) => r[0])).toEqual([
      `'=HYPERLINK("http://x")`, `'+1`, `'-1`, `'@SUM(A1)`, 'ปกติ',
    ])
  })
})

describe('file names', () => {
  it('dates by the local calendar, not UTC', () => {
    expect(csvDateStamp(new Date(2026, 9, 6, 0, 30))).toBe('2026-10-06')
  })

  it('strips characters Windows rejects', () => {
    expect(fileNamePart('Hotline / ติดตั้ง: "Q4"')).toBe('Hotline - ติดตั้ง- -Q4-')
    expect(fileNamePart('   ')).toBe('dashboard')
  })
})

const groups = [
  { id: 'hotline', name: 'Hotline' },
  { id: 'lead', name: 'Lead' },
]

type TestUser = Pick<User, 'uid' | 'firstName' | 'lastName' | 'email' | 'company' | 'groups' | 'isActive' | 'role'>

const users: TestUser[] = [
  { uid: 'somchai', firstName: 'สมชาย', lastName: 'ใจดี', email: 'somchai@x.com', company: 'STSS', groups: [], isActive: true, role: 'user' },
  { uid: 'mana', firstName: 'มานะ', lastName: 'อดทน', email: 'mana@x.com', company: 'STEB', groups: ['hotline', 'lead', 'gone'], isActive: true, role: 'user' },
  // No name typed at invite — the name cells stay empty, the gmail still identifies them
  { uid: 'piti', email: 'piti@x.com', company: 'STPK', groups: [], isActive: true, role: 'user' },
  { uid: 'left', firstName: 'วิชัย', lastName: 'มั่นคง', email: 'wichai@x.com', company: 'STSS', groups: [], isActive: false, role: 'user' },
  { uid: 'mod', firstName: 'กุณฑลี', lastName: 'ชาญชัย', email: 'mod@x.com', company: 'STTH', groups: [], isActive: true, role: 'moderator' },
  { uid: 'mod2', firstName: 'ชูใจ', lastName: 'ศรีสุข', email: 'mod2@x.com', company: 'STTH', groups: [], isActive: true, role: 'moderator' },
  { uid: 'boss', firstName: 'แอดมิน', lastName: 'ระบบ', email: 'admin@x.com', company: 'STTH', groups: [], isActive: true, role: 'admin' },
]

describe('usersCsv', () => {
  it('writes ชื่อ นามสกุล บริษัท กลุ่ม gmail สถานะ, with group names and orphan ids dropped', () => {
    const rows = parse(usersCsv(users.slice(1, 4), groups))
    expect(rows).toEqual([
      ['ชื่อ', 'นามสกุล', 'บริษัท', 'กลุ่ม', 'gmail', 'สถานะ'],
      ['มานะ', 'อดทน', 'STEB', 'Hotline, Lead', 'mana@x.com', 'เปิดใช้งาน'],
      ['', '', 'STPK', '', 'piti@x.com', 'เปิดใช้งาน'],
      ['วิชัย', 'มั่นคง', 'STSS', '', 'wichai@x.com', 'ปิดใช้งาน'],
    ])
  })
})

// ─── Dashboard access ────────────────────────────────────────────────────

const folders = [
  {
    id: 'hotline', name: 'Hotline', parentId: 'ops',
    assignedModerators: ['mod'],
    inheritPermissions: false,
  },
  {
    id: 'ops', name: 'Ops', parentId: null,
    assignedModerators: ['mod2', 'somchai'],
    inheritPermissions: true,
    access: { direct: { users: ['piti'], groups: [] }, company: [] } as AccessControl,
    restrictions: { revoke: [], expiry: {} } as unknown as AccessRestrictions,
  },
]

function exportFor(access: AccessControl, restrictions: AccessRestrictions) {
  const nonAdmin = users.filter((u) => u.role !== 'admin')
  const entries = buildAccessEntries({
    permissions: { access, restrictions },
    users: nonAdmin,
    groups,
    inherited: folders
      .filter((f) => f.inheritPermissions && f.access)
      .map((f) => ({ name: f.name, access: f.access, restrictions: f.restrictions })),
    isExpiredFn: isExpired,
  })
  return parse(dashboardAccessCsv({ entries, users, groups, folderChain: folders }))
}

const scenarios: { name: string, access: AccessControl, restrictions: AccessRestrictions }[] = [
  {
    name: 'company + group grants',
    access: { direct: { users: [], groups: ['hotline'] }, company: ['STSS'] },
    restrictions: { revoke: [], expiry: {} },
  },
  {
    name: 'public',
    access: { public: true, direct: { users: [], groups: [] }, company: [] },
    restrictions: { revoke: [], expiry: {} },
  },
  {
    name: '"ทุกบริษัท" (ALL) only',
    access: { direct: { users: [], groups: [] }, company: ['ALL'] },
    restrictions: { revoke: [], expiry: {} },
  },
  {
    name: 'revoked moderator and expired grant',
    access: { direct: { users: ['mod', 'mana'], groups: [] }, company: [] },
    restrictions: { revoke: ['mod'], expiry: { mana: '2020-01-01T00:00:00.000Z' } } as unknown as AccessRestrictions,
  },
]

describe('dashboardAccessCsv', () => {
  it('lists each person once with every reason, admins and disabled accounts left out', () => {
    const rows = exportFor(scenarios[0]!.access, scenarios[0]!.restrictions)
    expect(rows[0]).toEqual(['ชื่อ', 'นามสกุล', 'บริษัท', 'กลุ่ม', 'gmail', 'role', 'ได้สิทธิ์ผ่าน'])
    const byEmail = Object.fromEntries(rows.slice(1).map((r) => [r[4], r]))

    expect(byEmail['somchai@x.com']).toEqual(['สมชาย', 'ใจดี', 'STSS', '', 'somchai@x.com', 'user', 'บริษัท STSS'])
    expect(byEmail['mana@x.com']).toEqual(['มานะ', 'อดทน', 'STEB', 'Hotline, Lead', 'mana@x.com', 'user', 'กลุ่ม Hotline'])
    expect(byEmail['piti@x.com']).toEqual(['', '', 'STPK', '', 'piti@x.com', 'user', 'โฟลเดอร์ Ops · สิทธิ์ตรง'])
    expect(byEmail['mod@x.com']?.slice(5)).toEqual(['moderator', 'ผู้ดูแลโฟลเดอร์ Hotline'])
    expect(byEmail['mod2@x.com']?.[6]).toBe('ผู้ดูแลโฟลเดอร์ Ops')
    expect(byEmail['wichai@x.com']).toBeUndefined()
    expect(byEmail['admin@x.com']).toBeUndefined()
  })

  it('does not call a user a folder moderator just because a folder names them', () => {
    const rows = exportFor(scenarios[0]!.access, scenarios[0]!.restrictions)
    expect(rows.find((r) => r[4] === 'somchai@x.com')?.[6]).not.toContain('ผู้ดูแลโฟลเดอร์')
  })

  it.each(scenarios)('names exactly who the server lets in — $name', ({ access, restrictions }) => {
    const exported = exportFor(access, restrictions).slice(1).map((r) => r[4]).sort()

    const dashboard = { folderId: 'hotline', access, restrictions }
    const allowed = users
      .filter((u) => u.isActive && u.role !== 'admin')
      .filter((u) => checkDashboardAccess(dashboard, { ...u, company: u.company ?? '' }, folders).allowed)
      .map((u) => u.email)
      .sort()

    expect(exported).toEqual(allowed)
  })
})

// ─── Every dashboard in one file ─────────────────────────────────────────

describe('allDashboardsAccessCsv', () => {
  const dashboards = scenarios.map((s, i) => ({
    id: `dash_${i}`,
    name: `แดชบอร์ด ${i}`,
    folderId: 'hotline',
    isArchived: false,
    access: s.access,
    restrictions: s.restrictions,
  }))

  const all = () => parse(allDashboardsAccessCsv({
    dashboards: [
      ...dashboards,
      { ...dashboards[0]!, id: 'dash_old', name: 'เก็บแล้ว', isArchived: true },
    ],
    folders,
    users,
    groups,
    isExpiredFn: isExpired,
  }))

  it('adds the dashboard id and name in front of the per-dashboard columns', () => {
    expect(all()[0]).toEqual(['แดชบอร์ด id', 'แดชบอร์ด', 'ชื่อ', 'นามสกุล', 'บริษัท', 'กลุ่ม', 'gmail', 'role', 'ได้สิทธิ์ผ่าน'])
  })

  it.each(scenarios.map((s, i) => ({ ...s, i })))(
    'writes the same rows as the dashboard\'s own 📥 — $name',
    ({ access, restrictions, i }) => {
      const own = exportFor(access, restrictions).slice(1)
      const mine = all().slice(1).filter((r) => r[0] === `dash_${i}`)
      expect(mine.map((r) => r.slice(2))).toEqual(own)
      expect(mine.every((r) => r[1] === `แดชบอร์ด ${i}`)).toBe(true)
    },
  )

  it('leaves archived dashboards out', () => {
    expect(all().some((r) => r[0] === 'dash_old')).toBe(false)
  })

  it('reads a dashboard with no access fields at all as granting nobody but its folder moderators', () => {
    const rows = parse(allDashboardsAccessCsv({
      dashboards: [{ id: 'bare', name: 'เก่า', folderId: 'hotline' }],
      folders,
      users,
      groups,
      isExpiredFn: isExpired,
    })).slice(1)
    // ปิติ comes in through Ops, which inherits; the two moderators manage the chain
    expect(rows.map((r) => r[6]).sort()).toEqual(['mod2@x.com', 'mod@x.com', 'piti@x.com'].sort())
  })

  it('stops at a folder that names itself as an ancestor', () => {
    const loop = [{ id: 'a', name: 'A', parentId: 'b' }, { id: 'b', name: 'B', parentId: 'a' }]
    expect(() => allDashboardsAccessCsv({
      dashboards: [{ id: 'd', name: 'd', folderId: 'a' }],
      folders: loop,
      users,
      groups,
      isExpiredFn: isExpired,
    })).not.toThrow()
  })
})
