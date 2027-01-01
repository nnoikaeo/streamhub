/**
 * What the production server answers, read from the server that was really built.
 *
 * tests/server/routeInventory.test.ts reads `server/api`. A module can add a
 * route of its own and never touch that directory, as `@nuxt/icon` does, which
 * comes with `@nuxt/ui` (COD-GL08C-01).
 *
 * nuxt.config.ts runs these checks at the end of every production build, CI
 * included, and a problem stops the build (COD-GL08C-02).
 */

import { createHash } from 'node:crypto'

/**
 * Every route outside `/api/mock/`, and who may call it.
 *
 * - `token`: the auth middleware wants an ID token
 * - `open`: answers without one. A new line here is a security decision
 * - `page`: the empty app page. Hosting never sends these paths to the server
 *
 * The first two are compared with the lists the middleware reads, so a line
 * here cannot claim more than what is enforced.
 */
export const BUILT_ROUTES: Record<string, 'token' | 'open' | 'page'> = {
  'POST /api/embed/request': 'token',
  'GET /api/audit': 'token',
  'GET /api/audit/export': 'token',
  'POST /api/audit/log': 'token',
  'GET /api/health': 'token',
  'POST /api/invitations': 'token',
  'POST /api/invitations/bulk': 'token',
  'PUT /api/invitations/:id': 'token',
  'POST /api/invitations/reactivate': 'token',
  'POST /api/invitations/accept': 'token',
  'GET /api/invitations/check': 'token',
  'PUT /api/users/:uid/active': 'token',
  'POST /api/users/:uid/revoke-sessions': 'token',
  'POST /api/sheet/check-sharing': 'token',
  'GET /api/invitations/verify': 'open', // before sign-in on /invite/accept
  'GET /api/embed/:token': 'open', // an iframe navigation: sealed token + __session cookie
  'GET /api/livez': 'open', // uptime monitor
  'ANY /__nuxt_error': 'page',
  'ANY /**': 'page',
}

/** For local development. Handled as a group, not classified one by one */
const MOCK = '/api/mock/'

/** Handlers that run before every route, in this order, and code that can add routes while the server starts */
export const BUILT_MIDDLEWARE = ['server/middleware/auth.ts', 'server/middleware/blockMockApi.ts', 'server/middleware/securityHeaders.ts']
export const BUILT_PLUGINS = ['@nuxtjs/color-mode/dist/runtime/nitro-plugin', 'server/plugins/validateEnv.ts']

/**
 * The only other set of middleware there is: a rollback candidate that closes
 * the server API (RC-3, docs/REFERENCE/release-candidates.md) has this file in
 * front of the three. It is known by its place and its content, so no setting
 * turns a build into a closing one. Another version of the file needs a review
 * and its hash here, in the release the candidate is made from.
 */
export const CLOSING_MIDDLEWARE = {
  file: 'server/middleware/00.closed.ts',
  sha256: '024f04959efc84d7ae440f3b17887c50f9289fcd3d0f31df273b3a73978748de',
  /** Is in its answer, and nowhere in a server that is open */
  mark: 'SERVER_CLOSED',
}

export interface BuiltHandler { route: string, method: string, middleware: boolean, handler: string }

const LINE = /^\{ route: '([^'\\]*)', handler: ([\w$]+), lazy: (?:true|false), middleware: (true|false), method: (?:"([a-z]+)"|undefined) \},?$/

/** The items of `const <name> = [ … ];`, one a line, as Nitro writes them. Anything else is an error, never an empty list */
function builtList(code: string, name: string): string[] {
  const start = `\nconst ${name} = [\n`
  const parts = code.split(start)
  if (parts.length !== 2) throw new Error(`the built server has ${parts.length - 1} lists named ${name}, not one`)
  const end = parts[1]!.indexOf('\n];\n')
  if (end < 0) throw new Error(`the list ${name} of the built server has no end`)
  return parts[1]!.slice(0, end).split('\n').map(line => line.trim())
}

export function readBuiltHandlers(code: string): BuiltHandler[] {
  return builtList(code, 'handlers').map((line) => {
    const m = line.match(LINE)
    if (!m) throw new Error(`a handler of the built server cannot be read: ${line.slice(0, 120)}`)
    return { route: m[1]!, handler: m[2]!, method: (m[4] ?? 'any').toUpperCase(), middleware: m[3] === 'true' }
  })
}

export const countBuiltPlugins = (code: string): number => builtList(code, 'plugins').length

/** The middleware this build has to have: the three, or the three behind the closing one when the project has that file */
export function knownMiddleware(files: string[], root: string): { closing: boolean, files: string[] } {
  const closing = files.some(file => file.replaceAll('\\', '/') === `${root.replaceAll('\\', '/')}/${CLOSING_MIDDLEWARE.file}`)
  return { closing, files: closing ? [CLOSING_MIDDLEWARE.file, ...BUILT_MIDDLEWARE] : BUILT_MIDDLEWARE }
}

