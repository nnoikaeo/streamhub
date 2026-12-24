/**
 * The per-RPC check the offline transport test applies (review F23): every
 * request carries exactly one `authorization` value, and it is the validated
 * token, character for character. Shared by the harness and the unit test that
 * proves the check rejects wrong, missing and duplicate values.
 */

export interface RpcRecord {
  authorization: string[]
  collection: string | null
  select: string[]
  sentStatus: number
}

export interface RpcCheck {
  values: number
  exactlyOne: boolean
  equalsValidated: boolean
  collection: string | null
  select: string[]
  sentStatus: number
}

export function checkTransport(rpcs: RpcRecord[], token: string): RpcCheck[] {
  return rpcs.map(r => ({
    values: r.authorization.length,
    exactlyOne: r.authorization.length === 1,
    equalsValidated: r.authorization.length === 1 && r.authorization[0] === `Bearer ${token}`,
    collection: r.collection,
    select: r.select,
    sentStatus: r.sentStatus,
  }))
}

/** True only when there was at least one RPC and every one passed. */
export const allCarriedValidatedToken = (checks: RpcCheck[]) => checks.length > 0 && checks.every(c => c.exactlyOne && c.equalsValidated)
