/**
 * The entry stylesheet and script must never sit in a dynamic import's deps list.
 *
 * Vite writes CSS names into `__vite__mapDeps` after hashing the chunk, so a
 * CSS-only change renames entry.*.css while the chunk keeps its name. A browser
 * holding that chunk as `immutable` then re-injected an old entry.*.css after
 * the current one, and the old global button rule won (2026-09-27).
 *
 * The entry script is kept out for the same reason: a cached list that names an
 * old entry makes the browser ask for a file that is gone (COD-GL07B-02).
 *
 * @see nuxt.config.ts — streamhub:drop-entry-css-from-deps
 */

import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { resolve } from 'path'
import { checkBuiltAssets, dropEntryFromDeps, tagCssNames } from '../../scripts/build/entryCssDeps'

const chunk = (deps: string) =>
  `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=[${deps}])))=>i.map(i=>d[i]);import("./A.js"),__vite__mapDeps([0,1,2,3])`

describe('dropEntryFromDeps', () => {
  it('puts the chunk itself in the entry stylesheet slot', () => {
    const out = dropEntryFromDeps(chunk('"./A.js","./B.js","./entry.B0z_f-dz.css","./C.js"'), '_nuxt/zjxOpcSc.js')
    expect(out).toContain('m.f=["./A.js","./B.js","./zjxOpcSc.js","./C.js"]')
    expect(out).not.toMatch(/entry\.[\w-]+\.css/)
  })

  it('keeps every index pointing at the same file', () => {
    const out = dropEntryFromDeps(chunk('"./A.js","./entry.x.css","./B.js"'), '_nuxt/Self.js')
    const list = out.match(/m\.f=\[([^\]]*)\]/)![1]!.split(',')
    expect(list).toHaveLength(3)
    expect(list[0]).toBe('"./A.js"')
    expect(list[2]).toBe('"./B.js"')
  })

  it('leaves component stylesheets alone', () => {
    const code = chunk('"./A.js","./SegmentedControl.BYieWBJg.css"')
    expect(dropEntryFromDeps(code, '_nuxt/X.js')).toBe(code)
  })

  it('leaves chunks without a deps list alone', () => {
    const code = 'import{a}from"./entry.B0z_f-dz.css"'
    expect(dropEntryFromDeps(code, '_nuxt/X.js')).toBe(code)
  })
})

describe('dropEntryFromDeps: the entry script', () => {
  const entries = ['_nuxt/BYSI1FHL.js']
  const listOf = (code: string) => JSON.parse(code.match(/m\.f=(\[[^\]]*\])/)![1]!) as string[]

  it('puts the chunk itself in the entry slot and keeps the length and the order', () => {
    const out = dropEntryFromDeps(chunk('"./A.js","./BYSI1FHL.js","./Self.js","./entry.x-1.css","./B.css"'), '_nuxt/Self.js', entries)
    expect(listOf(out)).toEqual(['./A.js', './Self.js', './Self.js', './Self.js', './B.css'])
  })

  it('changes nothing outside the list', () => {
    const rest = ';import"./BYSI1FHL.js";import("./BYSI1FHL.js");const s="./BYSI1FHL.js",c="./entry.x-1.css",t="m.f=[\\"./BYSI1FHL.js\\"]"'
    const code = chunk('"./BYSI1FHL.js","./entry.x-1.css"') + rest
    const out = dropEntryFromDeps(code, '_nuxt/Self.js', entries)
    expect(out).toBe(chunk('"./Self.js","./Self.js"') + rest)
  })

  it('compares whole names, not parts of them', () => {
    const code = chunk('"./xBYSI1FHL.js","./BYSI1FHL.js.map","./BYSI1FHL.css","../BYSI1FHL.js","./my-entry.x.css"')
    expect(dropEntryFromDeps(code, '_nuxt/Self.js', entries)).toBe(code)
  })

  it('takes a name with a $ as it is', () => {
    const out = dropEntryFromDeps(chunk('"./A.js","./BYSI1FHL.js"'), '_nuxt/S$&$1.js', entries)
    expect(listOf(out)).toEqual(['./A.js', './S$&$1.js'])
  })

  it('leaves the list alone when no entry is in it, and an empty list', () => {
    for (const code of [chunk('"./A.js","./B.js"'), chunk('')]) expect(dropEntryFromDeps(code, '_nuxt/X.js', entries)).toBe(code)
  })

  it('changes nothing in a string that looks like a second list', () => {
    const rest = `;const t='const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["./BYSI1FHL.js"])))=>i.map(i=>d[i])'`
    expect(dropEntryFromDeps(chunk('"./BYSI1FHL.js"') + rest, '_nuxt/Self.js', entries)).toBe(chunk('"./Self.js"') + rest)
  })
})

