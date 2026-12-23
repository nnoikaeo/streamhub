/**
 * The audit reads and never writes (P0-1 PR-0c).
 *
 * Two checks: the Firestore adapter run against a fake whose every write
 * method throws, and a scan of the audit's source files for any write call.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  AUDIT_FIELDS,
  firestoreSource,
  memorySource,
  type AuditCollection,
  type SelectableFirestore,
} from '../../scripts/audit/readOnlySource'
import { analyzeEffectiveAccess } from '../../scripts/audit/effectiveAccess'

const WRITES = ['set', 'update', 'delete', 'add', 'create', 'batch', 'runTransaction', 'bulkWriter', 'recursiveDelete']

/** A Firestore stand-in that records calls and throws on any write method. */
function trapFirestore(docs: Record<string, Array<{ id: string, data: Record<string, unknown> }>>) {
  const calls: string[] = []
  const trap = (where: string) => new Proxy({}, {
    get(target, prop: string) {
      if (WRITES.includes(prop)) {
        return () => { throw new Error(`write attempted: ${where}.${prop}`) }
      }
      return Reflect.get(target, prop)
    },
  })
  const db = {
    collection(name: string) {
      calls.push(`collection(${name})`)
      return Object.assign(trap(`collection(${name})`), {
        select(...fields: string[]) {
          calls.push(`select(${name}: ${fields.join(',')})`)
          return Object.assign(trap('query'), {
            async get() {
              calls.push(`get(${name})`)
              return {
                docs: (docs[name] ?? []).map(d => ({
                  id: d.id,
                  data: () => Object.fromEntries(Object.entries(d.data).filter(([k]) => fields.includes(k))),
                })),
              }
            },
          })
        },
      })
    },
  }
  for (const w of WRITES) Object.defineProperty(db, w, { value: () => { throw new Error(`write attempted: db.${w}`) } })
  return { db: db as unknown as SelectableFirestore, calls }
}

