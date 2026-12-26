/**
 * The generic delete refuses users, dashboards and folders before any request,
 * and still works for the other collections (PR-A2).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { useAdminResource } from '../../app/composables/useAdminResource'

const { deleteDoc } = vi.hoisted(() => ({ deleteDoc: vi.fn().mockResolvedValue(undefined) }))
vi.mock('firebase/firestore', () => ({
  Timestamp: class { toDate() { return new Date(0) } },
  collection: vi.fn(),
  getDocs: vi.fn().mockResolvedValue({ docs: [] }),
  doc: (_db: unknown, col: string, id: string) => `${col}/${id}`,
  setDoc: vi.fn(),
  updateDoc: vi.fn(),
  deleteDoc,
}))

const mode = { isFirestore: true }
const $fetch = vi.fn().mockResolvedValue({ success: true, data: [] })
const state = new Map<string, Ref<unknown>>()
vi.stubGlobal('useState', (key: string, init: () => unknown) => {
  if (!state.has(key)) state.set(key, ref(init()))
  return state.get(key)
})
vi.stubGlobal('useServiceMode', () => mode)
vi.stubGlobal('useNuxtApp', () => ({ $firebase: { db: {} } }))
vi.stubGlobal('useAuthStore', () => ({ user: { uid: 'admin', role: 'admin' } }))
vi.stubGlobal('useAuth', () => ({ getIdToken: async () => 'token' }))
vi.stubGlobal('$fetch', $fetch)

const resource = (resourceName: string) =>
  useAdminResource<{ id: string }>({ resourceName, idKey: 'id' })

beforeEach(() => {
  state.clear()
  deleteDoc.mockClear()
  $fetch.mockClear()
})

describe.each([true, false])('isFirestore: %s', (isFirestore) => {
  beforeEach(() => {
    mode.isFirestore = isFirestore
  })

  it.each(['users', 'dashboards', 'folders'])('%s: refused, nothing sent', async (name) => {
    await expect(resource(name).delete('x')).rejects.toThrow(`Hard delete is closed for ${name}`)
    expect(deleteDoc).not.toHaveBeenCalled()
    expect($fetch).not.toHaveBeenCalled()
  })

  it.each(['groups', 'tags', 'companies', 'regions'])('%s: still deletes', async (name) => {
    await expect(resource(name).delete('x')).resolves.toBe(true)
    if (isFirestore) expect(deleteDoc).toHaveBeenCalledWith(`${name}/x`)
    else expect($fetch).toHaveBeenCalledWith(`/api/mock/${name}/x`, expect.objectContaining({ method: 'DELETE' }))
  })
})
