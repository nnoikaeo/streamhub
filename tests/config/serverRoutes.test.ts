/**
 * The check of the built server (scripts/build/serverRoutes.ts), on handler
 * lists as Nitro writes them. The build itself runs it on the real one, so a
 * route added by a module stops CI there (COD-GL08C-01, COD-GL08C-02).
 */

import { describe, it, expect } from 'vitest'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  BUILT_MIDDLEWARE, BUILT_ROUTES, CLOSING_MIDDLEWARE, checkBuiltRoutes, checkClosing, checkFrameworkOptions, checkRouteRules, checkSources, countBuiltPlugins, knownMiddleware, readBuiltHandlers,
} from '../../scripts/build/serverRoutes'
import { CLOSING_FILE, CLOSING_MARK } from '../../scripts/releaseCandidate/contract'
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

describe('a build that closes the server API (RC-3)', () => {
  const root = '/any/where'
  const at = (file: string) => `${root}/${file}`
  const three = BUILT_MIDDLEWARE.map(at)
  const closed = [at(CLOSING_MIDDLEWARE.file), ...three]
  const verdict = (files: string[]) => checkSources('Middleware', files, knownMiddleware(files, root).files, root)

  it('is the file the candidate check knows', () => {
    expect([CLOSING_MIDDLEWARE.file, CLOSING_MIDDLEWARE.mark]).toEqual([CLOSING_FILE, CLOSING_MARK])
  })

  it('knows two sets and no third', () => {
    expect(knownMiddleware(three, root)).toEqual({ closing: false, files: BUILT_MIDDLEWARE })
    expect(knownMiddleware(closed, root)).toEqual({ closing: true, files: [CLOSING_MIDDLEWARE.file, ...BUILT_MIDDLEWARE] })
    expect(verdict(three)).toEqual([])
    expect(verdict(closed)).toEqual([])
  })

  it.each<[string, string[]]>([
    ['an unknown one in front', [at('server/middleware/00.other.ts'), ...three]],
    ['an unknown one next to the closing one', [...closed, at('server/middleware/x.ts')]],
    ['an unknown one in place of a known one', [...closed.slice(0, 3), at('server/middleware/x.ts')]],
    ['the closing one twice', [closed[0]!, ...closed]],
    ['a known one twice', [...closed, three[2]!]],
    ['a known one missing', closed.slice(0, 3)],
    ['the closing one alone', closed.slice(0, 1)],
    ['the closing one second', [three[0]!, closed[0]!, three[1]!, three[2]!]],
    ['the closing one last', [...three, closed[0]!]],
    ['the three in another order', [closed[0]!, three[1]!, three[0]!, three[2]!]],
    ['a closing file of a package', [at('node_modules/x/server/middleware/00.closed.ts'), ...three]],
    ['a closing file outside the project', ['/else/where/server/middleware/00.closed.ts', ...three]],
    ['a middleware of a package under a known name', [at(`node_modules/x/${BUILT_MIDDLEWARE[0]}`), ...three.slice(1)]],
    ['another name for the closing file', [at('server/middleware/00.Closed.ts'), ...three]],
    ['none', []],
  ])('refuses %s', (_what, files) => {
    expect(verdict(files)).toHaveLength(1)
  })

  it('counts the middleware of the built server for its own set', () => {
    const four = [line('', 'ANY', true), ...good]
    expect(checkBuiltRoutes(readBuiltHandlers(server(four)), needsToken, 4)).toEqual([])
    expect(checkBuiltRoutes(readBuiltHandlers(server(good)), needsToken, 4)).toHaveLength(1)
    expect(checkBuiltRoutes(readBuiltHandlers(server(four)), needsToken)).toHaveLength(1)
  })

  describe('what the built server runs first', () => {
    const source = 'export default closing\n'
    const reviewed = createHash('sha256').update(source).digest('hex')
    const handler = (name: string, body: string) => `\nconst ${name} = defineEventHandler((event) => {\n  ${body}\n});\n`
    const list = (names: string[]) => `\nconst handlers = [\n${names.map(n => `  { route: '', handler: ${n}, lazy: false, middleware: true, method: undefined }`).join(',\n')}\n];\n`
    const answer = 'return { code: "SERVER_CLOSED" };'
    const built = handler('_a', answer) + handler('_b', 'return;') + list(['_a', '_b'])

    it('is the closing one, in the reviewed version', () => {
      expect(checkClosing(built, source, reviewed)).toEqual([])
      expect(checkClosing(built, `${source}\n`, reviewed)).toEqual([expect.stringContaining('not the version that was reviewed')])
      // Without a hash of its own the real one counts
      expect(checkClosing(built, source)).toHaveLength(1)
    })

    it.each([
      ['another one first', handler('_a', answer) + handler('_b', 'return;') + list(['_b', '_a'])],
      ['a first one that does not close', handler('_a', 'return;') + handler('_b', answer) + list(['_a', '_b'])],
      ['no closing answer at all', handler('_a', 'return;') + list(['_a'])],
      ['a second closing answer', built + handler('_c', answer)],
      ['a first one that is not there', handler('_b', answer) + list(['_a'])],
    ])('refuses %s', (_what, code) => {
      expect(checkClosing(code, source, reviewed)).toEqual([expect.stringContaining('not what the built server runs first')])
    })

    it('and an open server has no closing answer in it', () => {
      expect(checkClosing(handler('_a', 'return;') + list(['_a']), null)).toEqual([])
      expect(checkClosing(built, null)).toHaveLength(1)
    })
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
    for (const call of ['checkBuiltRoutes(readBuiltHandlers(', 'checkSources(\'Middleware\'', 'checkSources(\'Plugins\'', 'checkRouteRules(nitro.options.routeRules)', 'countBuiltPlugins(', 'checkFrameworkOptions({', 'knownMiddleware(', 'checkClosing(']) {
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
