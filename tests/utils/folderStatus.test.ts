import { describe, it, expect } from 'vitest'
import { FOLDER_STATUS_LABELS, folderStatus, matchesFolderStatus } from '../../app/utils/folderStatus'

/** What Firestore can hold in `isActive`, and what the folders page must make of it */
const FOLDERS: { id: string; isActive?: unknown; status: string }[] = [
  { id: 'true', isActive: true, status: 'active' },
  { id: 'false', isActive: false, status: 'inactive' },
  { id: 'missing', status: 'active' },
  { id: 'null', isActive: null, status: 'invalid' },
  { id: 'string-false', isActive: 'false', status: 'invalid' },
  { id: 'string-true', isActive: 'true', status: 'invalid' },
  { id: 'string-empty', isActive: '', status: 'invalid' },
  { id: 'zero', isActive: 0, status: 'invalid' },
  { id: 'one', isActive: 1, status: 'invalid' },
  { id: 'object', isActive: {}, status: 'invalid' },
  { id: 'array', isActive: [], status: 'invalid' },
]

const idsFor = (filter: Parameters<typeof matchesFolderStatus>[1]) =>
  FOLDERS.filter(f => matchesFolderStatus(f, filter)).map(f => f.id)

describe('folderStatus', () => {
  it.each(FOLDERS)('$id → $status', ({ status, ...folder }) => {
    expect(folderStatus(folder)).toBe(status)
  })

  it('gives each status its own label', () => {
    expect(FOLDER_STATUS_LABELS).toEqual({ active: 'เปิดใช้งาน', inactive: 'ปิดใช้งาน', invalid: 'ข้อมูลผิดปกติ' })
  })

  it('does not change the folder it reads', () => {
    const folder = Object.freeze({ isActive: 'false' })
    folderStatus(folder)
    expect(folder).toEqual({ isActive: 'false' })
  })
})

describe('matchesFolderStatus over a mixed list', () => {
  it('all: shows every folder, bad data included', () => {
    expect(idsFor(null)).toEqual(FOLDERS.map(f => f.id))
  })

  it('active: true and missing, nothing else', () => {
    expect(idsFor('active')).toEqual(['true', 'missing'])
  })

  it('inactive: false only', () => {
    expect(idsFor('inactive')).toEqual(['false'])
  })

  it('the filter always agrees with the badge', () => {
    for (const f of FOLDERS) {
      for (const s of ['active', 'inactive', 'invalid'] as const) {
        expect(matchesFolderStatus(f, s)).toBe(folderStatus(f) === s)
      }
    }
  })
})
