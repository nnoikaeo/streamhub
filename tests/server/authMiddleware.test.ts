import { describe, it, expect } from 'vitest'
import { isProtectedRoute, isPublicRoute, PUBLIC_ROUTES } from '../../server/utils/authRoutes'

// Route matching for server/middleware/auth.ts, read from the real lists.
// This file used to keep its own copy of them, so it went on passing while
// asserting that /api/invitations/check and /accept skip auth — which was the
// hole fix/invitation-admin-guard closed.

describe('auth middleware route matching', () => {
  describe('POST /api/invitations (regression: trailing-slash 503 bug)', () => {
    it('is a protected route', () => {
      // Previously failed because prefix was "/api/invitations/" (with trailing slash)
      expect(isProtectedRoute('/api/invitations')).toBe(true)
    })

    it('is NOT a public route', () => {
      expect(isPublicRoute('/api/invitations')).toBe(false)
    })
  })

  describe('child invitation routes', () => {
    it.each(['/api/invitations/check', '/api/invitations/accept', '/api/invitations/bulk', '/api/invitations/reactivate', '/api/invitations/inv_1'])(
      '%s needs a verified token',
      (path) => {
        expect(isProtectedRoute(path)).toBe(true)
        expect(isPublicRoute(path)).toBe(false)
      },
    )

    it('/api/invitations/verify is the one production route that skips auth', () => {
      expect(isProtectedRoute('/api/invitations/verify')).toBe(true)
      expect(isPublicRoute('/api/invitations/verify')).toBe(true)
      expect(PUBLIC_ROUTES.filter(r => !r.startsWith('/api/mock/'))).toEqual(['/api/invitations/verify'])
    })

    it('public routes match exactly, not as a prefix', () => {
      expect(isPublicRoute('/api/invitations/verify-anything')).toBe(false)
      expect(isPublicRoute('/api/invitations/verify/')).toBe(false)
      expect(isPublicRoute('/api/mock/invitations/accept/extra')).toBe(false)
    })
  })

  describe('non-invitation routes', () => {
    it('/api/mock/* is protected', () => {
      expect(isProtectedRoute('/api/mock/users')).toBe(true)
    })

    it('/api/sheet/* is protected', () => {
      expect(isProtectedRoute('/api/sheet/check-sharing')).toBe(true)
    })

    it('/api/users/* is protected', () => {
      expect(isProtectedRoute('/api/users/uid_1/active')).toBe(true)
    })

    it('/api/health is protected', () => {
      expect(isProtectedRoute('/api/health')).toBe(true)
    })

    it('/dashboard is not protected', () => {
      expect(isProtectedRoute('/dashboard')).toBe(false)
    })

    it('/api/thumbnail is not protected', () => {
      expect(isProtectedRoute('/api/thumbnail')).toBe(false)
    })
  })
})