/**
 * Whether the built server is closed exactly when it should be.
 *
 * @param source the closing file of the project, or `null` in every other build
 * @param reviewed the hash it has to have; only a test gives another one
 */
export function checkClosing(code: string, source: string | Uint8Array | null, reviewed = CLOSING_MIDDLEWARE.sha256): string[] {
  const { file, mark } = CLOSING_MIDDLEWARE
  if (source === null) return code.includes(mark) ? [`${mark} is in a server that has no ${file}`] : []
  const problems: string[] = []
  if (createHash('sha256').update(source).digest('hex') !== reviewed) problems.push(`${file}: not the version that was reviewed`)
  // What the list of the built server runs first, not what its source file is called
  const start = `\nconst ${readBuiltHandlers(code)[0]!.handler} = `
  const parts = code.split(start)
  if (parts.length !== 2 || !parts[1]!.split('\n});\n', 1)[0]!.includes(mark) || code.split(mark).length !== 2) {
    problems.push(`${file}: not what the built server runs first`)
  }
  return problems
}

/**
 * @param needsToken what the auth middleware does with a path: `isProtectedRoute(path) && !isPublicRoute(path)`
 * @param middlewareCount how many middleware this build has to have
 */
export function checkBuiltRoutes(handlers: BuiltHandler[], needsToken: (path: string) => boolean, middlewareCount = BUILT_MIDDLEWARE.length): string[] {
  const problems: string[] = []
  const seen = new Set<string>()

  const middleware = handlers.filter(h => h.middleware)
  if (middleware.length !== middlewareCount || middleware.some(h => h.route || h.method !== 'ANY')) {
    problems.push(`${middleware.length} middleware handlers in the built server, not the ${middlewareCount} known ones that run for every path`)
  }
  if (handlers.slice(0, middleware.length).some(h => !h.middleware)) problems.push('a route comes before the middleware')

  for (const h of handlers.filter(h => !h.middleware)) {
    if (h.route.startsWith(MOCK)) continue
    const name = `${h.method} ${h.route}`
    const kind = BUILT_ROUTES[name]
    if (seen.has(name)) problems.push(`${name}: twice in the built server`)
    seen.add(name)
    if (!kind) problems.push(`${name}: not in BUILT_ROUTES. Decide who may call it, or keep it out of the build`)
    else if (kind !== 'page' && (kind === 'token') !== needsToken(h.route)) problems.push(`${name}: listed as "${kind}", but the auth middleware does something else`)
    else if (kind === 'page' && h.route.startsWith('/api')) problems.push(`${name}: an API route cannot be a page`)
  }
  for (const name of Object.keys(BUILT_ROUTES)) if (!seen.has(name)) problems.push(`${name}: listed, but not in the built server`)
  return problems
}

/**
 * Compares the source files behind the middleware or the plugins: by their place
 * in the project when `root` is given, by the end of their path otherwise.
 */
export function checkSources(what: string, files: string[], expected: string[], root?: string): string[] {
  const plain = files.map(file => file.replaceAll('\\', '/'))
  const isFile = (file: string, name: string) => root === undefined
    ? file === name || file.endsWith(`/${name}`)
    : file === `${root.replaceAll('\\', '/')}/${name}`
  const same = plain.length === expected.length && plain.every((file, i) => isFile(file, expected[i]!))
  return same ? [] : [`${what} of the server: ${plain.join(', ') || 'none'} — expected ${expected.join(', ')}`]
}

export interface FrameworkOptions {
  ssr: unknown
  runtimeCompiler: unknown
  componentIslands: unknown
  iconProvider: unknown
  iconFallback: unknown
}

/**
 * The settings the review of the framework's advisories rests on (COD-GL04-01):
 * no server rendering of the app, no server islands, no template compiler at
 * run time. And no icons from another host (COD-GL08C-01).
 */
export function checkFrameworkOptions(options: FrameworkOptions): string[] {
  const problems: string[] = []
  if (options.ssr !== false) problems.push('ssr must be false')
  if (options.runtimeCompiler !== false) problems.push('vue.runtimeCompiler must be false')
  if (options.componentIslands !== false) problems.push('experimental.componentIslands must be false')
  if (options.iconProvider !== 'none') problems.push('icon.provider must be "none"')
  if (options.iconFallback !== false) problems.push('icon.fallbackToApi must be false')
  return problems
}

/**
 * The same review, for route rules: they may turn a cache off or name the cache
 * time of built files, no more. A rule that redirects, proxies, opens CORS or
 * runs a middleware needs a new review first.
 */
export function checkRouteRules(rules: Record<string, object | undefined>): string[] {
  const problems: string[] = []
  for (const [path, rule] of Object.entries(rules)) {
    for (const [key, value] of Object.entries(rule ?? {})) {
      if (value === undefined) continue
      if (key === 'cache' && value === false) continue
      if (key === 'headers' && path === '/_nuxt/**' && Object.keys(value as object).join() === 'cache-control') continue
      problems.push(`route rule ${path}: "${key}" has not been reviewed`)
    }
  }
  return problems
}
