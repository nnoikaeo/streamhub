/**
 * Synthetic papers for the rules:containment tests (Phase 12, ER-EV-2). Every id, time, revision and
 * account is made up. The day: the round starts 08:00, the step 09:10, the deploy 10:01, the rules are
 * settled 10:12, and it is assessed at 11:00.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { assessContainment, sha256, type Input, type RulesAnswer } from '../../../scripts/rulesContainment/assess'
import { SCHEMA, STEP, TRAFFIC, type EventKind } from '../../../scripts/rulesContainment/contract'
import { isMove, type Approval, type Approvals, type Check, type Held, type Reading, type RoundEvent, type RoundRecord, type Targets, type TrafficApproval } from '../../../scripts/rulesContainment/inputs'
import { runEvidence } from '../../../scripts/rulesEvidence/run'
import { parseUtc } from '../../../scripts/rulesVerify/utcTime'
import { approvalFile, logFile, recordFile, sha } from './rulesEvidence'
import { PROJECT, RulesRepo, TEXT } from './rulesRepo'

export const T = (t: string) => `2030-01-01T${t}Z`
export const NOW = parseUtc(T('11:00:00'))!
export const CLOSING = 'demo-closing-1'
export const SERVING = 'demo-serving-1'
export const OTHER = 'demo-serving-2'
const round = { incident: 'DEMO-1', round: 1 }
const server = { project: PROJECT, environment: 'test', region: 'demo-region', service: 'demo-server' }

// ── The deploy, as the real `rules:evidence` judges it ──
export interface RulesRun { names: [string, string, string], rulesApproval: string, rulesRecord: string, rules: { exit: number, json: RulesAnswer } }
export const rulesRepo = () => new RulesRepo({ 'firestore.rules': TEXT['R-new'], 'rules/emergency/er-1.rules': TEXT['ER-1'], 'rules/emergency/er-2.rules': TEXT['ER-2'] })
let runs = 0
export function rulesRun(repo: RulesRepo, variant: 'ER-1' | 'ER-2' = 'ER-2', over: Record<string, unknown> = {}): RulesRun {
  const dir = join(repo.base, `rules-${++runs}`)
  mkdirSync(dir)
  const names = ['approval.json', 'record.json', 'debug.log'].map(x => join(dir, x)) as RulesRun['names']
  const rulesApproval = JSON.stringify(approvalFile(repo.approval(variant), { emergency: [sha(TEXT[variant === 'ER-2' ? 'ER-1' : 'ER-2'])] }))
  const rulesRecord = JSON.stringify(recordFile(TEXT[variant], over))
  for (const [i, text] of [rulesApproval, rulesRecord, logFile()].entries()) writeFileSync(names[i]!, text)
  const got = runEvidence(['--approval', names[0], '--record', names[1], '--transcript', names[2]], repo.root, {})
  return { names, rulesApproval, rulesRecord, rules: { exit: got.exit, json: JSON.parse(got.out) as RulesAnswer } }
}

// ── The parts of a record ──
let events = 0
export const event = (t: string, what: EventKind, ref: string | null = null, over: Partial<RoundEvent> = {}): RoundEvent =>
  ({ id: `E${++events}`, at: T(t), ...round, step: t < '09:10:00' ? 'before' : STEP, path: 'path-1', what, closingReady: true, ref, ...over })
/** The same loss when no closing revision was ready */
export const notReady = { closingReady: false }
export const held = (t: string, state: Held['state'] = 'disabled'): Held[] => ['H1', 'H2'].map(account => ({ account, state, readAt: T(t) }))
export const on = (revision: string) => ({ traffic: [{ revision, percent: 100 }] })
export const closed = (id: string, t: string, over: Partial<Reading> = {}): Reading =>
  ({ id, readAt: T(t), ...round, ...server, ...on(CLOSING), hosting: '503 SERVER_CLOSED', direct: '503 SERVER_CLOSED', livez: 200, controls: null, held: [], ...over })
export const safe = (id: string, t: string, heldAt: string, over: Partial<Reading> = {}): Reading =>
  ({ ...closed(id, t), ...on(SERVING), hosting: '200', direct: '200', controls: 'C1', held: held(heldAt), ...over })
export const check = (id: string, from: string, to: string | null, result: Check['result'], over: Partial<Check> = {}): Check =>
  ({ id, check: 'controls', ...round, ...server, revision: SERVING, startedAt: T(from), finishedAt: to === null ? null : T(to), result, ...over })

