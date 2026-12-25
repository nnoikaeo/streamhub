/**
 * Seed the local Firestore EMULATOR with the mock JSON data in .data/*.json.
 *
 *   npm run emulators              # terminal 1
 *   npm run seed:firestore         # terminal 2 — overwrites documents with the same id
 *   npm run seed:firestore:dry     # prints what would be written
 *   npm run seed:firestore:clean   # deletes the documents of the eight collections first
 *
 * EMULATOR ONLY, in every mode, --dry-run included (P0-1 PR-S1, F72/F80). This
 * script used to load .env.local and write to whatever project its service
 * account named: a plain run replaced whole documents (roles, isActive, grants)
 * and --clean deleted eight collections. No flag or variable turns the checks
 * below off, and no code path here reads a credential. Each one exits 1 before
 * the next starts:
 *
 *   1. arguments: anything unknown is refused
 *   2. environment (checkEnvironment): demo-* project, loopback IP hosts, and
 *      nothing set that names another project, a credential or a proxy
 *   3. probe: both hosts answer as the emulators, each request under a timeout
 *   4. data: every file is read as strict UTF-8 (readUtf8), and every document
 *      id checked (documentIdProblem), before anything is written or deleted
 *   5. destination (checkDestination): the host, port and project the SDK
 *      really resolved are the ones that were probed
 *
 * Two limits of what it does to the emulator (F92):
 *
 *   - --clean deletes top-level documents only. A subcollection under one of
 *     them stays, even though its parent document is gone.
 *   - A run is many batches, not one transaction. Each batch is all or nothing;
 *     the run is not. If it fails part-way, what was already committed stays:
 *     some collections emptied or seeded, others not.
 *
 * To start from nothing, restart the emulators: they keep no data on disk.
 *
 * The accounts for manual sign-in tests come from seed-emulator.mjs, not here.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { initializeApp } from 'firebase-admin/app'
import { initializeFirestore, Timestamp, type Firestore } from 'firebase-admin/firestore'
// Explicit imports: this script runs under tsx, outside Nuxt's auto-import graph.
import { decideEmulatorEnv } from '../shared/utils/emulatorEnv'
import { getErrorMessage } from '../shared/utils/errors'
import { verifyEmulators } from './emulatorProbe'

// ============================================================================
// GUARDS
// ============================================================================

/** Per probe request, headers and body together */
const PROBE_TIMEOUT_MS = 3_000

interface Target {
  projectId: string
  firestoreHost: string
  authHost: string
}

/**
 * Set at all means refuse. `--env-file` never overrides a variable the shell
 * already exports, so any of these can reach a run that looks correct. Only
 * the name is printed, never the value.
 */
const FORBIDDEN_ENV = [
  // Credentials
  'GOOGLE_SERVICE_ACCOUNT_KEY', 'GOOGLE_APPLICATION_CREDENTIALS', 'google_application_credentials',
  // Admin SDK options taken from the environment
  'FIREBASE_CONFIG',
  // grpc-js reads the lowercase ones; the uppercase ones mean the same intent
  'grpc_proxy', 'http_proxy', 'https_proxy', 'all_proxy',
  'GRPC_PROXY', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY',
]

/** Every variable that names a project must name the same one */
const PROJECT_ENV = [
  'GOOGLE_CLOUD_PROJECT', 'google_cloud_project', 'gcloud_project',
  'NUXT_PUBLIC_FIREBASE_PROJECT_ID',
]

/** An IP, not `localhost`: a name can resolve to one address for the probe and another for gRPC */
const LOOPBACK_IP_HOST = /^(127\.0\.0\.1|\[::1\]):\d{1,5}$/

function refuse(reason: string): never {
  console.error(`❌ Refusing to seed: ${reason}`)
  process.exit(1)
}

