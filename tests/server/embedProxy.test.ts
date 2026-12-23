import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { H3Event } from 'h3'

import { getCookie, readBody, sendRedirect, setCookie } from 'h3'
import { createEmbedToken, verifyEmbedToken, createEmbedSession, verifyEmbedSession } from '../../server/utils/embedToken'
import { findById } from '../../server/utils/jsonDatabase'
import { validateCompanyAccess } from '../../server/utils/companyAccess'
import { checkDashboardAccess } from '../../shared/utils/dashboardAccess'
import type { User } from '~/types/dashboard'

// Import handlers (defineEventHandler is mocked to return the function directly)
import requestHandler from '../../server/api/embed/request.post'
import tokenHandler from '../../server/api/embed/[token].get'

// --- Mock dependencies before importing handlers ---

// Mock embedToken — signing itself is covered in embedToken.test.ts
vi.mock('../../server/utils/embedToken', () => ({
  createEmbedToken: vi.fn(() => 'mock.token'),
  verifyEmbedToken: vi.fn(),
  createEmbedSession: vi.fn(() => 'mock.session'),
  resolveEmbedSecret: vi.fn((v: string | undefined) => v || ''),
  verifyEmbedSession: vi.fn(),
  SESSION_COOKIE_NAME: '__session',
  SESSION_TTL_SECONDS: 3600,
}))

// Mock jsonDatabase
vi.mock('../../server/utils/jsonDatabase', () => ({
  findById: vi.fn(),
  readJSON: vi.fn(() => []),
}))

// Mock companyAccess
vi.mock('../../server/utils/companyAccess', () => ({
  validateCompanyAccess: vi.fn(),
}))
vi.mock('../../shared/utils/dashboardAccess', () => ({
  checkDashboardAccess: vi.fn(),
}))

// Mock apiResponse
vi.mock('../../server/utils/apiResponse', () => ({
  sendForbidden: vi.fn((_event, message) => ({ success: false, error: 'Forbidden', message })),
  sendUnauthorized: vi.fn((_event, message) => ({ success: false, error: 'Unauthorized', message })),
}))

// Mock h3 utilities used by handlers
vi.mock('h3', () => ({
  readBody: vi.fn(),
  sendRedirect: vi.fn((_event, url, code) => ({ __redirect: true, url, code })),
  setResponseStatus: vi.fn(),
  setCookie: vi.fn(),
  getCookie: vi.fn(),
}))

// Helper: create a fake H3Event. The handlers only read `context`, so the stub
// is deliberately partial and asserted through `unknown` rather than `any`.
interface MockEventOverrides {
  context?: Record<string, unknown>
  [key: string]: unknown
}

/** A stored dashboard row as the JSON store holds it. */
function storedDashboard(lookerEmbedUrl: string) {
  return { id: 'dash_001', lookerEmbedUrl }
}

/**
 * A full user row — validateCompanyAccess resolves to `User`, so the mocked
 * return value has to be one. Only uid and role affect these assertions.
 */
function storedUser(over: Partial<User> = {}): User {
  return {
    uid: 'user_admin',
    email: 'admin@example.com',
    firstName: 'Admin',
    role: 'admin',
    company: 'ORAY',
    groups: [],
    isActive: true,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    ...over,
  }
}

function createMockEvent(overrides: MockEventOverrides = {}): H3Event {
  return {
    context: { auth: { uid: 'user_admin' }, ...overrides.context },
    node: { req: {}, res: {} },
    ...overrides,
  } as unknown as H3Event
}