describe('dropEntryFromDeps: a list in another shape stops the build (COD-GL08B-03)', () => {
  const good = chunk('"./BYSI1FHL.js"')
  const run = (code: string) => () => dropEntryFromDeps(code, '_nuxt/X.js', ['_nuxt/BYSI1FHL.js'])

  it('accepts the shape Vite writes', () => {
    expect(run(good)).not.toThrow()
  })

  it.each([
    ['var', good.replace('const', 'var')],
    ['let', good.replace('const', 'let')],
    ['no keyword', good.replace('const ', '')],
    ['a later name in one declaration', good.replace('const ', 'const a=1,')],
    ['a function', 'function __vite__mapDeps(i){return i.map(n=>["./BYSI1FHL.js"][n])}'],
    ['a plain arrow function', 'const __vite__mapDeps=(i)=>i.map(n=>["./BYSI1FHL.js"][n])'],
    ['other parameter names', good.replace('(i,m=', '(i,x=')],
    ['another reader', good.replace('i.map(i=>d[i])', 'i.map(i=>"./"+d[i])')],
    ['other quotes', good.replaceAll('"./BYSI1FHL.js"', "'./BYSI1FHL.js'")],
    ['an escape in a name', good.replace('"./BYSI1FHL.js"', '"./\\u0042YSI1FHL.js"')],
    ['a name worked out at run time', good.replace('"./BYSI1FHL.js"', '"./A.js",new URL("BYSI1FHL.js",import.meta.url).href')],
    ['a hole in the list', good.replace('"./BYSI1FHL.js"', '"./A.js",,"./BYSI1FHL.js"')],
    ['code in front of it', `import"./A.js";${good}`],
    ['use without a declaration', 'import("./A.js"),__vite__mapDeps([0])'],
    ['the good shape in a string, the real one as var', `const t='${good}';${good.replace('const', 'var')}`],
  ])('%s', (_, code) => {
    expect(code).not.toBe(good)
    expect(run(code)).toThrow('_nuxt/X.js')
  })
})

describe('tagCssNames', () => {
  const nuxt = (info: { names?: string[] }) => `_nuxt/${info.names?.[0]?.replace(/\.\w+$/, '')}.[hash].[ext]`

  it('puts the tag behind the content hash of a stylesheet', () => {
    expect(tagCssNames(nuxt, 'r1')({ names: ['profile.css'] })).toBe('_nuxt/profile.[hash]-r1.[ext]')
    expect(tagCssNames('_nuxt/[name].[hash:8][extname]', 'r1')({ names: ['a.css'] })).toBe('_nuxt/[name].[hash:8]-r1[extname]')
  })

  it('leaves images, fonts, scripts and nameless files alone', () => {
    for (const names of [['logo.png'], ['a.woff2'], ['a.svg'], ['a-styles.mjs'], ['css.png'], []]) {
      expect(tagCssNames(nuxt, 'r1')({ names })).toBe(nuxt({ names }))
    }
    expect(tagCssNames('[hash][extname]', 'r1')({})).toBe('[hash][extname]')
  })

  it('gives the entry stylesheet a name the list rewrite still knows', () => {
    const out = dropEntryFromDeps(chunk('"./A.js","./entry.F8bVi3OD-r20261230.css"'), '_nuxt/Self.js')
    expect(out).toBe(chunk('"./A.js","./Self.js"'))
  })
})

