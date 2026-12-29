/**
 * What the production deploy uploads is what the build of the run wrote (RC-ART-02).
 * A made-up `.output`, with the real preparation script. No npm, no network, no deploy.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { appendFileSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { list, run } from '../../scripts/deployOutput.mjs'
import { identify } from '../../scripts/releaseCandidate/artifact'

const ROOT = resolve(import.meta.dirname, '../..')
const code = (c: string) => expect.objectContaining({ code: c })
let root: string
const at = (path: string) => join(root, '.output', path)
const write = (path: string, text: string) => { mkdirSync(dirname(at(path)), { recursive: true }); writeFileSync(at(path), text) }
const prepareFiles = () => {
  write('server/package-lock.json', '{}')
  write('server/.npmrc', 'ignore-scripts=true\n')
  const r = spawnSync(process.execPath, ['scripts/prepare-firebase-deploy.mjs'], { cwd: root, encoding: 'utf8' })
  expect(r.status, r.stderr).toBe(0)
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'deploy-output-'))
  mkdirSync(join(root, 'scripts'))
  for (const f of ['scripts/prepare-firebase-deploy.mjs', 'scripts/deployOutput.mjs', 'firebase.json']) copyFileSync(join(ROOT, f), join(root, f))
  write('server/index.mjs', 'export * from "./chunks/a.mjs"')
  write('server/chunks/a.mjs', 'export const server = 1')
  write('server/package.json', '{"main":"index.mjs","dependencies":{"@img/sharp-darwin-arm64":"1.0.0"}}')
  write('server/node_modules/web/index.js', 'traced')
  write('public/index.html', '<!DOCTYPE html>')
  write('public/_nuxt/entry.js', 'client')
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

/** Every way a file can differ that has to be seen, at whatever moment */
const CHANGES: [string, () => void][] = [
  ['the entry of the function was edited', () => appendFileSync(at('server/index.mjs'), '\n;import("./other.mjs")')],
  ['a chunk was edited, with the same size', () => write('server/chunks/a.mjs', 'export const server = 2')],
  ['a file was added to the function', () => write('server/chunks/b.mjs', '')],
  ['a hidden file was added', () => write('server/.env.production', 'A=1')],
  ['a file was removed', () => rmSync(at('server/chunks/a.mjs'))],
  ['a file was renamed', () => renameSync(at('server/chunks/a.mjs'), at('server/chunks/c.mjs'))],
  ['a client file was edited', () => appendFileSync(at('public/_nuxt/entry.js'), ' ')],
  ['a client file was added', () => write('public/extra.html', '')],
  ['a node_modules further down was added', () => write('server/chunks/node_modules/x/index.js', '')],
  ['a node_modules in the client files was added', () => write('public/node_modules/x.js', '')],
  ['another lockfile was added', () => write('server/bun.lock', '')],
  ['the output is that of another build', () => {
    cpSync(at('.'), join(root, 'other'), { recursive: true })
    rmSync(at('.'), { recursive: true })
    writeFileSync(join(root, 'other/server/chunks/a.mjs'), 'export const server = 1 // built again')
    renameSync(join(root, 'other'), at('.'))
  }],
]
const LINKS: [string, () => void][] = [
  ['a file became a link to the same content', () => { renameSync(at('server/chunks/a.mjs'), join(root, 'a.mjs')); symlinkSync(join(root, 'a.mjs'), at('server/chunks/a.mjs')) }],
  ['a directory became a link', () => { renameSync(at('server/chunks'), join(root, 'chunks')); symlinkSync(join(root, 'chunks'), at('server/chunks')) }],
  ['the client files became a link', () => { renameSync(at('public'), join(root, 'public')); symlinkSync(join(root, 'public'), at('public')) }],
  ['a link that leads nowhere', () => symlinkSync('/nowhere', at('public/x'))],
  ['node_modules is a link', () => { rmSync(at('server/node_modules'), { recursive: true }); symlinkSync(root, at('server/node_modules')) }],
  ['a name with a line break', () => write('server/a\nb.mjs', '')],
  ['a pipe', () => { expect(spawnSync('mkfifo', [at('server/pipe')]).status).toBe(0) }],
]

