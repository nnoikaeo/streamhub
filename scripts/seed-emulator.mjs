/**
 * Seed the local Firebase Emulator Suite with the accounts a manual test needs.
 *
 *   npm run emulators        # terminal 1 — Auth :9099, Firestore :8080, rules from firestore.rules
 *   npm run seed:emulator    # terminal 2 — this script (reads .env.emulator)
 *   npm run dev:emulator     # terminal 3 — the app, pointed at the emulators
 *
 * EMULATOR ONLY. It refuses to run unless the project id is demo-* and both
 * emulator hosts are loopback addresses (shared/utils/emulatorEnv.ts), and
 * unless both hosts answer as the Auth and Firestore emulators
 * (scripts/emulatorProbe.ts) — checked with GETs before anything is wiped. It never reads .env.local or a service account.
 * It WIPES the emulator's Auth accounts and Firestore documents first, so each
 * run starts from the same state.
 *
 * Accounts are created as Google sign-ins (signInWithIdp with a fake id token,
 * which only the Auth emulator accepts), so the emulator's Google popup lists
 * them and the app's normal sign-in works.
 */
import { initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { decideEmulatorEnv } from '../shared/utils/emulatorEnv.ts'
import { verifyEmulators } from './emulatorProbe.ts'

const decision = decideEmulatorEnv({
  useEmulators: process.env.NUXT_PUBLIC_USE_EMULATORS,
  projectId: process.env.GCLOUD_PROJECT || process.env.NUXT_PUBLIC_FIREBASE_PROJECT_ID,
  firestoreHost: process.env.FIRESTORE_EMULATOR_HOST,
  authHost: process.env.FIREBASE_AUTH_EMULATOR_HOST,
})
if (decision.mode !== 'emulator') {
  console.error(`❌ Refusing to seed: ${decision.mode === 'refuse' ? decision.reason : 'emulator mode is not set (run through npm run seed:emulator)'}`)
  process.exit(1)
}
const { projectId, firestoreHost, authHost } = decision

// Only an answer the emulators alone give counts — anything else on these
// ports must not receive the DELETEs below (scripts/emulatorProbe.ts)
const probe = await verifyEmulators({ projectId, firestoreHost, authHost })
if (!probe.ok) {
  console.error(`❌ Refusing to seed: ${probe.reason} — start the emulators with: npm run emulators`)
  process.exit(1)
}

// ── wipe ────────────────────────────────────────────────────────────────────
const wipe = async (url) => {
  // redirect: 'error' on every request here: a 3xx would otherwise replay the
  // DELETE (307/308) or the account POST at whatever host it names
  const res = await fetch(url, { method: 'DELETE', redirect: 'error' })
  if (!res.ok) throw new Error(`DELETE ${url} → ${res.status}`)
}
await wipe(`http://${firestoreHost}/emulator/v1/projects/${projectId}/databases/(default)/documents`)
await wipe(`http://${authHost}/emulator/v1/projects/${projectId}/accounts`)

// ── accounts ────────────────────────────────────────────────────────────────
/** isActive: true | false | undefined (field left out — a legacy profile) */
const ACCOUNTS = [
  { key: 'admin_active', email: 'admin.active@demo.test', firstName: 'Admin', lastName: 'Active', role: 'admin', isActive: true },
  { key: 'admin_inactive', email: 'admin.inactive@demo.test', firstName: 'Admin', lastName: 'Inactive', role: 'admin', isActive: false },
  { key: 'user_plain', email: 'user.plain@demo.test', firstName: 'User', lastName: 'Plain', role: 'user', isActive: true },
  { key: 'target_on', email: 'target.on@demo.test', firstName: 'Target', lastName: 'On', role: 'user', isActive: true },
  { key: 'target_off', email: 'target.off@demo.test', firstName: 'Target', lastName: 'Off', role: 'user', isActive: false },
  { key: 'legacy_noflag', email: 'legacy.noflag@demo.test', firstName: 'Legacy', lastName: 'NoFlag', role: 'user', isActive: undefined },
]

async function googleAccount({ email, firstName, lastName }) {
  const idToken = JSON.stringify({ sub: `google-${email}`, email, email_verified: true, name: `${firstName} ${lastName}` })
  const res = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=demo-api-key`, {
    method: 'POST',
    redirect: 'error',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      requestUri: 'http://localhost',
      postBody: `id_token=${encodeURIComponent(idToken)}&providerId=google.com`,
      returnSecureToken: true,
    }),
  })
  const body = await res.json()
  if (!res.ok || !body.localId) throw new Error(`signInWithIdp ${email} → ${res.status} ${JSON.stringify(body)}`)
  return body.localId
}

initializeApp({ projectId })
const db = getFirestore()
const now = new Date().toISOString()

const batch = db.batch()
batch.set(db.collection('companies').doc('STTH'), { code: 'STTH', name: 'STTH (emulator)', isActive: true, createdAt: now, updatedAt: now })
batch.set(db.collection('groups').doc('qa-group'), { id: 'qa-group', name: 'QA Group', description: 'emulator', members: [], isActive: true, createdAt: now, updatedAt: now })

const rows = []
for (const a of ACCOUNTS) {
  const uid = await googleAccount(a)
  const doc = {
    uid, email: a.email, firstName: a.firstName, lastName: a.lastName,
    role: a.role, company: 'STTH', groups: [], createdAt: now, updatedAt: now,
  }
  if (a.isActive !== undefined) doc.isActive = a.isActive
  batch.set(db.collection('users').doc(uid), doc)
  rows.push({ key: a.key, uid, email: a.email, role: a.role, isActive: a.isActive === undefined ? '(missing)' : a.isActive })
}
await batch.commit()

console.log(`✅ Seeded emulator project ${projectId} (Auth ${authHost}, Firestore ${firestoreHost})`)
console.table(rows)
