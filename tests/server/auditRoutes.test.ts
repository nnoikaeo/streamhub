/**
 * Who may read and write the audit log. The read routes used to check
 * `role === 'admin'` alone, so a disabled admin kept them; the write route
 * took any signed-in account, profile or not (PR-1a).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { H3Event } from 'h3'
import { queryAuditLogs, getAuditSummary, logAuditEvent } from '../../server/utils/auditLog'
import listHandler from '../../server/api/audit/index.get'
import exportHandler from '../../server/api/audit/export.get'
import logHandler from '../../server/api/audit/log.post'

let firestoreMode = true
let readsFail = false

const user = (uid: string, role: string, isActive: unknown = true) =>
  ({ uid, email: `${uid}@example.com`, firstName: uid, role, company: 'STTH', groups: [], isActive })

const users: Record<string, object> = {
  admin_ok: user('admin_ok', 'admin'),
  admin_off: user('admin_off', 'admin', false),
  admin_nostatus: { ...user('admin_nostatus', 'admin'), isActive: undefined },
  mod_ok: user('mod_ok', 'moderator'),
  mod_off: user('mod_off', 'moderator', false),
  user_ok: user('user_ok', 'user'),
  user_off: user('user_off', 'user', false),
}

const readUser = async (uid: string) => {
  if (readsFail) throw new Error('UNAVAILABLE')
  return users[uid] ?? null
}

vi.mock('../../server/utils/firestoreAdmin', () => ({
  isFirestoreMode: () => firestoreMode,
  getAdminDb: () => ({
    collection: () => ({
      doc: (id: string) => ({
        get: async () => {
          const data = await readUser(id)
          return { id, exists: data !== null, data: () => data }
        },
      }),
    }),
  }),
}))
vi.mock('../../server/utils/jsonDatabase', () => ({
  findById: vi.fn(async (file: string, id: string) => (file === 'users.json' ? await readUser(id) : null)),
}))
vi.mock('../../server/utils/auditLog', () => ({
  queryAuditLogs: vi.fn(async () => ({ items: [], total: 0, page: 1, limit: 25, totalPages: 0 })),
  getAuditSummary: vi.fn(async () => ({ today: 0, thisWeek: 0, thisMonth: 0, uniqueUsers: 0 })),
  logAuditEvent: vi.fn(async () => true),
}))
vi.mock('h3', () => ({
  getQuery: vi.fn(() => ({})),
  getHeader: vi.fn(() => 'test-agent'),
  setResponseHeader: vi.fn(),
  setResponseStatus: vi.fn((event, code) => { event.status = code }),
  readBody: vi.fn(async () => ({ dashboardId: 'd1', dashboardName: 'Synthetic', action: 'view' })),
}))

async function statusOf(handler: (e: H3Event) => Promise<unknown>, uid?: string): Promise<number> {
  const event = { context: uid ? { auth: { uid } } : {} } as unknown as H3Event & { status?: number }
  try {
    await handler(event)
    return event.status ?? 200
  } catch (e: unknown) {
    return getErrorStatus(e) ?? -1
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  readsFail = false
})

describe.each([['Firestore', true], ['JSON', false]] as const)('audit routes — %s mode', (_name, mode) => {
  beforeEach(() => { firestoreMode = mode })

  // caller, GET /api/audit and /export, POST /api/audit/log
  const cases: [string | undefined, number, number][] = [
    ['admin_ok', 200, 200],
    ['admin_off', 403, 403],
    ['admin_nostatus', 403, 403],
    ['mod_ok', 403, 200],
    ['mod_off', 403, 403],
    ['user_ok', 403, 200],
    ['user_off', 403, 403],
    ['uid_no_profile', 403, 403],
    [undefined, 401, 401],
  ]

  it.each(cases)('%s: read %i, write %i', async (uid, read, write) => {
    expect(await statusOf(listHandler, uid)).toBe(read)
    expect(await statusOf(exportHandler, uid)).toBe(read)
    expect(queryAuditLogs).toHaveBeenCalledTimes(read === 200 ? 2 : 0)
    expect(getAuditSummary).not.toHaveBeenCalled()

    expect(await statusOf(logHandler, uid)).toBe(write)
    expect(logAuditEvent).toHaveBeenCalledTimes(write === 200 ? 1 : 0)
  })

  it('names the writer from their profile', async () => {
    await statusOf(logHandler, 'user_ok')
    expect(logAuditEvent).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'user_ok', userName: 'user_ok', userEmail: 'user_ok@example.com', company: 'STTH', dashboardId: 'd1', action: 'view',
    }))
  })
})

it('a failed profile read refuses all three and touches no log', async () => {
  firestoreMode = true
  readsFail = true
  for (const handler of [listHandler, exportHandler, logHandler]) {
    expect(await statusOf(handler, 'admin_ok')).toBe(403)
  }
  expect(queryAuditLogs).not.toHaveBeenCalled()
  expect(logAuditEvent).not.toHaveBeenCalled()
})
