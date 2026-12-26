/**
 * Every production API route, by who may call it — read from server/api, so a
 * new route file fails here until someone decides whether it needs a sign-in.
 */

import { describe, it, expect, vi } from 'vitest'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { isProtectedRoute, isPublicRoute, needsRevocationCheck } from '../../server/utils/authRoutes'
import livez from '../../server/api/livez.get'

const headers: Record<string, unknown> = {}
vi.mock('h3', async importOriginal => ({
  ...await importOriginal<typeof import('h3')>(),
  setResponseHeader: (_event: unknown, name: string, value: unknown) => { headers[name] = value },
}))

const API = join(import.meta.dirname, '../../server/api')

/** `invitations/[id].put.ts` → `/api/invitations/[id]` */
const routes = (readdirSync(API, { recursive: true }) as string[])
  .filter(f => f.endsWith('.ts'))
  .map(f => `/api/${f.replaceAll('\\', '/').replace(/(\.(get|post|put|patch|delete))?\.ts$/, '').replace(/\/index$/, '')}`)
  // A 404 outside dev (blockMockApi.ts)
  .filter(r => !r.startsWith('/api/mock/'))

describe('production API routes', () => {
  it('only these three answer without an ID token', () => {
    const open = routes.filter(r => !isProtectedRoute(r) || isPublicRoute(r))
    expect(open.sort()).toEqual([
      '/api/embed/[token]', // an iframe navigation: sealed token + __session cookie
      '/api/invitations/verify', // before sign-in on /invite/accept
      '/api/livez', // uptime monitor
    ])
  })

  it('reads the real tree', () => {
    expect(routes).toContain('/api/health')
    expect(routes).toContain('/api/audit')
    expect(routes).toContain('/api/audit/export')
    expect(routes).toContain('/api/embed/request')
  })

  it('the thumbnail route is gone', () => {
    expect(routes.filter(r => r.includes('thumbnail'))).toEqual([])
  })
})

/**
 * D6 (PR-1b): what each production route does with an ID token, by method and
 * path. A new file, a new method or a route moved out of the protected prefixes
 * fails here until this table says what it should be.
 */
describe('D6 — who checks whether the token was revoked', () => {
  const everyFile = (readdirSync(API, { recursive: true, withFileTypes: true }))
    .filter(f => f.isFile())
    .map(f => join(f.parentPath, f.name).slice(API.length + 1).replaceAll('\\', '/'))

  const inventory = Object.fromEntries(everyFile.filter(f => !f.startsWith('mock/')).map((f) => {
    const [, path, method] = f.match(/^(.*)\.(get|post|put|patch|delete)\.ts$/) ?? [undefined, f, 'ANY']
    const pathname = `/api/${path!.replace(/\/index$/, '')}`
    const kind = !isProtectedRoute(pathname) || isPublicRoute(pathname)
      ? 'no ID token'
      : needsRevocationCheck(method!.toUpperCase(), pathname) ? 'checked' : 'exempt'
    return [`${method!.toUpperCase()} ${pathname}`, kind]
  }))

  it('T15 — 17 routes: 13 checked, 1 exempt, 3 without an ID token', () => {
    expect(inventory).toEqual({
      'POST /api/embed/request': 'checked',
      'GET /api/audit': 'checked',
      'GET /api/audit/export': 'checked',
      'POST /api/audit/log': 'checked',
      'GET /api/health': 'checked',
      'POST /api/invitations': 'checked',
      'POST /api/invitations/bulk': 'checked',
      'PUT /api/invitations/[id]': 'checked',
      'POST /api/invitations/reactivate': 'checked',
      'POST /api/invitations/accept': 'checked',
      'PUT /api/users/[uid]/active': 'checked',
      'POST /api/users/[uid]/revoke-sessions': 'checked',
      'POST /api/sheet/check-sharing': 'checked',
      'GET /api/invitations/check': 'exempt',
      'GET /api/invitations/verify': 'no ID token',
      'GET /api/embed/[token]': 'no ID token',
      'GET /api/livez': 'no ID token',
    })
  })

  it('60 route files in all, 43 of them mock, and no other place that adds routes', () => {
    expect(everyFile).toHaveLength(60)
    expect(everyFile.filter(f => f.startsWith('mock/'))).toHaveLength(43)
    expect(existsSync(join(API, '../routes'))).toBe(false)
  })

  it('T2 — the exemption is one method on one path', () => {
    expect(needsRevocationCheck('GET', '/api/invitations/check')).toBe(false)
    for (const [m, p] of [['POST', '/api/invitations/check'], ['GET', '/api/invitations/check/'], ['GET', '/api/invitations/checks'], ['GET', '/api/invitations'], ['GET', '/api/looker/x'], ['GET', '/api/mockery']] as const) {
      expect(needsRevocationCheck(m, p)).toBe(true)
    }
    expect(needsRevocationCheck('PUT', '/api/mock/users/x')).toBe(false)
  })

  it('T30 — a route outside the protected prefixes shows up as one without an ID token', () => {
    expect(isProtectedRoute('/api/new-thing')).toBe(false)
  })
})

describe('GET /api/livez', () => {
  it('answers without a sign-in, with nothing but the status', () => {
    const event = { context: {} } as unknown as H3Event
    expect(livez(event)).toEqual({ status: 'ok' })
    expect(headers).toEqual({ 'Cache-Control': 'no-store' })
  })
})
