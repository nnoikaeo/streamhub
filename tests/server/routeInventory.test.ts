/**
 * Every production API route, by who may call it — read from server/api, so a
 * new route file fails here until someone decides whether it needs a sign-in.
 */

import { describe, it, expect, vi } from 'vitest'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { H3Event } from 'h3'
import { isProtectedRoute, isPublicRoute } from '../../server/utils/authRoutes'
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

describe('GET /api/livez', () => {
  it('answers without a sign-in, with nothing but the status', () => {
    const event = { context: {} } as unknown as H3Event
    expect(livez(event)).toEqual({ status: 'ok' })
    expect(headers).toEqual({ 'Cache-Control': 'no-store' })
  })
})
