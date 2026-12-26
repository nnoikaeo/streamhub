/**
 * validateCompanyAccess (server/utils/companyAccess.ts) and the four mock
 * routes that ask it — the real function, routes and JSON store, with
 * `.data/*.json` replaced at the file read by synthetic data.
 *
 * What F122 pins: only the boolean `true` is an active account, decided before
 * the admin bypass. The rest is behaviour that must not move with it.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import type { H3Event } from 'h3'
import { getQuery } from 'h3'
import { validateCompanyAccess } from '../../server/utils/companyAccess'
import { sendForbidden } from '../../server/utils/apiResponse'
import { invalidateCache } from '../../server/utils/jsonDatabase'
import usersHandler from '../../server/api/mock/users.get'
import dashboardsHandler from '../../server/api/mock/dashboards.get'
import dashboardHandler from '../../server/api/mock/dashboards/[id].get'
import embedUrlHandler from '../../server/api/mock/dashboards/[id]/embed-url.get'

vi.mock('h3', () => ({
  getQuery: vi.fn(() => ({})),
  setResponseStatus: vi.fn((event, code) => { event.status = code }),
}))

const EMBED_URL = 'https://lookerstudio.google.com/embed/reporting/synthetic'
const ROLES = ['admin', 'moderator', 'user'] as const

/** Everything that is not the boolean `true`, a missing field included */
const NOT_ACTIVE: [label: string, over: Record<string, unknown>][] = [
  ['false', { isActive: false }], ['missing', {}], ['null', { isActive: null }],
  ['"true"', { isActive: 'true' }], ['"false"', { isActive: 'false' }],
  ['1', { isActive: 1 }], ['0', { isActive: 0 }],
  ['{}', { isActive: {} }], ['[]', { isActive: [] }],
]

const ACTIVE = { isActive: true }
const profile = (uid: string, role: string, over: Record<string, unknown> = ACTIVE, company = 'STTH') =>
  ({ uid, email: `${uid}@example.com`, role, company, groups: [], ...over })

/** What each file in `.data/` holds, or the error reading it ends in */
let files: Record<string, unknown>
let query: Record<string, string>
let dashboardId: string | undefined

beforeEach(() => {
  vi.clearAllMocks()
  query = {}
  dashboardId = 'd1'
  files = {
    'users.json': [],
    'folders.json': [{ id: 'f1', name: 'Synthetic', parentId: null, assignedModerators: [] }],
    // Granted to u1 directly, so every role gets in once the account is active
    'dashboards.json': [{
      id: 'd1', name: 'Synthetic', type: 'looker', folderId: 'f1', lookerEmbedUrl: EMBED_URL,
      access: { direct: { users: ['u1'], groups: [] }, company: [] },
      restrictions: { revoke: [], expiry: {} },
    }],
  }
  for (const name of Object.keys(files)) invalidateCache(name)
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => {})

  const readFile = fs.readFile
  vi.spyOn(fs, 'readFile').mockImplementation((async (path: string, ...rest: unknown[]) => {
    const [, name] = String(path).match(/\/\.data\/(.+)$/) ?? []
    if (!name) return await (readFile as (...a: unknown[]) => Promise<unknown>)(path, ...rest)
    if (!(name in files)) throw new Error(`unexpected read of ${name}`)
    const content = files[name]
    if (content instanceof Error) throw content
    return typeof content === 'string' ? content : JSON.stringify(content)
  }) as never)

  // The routes use Nitro's auto-imports; one query for them and for the check
  vi.mocked(getQuery).mockImplementation(() => query)
  vi.stubGlobal('getQuery', getQuery)
  vi.stubGlobal('getRouterParam', () => dashboardId)
  vi.stubGlobal('validateCompanyAccess', validateCompanyAccess)
  vi.stubGlobal('sendForbidden', sendForbidden)
  // Nothing here may leave the machine
  vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('unexpected fetch') }))
})

