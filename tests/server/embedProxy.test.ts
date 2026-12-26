/**
 * The embed proxy: POST /api/embed/request mints a token, GET /api/embed/{token}
 * redeems it. Both run here with the real token crypto and the real access
 * module, on synthetic data, and in both store modes — Firestore (an in-memory
 * fake) and the JSON files of local dev.
 *
 * What PR-1a pins: an archived dashboard opens for an admin only, redeeming a
 * token checks everything again, and nothing short of a full pass redirects or
 * shows the URL.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { H3Event } from 'h3'
import { getCookie, readBody, sendRedirect, setCookie } from 'h3'
import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { createFakeDb, type FakeDb } from './fakeFirestore'
import { createEmbedSession, createEmbedToken, verifyEmbedToken, verifyEmbedSession, TOKEN_TTL_SECONDS } from '../../server/utils/embedToken'
import requestHandler from '../../server/api/embed/request.post'
import tokenHandler from '../../server/api/embed/[token].get'

const SECRET = 'test-embed-secret' // what tests/setup.ts puts in useRuntimeConfig
const URL_1 = 'https://lookerstudio.google.com/embed/reporting/synthetic-one'
const URL_2 = 'https://lookerstudio.google.com/embed/reporting/synthetic-two'
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/synthetic-sheet/edit'

let fake: FakeDb
let firestoreMode = true
let dbAvailable = true
/** Collections whose reads throw */
let broken: Set<string>

/** The fake with reads that can be made to fail, one collection at a time */
function routeDb() {
  return {
    collection: (name: string) => {
      const fail = async () => { throw new Error(`UNAVAILABLE reading ${name} ${URL_1}`) }
      if (broken.has(name)) return { get: fail, doc: () => ({ get: fail }) }
      return fake.db.collection(name)
    },
  }
}

vi.mock('../../server/utils/firestoreAdmin', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/firestoreAdmin')>(),
  isFirestoreMode: () => firestoreMode,
  getAdminDb: () => (dbAvailable ? routeDb() : null),
}))

vi.mock('../../server/utils/jsonDatabase', () => {
  const read = (file: string) => {
    const name = file.replace('.json', '')
    if (broken.has(name)) throw new Error(`EIO reading ${name} ${URL_1}`)
    return fake.all(name) as { id: string, uid?: string }[]
  }
  return {
    findById: vi.fn(async (file: string, id: string) => read(file).find(r => (r.uid ?? r.id) === id) ?? null),
    readJSON: vi.fn(async (file: string) => read(file)),
  }
})

vi.mock('h3', () => ({
  readBody: vi.fn(),
  sendRedirect: vi.fn((_event, url, code) => ({ redirect: url, code })),
  setResponseStatus: vi.fn((event, code) => { event.status = code }),
  setCookie: vi.fn(),
  getCookie: vi.fn(),
}))

const user = (uid: string, role: string, over: Record<string, unknown> = {}) =>
  ({ uid, email: `${uid}@example.com`, role, company: 'STTH', groups: [], isActive: true, ...over })

const dash = (over: Record<string, unknown> = {}) => ({
  name: 'Synthetic', type: 'looker', folderId: 'f_in', lookerEmbedUrl: URL_1, isArchived: false,
  access: { direct: { users: ['user_ok', 'user_off', 'mod_off'], groups: [] }, company: [] },
  restrictions: { revoke: ['admin_revoked'], expiry: {} },
  ...over,
})

