/**
 * The four files, by who they come from:
 *   targets    the owner's register, written before the evidence: which server and which revisions are approved
 *   approval   the owner's approval of the rules deploy, bound to one register by SHA-256
 *   approvals  the owner's list of the traffic approvals of this round: what each allowed, where and until when
 *   record     typed by the operator. It is compared with the three others and never fills them in
 *
 * Every field is required, unknown ones are refused, and nothing is converted.
 */

import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, sep } from 'node:path'
import { parseStrictJson } from '../audit/strictJson'
import { parseUtc } from '../rulesVerify/utcTime'
import { CHECKS, EVENTS, OPERATIONS, SCHEMA, stop, TRAFFIC, type EventKind, type Move, type Operation } from './contract'

export interface Round { incident: string, round: number }
export interface Server { project: string, environment: string, region: string, service: string }
export interface Targets extends Server { id: string, issuedAt: string, serving: string, closing: string | null }
export interface Approval extends Round {
  id: string, operation: Operation, approval: string, roundStartedAt: string, step: string, path: string, variant: string
  commit: string, sourceSha256: string, run: string, attempt: number, rulesApprovalSha256: string, targetsSha256: string
  heldAccounts: string[], issuedAt: string, validUntil: string
}
export interface TrafficApproval extends Round { id: string, approval: string, step: string, path: string, revision: string, acknowledgesOpen: boolean, issuedAt: string, validUntil: string }
export interface Approvals extends Round, Server { id: string, issued: TrafficApproval[] }
export interface RoundEvent extends Round { id: string, at: string, step: string, path: string, what: EventKind, closingReady: boolean, ref: string | null }
export interface Held { account: string, state: 'disabled' | 'enabled' | 'unknown', readAt: string }
export interface Seen { id: string, readAt: string, traffic: { revision: string, percent: number }[], held: Held[] }
export interface Reading extends Seen, Round, Server { hosting: string, direct: string, livez: number, controls: string | null }
export interface Check extends Round, Server { id: string, check: typeof CHECKS[number], revision: string, startedAt: string, finishedAt: string | null, result: 'passed' | 'failed' | 'unknown' | 'running' }
export interface RoundRecord extends Round {
  approvalId: string, step: string, path: string, stepEnteredAt: string, rulesRecordSha256: string, transcriptSha256: string
  events: RoundEvent[], readings: Reading[], checks: Check[], apiBefore: string | null, apiAfter: string | null
  usedApprovals: { id: string, operation: string, usedAt: string }[], proposedEnd: 'full' | 'partial'
}

type Test = (v: unknown) => boolean
const text: Test = v => typeof v === 'string' && /^[\x21-\x7e][\x20-\x7e]{0,199}$/.test(v)
const time: Test = v => parseUtc(v) !== null
const hash: Test = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)
const count: Test = v => Number.isSafeInteger(v) && (v as number) >= 0
/** What an approval was used for. A kind nobody knows is refused, or the checks on `rules:` and `traffic:` would not see it */
const use: Test = v => text(v) && /^(?:rules|traffic|account|other):[A-Za-z0-9:.-]+$/.test(v as string)
const natural: Test = v => count(v) && (v as number) > 0
const flag: Test = v => typeof v === 'boolean'
const one = (...xs: readonly unknown[]): Test => v => xs.includes(v)
const orNull = (t: Test): Test => v => v === null || t(v)
const list = (t: Test, max = 200): Test => v => Array.isArray(v) && v.length <= max && Array.from(v).every(t)
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const form = (fields: Record<string, Test>): Test => v => isObject(v)
  && Object.keys(v).sort().join() === Object.keys(fields).sort().join() && Object.entries(fields).every(([k, t]) => t(v[k]))

