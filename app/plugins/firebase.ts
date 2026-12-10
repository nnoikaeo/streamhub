import { initializeApp } from 'firebase/app'
import { getAuth, setPersistence, browserLocalPersistence, connectAuthEmulator } from 'firebase/auth'
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore'
import { getStorage } from 'firebase/storage'
import { getFirebaseConfig } from '~/utils/firebase'

export default defineNuxtPlugin(() => {
  if (!import.meta.client) return

  console.log('🔥 Initializing Firebase...')

  try {
    const firebaseConfig = getFirebaseConfig()
    console.log('📝 Config:', firebaseConfig)

    // Decide before anything connects: a half-set-up emulator run must not
    // fall through to the real project (shared/utils/emulatorEnv.ts)
    const emulators = useRuntimeConfig().public.emulators
    const emulator = decideEmulatorEnv({
      useEmulators: emulators?.enabled,
      projectId: firebaseConfig.projectId,
      firestoreHost: emulators?.firestoreHost,
      authHost: emulators?.authHost,
    })
    if (emulator.mode === 'refuse') throw new Error(`[firebase] ${emulator.reason}`)
    if (emulator.mode === 'emulator' && !import.meta.dev) {
      throw new Error('[firebase] Emulator mode is for local dev only')
    }

    const app = initializeApp(firebaseConfig)
    const auth = getAuth(app)
    const db = getFirestore(app)
    const storage = getStorage(app)

    if (emulator.mode === 'emulator') {
      connectAuthEmulator(auth, `http://${emulator.authHost}`, { disableWarnings: true })
      const [fsHost, fsPort] = emulator.firestoreHost.split(':')
      connectFirestoreEmulator(db, fsHost!, Number(fsPort))
      console.warn(`🧪 [firebase] Emulator mode: project ${emulator.projectId}, Auth ${emulator.authHost}, Firestore ${emulator.firestoreHost}`)
    }

    // Enable persistent session storage so auth state survives page refresh and across tabs
    setPersistence(auth, browserLocalPersistence)
      .then(() => {
        console.log('✅ Firebase session persistence enabled')
      })
      .catch((error) => {
        console.warn('⚠️  Session persistence unavailable:', error.message)
      })

    console.log('✅ Firebase initialized successfully')

    return {
      provide: {
        firebase: {
          app,
          auth,
          db,
          storage
        }
      }
    }
  } catch (error) {
    console.error('❌ Firebase initialization error:', error)
    throw error
  }
})
