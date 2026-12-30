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
import { dropEntryFromDeps } from '../../scripts/build/entryCssDeps'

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

  it('leaves a chunk that only mentions the name alone', () => {
    const code = 'const text="__vite__mapDeps ./BYSI1FHL.js"'
    expect(dropEntryFromDeps(code, '_nuxt/X.js', entries)).toBe(code)
  })

  it('stops the build when Vite writes the list another way', () => {
    const code = 'const __vite__mapDeps=(i)=>i.map(n=>["./BYSI1FHL.js"][n])'
    expect(() => dropEntryFromDeps(code, '_nuxt/X.js', entries)).toThrow('_nuxt/X.js')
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
})
