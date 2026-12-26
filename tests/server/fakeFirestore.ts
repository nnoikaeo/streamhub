/**
 * A small in-memory stand-in for the firebase-admin Firestore surface the
 * invitation handlers use: doc get/set/update, equality `where` + `limit`
 * queries, batches and transactions (reads first, writes buffered and applied
 * on commit), and the two `FieldValue` array operations.
 *
 * Not a Firestore emulator, but transactions are serializable the way
 * Firestore's are: every doc and query a transaction reads is versioned, and
 * if any of it changed before the commit, the attempt is thrown away and the
 * callback runs again (up to 5 attempts, then `ABORTED`). `beforeNextCommit`
 * runs other work at that point — between a transaction's reads and its
 * commit — which is how a test interleaves two requests deterministically.
 * `failNextCommits` makes the next commits throw so a test can check that
 * nothing — no doc, no audit — is left behind.
 *
 * `nextCommits` queues commits that end in a gRPC error, **applied or not** —
 * the case of a commit that worked but whose answer was lost. As in the real
 * SDK (@google-cloud/firestore 7.11.6, transaction.js `isRetryableTransactionError`)
 * the callback runs again after the retryable codes.
 */

type Data = Record<string, unknown>

/** The gRPC codes after which the SDK reruns a transaction callback */
const RETRYABLE = new Set([1, 2, 4, 8, 10, 13, 14, 16])

export interface CommitFault {
  code: number
  /** The writes were stored, only the answer was lost */
  applied?: boolean
  /** Runs before the callback does again — what somebody else did meanwhile */
  then?: () => Promise<void>
}

const grpcError = (code: number) => Object.assign(new Error(`SENTINEL-GRPC ${code}`), { code })

/** What the mocked `FieldValue.arrayUnion/arrayRemove` return */
export interface ArrayOp { __arrayOp: 'union' | 'remove', values: unknown[] }

const isArrayOp = (v: unknown): v is ArrayOp =>
  typeof v === 'object' && v !== null && '__arrayOp' in v

function applyUpdate(current: Data, updates: Data): Data {
  const next = { ...current }
  for (const [key, value] of Object.entries(updates)) {
    if (isArrayOp(value)) {
      const list = Array.isArray(next[key]) ? [...(next[key] as unknown[])] : []
      next[key] = value.__arrayOp === 'union'
        ? [...list, ...value.values.filter(v => !list.includes(v))]
        : list.filter(v => !value.values.includes(v))
    } else {
      next[key] = value
    }
  }
  return next
}

