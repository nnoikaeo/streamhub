import { initializeApp, cert, deleteApp, getApps, type App } from 'firebase-admin/app'
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth'
import { isDevRuntime } from './authRoutes'
import type { EmulatorDecision } from '~~/shared/utils/emulatorEnv'

/** How the one initialization went. A failure stays a failure for the life of the process. */
type AdminInitStatus = 'ready' | 'no-credentials' | 'emulator-refused' | 'app-mismatch' | 'init-failed'

let adminApp: App | null = null
let initStatus: AdminInitStatus | null = null

function fail(status: Exclude<AdminInitStatus, 'ready'>): false {
  initStatus = status
  return false
}

function ready(app: App): true {
  adminApp = app
  initStatus = 'ready'
  return true
}

/**
 * Which backend this process may talk to, from its settings alone. A refused
 * emulator setup (half configured, or outside local dev) stays refused whatever
 * apps already exist — see shared/utils/emulatorEnv.ts.
 */
export function adminEnvironment(): EmulatorDecision {
  const decision = decideEmulatorEnv({
    useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS,
    projectId: process.env.GCLOUD_PROJECT || process.env.NUXT_PUBLIC_FIREBASE_PROJECT_ID,
    firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
    authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (decision.mode === 'emulator' && !isDevRuntime()) {
    return { mode: 'refuse', reason: 'Emulator mode is for local dev only' }
  }
  return decision
}

/** The project an app was created for, when the app says so. */
function projectOf(app: App): string | undefined {
  const credential = app.options.credential as { projectId?: unknown } | undefined
  const id = app.options.projectId ?? credential?.projectId
  return typeof id === 'string' && id ? id : undefined
}

/**
 * May this app be used here? One rule for an app found and one just created
 * (F132): neither proves anything about the environment. For the emulators it
 * must be the same demo- project; otherwise nothing may be a demo- project, and
 * the app must be for the project that is configured. An app that names no
 * project is accepted outside the emulators, as there is nothing to compare:
 * Application Default Credentials, a GOOGLE_APPLICATION_CREDENTIALS file
 * included, learn their project only by asking for it later.
 */
function appMatches(app: App, environment: EmulatorDecision): boolean {
  const project = projectOf(app)
  if (environment.mode === 'emulator') return project === environment.projectId
  const expected = process.env.GCLOUD_PROJECT || process.env.NUXT_PUBLIC_FIREBASE_PROJECT_ID
  if (project?.startsWith('demo-') || expected?.startsWith('demo-')) return false
  return !project || !expected || project === expected
}

/**
 * Take an app this module has just created, or refuse it by the same rule as
 * one that was already there. A refused app is ours, so it is removed: it leaves
 * the SDK's list at once, and nothing can pick it up as the default app.
 */
function adopt(app: App, environment: EmulatorDecision, how: string): boolean {
  if (appMatches(app, environment)) {
    console.debug(`[firebaseAdmin] Initialized with ${how}`)
    return ready(app)
  }
  console.error('❌ [firebaseAdmin] The credentials are not for the configured project')
  deleteApp(app).catch(() => { /* already refused; nothing uses it */ })
  return fail('app-mismatch')
}

/**
 * Initialize Firebase Admin SDK using service account credentials.
 * Uses GOOGLE_SERVICE_ACCOUNT_KEY (inline JSON) or GOOGLE_APPLICATION_CREDENTIALS (file path).
 * Never throws: a failure is remembered, and every caller sees `false`.
 */
function ensureInitialized(): boolean {
  if (initStatus) return initStatus === 'ready'

  // The environment is judged before any existing app is looked at. An app
  // found first used to skip the emulator guard altogether (F126).
  const environment = adminEnvironment()
  if (environment.mode === 'refuse') {
    console.error(`❌ [firebaseAdmin] ${environment.reason}`)
    return fail('emulator-refused')
  }

  const existing = getApps().find(app => app.name === '[DEFAULT]')
  if (existing) {
    if (appMatches(existing, environment)) return ready(existing)
    console.error('❌ [firebaseAdmin] An Admin app for another project is already initialized')
    return fail('app-mismatch')
  }

  try {
    // Emulator run (npm run dev:emulator): no credentials, a demo- project, and
    // the Admin SDK routes Firestore and Auth to the hosts in the environment.
    if (environment.mode === 'emulator') {
      console.warn(`🧪 [firebaseAdmin] Emulator mode: project ${environment.projectId}, Auth ${environment.authHost}, Firestore ${environment.firestoreHost}`)
      return adopt(initializeApp({ projectId: environment.projectId }), environment, 'the emulators')
    }

    const config = useRuntimeConfig()
    const serviceAccountKey = config.googleServiceAccountKey || process.env.GOOGLE_SERVICE_ACCOUNT_KEY
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS

    if (serviceAccountKey) {
      // Parse inline JSON service account
      return adopt(initializeApp({ credential: cert(JSON.parse(serviceAccountKey)) }), environment, 'service account key')
    }

    if (credentialsPath) {
      // Use file path (GOOGLE_APPLICATION_CREDENTIALS is auto-detected by Admin SDK)
      return adopt(initializeApp(), environment, 'GOOGLE_APPLICATION_CREDENTIALS')
    }

    // In Cloud Functions 2nd gen (Cloud Run), use Application Default Credentials.
    if (hasRuntimeIndicator()) {
      return adopt(initializeApp(), environment, 'Application Default Credentials (Cloud Functions)')
    }

    if (isDevRuntime()) {
      console.warn('[firebaseAdmin] No credentials — signed-in requests will be refused with 503 (use npm run dev:emulator)')
    } else {
      console.error('[firebaseAdmin] CRITICAL: No credentials found — production requires Firebase Admin credentials')
    }
    return fail('no-credentials')
  } catch {
    // Not the message: a JSON.parse error quotes the service account it failed on
    console.error('❌ [firebaseAdmin] Initialization failed')
    return fail('init-failed')
  }
}

/**
 * Does this look like the deployed function? `K_SERVICE` is set by Cloud Run,
 * `FUNCTION_TARGET` by the Functions framework. Both can be set by hand and
 * neither names a project, so this guards against accidents, not intent.
 */
export function hasRuntimeIndicator(): boolean {
  return !!(process.env.K_SERVICE || process.env.FUNCTION_TARGET)
}

export type Settled<T> = { state: 'done', value: T } | { state: 'error', error: unknown } | { state: 'timeout' }

/**
 * Wait for `work`, at most `ms`. A timeout stops the waiting, **not the work**:
 * the SDKs offer no way to cancel, so whatever it was may still happen. A
 * result or a rejection that arrives late is swallowed here.
 */
export function settleWithin<T>(work: () => Promise<T>, ms: number): Promise<Settled<T>> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ state: 'timeout' }), Math.max(0, ms))
    Promise.resolve().then(work).then(
      (value) => { clearTimeout(timer); resolve({ state: 'done', value }) },
      (error: unknown) => { clearTimeout(timer); resolve({ state: 'error', error }) },
    )
  })
}

