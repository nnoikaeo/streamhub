/**
 * The only credential the production audit hands to Firestore: the token that
 * tokeninfo just validated, and nothing that could find another (P0-1
 * PR-0c.1, review F12, F18).
 *
 * Why not `applicationDefault()`: firebase-admin passes an ADC credential to
 * Firestore as nothing but a project id, and Firestore (through google-gax and
 * its own google-auth-library 9) resolves credentials again, lazily, from
 * GOOGLE_APPLICATION_CREDENTIALS, google_application_credentials, the gcloud
 * well-known file or the metadata server. What was checked and what is used
 * could differ. Here Firestore gets an `auth` object; gax uses `options.auth`
 * as is, so no lookup happens at all.
 *
 * The object is a Proxy that matches what the installed SDK does to it:
 * - reads `getUniverseDomain` and `getClient` (the methods below);
 * - writes `useJWTAccessWithScope`, `defaultServicePath` and, when the service
 *   path is the default one, `defaultScopes` (firestore_client.js) — stored
 *   apart, readable back, never acted on;
 * - `then` and symbols read as `undefined`, so `await` and `inspect` work.
 * Anything else is refused and recorded in `denied`; a run that ends with a
 * non-empty `denied` is a failed run.
 *
 * `getRequestHeaders()` returns a plain object, which @grpc/grpc-js copies
 * key by key into the call's metadata — one `authorization` value per call.
 * (google-auth-library 10 returns a `Headers` instance there, which grpc-js
 * would read as empty; nothing from that library is used here.)
 */

const SDK_WRITES = new Set(['useJWTAccessWithScope', 'defaultServicePath', 'defaultScopes'])
const UNIVERSE = 'googleapis.com'

export interface BoundAuthEvidence {
  /** Times the transport asked for headers — each one got the validated token */
  headerCalls: number
  getClientCalls: number
  /** Accesses outside the allowlist; must be empty */
  denied: string[]
  /** Which of the three SDK writes happened */
  sdkWrites: string[]
}

export interface BoundAuth {
  /** Pass as Firestore's `auth` setting */
  auth: object
  evidence(): BoundAuthEvidence
}

export function createBoundAuth(token: string): BoundAuth {
  const authorization = `Bearer ${token}`
  let headerCalls = 0
  let getClientCalls = 0
  const denied: string[] = []
  const written = new Map<string, unknown>()

  const client = Object.freeze({
    async getRequestHeaders(): Promise<Record<string, string>> {
      headerCalls++
      return { authorization }
    },
  })

  const methods: Record<string, () => Promise<unknown>> = {
    async getClient() {
      getClientCalls++
      return client
    },
    async getUniverseDomain() {
      return UNIVERSE
    },
  }

  const auth = new Proxy(Object.create(null) as object, {
    get(_target, key) {
      if (typeof key === 'symbol' || key === 'then') return undefined
      if (Object.hasOwn(methods, key)) return methods[key]
      if (SDK_WRITES.has(key)) return written.get(key)
      denied.push(`get:${key}`)
      throw new Error('The audit credential does not offer this')
    },
    set(_target, key, value) {
      if (typeof key === 'string' && SDK_WRITES.has(key)) {
        written.set(key, value)
        return true
      }
      denied.push(`set:${String(key)}`)
      return false
    },
    has(_target, key) {
      return typeof key === 'string' && (Object.hasOwn(methods, key) || SDK_WRITES.has(key))
    },
    defineProperty(_target, key) {
      denied.push(`define:${String(key)}`)
      return false
    },
    deleteProperty(_target, key) {
      denied.push(`delete:${String(key)}`)
      return false
    },
  })

  return {
    auth,
    evidence: () => ({ headerCalls, getClientCalls, denied: [...denied], sdkWrites: [...written.keys()].sort() }),
  }
}
