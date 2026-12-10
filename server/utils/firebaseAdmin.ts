import { initializeApp, cert, getApps, type App } from 'firebase-admin/app'
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth'

let adminApp: App | null = null
let initialized = false
let initError: string | null = null

/**
 * Initialize Firebase Admin SDK using service account credentials.
 * Uses GOOGLE_SERVICE_ACCOUNT_KEY (inline JSON) or GOOGLE_APPLICATION_CREDENTIALS (file path).
 * In DEV mode, initialization failure is non-fatal (falls back to mock auth).
 */
function ensureInitialized(): boolean {
  if (initialized) return !initError
  initialized = true

  // Skip if already initialized
  if (getApps().length > 0) {
    adminApp = getApps()[0] ?? null
    return true
  }

  // Emulator run (npm run dev:emulator): no credentials, a demo- project, and
  // the Admin SDK routes Firestore and Auth to the hosts in the environment.
  // Anything half set up is refused rather than falling back to the service
  // account in .env.local — see shared/utils/emulatorEnv.ts.
  const emulator = decideEmulatorEnv({
    useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS,
    projectId: process.env.GCLOUD_PROJECT || process.env.NUXT_PUBLIC_FIREBASE_PROJECT_ID,
    firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
    authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  })
  if (emulator.mode === 'refuse' || (emulator.mode === 'emulator' && !import.meta.dev)) {
    initError = emulator.mode === 'refuse' ? emulator.reason : 'Emulator mode is for local dev only'
    console.error(`❌ [firebaseAdmin] ${initError}`)
    return false
  }
  if (emulator.mode === 'emulator') {
    adminApp = initializeApp({ projectId: emulator.projectId })
    console.warn(`🧪 [firebaseAdmin] Emulator mode: project ${emulator.projectId}, Auth ${emulator.authHost}, Firestore ${emulator.firestoreHost}`)
    return true
  }

  try {
    const config = useRuntimeConfig()
    const serviceAccountKey = config.googleServiceAccountKey || process.env.GOOGLE_SERVICE_ACCOUNT_KEY
    const credentialsPath = process.env.GOOGLE_APPLICATION_CREDENTIALS

    if (serviceAccountKey) {
      // Parse inline JSON service account
      const serviceAccount = JSON.parse(serviceAccountKey)
      adminApp = initializeApp({
        credential: cert(serviceAccount),
      })
      console.debug('[firebaseAdmin] Initialized with service account key')
      return true
    }

    if (credentialsPath) {
      // Use file path (GOOGLE_APPLICATION_CREDENTIALS is auto-detected by Admin SDK)
      adminApp = initializeApp()
      console.debug('[firebaseAdmin] Initialized with GOOGLE_APPLICATION_CREDENTIALS')
      return true
    }

    // In Cloud Functions 2nd gen (Cloud Run), use Application Default Credentials.
    // K_SERVICE is automatically set by the Cloud Run runtime.
    const isCloudFunction = !!(process.env.K_SERVICE || process.env.FUNCTION_TARGET)
    if (isCloudFunction) {
      adminApp = initializeApp()
      console.debug('[firebaseAdmin] Initialized with Application Default Credentials (Cloud Functions)')
      return true
    }

    initError = 'No Firebase Admin credentials found'
    if (import.meta.dev) {
      console.warn('[firebaseAdmin] No credentials — DEV mode will use mock auth')
    } else {
      console.error('[firebaseAdmin] CRITICAL: No credentials found — production requires Firebase Admin credentials')
    }
    return false
  } catch (error: unknown) {
    initError = getErrorMessage(error)
    console.error('❌ [firebaseAdmin] Initialization error:', getErrorMessage(error))
    return false
  }
}

/**
 * Verify a Firebase ID token.
 * Returns decoded token on success, null on failure.
 */
export async function verifyIdToken(token: string): Promise<DecodedIdToken | null> {
  if (!ensureInitialized() || !adminApp) {
    return null
  }

  try {
    const auth = getAuth(adminApp)
    const decodedToken = await auth.verifyIdToken(token)
    return decodedToken
  } catch (error: unknown) {
    console.warn('⚠️  [firebaseAdmin] Token verification failed:', getErrorMessage(error))
    return null
  }
}

/**
 * Check if Firebase Admin is available (has credentials).
 */
export function isFirebaseAdminAvailable(): boolean {
  return ensureInitialized() && !initError
}

/**
 * Ensure Firebase Admin is initialized. Used by other server utilities
 * that need Admin SDK without going through auth middleware.
 */
export function ensureAdminInitialized(): boolean {
  return ensureInitialized()
}