/** An error reduced to something safe to log: a provider code, never a message. */
export function safeErrorCode(error: unknown): string {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined
  if (typeof code === 'number') return `grpc/${code}`
  return typeof code === 'string' && /^[a-z]+\/[a-z-]+$/.test(code) ? code : 'unclassified'
}

export type AuthFailureCode =
  | 'AUTH_MISSING'
  | 'TOKEN_INVALID'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_REVOKED'
  | 'AUTH_USER_DISABLED'
  | 'AUTH_USER_NOT_FOUND'
  | 'AUTH_CHECK_UNAVAILABLE'

/** 401: this identity is no good. 503: we could not find out. */
export type TokenVerification =
  | { ok: true, token: DecodedIdToken }
  | { ok: false, status: 401 | 503, code: AuthFailureCode }

/** Longest wait for one verification, account lookup included */
export const VERIFY_BUDGET_MS = 5_000

const refused = (code: AuthFailureCode): TokenVerification => ({ ok: false, status: 401, code })
const unavailable: TokenVerification = { ok: false, status: 503, code: 'AUTH_CHECK_UNAVAILABLE' }

const TOKEN_FAULTS: Record<string, AuthFailureCode> = {
  'auth/id-token-expired': 'TOKEN_EXPIRED',
  'auth/id-token-revoked': 'TOKEN_REVOKED',
  'auth/user-disabled': 'AUTH_USER_DISABLED',
  'auth/user-not-found': 'AUTH_USER_NOT_FOUND',
}

