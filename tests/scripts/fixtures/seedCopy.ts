/**
 * TEST CODE. scripts/seed-firestore.ts always reads the .data/ folder next to
 * it, and has no option for another one. To run it on bad data, the tests copy
 * the script and what it imports, unchanged, into a temporary folder with .data
 * files of their own.
 */
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const ROOT = resolve(__dirname, '../../..')
const SOURCES = ['scripts/seed-firestore.ts', 'scripts/emulatorProbe.ts', 'shared/utils/emulatorEnv.ts', 'shared/utils/errors.ts']

/** Collection → id field, in the order the script seeds them */
export const SEED_ID_FIELDS: Record<string, string> = {
  users: 'uid', dashboards: 'id', folders: 'id', companies: 'code', regions: 'code', groups: 'id', invitations: 'id', tags: 'id',
}

/** A Buffer is written as it is, for files no JSON.stringify would produce */
export type SeedRows = Record<string, Record<string, unknown>[] | Buffer>

/** The rows as JSON, with every "@@" replaced by these raw bytes */
export function rawJson(rows: Record<string, unknown>[], bytes: number[]): Buffer {
  const parts = JSON.stringify(rows).split('@@')
  return Buffer.concat(parts.flatMap((part, i) => i === 0 ? [Buffer.from(part)] : [Buffer.from(bytes), Buffer.from(part)]))
}

export const readMockRows = (name: string): Record<string, unknown>[] =>
  JSON.parse(readFileSync(join(ROOT, `.data/${name}.json`), 'utf8')) as Record<string, unknown>[]

/** Builds the copy in `dir` and returns it; `rows` replaces whole files */
export function copySeedScript(dir: string, rows: SeedRows = {}): string {
  for (const file of SOURCES) {
    mkdirSync(dirname(join(dir, file)), { recursive: true })
    copyFileSync(join(ROOT, file), join(dir, file))
  }
  writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
  symlinkSync(join(ROOT, 'node_modules'), join(dir, 'node_modules'))
  mkdirSync(join(dir, '.data'))
  for (const name of Object.keys(SEED_ID_FIELDS)) {
    const content = rows[name] ?? readMockRows(name)
    writeFileSync(join(dir, `.data/${name}.json`), Buffer.isBuffer(content) ? content : JSON.stringify(content))
  }
  return dir
}