function checkEnvironment(env: NodeJS.ProcessEnv): Target {
  const decision = decideEmulatorEnv({
    useEmulators: env.NUXT_PUBLIC_USE_EMULATORS,
    projectId: env.GCLOUD_PROJECT,
    firestoreHost: env.FIRESTORE_EMULATOR_HOST,
    authHost: env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (decision.mode === 'refuse') return refuse(decision.reason)
  if (decision.mode === 'off') return refuse('emulator mode is not set (run through npm run seed:firestore)')

  const forbidden = FORBIDDEN_ENV.filter(name => env[name])
  if (forbidden.length > 0) return refuse(`unset ${forbidden.join(', ')} first; this script writes to the emulator only`)

  const conflicting = PROJECT_ENV.filter(name => env[name] && env[name] !== decision.projectId)
  if (conflicting.length > 0) return refuse(`${conflicting.join(', ')} names another project than GCLOUD_PROJECT`)

  const { projectId, firestoreHost, authHost } = decision
  for (const host of [firestoreHost, authHost]) {
    if (!LOOPBACK_IP_HOST.test(host)) return refuse(`"${host}" must be a loopback IP and port (127.0.0.1:8080), not a name`)
  }
  return { projectId, firestoreHost, authHost }
}

/**
 * Where will the SDK really send writes? It reads FIRESTORE_EMULATOR_HOST by
 * itself when the client is built, so the value that was probed proves nothing
 * on its own. Both fields are private: if an SDK update renames one it reads as
 * undefined, which does not match, and the script refuses.
 */
function checkDestination(db: Firestore, target: Target): void {
  const { _settings: settings, _projectId: projectId } = db as unknown as {
    _settings?: { servicePath?: unknown, port?: unknown, ssl?: unknown }
    _projectId?: unknown
  }
  const actual = `${String(settings?.servicePath)}:${String(settings?.port)}`
  if (actual !== target.firestoreHost || settings?.ssl !== false) {
    refuse(`the Firestore SDK would connect to ${actual} (ssl: ${String(settings?.ssl)}), not to the probed ${target.firestoreHost}`)
  }
  if (projectId !== target.projectId) refuse(`the Firestore SDK would use project ${String(projectId)}, not ${target.projectId}`)
}

// ============================================================================
// DATA
// ============================================================================

const DATA_DIR = resolve(import.meta.dirname, '../.data')

/** Map of collection name → { file, idField } */
const COLLECTIONS: Record<string, { file: string; idField: string }> = {
  users: { file: 'users.json', idField: 'uid' },
  dashboards: { file: 'dashboards.json', idField: 'id' },
  folders: { file: 'folders.json', idField: 'id' },
  companies: { file: 'companies.json', idField: 'code' },
  regions: { file: 'regions.json', idField: 'code' },
  groups: { file: 'groups.json', idField: 'id' },
  invitations: { file: 'invitations.json', idField: 'id' },
  tags: { file: 'tags.json', idField: 'id' },
}

// Takes `object`, not `Record<string, unknown>`: the recursive call below hands
// it a value narrowed by `typeof value === 'object'`, and `object` carries no
// index signature, so the tighter parameter type rejected it.
/** Convert ISO date strings in a document to Firestore Timestamps */
function convertDatesToTimestamps(obj: object): Record<string, unknown> {
  const result: Record<string, unknown> = { ...obj }
  const dateFields = [
    'createdAt', 'updatedAt', 'lastLogin', 'expiresAt',
    'acceptedAt', 'archivedAt', 'timestamp',
  ]

  for (const key of Object.keys(result)) {
    const value = result[key]
    if (dateFields.includes(key) && typeof value === 'string') {
      result[key] = Timestamp.fromDate(new Date(value))
    } else if (key === 'expiry' && value && typeof value === 'object') {
      // Convert expiry map values to Timestamps
      const expiryMap: Record<string, unknown> = {}
      for (const [uid, dateStr] of Object.entries(value)) {
        if (typeof dateStr === 'string') {
          expiryMap[uid] = Timestamp.fromDate(new Date(dateStr))
        } else {
          expiryMap[uid] = dateStr
        }
      }
      result[key] = expiryMap
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      result[key] = convertDatesToTimestamps(value)
    }
  }

  return result
}

interface SeedDoc { id: string, data: Record<string, unknown> }

/**
 * What is wrong with this document id, or null. `doc(id)` takes a path, not an
 * id: "a/b" throws, and "a/b/c" is a valid path that writes to a subcollection
 * the seed knows nothing about (F91). The rest are Firestore's own limits,
 * which would otherwise fail only once earlier batches are committed.
 */
function documentIdProblem(id: unknown): string | null {
  if (typeof id !== 'string' || !id) return 'is missing or not a string'
  if (id.includes('/')) return 'contains "/"'
  if (id === '.' || id === '..') return 'is "." or ".."'
  if (/^__.*__$/s.test(id)) return 'is reserved (__…__)'
  const bytes = Buffer.from(id, 'utf8')
  if (bytes.toString('utf8') !== id) return 'is not valid Unicode'
  if (bytes.length > 1500) return 'is longer than 1500 bytes'
  return null
}

/**
 * readFileSync(path, 'utf-8') turns bytes that are not UTF-8 into U+FFFD, so a
 * damaged id would reach documentIdProblem looking valid and be written under
 * another name (F101). This throws instead. A U+FFFD that is really in the file
 * is valid and passes. ignoreBOM keeps a leading BOM in the text, where
 * JSON.parse refuses it, as it did before.
 */
function readUtf8(file: string): string {
  const bytes = readFileSync(resolve(DATA_DIR, file))
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error(`${file} is not valid UTF-8`)
  }
}

/** Reads and checks one file. Throws on a bad one, before anything is written. */
function loadCollection({ file, idField }: { file: string, idField: string }): SeedDoc[] {
  const rows: unknown = JSON.parse(readUtf8(file))
  if (!Array.isArray(rows)) throw new Error(`${file} is not a list`)
  const firstRow = new Map<string, number>()
  return rows.map((row: unknown, i) => {
    const value = typeof row === 'object' && row !== null ? (row as Record<string, unknown>)[idField] : undefined
    const problem = documentIdProblem(value)
    if (problem) throw new Error(`${file} row ${i}: ${idField} ${problem}`)
    const id = value as string
    // Two rows with one id: the later would silently replace the earlier
    const earlier = firstRow.get(id)
    if (earlier !== undefined) throw new Error(`${file} row ${i}: ${idField} is the same as in row ${earlier}`)
    firstRow.set(id, i)
    // The id field stays in the document too, as the app stores it
    return { id, data: convertDatesToTimestamps(row as object) }
  })
}

/** Firestore takes at most 500 writes in one batch */
const BATCH_SIZE = 500

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += BATCH_SIZE) out.push(items.slice(i, i + BATCH_SIZE))
  return out
}