const SERVER = { project: text, environment: text, region: text, service: text }
const ROUND = { incident: text, round: natural }
const CHECK = form({ id: text, check: one(...CHECKS), ...ROUND, ...SERVER, revision: text, startedAt: time, finishedAt: orNull(time), result: one('passed', 'failed', 'unknown', 'running') })
const FORMS = {
  TARGETS: form({ schema: one(SCHEMA), id: text, issuedAt: time, ...SERVER, serving: text, closing: orNull(text) }),
  APPROVAL: form({
    schema: one(SCHEMA), id: text, operation: text, approval: text, ...ROUND, roundStartedAt: time, step: text, path: text, variant: text,
    commit: text, sourceSha256: hash, run: text, attempt: natural, rulesApprovalSha256: hash, targetsSha256: hash,
    heldAccounts: list(text), issuedAt: time, validUntil: time,
  }),
  APPROVALS: form({
    schema: one(SCHEMA), id: text, ...ROUND, ...SERVER,
    issued: list(form({ id: text, approval: one(...Object.values(TRAFFIC).map(t => t.approval)), ...ROUND, step: text, path: text, revision: text, acknowledgesOpen: flag, issuedAt: time, validUntil: time })),
  }),
  RECORD: form({
    schema: one(SCHEMA), approvalId: text, ...ROUND, step: text, path: text, stepEnteredAt: time, rulesRecordSha256: hash, transcriptSha256: hash,
    events: list(form({ id: text, at: time, ...ROUND, step: text, path: text, what: one(...EVENTS), closingReady: flag, ref: orNull(text) })),
    readings: list(form({
      id: text, readAt: time, ...ROUND, ...SERVER, traffic: list(form({ revision: text, percent: count })), hosting: text, direct: text, livez: count,
      controls: orNull(text), held: list(form({ account: text, state: one('disabled', 'enabled', 'unknown'), readAt: time })),
    })),
    // Without an end it is running, and only then
    checks: list(v => CHECK(v) && isObject(v) && (v.finishedAt === null) === (v.result === 'running')),
    apiBefore: orNull(text), apiAfter: orNull(text),
    usedApprovals: list(form({ id: text, operation: use, usedAt: time })), proposedEnd: one('full', 'partial'),
  }),
}
interface Papers { TARGETS: Targets, APPROVAL: Approval, APPROVALS: Approvals, RECORD: RoundRecord }

export function readPaper<K extends keyof Papers>(input: string, kind: K): Papers[K] {
  let v: unknown
  try { v = parseStrictJson(input) } catch { return stop(`${kind}_INVALID`) }
  if (!isObject(v) || v.schema !== SCHEMA) return stop('SCHEMA_UNKNOWN')
  if (kind === 'APPROVAL') {
    if (!Object.hasOwn(v, 'operation')) stop('SCOPE_MISSING')
    if (typeof v.operation !== 'string' || !Object.hasOwn(OPERATIONS, v.operation)) stop('SCOPE_UNKNOWN')
  }
  return FORMS[kind](v) ? v as unknown as Papers[K] : stop(`${kind}_INVALID`)
}

/** A time that `readPaper` accepted, in nanoseconds */
export const at = (t: string): bigint => parseUtc(t)!
export const isMove = (what: string): what is Move => Object.hasOwn(TRAFFIC, what)

/**
 * One read for each file: what is hashed is what is assessed. Throws for a link, anything that is not a
 * regular file, an empty or a too large one, and one inside `outside`.
 */
export function readOnce(name: string, max: number, outside: string): { bytes: Buffer, id: string } {
  if (lstatSync(name).isSymbolicLink()) throw new Error('link')
  const path = realpathSync(name)
  const inside = relative(realpathSync(outside), path)
  if (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) throw new Error('inside the repository')
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const s = fstatSync(file)
    if (!s.isFile() || s.size === 0 || s.size > max) throw new Error('not a file of an acceptable size')
    return { bytes: readFileSync(file), id: `${s.dev}:${s.ino}` }
  } finally { closeSync(file) }
}
