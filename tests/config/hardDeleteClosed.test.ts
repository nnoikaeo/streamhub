/**
 * Hard delete of users, dashboards and folders stays closed (PR-A2): in
 * firestore.rules, in the app, and on the server.
 *
 * Reads source as text, so it catches a delete path coming back in a later PR.
 * Whether the rules behave as written is tested on the emulator
 * (tests/rules/hardDelete.rules.test.ts).
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { HARD_DELETE_CLOSED } from '../../app/utils/hardDelete'

const ROOT = resolve(__dirname, '../..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter(e => e.isFile() && /\.(ts|vue|mjs|js)$/.test(e.name))
    .map(e => relative(ROOT, join(e.parentPath, e.name)))
}

const stripComments = (s: string) =>
  s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1')

const app = sources('app').map(path => ({ path, code: stripComments(read(path)) }))
const server = sources('server').map(path => ({ path, code: stripComments(read(path)) }))
const matching = (files: typeof app, re: RegExp) => files.filter(f => re.test(f.code)).map(f => f.path)

it('covers exactly users, dashboards and folders', () => {
  expect([...HARD_DELETE_CLOSED].sort()).toEqual(['dashboards', 'folders', 'users'])
  // The scan below means nothing if it reads no files
  expect(app.length).toBeGreaterThan(50)
  expect(server.length).toBeGreaterThan(10)
})

describe('firestore.rules', () => {
  const rules = read('firestore.rules').replace(/\/\/.*$/gm, '')

  it.each([...HARD_DELETE_CLOSED])('%s: one match block, delete is `if false`, no blanket write', (col) => {
    const blocks = [...rules.matchAll(new RegExp(`match /${col}/\\{\\w+\\}\\s*\\{([^}]*)\\}`, 'g'))]
    expect(blocks).toHaveLength(1)
    expect(rules.match(new RegExp(`match /${col}\\b`, 'g'))).toHaveLength(1)
    const allows = [...blocks[0]![1]!.matchAll(/allow ([\w, ]+):\s*([^;]+);/g)]
      .map(m => ({ ops: m[1]!.split(',').map(o => o.trim()), condition: m[2]!.trim() }))
    expect(allows.filter(a => a.ops.includes('write'))).toEqual([])
    expect(allows.filter(a => a.ops.includes('delete'))).toEqual([{ ops: ['delete'], condition: 'if false' }])
  })

  it('no wildcard match could grant the delete a second time', () => {
    expect(rules).not.toMatch(/=\*\*/)
    // The only variable at collection level is {database}
    expect([...rules.matchAll(/match \/\{(\w+)/g)].map(m => m[1])).toEqual([])
    expect(rules).toMatch(/match \/databases\/\{database\}\/documents/)
  })
})

describe('app', () => {
  it('deleteDoc is used in one place, useAdminResource, behind the closed-collection check', () => {
    expect(matching(app, /\bdeleteDoc\b/)).toEqual(['app/composables/useAdminResource.ts'])
    const code = app.find(f => f.path === 'app/composables/useAdminResource.ts')!.code
    const fn = code.slice(code.indexOf('const delete_ ='))
    expect(fn.indexOf('isHardDeleteClosed(resourceName)')).toBeGreaterThan(-1)
    expect(fn.indexOf('isHardDeleteClosed(resourceName)')).toBeLessThan(fn.indexOf('deleteDoc('))
  })

  it('no batch or transaction in the client, so no delete can hide in one', () => {
    expect(matching(app, /\b(writeBatch|runTransaction)\b/)).toEqual([])
  })

  it('no named delete function, handler or event for the three', () => {
    expect(matching(app, /\b(delete|confirmDelete|handleDelete)(User|Dashboard|Folder)\b/)).toEqual([])
    expect(matching(app, /delete-(user|dashboard|folder)\b/)).toEqual([])
    expect(matching(app, /\b(planUserDeleteCascade|applyUserDeleteCascade)\b/)).toEqual([])
  })

  it.each([
    'app/pages/admin/users/index.vue',
    'app/pages/admin/dashboards/index.vue',
    'app/pages/admin/folders/index.vue',
  ])('%s passes no deleteFn and has no delete action, and says so', (page) => {
    const code = app.find(f => f.path === page)!.code
    expect(code).toContain('useAdminCrudPage<')
    expect(code).not.toMatch(/deleteFn|label: 'ลบ'|🗑️/)
    expect(code).toContain('<HardDeleteNotice')
  })

  it('Explorer (admin and moderator) has no delete button and says so', () => {
    const panel = app.find(f => f.path === 'app/components/admin/ExplorerContentsPanel.vue')!.code
    expect(panel).not.toMatch(/🗑️|title="ลบ"/)
    expect(panel).toContain('<HardDeleteNotice resource="explorer"')
  })
})

describe('folder isActive', () => {
  const page = app.find(f => f.path === 'app/pages/admin/folders/index.vue')!.code

  it('/admin/folders shows the status but has no switch', () => {
    expect(page).toContain('#cell-status')
    expect(page).not.toMatch(/isStatusColumn|toggle-active|ToggleActive|showToggleDialog/)
  })

  it('the badge and the filter both go through folderStatus, never the raw value', () => {
    expect(page).toContain('status: folderStatus(folder)')
    expect(page).toContain('matchesFolderStatus(folder, filterStatus.value)')
    expect(page).not.toMatch(/\.isActive\b/)
  })

  it('the folder form does not write it', () => {
    const form = app.find(f => f.path === 'app/components/admin/forms/FolderForm.vue')!.code
    expect(form).not.toMatch(/isActive/)
  })
})

describe('server', () => {
  it('DELETE routes exist only under /api/mock, which production blocks', () => {
    const routes = server.filter(f => /\.delete\.ts$/.test(f.path)).map(f => f.path)
    expect(routes.filter(p => !p.startsWith('server/api/mock/'))).toEqual([])
  })

  it('no server code outside the mock deletes a Firestore document', () => {
    const real = server.filter(f => !f.path.startsWith('server/api/mock/'))
    expect(matching(real, /\b(tx|transaction|t|batch|bulkWriter|writer)\.delete\(|\.(doc\([^)]*\)|ref)\.delete\(|recursiveDelete/)).toEqual([])
  })
})
