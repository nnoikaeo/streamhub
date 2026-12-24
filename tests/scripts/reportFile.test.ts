/**
 * The production report file (P0-1 PR-0c.1, review F16, F22): private from
 * creation, outside the repository, never overwritten, `.partial` until done.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { prepareReportFile } from '../../scripts/audit/reportFile'
import { AuditError } from '../../scripts/audit/cliError'

const ROOT = resolve(import.meta.dirname, '../..')
let base = ''
let dir = ''

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'audit-report-'))
  dir = join(base, 'private')
  mkdirSync(dir, { mode: 0o700 })
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

const codeOf = (fn: () => unknown) => {
  try {
    fn()
    return 'ok'
  } catch (e) {
    return e instanceof AuditError ? e.code : 'other'
  }
}

describe('prepareReportFile', () => {
  it('creates <out>.partial with mode 0600, then publishes <out> and removes the partial', () => {
    const out = join(dir, 'r.json')
    const w = prepareReportFile(out, ROOT)
    expect(statSync(`${out}.partial`).mode & 0o777).toBe(0o600)
    expect(existsSync(out)).toBe(false)
    w.finish({ status: 'complete' })
    expect(w.finished).toBe(true)
    expect(existsSync(`${out}.partial`)).toBe(false)
    expect(statSync(out).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ status: 'complete' })
    // A second finish does nothing
    w.finish({ status: 'other' })
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual({ status: 'complete' })
  })

  it('never overwrites: an existing report or partial refuses the run', () => {
    writeFileSync(join(dir, 'a.json'), 'old')
    expect(codeOf(() => prepareReportFile(join(dir, 'a.json'), ROOT))).toBe('OUT_EXISTS')
    expect(readFileSync(join(dir, 'a.json'), 'utf8')).toBe('old')
    writeFileSync(join(dir, 'b.json.partial'), '')
    expect(codeOf(() => prepareReportFile(join(dir, 'b.json'), ROOT))).toBe('OUT_PARTIAL_EXISTS')
  })

  it('does not replace a report that appears while the run is going', () => {
    const out = join(dir, 'race.json')
    const w = prepareReportFile(out, ROOT)
    writeFileSync(out, 'someone else')
    expect(() => w.finish({ status: 'complete' })).toThrow()
    expect(readFileSync(out, 'utf8')).toBe('someone else')
  })

  it('refuses a symlinked partial name instead of following it', () => {
    const target = join(base, 'elsewhere.txt')
    writeFileSync(target, 'untouched')
    symlinkSync(target, join(dir, 'c.json.partial'))
    expect(codeOf(() => prepareReportFile(join(dir, 'c.json'), ROOT))).toBe('OUT_PARTIAL_EXISTS')
    expect(readFileSync(target, 'utf8')).toBe('untouched')
  })

  it.each([
    ['a relative path', () => 'r.json', 'OUT_NOT_ABSOLUTE'],
    ['not .json', () => join(dir, 'r.txt'), 'OUT_NAME'],
    ['a hidden name', () => join(dir, '.r.json'), 'OUT_NAME'],
    ['a missing directory', () => join(base, 'nope', 'r.json'), 'OUT_DIR_MISSING'],
  ])('refuses %s', (_n, path, code) => {
    expect(codeOf(() => prepareReportFile(path(), ROOT))).toBe(code)
  })

  it('refuses a directory open to group or others', () => {
    chmodSync(dir, 0o750)
    expect(codeOf(() => prepareReportFile(join(dir, 'r.json'), ROOT))).toBe('OUT_DIR_OPEN')
    chmodSync(dir, 0o707)
    expect(codeOf(() => prepareReportFile(join(dir, 'r.json'), ROOT))).toBe('OUT_DIR_OPEN')
  })

  it('refuses a symlinked directory', () => {
    const link = join(base, 'link')
    symlinkSync(dir, link)
    expect(codeOf(() => prepareReportFile(join(link, 'r.json'), ROOT))).toBe('OUT_DIR_NOT_DIRECTORY')
  })

  it('refuses the repository itself, a folder inside it, and a path that only looks outside', () => {
    expect(codeOf(() => prepareReportFile(join(ROOT, 'r.json'), ROOT))).not.toBe('ok')
    const inside = mkdtempSync(join(ROOT, 'node_modules', '.audit-test-'))
    try {
      chmodSync(inside, 0o700)
      expect(codeOf(() => prepareReportFile(join(inside, 'r.json'), ROOT))).toBe('OUT_INSIDE_REPO')
      // A repository whose real path is reached through a link
      const fakeRepo = join(base, 'repo-link')
      symlinkSync(ROOT, fakeRepo)
      expect(codeOf(() => prepareReportFile(join(inside, 'r.json'), fakeRepo))).toBe('OUT_INSIDE_REPO')
      expect(existsSync(join(inside, 'r.json.partial'))).toBe(false)
    } finally {
      rmSync(inside, { recursive: true, force: true })
    }
  })

  it('never repeats the path in a refusal', () => {
    try {
      prepareReportFile(join(base, 'leak-path-7f3a', 'r.json'), ROOT)
    } catch (e) {
      expect((e as Error).message).not.toContain('leak-path')
    }
  })
})