describe('firestoreSource — read-only adapter', () => {
  const sample = {
    users: [{ id: 'u1', data: { role: 'user', isActive: true, company: 'STTH', groups: [], email: 'x@example.com', firstName: 'X' } }],
    groups: [{ id: 'g1', data: { name: 'G', members: ['u1'] } }],
    folders: [{ id: 'f1', data: { parentId: null, name: 'Secret folder name' } }],
    dashboards: [{ id: 'd1', data: { folderId: 'f1', type: 'looker', lookerEmbedUrl: 'https://lookerstudio.google.com/embed/x', name: 'Q' } }],
  }

  it('reads every collection with select() and get() only, and counts the documents', async () => {
    const { db, calls } = trapFirestore(sample)
    const source = firestoreSource(db)
    for (const name of Object.keys(AUDIT_FIELDS) as AuditCollection[]) await source.readCollection(name)
    expect(calls.every(c => /^(collection|select|get)\(/.test(c))).toBe(true)
    expect(source.stats).toMatchObject({ queries: 4, documentsReturned: 4, estimatedBilledReads: 4 })
    expect(Object.keys(source.stats.readAt).sort()).toEqual(['dashboards', 'folders', 'groups', 'users'])
  })

  it('documents returned is not the bill: an empty query still counts one estimated read', async () => {
    const { db } = trapFirestore({ ...sample, groups: [] })
    const source = firestoreSource(db)
    for (const name of Object.keys(AUDIT_FIELDS) as AuditCollection[]) await source.readCollection(name)
    expect(source.stats).toMatchObject({ queries: 4, documentsReturned: 3, estimatedBilledReads: 4 })
  })

  it('projects fields: no embed URL, email or name reaches the audit', async () => {
    const { db } = trapFirestore(sample)
    const source = firestoreSource(db)
    const dashboards = await source.readCollection('dashboards')
    const users = await source.readCollection('users')
    const folders = await source.readCollection('folders')
    expect(dashboards[0]!.data).not.toHaveProperty('lookerEmbedUrl')
    expect(dashboards[0]!.data).not.toHaveProperty('name')
    expect(users[0]!.data).not.toHaveProperty('email')
    expect(users[0]!.data).not.toHaveProperty('firstName')
    expect(folders[0]!.data).not.toHaveProperty('name')
  })

  it('the field lists name no embed URL, email or name field', () => {
    const all = Object.values(AUDIT_FIELDS).flat() as string[]
    for (const f of ['lookerEmbedUrl', 'sheetEmbedUrl', 'email', 'firstName', 'lastName', 'name', 'displayName']) {
      expect(all).not.toContain(f)
    }
  })

  it('a full audit over the trap never writes', async () => {
    const { db } = trapFirestore(sample)
    const source = firestoreSource(db)
    const snapshot = {
      users: await source.readCollection('users'),
      groups: await source.readCollection('groups'),
      folders: await source.readCollection('folders'),
      dashboards: await source.readCollection('dashboards'),
    }
    expect(() => analyzeEffectiveAccess(snapshot)).not.toThrow()
  })

  it('memorySource applies the same projection', async () => {
    const source = memorySource(sample)
    expect((await source.readCollection('dashboards'))[0]!.data).toEqual({ folderId: 'f1', type: 'looker' })
  })
})

describe('audit source files: Firestore is reached only through firestoreSource', () => {
  const root = resolve(import.meta.dirname, '../../scripts')
  const strip = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const read = (rel: string) => strip(readFileSync(resolve(root, rel), 'utf8'))
  const moduleFiles = readdirSync(resolve(root, 'audit')).map(f => `audit/${f}`)

  // The production client is built in one module and only typed in another;
  // every other audit module stays SDK-free (P0-1 PR-0c.1)
  const SDK_ALLOWED: Record<string, string> = {
    'audit/productionFirestore.ts': "import { Firestore } from 'firebase-admin/firestore'",
    'audit/productionRun.ts': "import type { Firestore } from 'firebase-admin/firestore'",
  }

  it.each(moduleFiles)('%s imports no Firebase SDK beyond its allowance', (rel) => {
    const sdkImports = [...read(rel).matchAll(/^import .* from ['"]firebase(-admin)?[/'"][^\n]*$/gm)].map(m => m[0].trim())
    expect(sdkImports).toEqual(SDK_ALLOWED[rel] ? [SDK_ALLOWED[rel]] : [])
  })

  it('the CLI imports only app setup and getFirestore from firebase-admin (emulator path)', () => {
    const src = read('audit-effective-access.ts')
    const imports = [...src.matchAll(/import \{([^}]*)\} from ['"]firebase-admin\/[^'"]+['"]/g)]
      .flatMap(m => m[1]!.split(',').map(s => s.trim().replace(/^type /, '')).filter(Boolean))
    expect(imports.sort()).toEqual(['App', 'deleteApp', 'getFirestore', 'initializeApp'])
  })

  it('the CLI hands the Firestore instance straight to firestoreSource and uses it nowhere else', () => {
    const src = read('audit-effective-access.ts')
    expect(src.match(/getFirestore\(/g)).toHaveLength(1)
    expect(src).toContain('firestoreSource(getFirestore(app))')
  })

  it('the production client is built once and read only through firestoreSource', () => {
    const build = read('audit/productionFirestore.ts')
    expect(build.match(/new Firestore\(/g)).toHaveLength(1)
    expect(build).not.toMatch(/\.collection\(|\.doc\(|\.batch\(|runTransaction|bulkWriter/)
    const run = read('audit/productionRun.ts')
    expect(run).toContain('firestoreSource(db)')
    expect(run).not.toMatch(/db\.(collection|doc|batch|runTransaction|bulkWriter|recursiveDelete)\b/)
  })

  const WRITE_CALLS = /writeFile|appendFile|createWriteStream|mkdir|writeSync|openSync|linkSync|renameSync|unlinkSync|copyFile|rmSync/

  it.each(['audit-effective-access.ts', ...moduleFiles.filter(f => f !== 'audit/reportFile.ts')])('%s writes no file', (rel) => {
    expect(read(rel)).not.toMatch(WRITE_CALLS)
  })

  it('reportFile.ts, the one writer, creates exclusively and never follows a link or replaces a file', () => {
    const src = read('audit/reportFile.ts')
    expect(src).toMatch(/O_CREAT \| constants\.O_EXCL \| constants\.O_WRONLY \| constants\.O_NOFOLLOW, 0o600/)
    expect(src).not.toMatch(/writeFile|appendFile|createWriteStream|renameSync|copyFile|rmSync|mkdir/)
    expect(src.match(/openSync\(/g)).toHaveLength(1)
  })
})
