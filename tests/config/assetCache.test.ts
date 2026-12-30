/**
 * The browser must ask Hosting before it uses a script, stylesheet or font again.
 *
 * Hosting answers a file it does not have with index.html (the `**` rewrite),
 * and picks headers by address, not by what it found. With `immutable` on
 * scripts the browser kept that page under the script's name for a year. When a
 * rollback brought the script back, it was never asked for: a white page, or
 * "500" on one route, until a hard reload (COD-GL07B-02).
 *
 * @see firebase.json
 * @see docs/OPERATIONS/deployment.md
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'

interface Rule { source: string, headers: { key: string, value: string }[] }
const { hosting } = JSON.parse(readFileSync(resolve(process.cwd(), 'firebase.json'), 'utf8')) as {
  hosting: { headers: Rule[], rewrites: { source: string, destination?: string, function?: string }[] }
}

/** The two shapes used in firebase.json: `**` and a list of extensions. Any other fails, so it gets looked at here */
const matches = (source: string, path: string) => {
  if (source === '**') return true
  const extensions = source.match(/^\*\*\/\*\.@\(([\w|]+)\)$/)?.[1]
  if (!extensions) throw new Error(`Header rule not known to this test: ${source}`)
  return extensions.split('|').includes(path.split('.').pop()!)
}
/** Firebase uses the last rule that sets a header */
const cacheControl = (path: string) => hosting.headers
  .filter(rule => matches(rule.source, path))
  .flatMap(rule => rule.headers.filter(header => header.key.toLowerCase() === 'cache-control'))
  .at(-1)?.value

describe('firebase.json: browser cache', () => {
  it.each(['js', 'css', 'woff2', 'woff', 'ttf'])('a .%s file is checked with the server before every use', (extension) => {
    expect(cacheControl(`/_nuxt/Any.${extension}`)).toBe('no-cache')
  })

  it('nothing is immutable', () => {
    expect(JSON.stringify(hosting.headers)).not.toMatch(/immutable/i)
  })

  it('pages are never stored', () => {
    for (const path of ['/', '/login', '/dashboard/view/abc']) expect(cacheControl(path)).toBe('no-cache, no-store, must-revalidate')
  })

  it('images keep their day', () => {
    expect(cacheControl('/logo.png')).toBe('public, max-age=86400, stale-while-revalidate=604800')
  })

  it('a missing file is still answered with the page, which is why the rule above matters', () => {
    expect(hosting.rewrites.at(-1)).toEqual({ source: '**', destination: '/index.html' })
  })
})