// ============================================================================
// MAIN
// ============================================================================

/** Every collection, before the first write: a bad row in the last file must stop the first one too */
function loadAll(): { name: string, docs: SeedDoc[] }[] {
  try {
    return Object.entries(COLLECTIONS).map(([name, config]) => ({ name, docs: loadCollection(config) }))
  } catch (error) {
    return refuse(getErrorMessage(error))
  }
}

/** Set just before the first batch is sent, for the failure message */
let changesStarted = false

async function main() {
  const args = process.argv.slice(2)
  const unknownArgs = args.filter(a => a !== '--dry-run' && a !== '--clean')
  if (unknownArgs.length > 0) refuse(`unknown argument ${unknownArgs.join(' ')} (only --dry-run and --clean)`)
  const dryRun = args.includes('--dry-run')
  const clean = args.includes('--clean')

  const target = checkEnvironment(process.env)

  const probe = await verifyEmulators({
    ...target,
    // The signal covers the body too: a server that sends headers and then
    // stalls is refused like one that never answers
    fetchImpl: (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) }),
  })
  if (!probe.ok) refuse(`${probe.reason}. Start the emulators with: npm run emulators`)

  const seed = loadAll()

  // No credential: the emulator needs none. preferRest is given so that
  // FIRESTORE_PREFER_REST in the shell cannot choose the transport.
  const app = initializeApp({ projectId: target.projectId })
  const db = initializeFirestore(app, { preferRest: false })
  checkDestination(db, target)

  console.log(`🔥 Firestore emulator ${target.firestoreHost}, project ${target.projectId}`)
  if (dryRun) console.log('   DRY RUN: nothing is written')
  if (clean) console.log('   --clean covers top-level documents only; subcollections stay')

  changesStarted = !dryRun
  let total = 0
  for (const { name, docs } of seed) {
    if (clean) {
      const existing = await db.collection(name).listDocuments()
      if (!dryRun) {
        for (const refs of chunks(existing)) {
          const batch = db.batch()
          for (const ref of refs) batch.delete(ref)
          await batch.commit()
        }
      }
      console.log(`   ${name}: ${existing.length} ${dryRun ? 'would be deleted' : 'deleted'}`)
    }
    if (!dryRun) {
      for (const part of chunks(docs)) {
        const batch = db.batch()
        for (const { id, data } of part) batch.set(db.collection(name).doc(id), data)
        await batch.commit()
      }
    }
    console.log(`   ${name}: ${docs.length} ${dryRun ? 'would be written' : 'written'}`)
    total += docs.length
  }
  console.log(`✅ ${total} documents ${dryRun ? 'would be' : 'were'} seeded`)
}

// The first failure stops the run and exits 1; it used to carry on and exit 0
main().catch((error: unknown) => {
  console.error(`❌ Seeding failed: ${getErrorMessage(error)}`)
  if (changesStarted) console.error('   Batches committed before this stay: the emulator may hold part of the data. Restart it to start from nothing.')
  process.exit(1)
})
