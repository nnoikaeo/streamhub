/**
 * The production client's writes to `users/{uid}`, against what
 * firestore.rules now allows (userRules.test.ts): no create, update only with
 * `isActive` untouched, delete by an active admin.
 *
 * The writes all go through useAdminResource (`updateDoc` with the given
 * fields plus `updatedAt` — a partial update, never the whole document). This
 * pins the fields each caller passes, so a caller that starts sending
 * `isActive` fails here instead of with `permission-denied` in the browser.
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

const read = (p: string) => readFileSync(resolve(__dirname, '../..', p), 'utf8')

const usersPage = read('app/pages/admin/users/index.vue')

describe('production client writes to users', () => {
  it('the edit form on /admin/users updates profile fields only, never isActive', () => {
    const call = usersPage.match(/await updateUser\(user\.uid, \{([^}]*)\}\)/)
    expect(call).not.toBeNull()
    const keys = [...call![1]!.matchAll(/(\w+):/g)].map(m => m[1])
    expect(keys).toEqual(['firstName', 'lastName', 'company', 'role', 'groups'])
  })

  it('the status switch on /admin/users goes through setUserActive, not updateUser', () => {
    const toggle = usersPage.slice(usersPage.indexOf('const confirmToggleActive'))
    const body = toggle.slice(0, toggle.indexOf('\n}\n'))
    expect(body).toContain('await setUserActive(user.uid, newStatus)')
    expect(body).not.toMatch(/updateUser\(/)
  })

  it('group membership sync writes only groups[]', () => {
    for (const file of ['app/utils/groupSync.ts', 'app/utils/cascadeDelete.ts']) {
      const calls = [...read(file).matchAll(/updateUser\(uid, \{([^}]*)\}\)/g)].map(m => m[1]!.trim())
      expect(calls.length).toBeGreaterThan(0)
      for (const c of calls) expect(c).toMatch(/^groups:/)
    }
  })

  it('setUserActive calls the server route in Firestore mode', () => {
    const composable = read('app/composables/useAdminUsers.ts')
    expect(composable).toMatch(/\/api\/users\/\$\{encodeURIComponent\(uid\)\}\/active/)
    expect(composable).toMatch(/method: 'PUT'/)
  })

  it('no client creates a profile: /admin/users passes a no-op createFn', () => {
    expect(usersPage).toMatch(/createFn: async \(\) => undefined/)
  })
})
