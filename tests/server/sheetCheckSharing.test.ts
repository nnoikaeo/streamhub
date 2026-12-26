/**
 * Tests for server/api/sheet/check-sharing.post.ts
 *
 * The endpoint answers one question — is this sheet shared "anyone with the
 * link" — because the failure it catches is invisible to whoever creates the
 * dashboard. A sheet that is not link-shared still renders for its owner in
 * Chrome and dead-ends for everyone on Safari/iOS (spike S1.3, S1.11).
 *
 * Two things below are security properties rather than behaviour: the probe URL
 * is rebuilt from the parsed sheet id (so the body cannot aim an outbound
 * request anywhere else), and the probe carries no credentials (so it measures
 * what an anonymous viewer sees, not what our server can reach).
 *
 * The account checks (F122) run in both store modes on synthetic data: an
 * in-memory Firestore, and `.data/users.json` replaced at the file read, so the
 * real `validateCompanyAccess` and JSON store run. `fetch` is always a stub —
 * nothing here can reach Google.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import type { H3Event } from 'h3'

import { getQuery, readBody } from 'h3'
import { createFakeDb, type FakeDb } from './fakeFirestore'
import { validateCompanyAccess } from '../../server/utils/companyAccess'
import { invalidateCache } from '../../server/utils/jsonDatabase'
import handler from '../../server/api/sheet/check-sharing.post'

let firestoreMode = false
let db: unknown = null

vi.mock('../../server/utils/companyAccess', () => ({
  validateCompanyAccess: vi.fn(),
}))

vi.mock('../../server/utils/firestoreAdmin', () => ({
  isFirestoreMode: () => firestoreMode,
  getAdminDb: () => db,
}))

vi.mock('h3', () => ({
  readBody: vi.fn(),
  getQuery: vi.fn(() => ({})),
  setResponseStatus: vi.fn((event, code) => { event.status = code }),
}))

const SHEET_URL = 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/edit#gid=0'
const PROBE_URL = 'https://docs.google.com/spreadsheets/d/1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms/export?format=csv'

/** Only the four fields the role gate reads. */
function asUser(role: string, isActive = true) {
  return { uid: 'uid_1', role, isActive, company: 'STTH', groups: [] }
}

// `null`, not `undefined`, for the anonymous case — `undefined` would take the
// default and quietly test an authenticated call instead.
function makeEvent(uid: string | null = 'uid_1'): H3Event {
  return { context: uid ? { auth: { uid } } : {}, node: { req: {}, res: {} } } as unknown as H3Event
}

/** Stand-in for a Google response — only the status is read. */
function mockFetchStatus(status: number) {
  const fetchMock = vi.fn((_url: string, _init?: RequestInit) => Promise.resolve({ status } as Response))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function expectData(result: Awaited<ReturnType<typeof handler>>) {
  if (!('data' in result) || !result.data) {
    throw new Error(`expected a sharing result, got ${JSON.stringify(result)}`)
  }
  return result.data
}

beforeEach(() => {
  vi.clearAllMocks()
  firestoreMode = false
  db = null
  mockFetchStatus(200)
  vi.mocked(readBody).mockResolvedValue({ url: SHEET_URL })
  vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: asUser('admin'), reason: 'Admin access' } as never)
})

describe('POST /api/sheet/check-sharing — the answer', () => {
  it('reports 200 as link-shared', async () => {
    mockFetchStatus(200)

    expect(expectData(await handler(makeEvent()))).toMatchObject({ isLinkShared: true, status: 200 })
  })

  it('reports 401 as not link-shared — the state that breaks Safari', async () => {
    mockFetchStatus(401)

    const data = expectData(await handler(makeEvent()))

    expect(data.isLinkShared).toBe(false)
    expect(data.message).toContain('Anyone with the link')
  })

  it('states the download risk when the sheet is shared, rather than reporting a clean pass', async () => {
    mockFetchStatus(200)

    // Link sharing is what makes the embed work AND what makes the raw file
    // downloadable without a login (S1.10). The form shows this as a warning.
    expect(expectData(await handler(makeEvent())).message).toMatch(/download the whole file/i)
  })

  it('does not call a network failure "not shared" — that would send an admin to change a correct setting', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string) => Promise.reject(new Error('ETIMEDOUT'))))

    const result = await handler(makeEvent())

    expect(result.success).toBe(false)
    expect(result).not.toHaveProperty('data')
  })
})

