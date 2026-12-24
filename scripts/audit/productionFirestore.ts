/**
 * The production audit's Firestore client (P0-1 PR-0c.1). The one module in
 * scripts/audit/ allowed to import the SDK; it builds the client and nothing
 * else — reads still go only through `firestoreSource`.
 *
 * - `auth` is the bound credential from productionAuth.ts; no other credential
 *   source exists for this client.
 * - gRPC only (`preferRest: false`): the bound client's plain-object headers
 *   are what grpc-js expects.
 * - `grpc.service_config_disable_resolution`: grpc-js would otherwise look up
 *   a DNS TXT record for the service config — a network call the audit does
 *   not need. The offline transport test fails on any such attempt.
 * - `transport` exists for that test alone, to point the client at a local
 *   TLS endpoint. The CLI never passes it.
 */

import { Firestore } from 'firebase-admin/firestore'
import { AuditError } from './cliError'
import type { AuditIdentity } from './productionIdentity'

export interface TestTransport {
  servicePath: string
  port: number
}

export function openProductionFirestore(identity: AuditIdentity, auth: object, env: Record<string, string | undefined>, transport?: TestTransport): Firestore {
  // Checked again right here: Firestore itself switches to the emulator when this is set
  if (env.FIRESTORE_EMULATOR_HOST) throw new AuditError('An emulator host appeared in the environment — refusing to build the production client', 'EMULATOR_HOST_SET')
  return new Firestore({
    projectId: identity.projectId,
    databaseId: identity.databaseId,
    preferRest: false,
    ...(transport ? { servicePath: transport.servicePath, port: transport.port } : {}),
    // Passed through to google-gax, which uses it instead of building its own GoogleAuth
    auth,
    'grpc.service_config_disable_resolution': 1,
  })
}
