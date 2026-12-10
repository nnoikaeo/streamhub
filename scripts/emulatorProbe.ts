/**
 * Is what answers on the emulator hosts really the Firebase Auth and Firestore
 * emulators? Asked before scripts/seed-emulator.mjs wipes anything.
 *
 * "Something answers on 127.0.0.1:8080" is not enough: any local service on
 * that port would have been sent the seed's DELETE. Each check below needs a
 * response only the emulator gives, on the project-scoped path of the demo
 * project — a bare 200, a 404, a plain "Ok" or any redirect fails. GET only:
 * nothing here writes.
 *
 * Limit: neither emulator reports which project it was started for (the hub's
 * /emulators lists projectId: null), so the project is tied by the demo- guard
 * in shared/utils/emulatorEnv.ts and by these project-scoped paths, not by a
 * field the emulator returns.
 */

export type ProbeResult = { ok: true } | { ok: false, reason: string }

type FetchLike = (url: string, init?: { method?: string, redirect?: 'error' }) => Promise<{ ok: boolean, status: number, json: () => Promise<unknown> }>

async function getJson(fetchImpl: FetchLike, url: string): Promise<{ status: number, body: unknown }> {
  // redirect: 'error' — an emulator never redirects; a look-alike that does must
  // not get to hand the check to some other host
  const res = await fetchImpl(url, { method: 'GET', redirect: 'error' })
  const body: unknown = await res.json().catch(() => null)
  return { status: res.status, body }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export async function verifyEmulators(opts: {
  projectId: string
  firestoreHost: string
  authHost: string
  fetchImpl?: FetchLike
}): Promise<ProbeResult> {
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike)
  const p = encodeURIComponent(opts.projectId)
  try {
    // Auth emulator: its root describes itself…
    const authRoot = await getJson(fetchImpl, `http://${opts.authHost}/`)
    const authEmulator = isRecord(authRoot.body) ? authRoot.body.authEmulator : undefined
    if (authRoot.status !== 200 || !isRecord(authEmulator) || authEmulator.ready !== true) {
      return { ok: false, reason: `Auth at ${opts.authHost} is not the Auth emulator (GET / → ${authRoot.status}, no authEmulator.ready)` }
    }
    // …and answers the emulator-only config path for the demo project
    const authConfig = await getJson(fetchImpl, `http://${opts.authHost}/emulator/v1/projects/${p}/config`)
    if (authConfig.status !== 200 || !isRecord(authConfig.body) || !isRecord(authConfig.body.signIn)) {
      return { ok: false, reason: `Auth emulator at ${opts.authHost} did not answer /emulator/v1/projects/${opts.projectId}/config (→ ${authConfig.status})` }
    }

    // Firestore emulator: rule coverage exists only on the emulator, per project
    const coverage = await getJson(fetchImpl, `http://${opts.firestoreHost}/emulator/v1/projects/${p}:ruleCoverage`)
    const rules = isRecord(coverage.body) ? coverage.body.rules : undefined
    if (coverage.status !== 200 || !isRecord(rules) || !Array.isArray(rules.files)) {
      return { ok: false, reason: `Firestore at ${opts.firestoreHost} is not the Firestore emulator (GET :ruleCoverage → ${coverage.status}, no rules.files)` }
    }
  } catch (e: unknown) {
    return { ok: false, reason: `Emulator not reachable: ${e instanceof Error ? e.message : String(e)}` }
  }
  return { ok: true }
}
