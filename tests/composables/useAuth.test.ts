/**
 * useAuth's wiring (PR-1c): one listener per tab, how a profile read becomes
 * found / missing / unavailable, how many HTTP requests really leave — through
 * the installed ofetch, over a counted `fetch` — and which URLs it navigates to.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createFetch } from 'ofetch'

const firebase = vi.hoisted(() => ({
  listeners: [] as ((user: unknown) => void)[],
  signOut: vi.fn(), popup: vi.fn(), getDocFromServer: vi.fn(), getDoc: vi.fn(),
}))
vi.mock('firebase/auth', () => ({
  GoogleAuthProvider: vi.fn(),
  signOut: firebase.signOut,
  signInWithPopup: firebase.popup,
  onIdTokenChanged: vi.fn((_auth: unknown, listener: (user: unknown) => void) => { firebase.listeners.push(listener) }),
  getIdTokenResult: async (user: { uid: string }, force: boolean) => ({ token: `${user.uid}${force ? '-fresh' : ''}`, claims: { sub: user.uid, auth_time: authTime } }),
}))
vi.mock('firebase/firestore', () => ({ doc: (_db: unknown, ...path: string[]) => path.join('/'), getDocFromServer: firebase.getDocFromServer, getDoc: firebase.getDoc }))
// Nuxt resolves `~`; plain Vitest does not
vi.mock('~/stores/auth', () => import('../../app/stores/auth'))
vi.mock('~/stores/permissions', () => ({ usePermissionsStore: () => ({ initializePermissions: vi.fn() }) }))
vi.mock('~/utils/authSession', () => import('../../app/utils/authSession'))
vi.mock('~/utils/errorMessages', () => import('../../app/utils/errorMessages'))
vi.mock('~/utils/returnTo', () => import('../../app/utils/returnTo'))

const person = { uid: 'a', email: 'a@demo.test', displayName: 'A', photoURL: null, refreshToken: 'r' }
const auth: { currentUser: typeof person | null } = { currentUser: null }
let firestore: boolean
let authTime: number
let body: { style: { display: string } }
let http: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>
let location: { pathname: string, search: string, replace: ReturnType<typeof vi.fn>, reload: ReturnType<typeof vi.fn> }
const windowEvents: Record<string, (event: { persisted: boolean }) => void> = {}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const snapshot = (data: object | null) => ({ exists: () => !!data, id: 'a', data: () => data })
const emit = (user: typeof person | null) => { auth.currentUser = user; firebase.listeners.forEach(listener => listener(user)) }

async function open(path = '/login') {
  vi.resetModules()
  location.pathname = path.split('?')[0]!
  location.search = path.includes('?') ? `?${path.split('?')[1]}` : ''
  const { useAuth, readMockProfile } = await import('../../app/composables/useAuth')
  const { useAuthStore } = await import('../../app/stores/auth')
  return { useAuth, readMockProfile, store: useAuthStore() }
}

beforeEach(() => {
  vi.clearAllMocks()
  firebase.listeners.length = 0
  firebase.signOut.mockImplementation(async () => { auth.currentUser = null })
  firebase.popup.mockImplementation(async () => { emit(person); return { user: person } })
  firebase.getDocFromServer.mockResolvedValue(snapshot(null))
  auth.currentUser = null
  firestore = true
  authTime = 100
  http = vi.fn(async () => json(500, {}))
  location = { pathname: '/', search: '', replace: vi.fn(), reload: vi.fn() }
  setActivePinia(createPinia())
  Object.assign(globalThis, { ref: vue.ref, computed: vue.computed, toRaw: vue.toRaw })
  vi.stubGlobal('window', { location, addEventListener: (name: string, handler: never) => { windowEvents[name] = handler } })
  body = { style: { display: '' } }
  vi.stubGlobal('document', { body })
  vi.stubGlobal('useNuxtApp', () => ({ $firebase: { auth, db: {} } }))
  vi.stubGlobal('useRouter', () => ({ replace: vi.fn() }))
  vi.stubGlobal('useServiceMode', () => ({ isFirestore: firestore, apiBase: (name: string) => firestore ? `/api/${name}` : `/api/mock/${name}` }))
  // The installed ofetch, so its own retry rules apply. It wants absolute URLs in node.
  const real = createFetch({ fetch: ((url: string, init: RequestInit) => http(url, init)) as never, defaults: { baseURL: 'http://app.test' } })
  vi.stubGlobal('$fetch', real)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

describe('one listener per tab', () => {
  it('T01: every component calls useAuth, and both middleware and app.vue call initAuth', async () => {
    const { useAuth } = await open()
    const all = [useAuth(), useAuth(), useAuth()]
    const inits = all.map(a => a.initAuth())
    expect(firebase.listeners).toHaveLength(1)
    emit(null)
    await Promise.all(inits)
    await useAuth().initAuth()
    expect(firebase.listeners).toHaveLength(1)
  })

  it('loading ends with the first decision', async () => {
    const { useAuth, store } = await open('/dashboard')
    firebase.getDocFromServer.mockResolvedValue(snapshot({ role: 'admin', isActive: true, firstName: 'ก', lastName: 'ข' }))
    const init = useAuth().initAuth()
    expect(store.loading).toBe(true)
    emit(person)
    await init
    expect(store.loading).toBe(false)
    expect(store.user).toMatchObject({ uid: 'a', role: 'admin', displayName: 'ก ข' })
  })
})

describe('the profile', () => {
  it('T30: is read from the server; a failed read is not "no account"', async () => {
    const { useAuth, store } = await open('/dashboard')
    firebase.getDocFromServer.mockRejectedValue(Object.assign(new Error('offline'), { code: 'unavailable' }))
    const init = useAuth().initAuth()
    emit(person)
    await init
    expect(firebase.getDocFromServer).toHaveBeenCalledWith('users/a')
    expect(firebase.getDoc).not.toHaveBeenCalled()
    expect(firebase.signOut).not.toHaveBeenCalled()
    expect(store.session).toEqual({ phase: 'unavailable', notice: 'unavailable' })
  })

  it.each([[404, 'missing'], [403, 'unavailable'], [500, 'unavailable'], [503, 'unavailable']])('T29: the JSON store\'s %i is %s', async (status, kind) => {
    const { readMockProfile } = await open()
    expect(await readMockProfile('a', 't', async () => json(status, {}))).toEqual({ kind })
  })
  it('T29: and its 200 is the profile', async () => {
    const { readMockProfile } = await open()
    expect(await readMockProfile('a', 't', async () => json(200, { data: { role: 'user' } }))).toEqual({ kind: 'found', profile: { role: 'user' } })
  })
})

describe('T22: how many requests really leave', () => {
  const urls = () => http.mock.calls.map(([url]) => new URL(url).pathname)

  it.each([500, 503])('check: one, though ofetch would repeat a GET that got %i', async (status) => {
    const { useAuth } = await open()
    void useAuth().initAuth()
    http.mockImplementation(async () => json(status, {}))
    expect((await useAuth().signInWithGoogle()).success).toBe(false)
    expect(urls()).toEqual(['/api/invitations/check'])
    expect(firebase.signOut).not.toHaveBeenCalled()
  })

  it('control: a plain GET through the same ofetch is sent twice', async () => {
    await open()
    await expect($fetch('/api/invitations/verify')).rejects.toThrow()
    expect(http).toHaveBeenCalledTimes(2)
  })

  it.each([500, 503])('accept: one, on %i', async (status) => {
    const { useAuth } = await open()
    void useAuth().initAuth()
    http.mockImplementation(async url => url.includes('/check')
      ? json(200, { success: true, found: true, data: { invitationCode: 'c', status: 'pending' } })
      : json(status, {}))
    await useAuth().signInWithGoogle()
    expect(urls()).toEqual(['/api/invitations/check', '/api/invitations/accept'])
    expect(http.mock.calls[1]![1]).toMatchObject({ method: 'POST' })
  })

  it('accept: one, when the connection drops', async () => {
    const { useAuth } = await open()
    void useAuth().initAuth()
    http.mockImplementation(async (url) => {
      if (url.includes('/check')) return json(200, { success: true, found: true, data: { invitationCode: 'c', status: 'pending' } })
      throw new TypeError('fetch failed')
    })
    await useAuth().signInWithGoogle()
    expect(urls().filter(url => url.endsWith('/accept'))).toHaveLength(1)
  })
})

describe('where it goes', () => {
  async function inside(path: string) {
    const page = await open(path)
    firebase.getDocFromServer.mockResolvedValue(snapshot({ role: 'admin', isActive: true }))
    const init = page.useAuth().initAuth()
    emit(person)
    await init
    return page
  }

  it('logout: /login, and nothing about where they were', async () => {
    const { useAuth } = await inside('/admin/permissions?dashboard=d1')
    await useAuth().logout()
    expect(location.replace.mock.calls).toEqual([['/login']])
  })

  it('ended elsewhere: the reason, and a checked way back', async () => {
    await inside('/admin/permissions?dashboard=d1&code=secret')
    emit(null)
    expect(location.replace.mock.calls).toEqual([['/login?reason=session&returnTo=%2Fadmin%2Fpermissions%3Fdashboard%3Dd1']])
  })

  it('F135: signed in again to the same account: the page is hidden at once, and loaded from the start', async () => {
    const { store } = await inside('/admin/permissions?dashboard=d1')
    expect(body.style.display).toBe('')
    authTime = 200
    emit(person)
    await vi.waitFor(() => expect(location.reload).toHaveBeenCalledTimes(1))
    expect(body.style.display).toBe('none')
    expect(store.user).toBeNull()
    // The page's own URL, so nothing has to be carried back to it
    expect(location.replace).not.toHaveBeenCalled()
    expect(firebase.signOut).not.toHaveBeenCalled()
  })

  it('F135: any document that is given up is hidden first', async () => {
    const { useAuth } = await inside('/dashboard')
    location.replace.mockImplementation(() => { expect(body.style.display).toBe('none') })
    await useAuth().logout()
    expect(location.replace).toHaveBeenCalledTimes(1)
  })

  it('another account while on the invite page: that page again — its code goes nowhere else', async () => {
    await inside('/invite/accept?code=secret')
    emit({ ...person, uid: 'b' })
    await vi.waitFor(() => expect(location.reload).toHaveBeenCalledTimes(1))
    expect(location.replace).not.toHaveBeenCalled()
  })

  it('T41: brought back from the browser\'s page cache: to /login again', async () => {
    const { useAuth } = await inside('/dashboard')
    await useAuth().logout()
    windowEvents.pageshow!({ persisted: true })
    expect(location.replace).toHaveBeenCalledTimes(2)
  })

  it('T34: works with sessionStorage unusable, and puts nothing in browser storage', async () => {
    const storage = { getItem: vi.fn(() => { throw new Error('blocked') }), setItem: vi.fn(() => { throw new Error('blocked') }) }
    vi.stubGlobal('sessionStorage', storage)
    vi.stubGlobal('localStorage', storage)
    const { useAuth, store } = await inside('/dashboard')
    firebase.signOut.mockRejectedValueOnce(new Error('storage refused'))
    await useAuth().logout()
    expect(store.session.phase).toBe('end-failed')
    await useAuth().session().retryEnd()
    expect(store.session.phase).toBe('signed-out')
    expect(storage.setItem).not.toHaveBeenCalled()
    expect(storage.getItem).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('C1: no token reaches the store', async () => {
    const { store } = await inside('/dashboard')
    expect(JSON.stringify(store.$state)).not.toMatch(/refresh|token/i)
  })
})

it('T16: closing the popup is not an error', async () => {
  const { useAuth, store } = await open()
  firebase.popup.mockRejectedValue(Object.assign(new Error('x'), { code: 'auth/popup-closed-by-user' }))
  expect(await useAuth().signInWithGoogle()).toEqual({ success: false })
  expect(store.session.phase).toBe('initializing')
})
