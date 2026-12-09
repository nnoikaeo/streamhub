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
 */

type Data = Record<string, unknown>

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
      set: async (data: Data) => { put(name, id, structuredClone(data)) },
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
    collection: (name: string) => ({
      doc: (id: string) => docRef(name, id),
      where: (field: string, op: '==', value: unknown) => query(name).where(field, op, value),
      limit: (n: number) => query(name).limit(n),
      get: async () => query(name).run(),
    }),
    getAll: async (...refs: DocRef[]) => refs.map(r => snapOf(r.name, r.id)),
    batch: () => {
      const writes: Write[] = []
      return { ...writeOps(writes), commit: async () => commit(writes) }
    },
    runTransaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      for (let attempt = 1; attempt <= 5; attempt++) {
        attempts++
        const writes: Write[] = []
        /** Re-checked at commit: each returns false once what it read changed */
        const reads: (() => boolean)[] = []
        const readDoc = (r: DocRef) => {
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
        const result = await fn(tx)
        if (hook) {
          const run = hook
          hook = null
          await run()
        }
        if (reads.every(ok => ok())) {
          commit(writes)
          return result
        }
      }
      throw new Error('ABORTED: too much contention')
    },
  }

  return {
    db,
    /** A copy of one stored doc, or undefined */
    doc: (name: string, id: string) => {
      const d = col(name).get(id)
      return d ? structuredClone(d) : undefined
    },
    all: (name: string) => [...col(name).entries()].map(([id, d]) => ({ id, ...structuredClone(d) })),
    failNextCommits: (n = 1) => { failCommits = n },
    commits: () => commits,
    /** How many times a transaction callback has run, retries included */
    attempts: () => attempts,
    /** Run `fn` once, between the next transaction's reads and its commit */
    beforeNextCommit: (fn: () => Promise<void>) => { hook = fn },
  }
}

export type FakeDb = ReturnType<typeof createFakeDb>
