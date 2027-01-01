/**
 * The check of the built server (scripts/build/serverRoutes.ts), on handler
 * lists as Nitro writes them. The build itself runs it on the real one, so a
 * route added by a module stops CI there (COD-GL08C-01, COD-GL08C-02).
 */

import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUILT_MIDDLEWARE, BUILT_ROUTES, checkBuiltRoutes, checkFrameworkOptions, checkRouteRules, checkSources, countBuiltPlugins, readBuiltHandlers,
} from '../../scripts/build/serverRoutes'
import { isProtectedRoute, isPublicRoute } from '../../server/utils/authRoutes'

const ROOT = join(import.meta.dirname, '../..')
const needsToken = (path: string) => isProtectedRoute(path) && !isPublicRoute(path)

const line = (route: string, method = 'ANY', middleware = false) =>
  `  { route: '${route}', handler: _lazy_a1$, lazy: ${!middleware}, middleware: ${middleware}, method: ${method === 'ANY' ? 'undefined' : `"${method.toLowerCase()}"`} }`
const server = (lines: string[]) => `const _x = 1;\n\nconst handlers = [\n${lines.join(',\n')}\n];\n\nconst plugins = [\n  _a,\n_b\n];\n`

const middleware = BUILT_MIDDLEWARE.map(() => line('', 'ANY', true))
const known = Object.keys(BUILT_ROUTES).map((name) => {
  const [method, route] = name.split(' ')
  return line(route!, method)
})
const good = [...middleware, line('/api/mock/users/:uid', 'PUT'), ...known]
const check = (lines: string[], needs = needsToken) => checkBuiltRoutes(readBuiltHandlers(server(lines)), needs)

describe('the routes of the built server', () => {
  it('accepts the known list', () => {
    expect(check(good)).toEqual([])
    expect(countBuiltPlugins(server(good))).toBe(2)
  })

  it.each([
    ['the icon route of @nuxt/icon', '/api/_nuxt_icon/:collection', 'ANY'],
    ['server islands', '/__nuxt_island/**', 'ANY'],
    ['a new route behind a sign-in', '/api/audit/new', 'GET'],
    ['a new route outside /api', '/sitemap.xml', 'GET'],
    ['another method on a known route', '/api/livez', 'POST'],
    ['a known route for every method', '/api/livez', 'ANY'],
    ['a name that only looks like the mock API', '/api/mockery', 'GET'],
  ])('refuses %s', (_what, route, method) => {
    expect(check([...good, line(route, method)])).toEqual([expect.stringContaining(`${method} ${route}: not in BUILT_ROUTES`)])
  })

  it('refuses a known route that is missing, or there twice', () => {
    expect(check(good.filter(l => !l.includes('/api/livez')))).toEqual([expect.stringContaining('GET /api/livez: listed, but not')])
    expect(check([...good, line('/api/livez', 'GET')])).toEqual([expect.stringContaining('GET /api/livez: twice')])
  })

  it('refuses a line that says something else than the auth middleware does', () => {
    expect(check(good, path => needsToken(path) && path !== '/api/health')).toEqual([expect.stringContaining('GET /api/health: listed as "token"')])
    expect(check(good, path => needsToken(path) || path === '/api/livez')).toEqual([expect.stringContaining('GET /api/livez: listed as "open"')])
  })

  it('refuses middleware that is missing, extra, for one path only, or after a route', () => {
    expect(check(good.slice(1))).toHaveLength(1)
    expect(check([line('', 'ANY', true), ...good])).toHaveLength(1)
    expect(check([line('/api', 'ANY', true), ...good.slice(1)])).toHaveLength(1)
    expect(check([...good.slice(1), good[0]!])).toEqual([expect.stringContaining('before the middleware')])
  })

  it.each([
    ['no list', 'const x = 1;\n'],
    ['two lists', server(good) + '\n' + server(good)],
    ['a list without an end', '\nconst handlers = [\n' + line('/a')],
    ['an empty list', '\nconst handlers = [\n\n];\n'],
    ['another shape', '\nconst handlers = [\n  { path: "/a", handler: _a }\n];\n'],
    ['a new property', '\nconst handlers = [\n' + line('/a').replace(' }', ', env: "dev" }') + '\n];\n'],
  ])('never reads %s as an empty server', (_what, code) => {
    expect(() => readBuiltHandlers(code)).toThrow()
  })
})

