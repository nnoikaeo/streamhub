/**
 * The embed proxy against the real Firestore emulator (PR-1a).
 *
 * tests/server/embedProxy.test.ts covers every case on an in-memory fake. This
 * runs the main path — mint, change something, redeem — on real documents, so
 * the reads, the ids and a stored `Timestamp` expiry are Firestore's own.
 *
 * Run: `npm run emulators` in one terminal, then `npm run test:emulator`.
 * Same guards as the other emulator tests; synthetic data named after one run.
 */

import { describe, it, expect, vi, beforeAll, beforeEach, afterAll } from 'vitest'
import type { H3Event } from 'h3'
import { getCookie, readBody } from 'h3'
import { initializeApp, deleteApp, type App } from 'firebase-admin/app'
import { FieldValue, getFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore'
import { verifyEmulators } from '../../scripts/emulatorProbe'
import { createEmbedSession } from '../../server/utils/embedToken'
import requestHandler from '../../server/api/embed/request.post'
import tokenHandler from '../../server/api/embed/[token].get'

let routeDb: Firestore

vi.mock('../../server/utils/firestoreAdmin', async importOriginal => ({
  ...await importOriginal<typeof import('../../server/utils/firestoreAdmin')>(),
  isFirestoreMode: () => true,
  getAdminDb: () => routeDb,
}))
vi.mock('h3', async importOriginal => ({
  ...await importOriginal<typeof import('h3')>(),
  readBody: vi.fn(),
  getCookie: vi.fn(),
  setCookie: vi.fn(),
  setResponseStatus: vi.fn((event, code) => { event.status = code }),
  sendRedirect: vi.fn((_event, url) => ({ redirect: url })),
}))

let app: App

beforeAll(async () => {
  const decision = decideEmulatorEnv({
    useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS,
    projectId: process.env.GCLOUD_PROJECT,
    firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
    authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (decision.mode !== 'emulator') {
    throw new Error(`Refusing to run: ${decision.mode === 'refuse' ? decision.reason : 'emulator mode is not set (run through npm run test:emulator)'}`)
  }
  const probe = await verifyEmulators(decision)
  if (!probe.ok) throw new Error(`Refusing to run: ${probe.reason} — start the emulators with: npm run emulators`)
  app = initializeApp({ projectId: decision.projectId }, 'embed-emulator-test')
  routeDb = getFirestore(app)
})

afterAll(async () => {
  if (app) await deleteApp(app)
})

const URL_1 = 'https://lookerstudio.google.com/embed/reporting/synthetic-one'
const URL_2 = 'https://lookerstudio.google.com/embed/reporting/synthetic-two'
const runId = Date.now().toString(36)
let n = 0
let id: { admin: string, mod: string, user: string, folder: string, dash: string }

beforeEach(async () => {
  const p = `qa1a_${runId}_${++n}`
  id = { admin: `${p}_admin`, mod: `${p}_mod`, user: `${p}_user`, folder: `${p}_folder`, dash: `${p}_dash` }
  const account = (role: string) => ({ email: 'synthetic@example.com', role, company: 'STTH', groups: [], isActive: true })
  await Promise.all([
    routeDb.doc(`users/${id.admin}`).set(account('admin')),
    routeDb.doc(`users/${id.mod}`).set(account('moderator')),
    routeDb.doc(`users/${id.user}`).set(account('user')),
    routeDb.doc(`folders/${id.folder}`).set({ name: p, parentId: null, assignedModerators: [id.mod], isActive: true }),
    routeDb.doc(`dashboards/${id.dash}`).set({
      name: p, type: 'looker', folderId: id.folder, lookerEmbedUrl: URL_1, isArchived: false,
      access: { direct: { users: [id.user], groups: [] }, company: [] }, restrictions: { revoke: [], expiry: {} },
    }),
  ])
})

async function call(handler: (e: H3Event) => unknown, uid?: string) {
  const event = { context: uid ? { auth: { uid } } : {} } as unknown as H3Event & { status?: number }
  try {
    const raw = await handler(event) as { redirect?: string, data?: { token: string } }
    return { status: raw.redirect ? 302 : event.status ?? 200, redirect: raw.redirect, token: raw.data?.token }
  } catch (e: unknown) {
    return { status: getErrorStatus(e) ?? -1, redirect: undefined, token: undefined }
  }
}

function mint(uid: string) {
  vi.mocked(readBody).mockResolvedValue({ dashboardId: id.dash })
  return call(requestHandler, uid)
}
async function mintToken(uid: string) {
  const { token } = await mint(uid)
  if (!token) throw new Error('setup: no token minted')
  return token
}
function redeem(uid: string, token: string) {
  vi.mocked(getRouterParam).mockReturnValue(token)
  vi.mocked(getCookie).mockReturnValue(createEmbedSession(uid, 'test-embed-secret'))
  return call(tokenHandler)
}
const dash = () => routeDb.doc(`dashboards/${id.dash}`)

describe('embed proxy on the Firestore emulator', () => {
  it('archived: minting and redeeming work for the admin only', async () => {
    const tokens = { admin: await mintToken(id.admin), mod: await mintToken(id.mod), user: await mintToken(id.user) }
    await dash().update({ isArchived: true })

    expect((await mint(id.admin)).status).toBe(200)
    expect((await mint(id.mod)).status).toBe(403)
    expect((await mint(id.user)).status).toBe(403)

    expect(await redeem(id.admin, tokens.admin)).toMatchObject({ status: 302, redirect: URL_1 })
    expect(await redeem(id.mod, tokens.mod)).toMatchObject({ status: 403, redirect: undefined })
    expect(await redeem(id.user, tokens.user)).toMatchObject({ status: 403, redirect: undefined })
  })

  it('unarchived: open again for everyone with access', async () => {
    await dash().update({ isArchived: true })
    await dash().update({ isArchived: false, archivedAt: null })
    for (const uid of [id.admin, id.mod, id.user]) expect((await mint(uid)).status).toBe(200)
  })

  it('a changed URL is the one that opens', async () => {
    const token = await mintToken(id.user)
    await dash().update({ lookerEmbedUrl: URL_2 })
    expect((await redeem(id.user, token)).redirect).toBe(URL_2)
  })

  it.each([['false', false], ['null', null], ['"true"', 'true'], ['"false"', 'false'], ['1', 1], ['0', 0], ['{}', {}], ['[]', []], ['missing', FieldValue.delete()]])(
    'isActive %s: no token before, no redirect after',
    async (_label, isActive) => {
      const tokens = { admin: await mintToken(id.admin), mod: await mintToken(id.mod), user: await mintToken(id.user) }
      for (const who of ['admin', 'mod', 'user'] as const) {
        await routeDb.doc(`users/${id[who]}`).update({ isActive })
        expect(await mint(id[who])).toMatchObject({ status: 403, token: undefined })
        expect(await redeem(id[who], tokens[who])).toMatchObject({ status: 403, redirect: undefined })
      }
    },
  )

  it.each([
    ['the account is disabled', () => routeDb.doc(`users/${id.user}`).update({ isActive: false }), 403],
    ['the profile is gone', () => routeDb.doc(`users/${id.user}`).delete(), 403],
    ['the grant is removed', () => dash().update({ 'access.direct.users': [] }), 403],
    ['the access expired (a stored Timestamp)', () => dash().update({ [`restrictions.expiry.${id.user}`]: Timestamp.fromMillis(Date.now() - 1000) }), 403],
    ['the dashboard is gone', () => dash().delete(), 404],
  ] as const)('refused after %s', async (_label, change, status) => {
    const token = await mintToken(id.user)
    await change()
    expect(await redeem(id.user, token)).toMatchObject({ status, redirect: undefined })
  })
})