describe('checkBuiltAssets', () => {
  const css = { type: 'asset' as const, fileName: '_nuxt/p.x-r1.css' }
  const entry = { type: 'chunk' as const, fileName: '_nuxt/E.js', isEntry: true, dynamicImports: ['_nuxt/P.js'], code: '' }
  const page = (deps: string) => ({ type: 'chunk' as const, fileName: '_nuxt/P.js', code: chunk(deps) })
  const check = (...files: Parameters<typeof checkBuiltAssets>[0]) => checkBuiltAssets(files, 'r1')

  it('finds nothing wrong in a good build', () => {
    expect(check(entry, css, page('"./P.js","./p.x-r1.css"'), { type: 'asset', fileName: '_nuxt/logo.x.png' })).toEqual([])
  })

  it('finds an entry that is still in a list, whatever declares the list', () => {
    expect(check(entry, css, page('"./E.js"'))).toEqual(['_nuxt/P.js: preloads the entry E.js'])
    expect(check(entry, { ...page('"./E.js"'), code: chunk('"./E.js"').replace('const', 'var') })).toHaveLength(1)
    const old = { type: 'asset' as const, fileName: '_nuxt/entry.x-r1.css' }
    expect(check(entry, old, page('"./entry.x-r1.css"'))).toEqual(['_nuxt/P.js: preloads the entry entry.x-r1.css'])
  })

  it('finds a stylesheet without the tag, a file that is not there, and a build without lists', () => {
    expect(check(entry, page('"./P.js"'), { type: 'asset', fileName: '_nuxt/p.x.css' })).toEqual(['_nuxt/p.x.css: no tag in the name'])
    expect(check(entry, page('"./gone.js"'))).toEqual(['_nuxt/P.js: preloads gone.js, which is not in the build'])
    expect(check(entry)).toEqual(['no __vite__mapDeps list in the build'])
  })
})

describe('nuxt.config.ts wiring', () => {
  const config = readFileSync(resolve(process.cwd(), 'nuxt.config.ts'), 'utf8')

  it('runs the rewrite after Vite fills the lists', () => {
    // Without order: 'post' the hook runs before Vite's own generateBundle
    // writes __vite__mapDeps and silently changes nothing.
    expect(config).toContain('streamhub:drop-entry-css-from-deps')
    expect(config).toMatch(/generateBundle:\s*\{[\s\S]*?order:\s*'post'/)
    expect(config).toContain('dropEntryFromDeps(')
  })

  it('hands over the entry chunks of the build', () => {
    expect(config).toMatch(/chunk\.isEntry\)[\s\S]*?dropEntryFromDeps\(chunk\.code, chunk\.fileName, entries\)/)
  })

  it('checks the finished client build and stops on a problem', () => {
    expect(config).toMatch(/consumer === 'client' \? checkBuiltAssets\(Object\.values\(bundle\), CSS_TAG\)/)
    expect(config).toContain('if (problems.length) this.error(')
  })

  it('renames scripts and stylesheets with one value', () => {
    expect(config).toMatch(/const ASSET_NAMES = '[\w-]+'/)
    expect(config).toMatch(/const JS_SALT = `[^`]*\$\{ASSET_NAMES\}`/)
    expect(config).toMatch(/const CSS_TAG = `r\$\{ASSET_NAMES\.replaceAll\('-', ''\)\}`/)
    expect(config).toContain('augmentChunkHash: () => JS_SALT')
    expect(config).toContain('tagCssNames(options.assetFileNames, CSS_TAG)')
  })
})