/**
 * `auth/argument-error` covers both a bad token and a failure to download
 * Google's certificates; only the message differs. These are the bad-token
 * ones (firebase-admin 13.10.0, token-verifier.js) — anything else is a 503.
 * Pinned against the real SDK in tests/server/verifyToken.test.ts.
 */
const BAD_TOKEN_MESSAGE = /^(Decoding Firebase ID token failed|Firebase ID token has (no "kid" claim|"kid" claim which does not|incorrect algorithm|incorrect "aud"|incorrect "iss"|no "sub"|an empty "sub"|a "sub"|invalid signature)|verifyIdToken\(\) expects an ID token)/

function classifyVerifyError(error: unknown): TokenVerification {
  const code = getErrorCode(error)
  const fault = code && Object.hasOwn(TOKEN_FAULTS, code) ? TOKEN_FAULTS[code] : undefined
  if (fault) return refused(fault)
  if (code === 'auth/argument-error' && BAD_TOKEN_MESSAGE.test(getErrorMessage(error))) return refused('TOKEN_INVALID')
  return unavailable
}

/**
 * Three segments with a JSON object in the first two. Checked before the SDK,
 * whose decoder throws a bare SyntaxError on a payload that is not JSON. An
 * empty signature passes: that is what the Auth emulator issues, and the SDK
 * refuses it everywhere else.
 */
function looksLikeJwt(token: string): boolean {
  const parts = token.split('.')
  if (parts.length !== 3) return false
  return parts.slice(0, 2).every((part) => {
    try {
      const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'))
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    } catch {
      return false
    }
  })
}

/**
 * Verify a Firebase ID token — one SDK call, at most VERIFY_BUDGET_MS.
 *
 * `checkRevoked` adds a lookup of the Auth account, which is how a token issued
 * before `revokeRefreshTokens` stops working at once instead of at expiry.
 */
export async function verifyIdToken(token: string, checkRevoked: boolean): Promise<TokenVerification> {
  if (!looksLikeJwt(token)) return refused('TOKEN_INVALID')
  if (!ensureInitialized() || !adminApp) return unavailable

  const app = adminApp
  const result = await settleWithin(async () => await getAuth(app).verifyIdToken(token, checkRevoked), VERIFY_BUDGET_MS)
  if (result.state === 'done') return { ok: true, token: result.value }

  const outcome = result.state === 'timeout' ? unavailable : classifyVerifyError(result.error)
  if (!outcome.ok && outcome.status === 503) {
    console.warn(`⚠️  [firebaseAdmin] Token check unavailable: ${result.state === 'timeout' ? 'timeout' : safeErrorCode(result.error)}`)
  }
  return outcome
}

/**
 * Tell Firebase Auth to refuse every session that started before now. Callers
 * go through sessionRevocation.ts, which holds the environment guard, the time
 * limit and the audit.
 */
export async function revokeUserTokens(uid: string): Promise<void> {
  if (!ensureInitialized() || !adminApp) {
    throw Object.assign(new Error('Firebase Admin is not available'), { code: 'app/not-initialized' })
  }
  await getAuth(adminApp).revokeRefreshTokens(uid)
}

/**
 * Check if Firebase Admin is available (has credentials).
 */
export function isFirebaseAdminAvailable(): boolean {
  return ensureInitialized()
}

/**
 * Ensure Firebase Admin is initialized. Used by other server utilities
 * that need Admin SDK without going through auth middleware.
 */
export function ensureAdminInitialized(): boolean {
  return ensureInitialized()
}