describe('POST /api/sheet/check-sharing — what it probes', () => {
  it('rebuilds the probe URL from the parsed sheet id, not from the body', async () => {
    const fetchMock = mockFetchStatus(200)

    await handler(makeEvent())

    expect(fetchMock).toHaveBeenCalledWith(PROBE_URL, expect.anything())
  })

  it('sends no credentials — the probe has to see what an anonymous viewer sees', async () => {
    const fetchMock = mockFetchStatus(200)

    await handler(makeEvent())

    const init = fetchMock.mock.calls[0]![1]!
    expect(init.headers).toEqual({ Accept: 'text/csv' })
    expect(init).not.toHaveProperty('credentials')
  })

  it('rejects a URL that is not a Google Sheet, without making a request', async () => {
    const fetchMock = mockFetchStatus(200)
    vi.mocked(readBody).mockResolvedValue({ url: 'https://docs.google.com.evil.test/spreadsheets/d/abc/edit' })

    const result = await handler(makeEvent())

    expect(result).toMatchObject({ success: false, error: 'Bad Request' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a missing or non-string url', async () => {
    mockFetchStatus(200)
    for (const body of [{}, { url: 123 }, null]) {
      vi.mocked(readBody).mockResolvedValue(body)
      expect(await handler(makeEvent())).toMatchObject({ error: 'Bad Request' })
    }
  })
})

describe('POST /api/sheet/check-sharing — who may ask', () => {
  it('rejects an unauthenticated caller', async () => {
    const fetchMock = mockFetchStatus(200)

    expect(await handler(makeEvent(null))).toMatchObject({ error: 'Unauthorized' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects a plain user — otherwise this is an authenticated URL prober on our IP', async () => {
    const fetchMock = mockFetchStatus(200)
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: asUser('user'), reason: 'Company match' } as never)

    expect(await handler(makeEvent())).toMatchObject({ error: 'Forbidden' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('allows a moderator, who can create dashboards', async () => {
    mockFetchStatus(200)
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: asUser('moderator'), reason: 'Company match' } as never)

    expect(expectData(await handler(makeEvent())).isLinkShared).toBe(true)
  })

  it('rejects an inactive admin', async () => {
    const fetchMock = mockFetchStatus(200)
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: asUser('admin', false), reason: 'Admin access' } as never)

    expect(await handler(makeEvent())).toMatchObject({ error: 'Forbidden' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

// ── The stored account, through the real checks ─────────────────────────────

const ROLES = ['admin', 'moderator', 'user'] as const

/** Everything that is not the boolean `true`, a missing field included */
const NOT_ACTIVE: [label: string, over: Record<string, unknown>][] = [
  ['false', { isActive: false }], ['missing', {}], ['null', { isActive: null }],
  ['"true"', { isActive: 'true' }], ['"false"', { isActive: 'false' }],
  ['1', { isActive: 1 }], ['0', { isActive: 0 }],
  ['{}', { isActive: {} }], ['[]', { isActive: [] }],
]

const BAD_URL = 'https://docs.google.com.evil.test/spreadsheets/d/abc/edit'
const forbidden = (message: string) => ({ success: false, error: 'Forbidden', message })

/** What `.data/users.json` holds, or the error reading it ends in */
let usersFile: string | Error

function storeUsers(store: 'Firestore' | 'JSON', users: Record<string, unknown>[]) {
  firestoreMode = store === 'Firestore'
  const fake: FakeDb = createFakeDb({ users: Object.fromEntries(users.map(({ uid, ...profile }) => [uid as string, profile])) })
  db = store === 'Firestore' ? fake.db : null
  usersFile = store === 'JSON' ? JSON.stringify(users) : new Error('the JSON store was read in Firestore mode')
}

const profile = (role: string, over: Record<string, unknown>, uid = 'uid_1') =>
  ({ uid, email: `${uid}@example.com`, role, company: 'STTH', groups: [], ...over })

async function ask(uid: string | null = 'uid_1') {
  const event = makeEvent(uid) as H3Event & { status?: number }
  const body = await handler(event)
  return { status: event.status ?? 200, body }
}

/** Real `validateCompanyAccess`, JSON files that exist only in memory */
async function useRealAccountChecks() {
  const actual = await vi.importActual<typeof import('../../server/utils/companyAccess')>('../../server/utils/companyAccess')
  vi.mocked(validateCompanyAccess).mockImplementation(actual.validateCompanyAccess)
  vi.mocked(getQuery).mockReturnValue({})
  invalidateCache('users.json')
  usersFile = new Error('this test did not say what users.json holds')
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})
  const readFile = fs.readFile
  vi.spyOn(fs, 'readFile').mockImplementation((async (path: string, ...rest: unknown[]) => {
    if (!String(path).includes('/.data/')) return await (readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest)
    if (!String(path).endsWith('/users.json')) throw new Error(`unexpected read of ${path}`)
    if (usersFile instanceof Error) throw usersFile
    return usersFile
  }) as never)
}

describe('POST /api/sheet/check-sharing — the stored account', () => {
  beforeEach(useRealAccountChecks)
  afterEach(() => { vi.restoreAllMocks() })

  describe.each([
    ['Firestore', 'User not found or inactive', 'User not found or inactive'],
    ['JSON', 'User is inactive', 'User not found'],
  ] as const)('%s', (store, inactiveMessage, missingMessage) => {
    describe.each(NOT_ACTIVE)('T1 — isActive %s', (_label, over) => {
      it.each(ROLES)('%s: 403 and no probe', async (role) => {
        storeUsers(store, [profile(role, over)])

        expect(await ask()).toEqual({ status: 403, body: forbidden(inactiveMessage) })
        expect(fetch).not.toHaveBeenCalled()
      })

      it('T4 — refused for the account before the URL is looked at', async () => {
        storeUsers(store, [profile('admin', over)])
        vi.mocked(readBody).mockResolvedValue({ url: BAD_URL })

        expect(await ask()).toEqual({ status: 403, body: forbidden(inactiveMessage) })
        expect(fetch).not.toHaveBeenCalled()
      })
    })

    it.each(['admin', 'moderator'])('T2 — isActive true, %s: one probe', async (role) => {
      storeUsers(store, [profile(role, { isActive: true })])

      const { status, body } = await ask()

      expect(status).toBe(200)
      expect(body).toMatchObject({ success: true, data: { isLinkShared: true, status: 200 } })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(fetch).toHaveBeenCalledWith(PROBE_URL, expect.objectContaining({ redirect: 'follow' }))
    })

    it('T2 — isActive true, user: 403 for the role and no probe', async () => {
      storeUsers(store, [profile('user', { isActive: true })])

      expect(await ask()).toEqual({ status: 403, body: forbidden('Only admins and moderators can check sheet sharing') })
      expect(fetch).not.toHaveBeenCalled()
    })

    it('isActive true, a URL that is not a sheet: 400 and no probe', async () => {
      storeUsers(store, [profile('admin', { isActive: true })])
      vi.mocked(readBody).mockResolvedValue({ url: BAD_URL })

      expect(await ask()).toEqual({ status: 400, body: { success: false, error: 'Bad Request', message: 'Invalid Google Sheets URL' } })
      expect(fetch).not.toHaveBeenCalled()
    })

    it('T3/T9 — no profile: 403 and no probe', async () => {
      storeUsers(store, [profile('admin', { isActive: true }, 'someone_else')])

      expect(await ask()).toEqual({ status: 403, body: forbidden(missingMessage) })
      expect(fetch).not.toHaveBeenCalled()
    })

    it('no caller: 401 and no probe, whatever ?uid= says', async () => {
      storeUsers(store, [profile('admin', { isActive: true })])
      vi.mocked(getQuery).mockReturnValue({ uid: 'uid_1' })

      expect(await ask(null)).toEqual({ status: 401, body: { success: false, error: 'Unauthorized', message: 'Authentication required' } })
      expect(fetch).not.toHaveBeenCalled()
    })

    it('the token names the caller, not ?uid=', async () => {
      storeUsers(store, [profile('admin', { isActive: true }, 'on'), profile('admin', { isActive: 'true' }, 'off')])

      vi.mocked(getQuery).mockReturnValue({ uid: 'on' })
      expect(await ask('off')).toEqual({ status: 403, body: forbidden(inactiveMessage) })
      expect(fetch).not.toHaveBeenCalled()

      vi.mocked(getQuery).mockReturnValue({ uid: 'off' })
      expect((await ask('on')).status).toBe(200)
      expect(fetch).toHaveBeenCalledTimes(1)
    })
  })

  // An account that could not be read is neither missing nor active: the
  // handler throws, which the server answers with a 500.
  it('T3 — Firestore: no database is a 500, and no probe', async () => {
    firestoreMode = true

    const error: unknown = await handler(makeEvent()).catch((e: unknown) => e)

    expect(getErrorStatus(error)).toBe(500)
    expect(getErrorMessage(error)).toBe('Firestore not available')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('T3 — Firestore: a failed read is thrown, not taken for a missing profile', async () => {
    firestoreMode = true
    db = { collection: () => ({ doc: () => ({ get: async () => { throw new Error('UNAVAILABLE') } }) }) }

    await expect(handler(makeEvent())).rejects.toThrow('UNAVAILABLE')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['no users.json', Object.assign(new Error('no such file'), { code: 'ENOENT' })],
    ['an empty users.json', ''],
  ])('T9 — JSON: %s is a missing profile', async (_label, content) => {
    usersFile = content

    expect(await ask()).toEqual({ status: 403, body: forbidden('User not found') })
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['invalid JSON', '[{ "uid": ', 'Invalid JSON in users.json'],
    ['a failed read', Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }), 'EIO'],
  ])('T9 — JSON: %s is thrown, not taken for a missing profile', async (_label, content, message) => {
    usersFile = content

    await expect(handler(makeEvent())).rejects.toThrow(message)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('T10 — JSON: a refusal stands even when the account that comes with it is active', async () => {
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: false, user: asUser('admin') as never, reason: 'Refused for a reason only the check knows' })

    expect(await ask()).toEqual({ status: 403, body: forbidden('Refused for a reason only the check knows') })
    expect(fetch).not.toHaveBeenCalled()
  })
})