const setUser = (uid: string, over: Record<string, unknown>) => fake.db.collection('users').doc(uid).update(over)
const setDash = (id: string, over: Record<string, unknown>) => fake.db.collection('dashboards').doc(id).update(over)

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  dbAvailable = true
  broken = new Set()
  const { isActive: _, ...noStatus } = user('user_nostatus', 'user')
  fake = createFakeDb({
    users: {
      admin_ok: user('admin_ok', 'admin'),
      admin_off: user('admin_off', 'admin', { isActive: false }),
      admin_revoked: user('admin_revoked', 'admin'),
      mod_in: user('mod_in', 'moderator'),
      mod_out: user('mod_out', 'moderator'),
      mod_off: user('mod_off', 'moderator', { isActive: false }),
      user_ok: user('user_ok', 'user'),
      user_none: user('user_none', 'user'),
      user_off: user('user_off', 'user', { isActive: false }),
      user_nostatus: noStatus,
    },
    folders: {
      f_in: { name: 'In scope', parentId: null, assignedModerators: ['mod_in', 'mod_off'] },
      f_out: { name: 'Elsewhere', parentId: null, assignedModerators: ['mod_out'] },
    },
    dashboards: {
      d_live: dash(),
      d_archived: dash({ isArchived: true }),
      d_sheet: dash({ type: 'sheet', lookerEmbedUrl: '', sheetEmbedUrl: SHEET_URL }),
      d_nourl: dash({ lookerEmbedUrl: '' }),
    },
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

// ── Calling the routes ──────────────────────────────────────────────────────

interface Answer { status: number, message: string, redirect?: string, token?: string, raw: unknown }

async function call(handler: (e: H3Event) => unknown, event: H3Event): Promise<Answer> {
  try {
    const raw = await handler(event) as { message?: string, redirect?: string, code?: number, data?: { token: string } }
    const status = raw.code ?? (event as unknown as { status?: number }).status ?? 200
    return { status, message: raw.message ?? '', redirect: raw.redirect, token: raw.data?.token, raw }
  } catch (e: unknown) {
    return { status: getErrorStatus(e) ?? -1, message: getErrorMessage(e), raw: { ...(e as object), message: getErrorMessage(e) } }
  }
}

const makeEvent = (uid?: string) => ({ context: uid ? { auth: { uid } } : {}, node: { req: {}, res: {} } }) as unknown as H3Event

function mint(uid: string | undefined, dashboardId: unknown): Promise<Answer> {
  vi.mocked(readBody).mockResolvedValue(dashboardId === undefined ? {} : { dashboardId })
  return call(requestHandler, makeEvent(uid))
}

/** Redeem as an iframe does: no auth context, only the cookie */
function redeem(token: string | undefined, cookie: string | undefined): Promise<Answer> {
  vi.mocked(getRouterParam).mockReturnValue(token as string)
  vi.mocked(getCookie).mockReturnValue(cookie)
  return call(tokenHandler, makeEvent())
}
const redeemAs = (uid: string, token: string) => redeem(token, createEmbedSession(uid, SECRET))

function expectRefused(a: Answer, status: number) {
  expect(a.status).toBe(status)
  expect(a.redirect).toBeUndefined()
  expect(a.token).toBeUndefined()
  expect(sendRedirect).not.toHaveBeenCalled()
  expect(JSON.stringify(a.raw)).not.toMatch(/https?:|google|synthetic/)
}

describe.each([['Firestore', true], ['JSON', false]] as const)('embed proxy — %s mode', (_name, mode) => {
  beforeEach(() => { firestoreMode = mode })

  // ── Minting ───────────────────────────────────────────────────────────────

  describe('POST /api/embed/request', () => {
    it('returns a token naming the dashboard, never its URL', async () => {
      const a = await mint('admin_ok', 'd_live')
      expect(a.raw).toEqual({ success: true, data: { token: a.token, proxyUrl: `/api/embed/${a.token}` } })
      const payload = verifyEmbedToken(a.token!, SECRET)!
      expect(Object.keys(payload).sort()).toEqual(['dashboardId', 'exp', 'uid'])
      expect(payload).toMatchObject({ dashboardId: 'd_live', uid: 'admin_ok' })
      expect(payload.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(TOKEN_TTL_SECONDS)
    })

    it('binds the token to this browser with a __session cookie', async () => {
      await mint('admin_ok', 'd_live')
      const [, name, value, options] = vi.mocked(setCookie).mock.calls[0]!
      expect(name).toBe('__session')
      expect(verifyEmbedSession(value, SECRET)?.uid).toBe('admin_ok')
      expect(options).toMatchObject({ httpOnly: true, sameSite: 'lax', path: '/' })
    })

    it('400 without a dashboardId, or with one that is not a single plain id', async () => {
      const missing = await mint('admin_ok', undefined)
      expectRefused(missing, 400)
      expect(missing.message).toBe('dashboardId is required')
      expectRefused(await mint('admin_ok', { id: 'd_live' }), 400)
      expectRefused(await mint('admin_ok', 'd_live/sub/doc'), 400)
    })

    const cases: [who: string, uid: string | undefined, live: number, archived: number][] = [
      ['active admin', 'admin_ok', 200, 200],
      ['admin named in the revoke list', 'admin_revoked', 403, 403],
      ['disabled admin', 'admin_off', 403, 403],
      ['moderator in scope', 'mod_in', 200, 403],
      ['moderator out of scope', 'mod_out', 403, 403],
      ['disabled moderator', 'mod_off', 403, 403],
      ['user with a grant', 'user_ok', 200, 403],
      ['user without a grant', 'user_none', 403, 403],
      ['disabled user', 'user_off', 403, 403],
      ['user with no isActive field', 'user_nostatus', 403, 403],
      ['no profile', 'uid_stranger', 403, 403],
      ['anonymous', undefined, 401, 401],
    ]
    it.each(cases)('%s: live and archived', async (_who, uid, live, archived) => {
      for (const [id, status] of [['d_live', live], ['d_archived', archived]] as const) {
        const a = await mint(uid, id)
        if (status === 200) {
          expect(a.status).toBe(200)
          expect(a.token).toBeTruthy()
        } else {
          expectRefused(a, status)
        }
      }
    })

    it('says "archived" only to someone who could open it before', async () => {
      expect((await mint('mod_in', 'd_archived')).message).toBe('Dashboard is archived')
      expect((await mint('user_ok', 'd_archived')).message).toBe('Dashboard is archived')
      for (const uid of ['user_none', 'mod_out', 'user_off', 'admin_revoked', 'uid_stranger', undefined]) {
        expect((await mint(uid, 'd_archived')).message).toBe((await mint(uid, 'd_live')).message)
      }
    })

    it('keeps the messages it had', async () => {
      expect((await mint('uid_stranger', 'd_live')).message).toBe('User not found')
      expect((await mint('user_off', 'd_live')).message).toBe('User is inactive')
      expect((await mint('user_none', 'd_live')).message).toBe('No matching access rule')
      expect((await mint(undefined, 'd_live')).raw).toEqual({ success: false, error: 'Unauthorized', message: 'Authentication required' })
    })

    it('404 for a missing dashboard and for one with no URL', async () => {
      const missing = await mint('user_ok', 'nonexistent')
      expectRefused(missing, 404)
      expect(missing.message).toBe('Dashboard "nonexistent" not found')
      const noUrl = await mint('user_ok', 'd_nourl')
      expectRefused(noUrl, 404)
      expect(noUrl.message).toBe('No embed URL configured for this dashboard')
    })

    it.each(['users', 'dashboards', 'folders'])('503 and no token when reading %s fails', async (name) => {
      broken.add(name)
      expectRefused(await mint('user_ok', 'd_live'), 503)
      expect(setCookie).not.toHaveBeenCalled()
    })
  })

  // ── Account status ────────────────────────────────────────────────────────

  describe('only isActive === true is an active account', () => {
    // Who, and whether the rest of the checks would let them in: live, archived
    const who: [uid: string, live: boolean, archived: boolean][] = [
      ['admin_ok', true, true],
      ['admin_revoked', false, false],
      ['mod_in', true, false],
      ['mod_out', false, false],
      ['user_ok', true, false],
      ['user_none', false, false],
    ]
    const NOT_ACTIVE: [label: string, over: Record<string, unknown>][] = [
      ['false', { isActive: false }], ['missing', {}], ['null', { isActive: null }],
      ['"true"', { isActive: 'true' }], ['"false"', { isActive: 'false' }],
      ['1', { isActive: 1 }], ['0', { isActive: 0 }],
      ['{}', { isActive: {} }], ['[]', { isActive: [] }],
    ]
    const roleOf = (uid: string) => (uid.startsWith('admin') ? 'admin' : uid.startsWith('mod') ? 'moderator' : 'user')
    /** Rewrites the whole profile, so a missing field really is missing */
    const setStatus = (uid: string, over: Record<string, unknown>) => {
      const { isActive: _, ...profile } = user(uid, roleOf(uid))
      return fake.db.collection('users').doc(uid).set({ ...profile, ...over })
    }

    it.each(who)('true: %s passes on to the other checks', async (uid, live, archived) => {
      await setStatus(uid, { isActive: true })
      for (const [id, allowed] of [['d_live', live], ['d_archived', archived]] as const) {
        const minted = await mint(uid, id)
        expect(minted.status).toBe(allowed ? 200 : 403)
        expect(minted.message).not.toBe('User is inactive')
        expect((await redeemAs(uid, createEmbedToken(id, uid, SECRET))).status).toBe(allowed ? 302 : 403)
      }
    })

    describe.each(NOT_ACTIVE)('%s', (_label, over) => {
      it.each(who)('%s: no token, no cookie, no redirect', async (uid) => {
        await setStatus(uid, over)
        // The same answer whatever the dashboard is, even one that does not
        // exist: the status is checked before anything about it is read.
        for (const id of ['d_live', 'd_archived', 'nonexistent']) {
          const minted = await mint(uid, id)
          expectRefused(minted, 403)
          expect(minted.message).toBe('User is inactive')
          const redeemed = await redeemAs(uid, createEmbedToken(id, uid, SECRET))
          expectRefused(redeemed, 403)
          expect(redeemed.message).toBe('User is inactive')
        }
        expect(setCookie).not.toHaveBeenCalled()
      })

      it.each([['admin_ok', 'd_live'], ['admin_ok', 'd_archived'], ['mod_in', 'd_live'], ['user_ok', 'd_live']])(
        '%s minted for %s while active, then the status changed',
        async (uid, id) => {
          const { token } = await mint(uid, id)
          await setStatus(uid, over)
          const a = await redeemAs(uid, token!)
          expectRefused(a, 403)
          expect(a.message).toBe('User is inactive')
        },
      )
    })
  })

  // ── Access the client judges differently ──────────────────────────────────

  // The page's own check reads neither of these (pinned in
  // tests/composables/firestoreServiceAccess.test.ts). The server's answer is
  // the one that counts: refused, for the access reason, archived or not.
  it.each([
    ['a direct grant under a folder that revokes the user', { f_in: { restrictions: { revoke: ['user_ok'], expiry: {} } } }, 'Restricted by folder: In scope'],
    ['a direct grant under a folder cycle', { f_in: { parentId: 'f_out' }, f_out: { parentId: 'f_in' } }, 'Folder chain has a cycle'],
  ])('%s: refused, live and archived alike', async (_label, change, message) => {
    const tokens = { d_live: createEmbedToken('d_live', 'user_ok', SECRET), d_archived: createEmbedToken('d_archived', 'user_ok', SECRET) }
    for (const [id, over] of Object.entries(change)) {
      await fake.db.collection('folders').doc(id).update({ inheritPermissions: true, access: { direct: { users: [], groups: [] }, company: [] }, ...over })
    }
    for (const id of ['d_live', 'd_archived'] as const) {
      const minted = await mint('user_ok', id)
      expectRefused(minted, 403)
      expect(minted.message).toBe(message)
      const redeemed = await redeemAs('user_ok', tokens[id])
      expectRefused(redeemed, 403)
      expect(redeemed.message).toBe(message)
    }
    expect(setCookie).not.toHaveBeenCalled()
  })

  // ── Redeeming ─────────────────────────────────────────────────────────────

  describe('GET /api/embed/{token}', () => {
    it.each(['admin_ok', 'mod_in', 'user_ok'])('302 to the dashboard\'s URL for %s', async (uid) => {
      const { token } = await mint(uid, 'd_live')
      expect(await redeemAs(uid, token!)).toMatchObject({ status: 302, redirect: URL_1 })
    })

    it('302 to the sheet URL for a sheet', async () => {
      const { token } = await mint('user_ok', 'd_sheet')
      expect((await redeemAs('user_ok', token!)).redirect).toBe(SHEET_URL)
    })

    describe('what changed after the token was minted counts', () => {
      it.each([['mod_in', 403], ['user_ok', 403], ['admin_ok', 302]] as const)('archived: %s → %i', async (uid, status) => {
        const { token } = await mint(uid, 'd_live')
        await setDash('d_live', { isArchived: true })
        const a = await redeemAs(uid, token!)
        if (status === 302) expect(a).toMatchObject({ status, redirect: URL_1 })
        else expectRefused(a, status)
      })

      it('unarchived again: the same token works', async () => {
        const { token } = await mint('user_ok', 'd_live')
        await setDash('d_live', { isArchived: true })
        expectRefused(await redeemAs('user_ok', token!), 403)
        await setDash('d_live', { isArchived: false })
        expect((await redeemAs('user_ok', token!)).status).toBe(302)
      })

      it('grant removed', async () => {
        const { token } = await mint('user_ok', 'd_live')
        await setDash('d_live', { access: { direct: { users: [], groups: [] }, company: [] } })
        expectRefused(await redeemAs('user_ok', token!), 403)
      })

      it('moderator taken off the folder', async () => {
        const { token } = await mint('mod_in', 'd_live')
        await fake.db.collection('folders').doc('f_in').update({ assignedModerators: [] })
        expectRefused(await redeemAs('mod_in', token!), 403)
      })

      it('admin named in the revoke list', async () => {
        const { token } = await mint('admin_ok', 'd_live')
        await setDash('d_live', { restrictions: { revoke: ['admin_ok'], expiry: {} } })
        expectRefused(await redeemAs('admin_ok', token!), 403)
      })

      it.each(['admin_ok', 'mod_in', 'user_ok'])('account disabled: %s', async (uid) => {
        const { token } = await mint(uid, 'd_live')
        await setUser(uid, { isActive: false })
        expectRefused(await redeemAs(uid, token!), 403)
        // T32 / OD-11 — turned back on within the token's 300 s, it opens again
        await setUser(uid, { isActive: true })
        expect((await redeemAs(uid, token!)).status).toBe(302)
      })

      it('admin demoted to user, on an archived dashboard', async () => {
        const { token } = await mint('admin_ok', 'd_archived')
        await setUser('admin_ok', { role: 'user' })
        expectRefused(await redeemAs('admin_ok', token!), 403)
      })

      it.each(['admin_ok', 'mod_in', 'user_ok'])('URL changed: %s gets the new one', async (uid) => {
        const { token } = await mint(uid, 'd_live')
        await setDash('d_live', { lookerEmbedUrl: URL_2 })
        expect((await redeemAs(uid, token!)).redirect).toBe(URL_2)
      })

      it('URL removed', async () => {
        const { token } = await mint('user_ok', 'd_live')
        await setDash('d_live', { lookerEmbedUrl: '' })
        expectRefused(await redeemAs('user_ok', token!), 404)
      })
    })

    it('refuses a valid token whose dashboard or profile does not exist', async () => {
      expectRefused(await redeemAs('user_ok', createEmbedToken('nonexistent', 'user_ok', SECRET)), 404)
      expectRefused(await redeemAs('uid_stranger', createEmbedToken('d_live', 'uid_stranger', SECRET)), 403)
    })

    it.each(['users', 'dashboards', 'folders'])('503 and no redirect when reading %s fails', async (name) => {
      const { token } = await mint('user_ok', 'd_live')
      broken.add(name)
      expectRefused(await redeemAs('user_ok', token!), 503)
    })

    it('403 for the token format from before dashboardId', async () => {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(SECRET).digest(), iv)
      const body = Buffer.concat([
        cipher.update(JSON.stringify({ embedUrl: URL_1, uid: 'admin_ok', exp: Math.floor(Date.now() / 1000) + 300 }), 'utf8'),
        cipher.final(),
      ])
      const old = Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')
      const a = await redeemAs('admin_ok', old)
      expectRefused(a, 403)
      expect(a.message).toBe('Invalid or expired token')
    })

    it('400 without a token, 403 for a malformed, foreign or expired one', async () => {
      expectRefused(await redeem(undefined, undefined), 400)
      expectRefused(await redeemAs('user_ok', 'not-a-token'), 403)
      expectRefused(await redeemAs('user_ok', createEmbedToken('d_live', 'user_ok', 'another-secret')), 403)

      vi.useFakeTimers()
      const { token } = await mint('user_ok', 'd_live')
      vi.advanceTimersByTime((TOKEN_TTL_SECONDS + 1) * 1000)
      expectRefused(await redeemAs('user_ok', token!), 403)
    })

    it('403 when the cookie is missing, made up, someone else\'s, or the token itself', async () => {
      const { token } = await mint('user_ok', 'd_live')
      for (const cookie of [undefined, '', 'made-up', createEmbedSession('admin_ok', SECRET), token]) {
        const a = await redeem(token, cookie)
        expectRefused(a, 403)
        expect(a.message).toBe('Invalid or expired token')
      }
    })
  })
})

it('500 and no redirect when Firestore is not available at all', async () => {
  firestoreMode = true
  const { token } = await mint('user_ok', 'd_live')
  dbAvailable = false
  expectRefused(await redeemAs('user_ok', token!), 500)
  expectRefused(await mint('user_ok', 'd_live'), 500)
})