afterEach(() => {
  expect(fetch).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

const makeEvent = (uid?: string) => ({ context: uid ? { auth: { uid } } : {}, node: { req: {}, res: {} } }) as unknown as H3Event

describe('validateCompanyAccess', () => {
  describe.each(NOT_ACTIVE)('T5 — isActive %s', (_label, over) => {
    it.each(ROLES)('%s is refused', async (role) => {
      files['users.json'] = [profile('u1', role, over)]

      expect(await validateCompanyAccess(makeEvent('u1')))
        .toEqual({ allowed: false, user: profile('u1', role, over), reason: 'User is inactive' })
    })
  })

  it.each([['admin', 'Admin access'], ['moderator', 'Company match'], ['user', 'Company match']])(
    'isActive true: %s is allowed', async (role, reason) => {
      files['users.json'] = [profile('u1', role)]

      expect(await validateCompanyAccess(makeEvent('u1'))).toEqual({ allowed: true, user: profile('u1', role), reason })
    })

  it.each([
    ['admin', 'STTN', true, 'Admin access'],
    ['moderator', 'STTH', true, 'Company match'],
    ['moderator', 'STTN', false, 'User belongs to STTH, cannot access STTN'],
    ['user', 'STTH', true, 'Company match'],
    ['user', 'STTN', false, 'User belongs to STTH, cannot access STTN'],
  ])('T6 — %s of STTH asking for %s: %s', async (role, company, allowed, reason) => {
    files['users.json'] = [profile('u1', role)]

    expect(await validateCompanyAccess(makeEvent('u1'), company)).toMatchObject({ allowed, reason })
  })

  it('T6 — no uid at all', async () => {
    expect(await validateCompanyAccess(makeEvent())).toEqual({ allowed: false, user: null, reason: 'Missing uid parameter' })
  })

  it('T6 — a uid with no profile', async () => {
    expect(await validateCompanyAccess(makeEvent('u1'))).toEqual({ allowed: false, user: null, reason: 'User not found' })
  })

  it('T6 — the token names the caller, not ?uid=, in both directions', async () => {
    files['users.json'] = [profile('on', 'admin'), profile('off', 'admin', { isActive: 'true' })]

    query = { uid: 'on' }
    expect(await validateCompanyAccess(makeEvent('off'))).toMatchObject({ allowed: false, user: { uid: 'off' }, reason: 'User is inactive' })
    query = { uid: 'off' }
    expect(await validateCompanyAccess(makeEvent('on'))).toMatchObject({ allowed: true, user: { uid: 'on' } })
  })

  it('T6 — ?uid= names the caller when there is no token (local dev), and is held to the same rule', async () => {
    files['users.json'] = [profile('on', 'admin'), profile('off', 'admin', { isActive: 1 })]

    query = { uid: 'on' }
    expect(await validateCompanyAccess(makeEvent())).toMatchObject({ allowed: true, user: { uid: 'on' } })
    query = { uid: 'off' }
    expect(await validateCompanyAccess(makeEvent())).toMatchObject({ allowed: false, reason: 'User is inactive' })
  })
})

// ── The mock routes ─────────────────────────────────────────────────────────

type Handler = (event: H3Event) => Promise<unknown>

async function call(handler: Handler, uid?: string): Promise<{ status: number; body: { data?: unknown; message?: string } }> {
  const event = makeEvent(uid) as H3Event & { status?: number }
  try {
    const body = await handler(event) as { data?: unknown }
    return { status: event.status ?? 200, body }
  } catch (e: unknown) {
    return { status: getErrorStatus(e) ?? -1, body: { message: getErrorMessage(e) } }
  }
}

const forbidden = (message: string) => ({ status: 403, body: { success: false, error: 'Forbidden', message } })

const ROUTES: [name: string, handler: Handler, readFailure: string][] = [
  ['users', usersHandler, 'Failed to read users'],
  ['dashboards', dashboardsHandler, 'Failed to read dashboards'],
  ['dashboards/:id', dashboardHandler, 'Failed to read dashboard'],
  ['dashboards/:id/embed-url', embedUrlHandler, 'Failed to fetch embed URL'],
]

describe.each(ROUTES)('GET /api/mock/%s', (name, handler, readFailure) => {
  it.each(ROLES)('T7 — isActive true: %s gets the data', async (role) => {
    files['users.json'] = [profile('u1', role)]

    const { status, body } = await call(handler, 'u1')

    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true })
    if (name === 'users') expect(body.data).toEqual([profile('u1', role)])
    else if (name === 'dashboards') expect(body.data).toMatchObject([{ id: 'd1' }])
    else if (name === 'dashboards/:id') expect(body.data).toMatchObject({ id: 'd1' })
    else expect(body.data).toEqual({ embedUrl: EMBED_URL })
  })

  describe.each(NOT_ACTIVE)('T7 — isActive %s', (_label, over) => {
    it.each(ROLES)('%s: 403, and nothing else in the answer', async (role) => {
      files['users.json'] = [profile('u1', role, over)]

      expect(await call(handler, 'u1')).toEqual(forbidden('User is inactive'))
    })
  })

  it('no profile, or no users.json: 403', async () => {
    expect(await call(handler, 'u1')).toEqual(forbidden('User not found'))
    invalidateCache('users.json')
    files['users.json'] = Object.assign(new Error('no such file'), { code: 'ENOENT' })
    expect(await call(handler, 'u1')).toEqual(forbidden('User not found'))
  })

  it.each([
    ['a failed read', Object.assign(new Error('EIO'), { code: 'EIO' })],
    ['invalid JSON', '[{'],
  ])('%s of users.json: 500 in the route\'s own words', async (_label, content) => {
    files['users.json'] = content

    expect(await call(handler, 'u1')).toEqual({ status: 500, body: { message: readFailure } })
  })
})

describe('mock routes — what F122 leaves alone', () => {
  const everyone = [profile('u1', 'user', { isActive: 'true' }), profile('u2', 'user', ACTIVE, 'STTN')]

  it('T11 — users without a uid: the whole list, or one company', async () => {
    files['users.json'] = everyone

    expect((await call(usersHandler)).body.data).toEqual(everyone)
    query = { company: 'STTN' }
    expect((await call(usersHandler)).body.data).toEqual([everyone[1]])
  })

  it.each([['dashboards', dashboardsHandler], ['dashboards/:id', dashboardHandler]] as [string, Handler][])(
    'T11 — %s without a uid: answered, with no embed URL', async (_name, handler) => {
      const { status, body } = await call(handler)

      expect(status).toBe(200)
      expect(JSON.stringify(body)).toContain('"id":"d1"')
      expect(JSON.stringify(body)).not.toContain(EMBED_URL)
    })

  it('T11 — embed-url without a uid: 403', async () => {
    expect(await call(embedUrlHandler)).toEqual(forbidden('Missing uid parameter'))
  })

  it('T12 — dashboards/:id says 404 before it looks at the account; embed-url after', async () => {
    files['users.json'] = [profile('u1', 'admin', { isActive: 'true' })]
    dashboardId = 'nonexistent'

    expect((await call(dashboardHandler, 'u1')).status).toBe(404)
    expect(await call(embedUrlHandler, 'u1')).toEqual(forbidden('User is inactive'))
  })
})