describe('what stands behind the middleware and the plugins', () => {
  it('compares the files and their order', () => {
    const files = BUILT_MIDDLEWARE.map(file => `/any/where/${file}`)
    expect(checkSources('Middleware', files, BUILT_MIDDLEWARE)).toEqual([])
    expect(checkSources('Middleware', files.toReversed(), BUILT_MIDDLEWARE)).toHaveLength(1)
    expect(checkSources('Middleware', [...files, '/x.ts'], BUILT_MIDDLEWARE)).toHaveLength(1)
    expect(checkSources('Middleware', files.map(f => f.replace('server/', 'myserver/')), BUILT_MIDDLEWARE)).toHaveLength(1)
  })
})

describe('the settings the security review relies on', () => {
  const fine = { ssr: false, runtimeCompiler: false, componentIslands: false, iconProvider: 'none', iconFallback: false }

  it('accepts ours, and no other value', () => {
    expect(checkFrameworkOptions(fine)).toEqual([])
    for (const [key, values] of Object.entries({
      ssr: [true, undefined], runtimeCompiler: [true, undefined], componentIslands: [true, 'auto', 'local', {}, undefined],
      iconProvider: ['server', 'iconify', undefined], iconFallback: [true, 'client-only', undefined],
    })) for (const value of values) expect(checkFrameworkOptions({ ...fine, [key]: value }), `${key}=${value}`).toHaveLength(1)
  })

  it('accepts route rules that turn a cache off, and Nitro’s own for built files', () => {
    expect(checkRouteRules({
      '/api/mock/**': { cache: false, swr: undefined }, '/__nuxt_error': { cache: false },
      '/_nuxt/**': { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
    })).toEqual([])
  })

  it.each([
    ['redirect', { redirect: '/b' }], ['proxy', { proxy: 'https://example.com/**' }], ['cors', { cors: true }], ['ssr', { ssr: true }],
    ['appMiddleware', { appMiddleware: ['auth'] }], ['cache', { cache: { swr: true } }], ['headers', { headers: { 'x-a': 'b' } }],
  ])('refuses the route rule %s', (_name, rule) => {
    expect(checkRouteRules({ '/a/**': rule })).toHaveLength(1)
  })
})

describe('the app', () => {
  const config = readFileSync(join(ROOT, 'nuxt.config.ts'), 'utf8')
  const files = ['app', 'server', 'shared'].flatMap(dir => (readdirSync(join(ROOT, dir), { recursive: true }) as string[]).map(f => join(dir, f)))

  it('runs the checks in the build', () => {
    for (const call of ['checkBuiltRoutes(readBuiltHandlers(', 'checkSources(\'Middleware\'', 'checkSources(\'Plugins\'', 'checkRouteRules(nitro.options.routeRules)', 'countBuiltPlugins(', 'checkFrameworkOptions({']) {
      expect(config.split(call), call).toHaveLength(2)
    }
    expect(config).toContain('nitro.hooks.hook(\'compiled\'')
  })

  it('has no server components and uses no icon of @nuxt/icon', () => {
    expect(files.filter(f => /\.(server|island)\.vue$|[\\/]islands[\\/]/.test(f))).toEqual([])
    const vue = files.filter(f => f.endsWith('.vue'))
    expect(vue.length).toBeGreaterThan(50)
    expect(vue.filter(f => /<(UIcon|Icon|NuxtIcon|NuxtIsland)[\s/>]/.test(readFileSync(join(ROOT, f), 'utf8')))).toEqual([])
  })
})
