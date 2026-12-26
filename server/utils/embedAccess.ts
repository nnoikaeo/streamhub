import { findById, readJSON } from './jsonDatabase'
import { isFirestoreMode, getAdminDb, fsReadAll } from './firestoreAdmin'
import { canOpenEmbed } from '../../shared/utils/dashboardAccess'
import { getEmbedUrl } from '../../shared/utils/embedUrl'
import type { User, Dashboard, Folder } from '~/types/dashboard'

/**
 * May this account open this dashboard's report right now, and at which URL?
 *
 * `POST /api/embed/request` asks before minting a token and
 * `GET /api/embed/{token}` asks again before redirecting, so what changed in
 * between — a disabled account, a removed grant, an archive, a new URL — counts.
 *
 * Checked in this order, each step only once the one before it passed: active
 * account (`isActive === true`) → dashboard exists → access → archive → URL. The archive comes after
 * access so its message reaches only people who could open the dashboard before,
 * and no refusal carries the URL.
 */
export type EmbedAccess =
  | { allowed: true, embedUrl: string }
  | { allowed: false, statusCode: 403 | 404, message: string }

interface EmbedStore {
  user: () => Promise<User | null>
  dashboard: () => Promise<Dashboard | null>
  folders: () => Promise<Folder[]>
}

function embedStore(uid: string, dashboardId: string): EmbedStore {
  if (!isFirestoreMode()) {
    return {
      user: () => findById<User>('users.json', uid),
      dashboard: () => findById<Dashboard>('dashboards.json', dashboardId),
      folders: () => readJSON<Folder>('folders.json'),
    }
  }

  const db = getAdminDb()
  if (!db) {
    throw createError({ statusCode: 500, message: 'Firestore not available' })
  }
  return {
    user: async () => {
      const doc = await db.collection('users').doc(uid).get()
      return doc.exists ? ({ ...doc.data(), uid: doc.id } as User) : null
    },
    dashboard: async () => {
      const doc = await db.collection('dashboards').doc(dashboardId).get()
      return doc.exists ? ({ ...doc.data(), id: doc.id } as Dashboard) : null
    },
    folders: () => fsReadAll<Folder>(db, 'folders'),
  }
}

/** A read that fails is a refusal: 503, with the cause in the server log only. */
async function readOrRefuse<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error: unknown) {
    console.error('[embedAccess] Read failed, refusing:', getErrorMessage(error))
    throw createError({ statusCode: 503, message: 'Access could not be checked' })
  }
}

export async function resolveEmbedAccess(uid: string, dashboardId: string): Promise<EmbedAccess> {
  const store = embedStore(uid, dashboardId)

  const user = await readOrRefuse(store.user)
  if (!user) return { allowed: false, statusCode: 403, message: 'User not found' }
  // The boolean only: a stored 'yes' or 1 is bad data, not an active account
  if (user.isActive !== true) return { allowed: false, statusCode: 403, message: 'User is inactive' }

  const dashboard = await readOrRefuse(store.dashboard)
  if (!dashboard) {
    return { allowed: false, statusCode: 404, message: `Dashboard "${dashboardId}" not found` }
  }

  const decision = canOpenEmbed(dashboard, user, await readOrRefuse(store.folders))
  if (!decision.allowed) return { allowed: false, statusCode: 403, message: decision.reason }

  // Which field holds the URL depends on the dashboard type
  const embedUrl = getEmbedUrl(dashboard)
  if (!embedUrl) {
    return { allowed: false, statusCode: 404, message: 'No embed URL configured for this dashboard' }
  }
  return { allowed: true, embedUrl }
}