// ========================================
// POST /api/embed/request
// ========================================
describe('POST /api/embed/request', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should return token and proxyUrl for valid request', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'dash_001' })
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: storedUser(), reason: 'Admin access' })
    vi.mocked(findById).mockResolvedValue(storedDashboard('https://lookerstudio.google.com/embed/abc'))
    vi.mocked(checkDashboardAccess).mockReturnValue({ allowed: true, code: 'ADMIN', reason: 'Admin access' })
    vi.mocked(createEmbedToken).mockReturnValue('test.token')

    const result = await requestHandler(event)

    expect(result).toEqual({
      success: true,
      data: {
        token: 'test.token',
        proxyUrl: '/api/embed/test.token',
      },
    })
    expect(createEmbedToken).toHaveBeenCalledWith(
      'https://lookerstudio.google.com/embed/abc',
      'user_admin',
      'test-embed-secret'
    )
  })

  it('binds the token to this browser with a __session cookie', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'dash_001' })
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: storedUser(), reason: 'ok' })
    vi.mocked(findById).mockResolvedValue(storedDashboard('https://lookerstudio.google.com/embed/abc'))
    vi.mocked(checkDashboardAccess).mockReturnValue({ allowed: true, code: 'DASHBOARD_GRANT', reason: 'ok' })
    vi.mocked(createEmbedSession).mockReturnValue('sealed-session')

    await requestHandler(event)

    expect(createEmbedSession).toHaveBeenCalledWith('user_admin', 'test-embed-secret')
    expect(setCookie).toHaveBeenCalledWith(
      event,
      '__session',
      'sealed-session',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax', path: '/' })
    )
  })

  it('should throw 400 if dashboardId is missing', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({})

    await expect(requestHandler(event)).rejects.toThrow('dashboardId is required')
  })

  it('should return 401 if no auth uid', async () => {
    const event = createMockEvent({ context: { auth: null } })
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'dash_001' })

    const result = await requestHandler(event)

    expect(result).toEqual({ success: false, error: 'Unauthorized', message: 'Authentication required' })
  })

  it('should return 403 if company access denied', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'dash_001' })
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: false, user: null, reason: 'User not found' })

    const result = await requestHandler(event)

    expect(result).toEqual({ success: false, error: 'Forbidden', message: 'User not found' })
  })

  it('should throw 404 if dashboard not found', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'nonexistent' })
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: storedUser(), reason: 'ok' })
    vi.mocked(findById).mockResolvedValue(null)

    await expect(requestHandler(event)).rejects.toThrow('Dashboard "nonexistent" not found')
  })

  it('should return 403 if dashboard access denied', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'dash_001' })
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: storedUser({ uid: 'user1', role: 'user' }), reason: 'ok' })
    vi.mocked(findById).mockResolvedValue(storedDashboard('https://example.com'))
    vi.mocked(checkDashboardAccess).mockReturnValue({ allowed: false, code: 'NO_GRANT', reason: 'No matching access rule' })

    const result = await requestHandler(event)

    expect(result).toEqual({ success: false, error: 'Forbidden', message: 'No matching access rule' })
  })

  it('should throw 404 if dashboard has no embed URL', async () => {
    const event = createMockEvent()
    vi.mocked(readBody).mockResolvedValue({ dashboardId: 'dash_001' })
    vi.mocked(validateCompanyAccess).mockResolvedValue({ allowed: true, user: storedUser(), reason: 'ok' })
    vi.mocked(findById).mockResolvedValue({ id: 'dash_001' }) // no lookerEmbedUrl
    vi.mocked(checkDashboardAccess).mockReturnValue({ allowed: true, code: 'DASHBOARD_GRANT', reason: 'ok' })

    await expect(requestHandler(event)).rejects.toThrow('No embed URL configured for this dashboard')
  })
})

// ========================================
// GET /api/embed/[token]
// ========================================
describe('GET /api/embed/[token]', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should 302 redirect to embed URL for valid token', async () => {
    const event = createMockEvent()
    vi.mocked(getRouterParam).mockReturnValue('valid-token')
    vi.mocked(verifyEmbedToken).mockReturnValue({
      embedUrl: 'https://lookerstudio.google.com/embed/abc',
      uid: 'user_admin',
      exp: 2000000000,
    })
    vi.mocked(getCookie).mockReturnValue('sealed-session')
    vi.mocked(verifyEmbedSession).mockReturnValue({ uid: 'user_admin', exp: 2000000000 })

    await tokenHandler(event)

    expect(sendRedirect).toHaveBeenCalledWith(event, 'https://lookerstudio.google.com/embed/abc', 302)
  })

  it('should throw 403 for invalid/expired token', async () => {
    const event = createMockEvent()
    vi.mocked(getRouterParam).mockReturnValue('expired-token')
    vi.mocked(verifyEmbedToken).mockReturnValue(null)

    await expect(tokenHandler(event)).rejects.toThrow('Invalid or expired token')
  })

  it('should throw 400 if token param is missing', async () => {
    const event = createMockEvent()
    vi.mocked(getRouterParam).mockReturnValue(undefined)

    await expect(tokenHandler(event)).rejects.toThrow('Token is required')
  })

  it('should throw 403 when the browser has no session cookie', async () => {
    const event = createMockEvent()
    vi.mocked(getRouterParam).mockReturnValue('valid-token')
    vi.mocked(verifyEmbedToken).mockReturnValue({
      embedUrl: 'https://lookerstudio.google.com/embed/abc',
      uid: 'user_admin',
      exp: 2000000000,
    })
    vi.mocked(getCookie).mockReturnValue(undefined)
    vi.mocked(verifyEmbedSession).mockReturnValue(null)

    await expect(tokenHandler(event)).rejects.toThrow('Invalid or expired token')
    expect(sendRedirect).not.toHaveBeenCalled()
  })

  // A token lifted from one person's iframe and opened in another person's
  // browser: the token is valid, the cookie is valid, the uids differ.
  it('should throw 403 when the session belongs to a different user', async () => {
    const event = createMockEvent()
    vi.mocked(getRouterParam).mockReturnValue('valid-token')
    vi.mocked(verifyEmbedToken).mockReturnValue({
      embedUrl: 'https://lookerstudio.google.com/embed/abc',
      uid: 'user_admin',
      exp: 2000000000,
    })
    vi.mocked(getCookie).mockReturnValue('someone-elses-session')
    vi.mocked(verifyEmbedSession).mockReturnValue({ uid: 'user_other', exp: 2000000000 })

    await expect(tokenHandler(event)).rejects.toThrow('Invalid or expired token')
    expect(sendRedirect).not.toHaveBeenCalled()
  })
})