// ── Whole records ──
type Part = Partial<RoundRecord>
/** Found unsafe, closed with an approval, read closed */
export const CLOSE = [event('09:00:00', 'found-unsafe'), event('09:02:00', 'close-started'), event('09:05:00', 'close-proven', 'R1')]
export const CLOSED = { events: CLOSE, readings: [closed('R1', '09:04:00'), closed('R2', '10:14:00')], checks: [] as Check[] }
export const C1 = check('C1', '08:40:00', '08:50:00', 'passed')
/** Never closed: the serving revision passed its controls and the held accounts are off */
export const SAFE = { events: [event('09:05:00', 'safe-proven', 'R1')], readings: [safe('R1', '09:04:00', '09:03:00'), safe('R2', '10:14:00', '10:13:00')], checks: [C1] }
export const LOST = [event('09:00:00', 'evidence-lost', null, notReady)]
export const UNRESOLVED = { events: LOST, readings: [] as Reading[], checks: [] as Check[], apiBefore: null, apiAfter: null, proposedEnd: 'partial' as const }
/** Closed, then opened again with an approval, controls checked again, and safe before the deploy */
export const REOPENED = {
  events: [event('08:51:00', 'close-started'), event('08:53:00', 'close-proven', 'R0'), event('09:00:00', 'reopen-started'), ...SAFE.events],
  readings: [closed('R0', '08:52:00'), ...SAFE.readings], checks: [check('C1', '09:01:00', '09:02:00', 'passed')],
}
export const PARTIAL = { operation: 'deploy ER-2 only', approval: 'rules:ER-2:partial' } as const

export interface Case {
  targets?: Partial<Targets>
  approval?: Record<string, unknown>
  record?: Part | Record<string, unknown>
  /** Change the owner's list, or the ledger, that fits the events */
  issued?: (l: TrafficApproval[]) => unknown[]
  used?: (l: RoundRecord['usedApprovals']) => unknown[]
  list?: Partial<Approvals>
  /** Change the text of a paper, before or after the owner noted its hash */
  text?: (x: Papers) => void
  textAfterNote?: (x: Papers) => void
  run?: RulesRun
}
export interface Papers { targets: string, approval: string, approvals: string, record: string }

const minusHalfMinute = (t: string) => new Date(Date.parse(t) - 30_000).toISOString()
/** The approval of the owner that fits one operation */
export function issue(e: RoundEvent, over: Partial<TrafficApproval> = {}): TrafficApproval {
  const move = TRAFFIC[isMove(e.what) ? e.what : 'close-started']
  return {
    id: e.ref ?? 'none', approval: move.approval, ...round, step: e.step, path: e.path, revision: move.target === 'closing' ? CLOSING : SERVING,
    acknowledgesOpen: e.what === 'reopen-started', issuedAt: minusHalfMinute(e.at), validUntil: T('12:00:00'), ...over,
  }
}

export function papersOf(c: Case, good: RulesRun): Papers & Pick<Input, 'approvalSha256' | 'approvalsSha256'> {
  const run = c.run ?? good
  const targets = JSON.stringify({ schema: SCHEMA, id: 'TARGETS-1', issuedAt: T('07:00:00'), ...server, serving: SERVING, closing: CLOSING, ...c.targets })
  const approval = JSON.stringify({
    schema: SCHEMA, id: 'APPROVAL-1', operation: 'deploy ER-2', approval: 'rules:ER-2:full', ...round, roundStartedAt: T('08:00:00'), step: STEP, path: 'path-1', variant: 'ER-2',
    commit: good.rules.json.commit!, sourceSha256: good.rules.json.approvedSha256!, run: 'run-a', attempt: 1, rulesApprovalSha256: sha256(good.rulesApproval), targetsSha256: sha256(targets),
    heldAccounts: ['H1', 'H2'], issuedAt: T('09:20:00'), validUntil: T('12:00:00'), ...c.approval,
  } satisfies Record<keyof Approval | 'schema', unknown>)
  const record = {
    schema: SCHEMA, approvalId: 'APPROVAL-1', ...round, step: STEP, path: 'path-1', stepEnteredAt: T('09:10:00'),
    rulesRecordSha256: sha256(run.rulesRecord), transcriptSha256: run.rules.json.inputSha256?.transcript ?? '0'.repeat(64),
    ...CLOSED, apiBefore: 'R1' as string | null, apiAfter: 'R2' as string | null, proposedEnd: 'full' as 'full' | 'partial', usedApprovals: [] as unknown[], ...c.record as Part,
  }
  // Every operation gets an approval of its own, unless the case names one
  record.events = record.events.map((e, i) => isMove(e.what) && e.ref === null ? { ...e, ref: `M${i}` } : e)
  const moves = record.events.filter(e => isMove(e.what))
  const used = moves.map(e => ({ id: e.ref!, operation: issue(e).approval, usedAt: e.at }))
  record.usedApprovals = c.used ? c.used(used) : used
  const issued = moves.map(e => issue(e))
  const x: Papers = {
    targets, approval, record: JSON.stringify(record),
    approvals: JSON.stringify({ schema: SCHEMA, id: 'LIST-1', ...round, ...server, issued: c.issued ? c.issued(issued) : issued, ...c.list }),
  }
  c.text?.(x)
  const note = { approvalSha256: sha256(x.approval), approvalsSha256: sha256(x.approvals) }
  c.textAfterNote?.(x)
  return { ...x, ...note }
}

export function assessCase(c: Case, good: RulesRun) {
  const { rulesApproval, rulesRecord, rules } = c.run ?? good
  return assessContainment({ ...papersOf(c, good), rulesApproval, rulesRecord, rules, now: NOW })
}