describe('from the build to the upload', () => {
  it('the preparation may write its files, and nothing else is different', () => {
    const built = run(root, ['built'])
    expect(built.files).toBe(4)
    rmSync(at('server/node_modules'), { recursive: true })
    prepareFiles()
    write('server/node_modules/web/index.js', 'installed again')
    const prepared = run(root, ['prepared', built.identity])
    expect(prepared.files).toBe(10)
    expect(run(root, ['upload', prepared.identity])).toEqual(prepared)
  })
  it.each(CHANGES)('between build and preparation: %s', (_name, change) => {
    const { identity } = run(root, ['built'])
    prepareFiles()
    change()
    expect(() => run(root, ['prepared', identity])).toThrow(code('BUILD_CHANGED'))
  })
  it.each([
    ...CHANGES,
    ...['package.json', 'package-lock.json', '.npmrc', '.gcloudignore', 'functions.yaml', '.env'].flatMap((name): [string, () => void][] => [
      [`${name} was edited`, () => appendFileSync(at(`server/${name}`), ' ')], [`${name} is gone`, () => rmSync(at(`server/${name}`))],
    ]),
  ])('between preparation and upload: %s', (_name, change) => {
    const built = run(root, ['built'])
    prepareFiles()
    const { identity } = run(root, ['prepared', built.identity])
    change()
    expect(() => run(root, ['upload', identity])).toThrow(code('UPLOAD_CHANGED'))
  })
  it.each(LINKS)('never a link or a special file: %s', (_name, change) => {
    const { identity } = run(root, ['built'])
    change()
    for (const args of [['built'], ['prepared', identity], ['upload', identity]]) expect(() => run(root, args)).toThrow(code('OUTPUT_UNEXPECTED'))
  })
  it.each(['package-lock.json', '.npmrc', '.gcloudignore', 'functions.yaml', '.env'])('the build itself may not bring %s: nobody would have checked it', (name) => {
    write(`server/${name}`, '')
    expect(() => run(root, ['built'])).toThrow(code('OUTPUT_UNEXPECTED'))
  })
  it('one SHA-256 does not do for the other step', () => {
    const built = run(root, ['built'])
    prepareFiles()
    const prepared = run(root, ['prepared', built.identity])
    expect(() => run(root, ['upload', built.identity])).toThrow(code('UPLOAD_CHANGED'))
    expect(() => run(root, ['prepared', prepared.identity])).toThrow(code('BUILD_CHANGED'))
  })
})

describe('the command', () => {
  it.each([[[]], [['built', 'a'.repeat(64)]], [['prepared']], [['prepared', '']], [['upload', 'A'.repeat(64)]], [['upload', 'a'.repeat(64), 'x']], [['other']]])('arguments %j', (args) => {
    expect(() => run(root, args)).toThrow(code('ARGUMENTS'))
  })
  it.each(['server/index.mjs', 'public/index.html', 'server', 'public', '.'])('without %s', (path) => {
    rmSync(at(path), { recursive: true })
    expect(() => run(root, ['built'])).toThrow(code('OUTPUT_UNREADABLE'))
  })
  it('prints the SHA-256 alone, and a refusal without it', () => {
    const cli = (...args: string[]) => spawnSync(process.execPath, ['scripts/deployOutput.mjs', ...args], { cwd: root, encoding: 'utf8' })
    const ok = cli('built')
    expect(ok).toMatchObject({ status: 0, stdout: `${run(root, ['built']).identity}\n` })
    appendFileSync(at('server/index.mjs'), 'x')
    const bad = cli('prepared', ok.stdout.trim())
    expect(bad).toMatchObject({ status: 1, stdout: '' })
    expect(bad.stderr).toContain('BUILD_CHANGED')
  })
  it('lists a file as `npm run candidate:artifact -- --list` does', () => {
    const theirs = identify(at('.')).lines.filter(l => !l.includes(' server/node_modules/'))
    expect(list(at('.')).map(f => f.line)).toEqual(theirs)
    expect(theirs).toHaveLength(5)
    expect(readFileSync(at('server/index.mjs'), 'utf8')).toContain('chunks')
  })
})
