/**
 * The audit's only way into Firestore: whole-collection reads of named
 * fields, nothing else (P0-1 PR-0c).
 *
 * - Read-only by construction. The interface has one method, and the Firestore
 *   adapter calls `collection().select().get()` and nothing more — no set,
 *   update, delete, batch, transaction or bulk writer. Tests drive it through a
 *   fake whose write methods throw.
 * - Field projection. `select()` returns only the listed fields, so embed URLs,
 *   emails and names never leave Firestore, let alone reach the console. The
 *   field lists below are the whole of what the audit reads.
 * - Cost. `documentsReturned` counts documents; it is not a bill. Firestore
 *   bills about one read per document returned (projection or not), and a
 *   query that returns nothing still bills a minimum of one read, so
 *   `estimatedBilledReads` = Σ max(1, documents) per query. The invoice is the
 *   authority.
 * - Timing. Each collection is one query at its own moment (`readAt`); the
 *   four are not one snapshot. See effective-access-audit.md § Snapshot.
 */

import { EMBED_URL_FIELDS } from '../../shared/utils/embedUrl'

export const AUDIT_FIELDS = {
  users: ['role', 'isActive', 'company', 'groups'],
  // Only ids: a group grant matches through users.groups[]; the collection is
  // read to count groups and to find grants naming a group that is gone.
  groups: [],
  folders: ['parentId', 'assignedModerators', 'inheritPermissions', 'access', 'restrictions', 'isActive'],
  dashboards: ['folderId', 'type', 'isArchived', 'access', 'restrictions'],
} as const satisfies Record<string, readonly string[]>

export type AuditCollection = keyof typeof AUDIT_FIELDS

export interface RawDoc {
  id: string
  data: Record<string, unknown>
}

export interface ReadStats {
  queries: number
  documentsReturned: number
  /** Σ max(1, documents) per query — an estimate, not an invoice */
  estimatedBilledReads: number
  /** ISO time each collection's query returned */
  readAt: Partial<Record<AuditCollection, string>>
}

export interface ReadOnlySource {
  readCollection(name: AuditCollection): Promise<RawDoc[]>
  readonly stats: ReadStats
}

function tracker(now: () => Date) {
  const stats: ReadStats = { queries: 0, documentsReturned: 0, estimatedBilledReads: 0, readAt: {} }
  return {
    stats,
    record(name: AuditCollection, docs: number) {
      stats.queries++
      stats.documentsReturned += docs
      stats.estimatedBilledReads += Math.max(1, docs)
      stats.readAt[name] = now().toISOString()
    },
  }
}

// A field list that ever named an embed URL would be a leak path; fail loudly.
for (const fields of Object.values(AUDIT_FIELDS)) {
  for (const f of fields as readonly string[]) {
    if ((EMBED_URL_FIELDS as readonly string[]).includes(f)) throw new Error(`Audit field list must not name embed URL field ${f}`)
  }
}

/** The slice of the Admin SDK Firestore the adapter touches. */
export interface SelectableFirestore {
  collection(name: string): {
    select(...fields: string[]): {
      get(): Promise<{ docs: Array<{ id: string, data(): Record<string, unknown> | undefined }> }>
    }
  }
}

export function firestoreSource(db: SelectableFirestore, now: () => Date = () => new Date()): ReadOnlySource {
  const t = tracker(now)
  return {
    stats: t.stats,
    async readCollection(name) {
      const snap = await db.collection(name).select(...AUDIT_FIELDS[name]).get()
      t.record(name, snap.docs.length)
      return snap.docs.map(d => ({ id: d.id, data: d.data() ?? {} }))
    },
  }
}

/** An in-memory source over plain records, for tests and synthetic runs. */
export function memorySource(collections: Record<AuditCollection, RawDoc[]>, now: () => Date = () => new Date()): ReadOnlySource {
  const t = tracker(now)
  return {
    stats: t.stats,
    async readCollection(name) {
      const fields = AUDIT_FIELDS[name] as readonly string[]
      t.record(name, collections[name].length)
      // Same projection as Firestore's select(): fields not listed are dropped
      return collections[name].map(d => ({
        id: d.id,
        data: Object.fromEntries(Object.entries(d.data).filter(([k]) => fields.includes(k))),
      }))
    },
  }
}