export function createFakeDb(seed: Record<string, Record<string, Data>> = {}) {
  const store = new Map<string, Map<string, Data>>()
  for (const [name, docs] of Object.entries(seed)) {
    store.set(name, new Map(Object.entries(docs).map(([id, d]) => [id, structuredClone(d)])))
  }
  const col = (name: string) => {
    if (!store.has(name)) store.set(name, new Map())
    return store.get(name)!
  }

  let failCommits = 0
  let commits = 0
  let attempts = 0
  let hook: (() => Promise<void>) | null = null
  let commitFaults: CommitFault[] = []
  /** Called on every read of a document; may throw */
  let onRead: ((name: string, id: string) => void) | null = null
  /** Called instead of a plain `ref.set`; calls `apply` to store it */
  let onSet: ((name: string, id: string, apply: () => void) => Promise<void>) | null = null
  const versions = new Map<string, number>()
  const versionOf = (name: string, id: string) => versions.get(`${name}/${id}`) ?? 0
  /** Every stored write goes through here, so reads can be validated */
  const put = (name: string, id: string, data: Data) => {
    col(name).set(id, data)
    versions.set(`${name}/${id}`, versionOf(name, id) + 1)
  }

  const snapOf = (name: string, id: string) => {
    const data = col(name).get(id)
    return {
      id,
      exists: data !== undefined,
      ref: docRef(name, id),
      data: () => (data ? structuredClone(data) : undefined),
      get: (field: string) => data?.[field],
    }
  }

  function docRef(name: string, id: string) {
    return {
      __kind: 'doc' as const,
      name,
      id,
      get: async () => snapOf(name, id),
      set: async (data: Data) => {
        const apply = () => put(name, id, structuredClone(data))
        if (onSet) await onSet(name, id, apply)
        else apply()
      },
      update: async (data: Data) => {
        const current = col(name).get(id)
        if (!current) throw new Error(`NOT_FOUND: ${name}/${id}`)
        put(name, id, applyUpdate(current, data))
      },
    }
  }

  function query(name: string, filters: [string, unknown][] = [], max = Infinity) {
    const run = () => {
      const docs = [...col(name).entries()]
        .filter(([, d]) => filters.every(([f, v]) => d[f] === v))
        .slice(0, max)
        .map(([id]) => snapOf(name, id))
      return { empty: docs.length === 0, size: docs.length, docs }
    }
    /** What the query matched, and at which versions — for read validation */
    const fingerprint = () => run().docs.map(d => `${d.id}@${versionOf(name, d.id)}`).join(',')
    return {
      __kind: 'query' as const,
      fingerprint,
      where: (field: string, _op: '==', value: unknown) => query(name, [...filters, [field, value]], max),
      limit: (n: number) => query(name, filters, n),
      get: async () => run(),
      run,
    }
  }

  type DocRef = ReturnType<typeof docRef>
  type Query = ReturnType<typeof query>
  type Write = () => void

  function commit(writes: Write[]) {
    if (failCommits > 0) {
      failCommits--
      throw new Error('commit failed')
    }
    writes.forEach(w => w())
    commits++
  }

  function writeOps(writes: Write[]) {
    return {
      set: (ref: DocRef, data: Data) => { writes.push(() => put(ref.name, ref.id, structuredClone(data))) },
      create: (ref: DocRef, data: Data) => {
        writes.push(() => {
          if (col(ref.name).has(ref.id)) throw new Error(`ALREADY_EXISTS: ${ref.name}/${ref.id}`)
          put(ref.name, ref.id, structuredClone(data))
        })
      },
      update: (ref: DocRef, data: Data) => {
        writes.push(() => {
          const current = col(ref.name).get(ref.id)
          if (!current) throw new Error(`NOT_FOUND: ${ref.name}/${ref.id}`)
          put(ref.name, ref.id, applyUpdate(current, data))
        })
      },
    }
  }

  const db = {
    // A collection is also a query over all its docs, so `tx.get(collection)` reads it
    collection: (name: string) => ({
      ...query(name),
      doc: (id: string) => docRef(name, id),
    }),
    getAll: async (...refs: DocRef[]) => refs.map((r) => {
      onRead?.(r.name, r.id)
      return snapOf(r.name, r.id)
    }),
    batch: () => {
      const writes: Write[] = []
      return { ...writeOps(writes), commit: async () => commit(writes) }
    },
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>, _options?: { readOnly?: boolean }): Promise<T> => {
      let lastError: unknown
      for (let attempt = 1; attempt <= 5; attempt++) {
        attempts++
        const writes: Write[] = []
        /** Re-checked at commit: each returns false once what it read changed */
        const reads: (() => boolean)[] = []
        const readDoc = (r: DocRef) => {
          onRead?.(r.name, r.id)
          const v = versionOf(r.name, r.id)
          reads.push(() => versionOf(r.name, r.id) === v)
          return snapOf(r.name, r.id)
        }
        const tx = {
          get: async (target: DocRef | Query) => {
            if (target.__kind === 'doc') return readDoc(target)
            const seen = target.fingerprint()
            reads.push(() => target.fingerprint() === seen)
            return target.run()
          },
          getAll: async (...refs: DocRef[]) => refs.map(readDoc),
          ...writeOps(writes),
        }
        let result: T
        try {
          result = await fn(tx)
        } catch (error) {
          lastError = error
          if (RETRYABLE.has((error as { code?: number }).code ?? -1)) continue
          throw error
        }
        if (hook) {
          const run = hook
          hook = null
          await run()
        }
        if (reads.every(ok => ok())) {
          const fault = writes.length > 0 ? commitFaults.shift() : undefined
          if (fault) {
            if (fault.applied) commit(writes)
            await fault.then?.()
            lastError = grpcError(fault.code)
            if (RETRYABLE.has(fault.code)) continue
            throw lastError
          }
          commit(writes)
          return result
        }
        lastError = undefined
      }
      throw lastError ?? new Error('ABORTED: too much contention')
    },
  }

  return {
    db,
    /** A copy of one stored doc, or undefined */
    doc: (name: string, id: string) => {
      const d = col(name).get(id)
      return d ? structuredClone(d) : undefined
    },
    all: (name: string): ({ id: string } & Data)[] => [...col(name).entries()].map(([id, d]) => ({ id, ...structuredClone(d) })),
    failNextCommits: (n = 1) => { failCommits = n },
    /** The next commits that write something end like this, in order */
    nextCommits: (...faults: CommitFault[]) => { commitFaults = faults },
    onRead: (fn: typeof onRead) => { onRead = fn },
    onSet: (fn: typeof onSet) => { onSet = fn },
    commits: () => commits,
    /** How many times a transaction callback has run, retries included */
    attempts: () => attempts,
    /** Run `fn` once, between the next transaction's reads and its commit */
    beforeNextCommit: (fn: () => Promise<void>) => { hook = fn },
  }
}

export type FakeDb = ReturnType<typeof createFakeDb>
