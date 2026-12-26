/**
 * Tests for app/utils/returnTo.ts (TC 6.1.1)
 *
 * Auth middleware bounces an unauthenticated request to `/login?returnTo=…` so
 * the user lands back where they were headed. That value round-trips through
 * the URL, so it is attacker-controlled: the sanitiser is the only thing
 * standing between our login page and an open redirect.
 */

import { describe, it, expect } from 'vitest'
import { loginUrl, safeReturnTo, shouldRemember, DEFAULT_LANDING } from '../../app/utils/returnTo'

describe('shouldRemember', () => {
  it('remembers a protected route the user was actually trying to reach', () => {
    expect(shouldRemember('/admin/permissions')).toBe(true)
    expect(shouldRemember('/dashboard/view/dash_1')).toBe(true)
  })

  it('keeps the query, since the permission editor is addressed by it', () => {
    expect(shouldRemember('/admin/permissions?dashboard=dash_1')).toBe(true)
  })

  it('does not remember the login page itself — that would loop', () => {
    expect(shouldRemember('/login')).toBe(false)
    expect(shouldRemember('/login?returnTo=/admin/users')).toBe(false)
  })

  it('does not remember the index redirect', () => {
    expect(shouldRemember('/')).toBe(false)
  })
})

describe('safeReturnTo', () => {
  it('returns an in-app path unchanged, query included', () => {
    expect(safeReturnTo('/admin/permissions?dashboard=dash_1')).toBe(
      '/admin/permissions?dashboard=dash_1'
    )
  })

  it('falls back when there is no returnTo at all', () => {
    expect(safeReturnTo(undefined)).toBe(DEFAULT_LANDING)
    expect(safeReturnTo(null)).toBe(DEFAULT_LANDING)
  })

  it('falls back on a repeated query param, which arrives as an array', () => {
    expect(safeReturnTo(['/admin/users', '/login'])).toBe(DEFAULT_LANDING)
  })

  it('refuses an absolute URL', () => {
    expect(safeReturnTo('https://evil.example/steal')).toBe(DEFAULT_LANDING)
    expect(safeReturnTo('http://evil.example')).toBe(DEFAULT_LANDING)
  })

  it('refuses a scheme-relative URL — the browser treats // as absolute', () => {
    expect(safeReturnTo('//evil.example/steal')).toBe(DEFAULT_LANDING)
  })

  it('refuses the backslash variant that normalises into //', () => {
    expect(safeReturnTo('/\\evil.example')).toBe(DEFAULT_LANDING)
  })

  it('refuses a path that would bounce straight back to login', () => {
    expect(safeReturnTo('/login')).toBe(DEFAULT_LANDING)
  })

  it('trims surrounding whitespace before deciding', () => {
    expect(safeReturnTo('  /admin/users  ')).toBe('/admin/users')
    expect(safeReturnTo('  https://evil.example  ')).toBe(DEFAULT_LANDING)
  })

  it('honours a caller-supplied fallback', () => {
    expect(safeReturnTo('https://evil.example', '/dashboard/discover')).toBe('/dashboard/discover')
  })
})

// PR-1c: the session code hands the result to location.replace, so the path is
// parsed, and the query is kept by route, key and value.
describe('safeReturnTo — path (PR-1c)', () => {
  it.each([
    '/login/', '/Login', '/LOGIN?x=1', '/%6Cogin', '/login/x',
    '/invite/accept?code=123e4567-e89b-42d3-a456-426614174000', '/INVITE/accept', '/invite',
    '/\t/evil.example', '/\n/evil.example', '/a\\b', '/dashboard/../login', '/./', '/%zz',
    '/dashboard/view/a%2Fb', '/dashboard/view/someone@example.com', '/dashboard/view/aaa.bbb.ccc',
    `/dashboard/view/${'x'.repeat(129)}`, `/dashboard?${'x'.repeat(2048)}`,
  ])('refuses %j', (path) => {
    expect(safeReturnTo(path)).toBe(DEFAULT_LANDING)
  })

  it.each([
    '/dashboard', '/dashboard/discover', '/dashboard/view/dash_1', '/profile', '/admin/users',
    '/admin/explorer/folder_1700000000000', '/manage/explorer/folder-a', '/admin/permissions?folder=f_1', '/manage/permissions?dashboard=dash_1',
    '/dashboard/discover?filter=my&type=sheet&company=STTH&folder=f_1&tag=tag_1,tag_2',
  ])('keeps %j as it is', (path) => {
    expect(safeReturnTo(path)).toBe(path)
  })

  it('drops the hash', () => {
    expect(safeReturnTo('/dashboard#access_token=x')).toBe('/dashboard')
  })
})

describe('safeReturnTo — query (T15, T38)', () => {
  it('T15: a nested returnTo, a code, a reason, a token or an address never comes along', () => {
    expect(safeReturnTo('/admin/permissions?dashboard=d1&returnTo=/admin/users&reason=revoked&code=c&token=t&email=a@b.c&uid=u'))
      .toBe('/admin/permissions?dashboard=d1')
  })

  it('T38: a key only counts on its own route', () => {
    expect(safeReturnTo('/dashboard/discover?dashboard=d1')).toBe('/dashboard/discover')
    expect(safeReturnTo('/admin/users?folder=f1')).toBe('/admin/users')
  })

  it.each([
    'filter=all', 'type=ALL', 'company=a@b.c', 'company=', 'folder=aaa.bbb.ccc', 'folder=a/b', `folder=${'x'.repeat(129)}`,
    'tag=ok,no@no', 'tag=a,,b', `tag=${Array.from({ length: 21 }, (_, i) => `t${i}`).join(',')}`,
  ])('T38: drops %s and keeps the rest', (bad) => {
    const good = bad.startsWith('type') ? 'filter=my' : 'type=sheet'
    expect(safeReturnTo(`/dashboard/discover?${bad}&${good}`)).toBe(`/dashboard/discover?${good}`)
  })

  it('T38: a repeated key is dropped whole, not guessed', () => {
    expect(safeReturnTo('/admin/permissions?dashboard=d1&dashboard=d2')).toBe('/admin/permissions')
    expect(safeReturnTo('/admin/permissions?dashboard=d1&dashboard=d1&folder=f1')).toBe('/admin/permissions?folder=f1')
  })
})

describe('loginUrl', () => {
  it('carries a reason and a checked way back', () => {
    expect(loginUrl('revoked', '/admin/permissions?dashboard=d1&code=c')).toBe('/login?reason=revoked&returnTo=%2Fadmin%2Fpermissions%3Fdashboard%3Dd1')
  })
  it('leaves out what is not there, or not allowed', () => {
    expect(loginUrl(null)).toBe('/login')
    expect(loginUrl('session', '/invite/accept?code=c')).toBe('/login?reason=session')
    expect(loginUrl('session', '/login?returnTo=/admin')).toBe('/login?reason=session')
  })
  it('survives the round trip through the login page', () => {
    const url = new URL(loginUrl('session', '/dashboard/discover?tag=t1,t2&filter=my'), 'http://x')
    expect(safeReturnTo(url.searchParams.get('returnTo'))).toBe('/dashboard/discover?filter=my&tag=t1,t2')
  })
})
