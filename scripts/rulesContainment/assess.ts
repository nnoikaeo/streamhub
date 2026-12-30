/**
 * The assessment (ER-EV-2): four groups of guards, each in order. The first one that fails names the
 * stop. Nothing here reads a file, a clock or the network.
 *
 * Nothing is signed. Agreement rules out mistakes, not somebody who writes every file.
 */

import { createHash } from 'node:crypto'
import { parseRunApproval, parseRunRecord } from '../rulesEvidence/inputs'
import { EXIT, LIMITS, OPERATIONS, SCHEMA, STEP, Stop, stop, TRAFFIC, type Scope } from './contract'
import { at, isMove, readPaper, type Round, type RoundEvent, type Server } from './inputs'
import { accountsAmbiguous, ages, apiAt, isLoss, shows, weigh, type Api, type World } from './state'

export const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest('hex')

/** What this needs of the answer of `rules:evidence` */
export interface RulesAnswer {
  decision?: string, problem?: string | null, classifier?: { chk05?: string }, variant?: string, commit?: string, run?: string, attempt?: number, approvedSha256?: string
  inputSha256?: { approval?: string, record?: string, transcript?: string }
}
export interface Input {
  targets: string, approval: string, approvals: string, record: string, rulesApproval: string, rulesRecord: string
  rules: { exit: number, json: RulesAnswer }
  /** From the owner's own note, not from a file */
  approvalSha256: string, approvalsSha256: string
  now: bigint
}
interface Facts extends World {
  input: Input, sha: Record<'targets' | 'approval' | 'approvals' | 'record' | 'rulesApproval' | 'rulesRecord', string>
  rulesProject: string, started: bigint, settled: bigint, scope: Scope
}
interface States { before: Api, after: Api }
type Guard<T> = readonly [code: string, holds: (f: T) => boolean]

const sameRound = (x: Round, y: Round) => x.incident === y.incident && x.round === y.round
const sameServer = (x: Server, y: Server) => x.project === y.project && x.environment === y.environment && x.region === y.region && x.service === y.service
const unique = (xs: readonly (string | null)[]) => new Set(xs).size === xs.length
const items = ({ record: r }: World) => [...r.events, ...r.readings, ...r.checks]
const times = ({ record: r }: World) => [
  ...r.events.map(e => e.at), ...r.readings.flatMap(x => [x.readAt, ...x.held.map(h => h.readAt)]),
  ...r.checks.flatMap(c => c.finishedAt === null ? [c.startedAt] : [c.startedAt, c.finishedAt]),
].map(at)
/** Every operation on the traffic, with the approval it names and what the contract asks of that kind */
const moves = ({ record: r, approvals: l }: World) => r.events.flatMap(e => isMove(e.what) ? [{ event: e, needs: TRAFFIC[e.what], paper: l.issued.find(p => p.id === e.ref) }] : [])
type Moved = ReturnType<typeof moves>[number]
/** Holds for every operation. One without its approval is stopped by an earlier guard, and is not passed here either */
const everyMove = (f: World, ok: (paper: NonNullable<Moved['paper']>, event: RoundEvent, needs: Moved['needs']) => boolean) => moves(f).every(m => m.paper !== undefined && ok(m.paper, m.event, m.needs))
const usedInAnEvent = (f: World, id: string) => moves(f).some(m => m.event.ref === id)
const didNotPass = (c: { result: string }) => c.result === 'failed' || c.result === 'unknown'

/** Who wrote what, and for which incident and server. Before any state is worked out from the record */
export const IDENTITY: readonly Guard<Facts>[] = [
  ['APPROVAL_NOT_THE_SIGNED_ONE', f => f.sha.approval === f.input.approvalSha256],
  ['APPROVALS_NOT_THE_NOTED_ONES', f => f.sha.approvals === f.input.approvalsSha256],
  ['TARGETS_NOT_THE_APPROVED_ONES', f => f.approval.targetsSha256 === f.sha.targets],
  ['TARGETS_WRITTEN_LATE', f => at(f.targets.issuedAt) <= at(f.approval.issuedAt) && f.record.readings.every(x => at(f.targets.issuedAt) < at(x.readAt))],
  ['TARGETS_AMBIGUOUS', f => f.targets.serving !== f.targets.closing],
  ['PROJECT_MISMATCH', f => f.rulesProject === f.targets.project],
  ['APPROVAL_TYPE_MISMATCH', f => f.approval.approval === OPERATIONS[f.approval.operation].approval],
  ['VARIANT_MISMATCH', f => f.approval.variant === 'ER-2' && f.input.rules.json.variant === 'ER-2'],
  ['INCIDENT_MISMATCH', f => sameRound(f.record, f.approval) && sameRound(f.approvals, f.approval)],
  ['STEP_CHANGED', ({ approval: a, record: r }) => a.step === STEP && r.step === STEP && a.path === r.path && at(a.issuedAt) >= at(r.stepEnteredAt) && at(r.stepEnteredAt) >= at(a.roundStartedAt)],
  ['RUN_NOT_APPROVED', ({ approval: a, record: r, input }) => a.id === r.approvalId && a.run === input.rules.json.run && a.attempt === input.rules.json.attempt],
  ['RULES_APPROVAL_NOT_BOUND', ({ approval: a, sha, input }) => a.rulesApprovalSha256 === sha.rulesApproval && a.commit === input.rules.json.commit && a.sourceSha256 === input.rules.json.approvedSha256],
  ['APPROVAL_NOT_IN_FORCE', f => at(f.approval.issuedAt) <= f.started && f.settled <= at(f.approval.validUntil)],
  ['APPROVAL_USED_BEFORE', f => !f.record.usedApprovals.some(u => u.id === f.approval.id)],
  ['LEDGER_INVALID', f => unique(f.record.usedApprovals.map(u => u.id))],
  ['IDS_NOT_UNIQUE', f => unique(items(f).map(x => x.id)) && f.record.readings.every(x => unique(x.held.map(h => h.account))) && unique(f.approval.heldAccounts)],
  ['EVIDENCE_OF_ANOTHER_ROUND', f => items(f).every(x => sameRound(x, f.approval)) && times(f).every(t => t >= at(f.approval.roundStartedAt))],
  ['EVIDENCE_OF_ANOTHER_SERVER', f => [...f.record.readings, ...f.record.checks, f.approvals].every(x => sameServer(x, f.targets))],
  ['EVIDENCE_FROM_THE_FUTURE', f => [...times(f), ...f.record.usedApprovals.map(u => at(u.usedAt)), f.settled].every(t => t <= f.input.now)],
  ['CHECK_TIMES_INVALID', f => f.record.checks.every(c => c.finishedAt === null || at(c.startedAt) <= at(c.finishedAt))],
  // A reading collects what was read of the accounts before it, never after
  ['ACCOUNT_TIMES_INVALID', f => f.record.readings.every(x => x.held.every(h => at(h.readAt) <= at(x.readAt)))],
  ['ACCOUNT_ORDER_AMBIGUOUS', f => !accountsAmbiguous(f.record)],
  // A pointer to nothing is not "nothing to say"
  ['REFERENCE_MISSING', ({ record: r }) => r.readings.every(x => x.controls === null || r.checks.some(c => c.id === x.controls))
    && r.events.every(e => e.ref === null || !isLoss(e) || [...r.checks, ...r.readings].some(x => x.id === e.ref))
    && r.events.every(e => e.ref === null || (e.what !== 'close-failed' && e.what !== 'owner-declined'))],
  // Nobody can write down the outcome of something that had not ended
  ['LOSS_BEFORE_ITS_EVIDENCE', ({ record: r }) => {
    const ended = [...r.checks.map(c => ({ id: c.id, t: c.finishedAt })), ...r.readings.map(x => ({ id: x.id, t: x.readAt }))]
    return r.events.every(e => !isLoss(e) || ended.every(x => x.id !== e.ref || (x.t !== null && at(x.t) <= at(e.at))))
  }],
  ['CLOSING_NOT_IN_TARGETS', f => f.targets.closing !== null || !f.record.events.some(e => e.closingReady || e.what === 'close-started' || e.what === 'close-proven')],
  // ── Every operation on the traffic, against the owner's own list. A reading that shows the result does not stand in for the approval ──
  ['APPROVALS_LIST_INVALID', f => unique([f.approval.id, ...f.approvals.issued.map(p => p.id)])],
  ...Object.values(TRAFFIC).map((t): Guard<Facts> => [t.code, f => moves(f).every(m => m.needs !== t || m.paper?.approval === t.approval)]),
  ['OPERATION_OF_ANOTHER_ROUND', f => everyMove(f, p => sameRound(p, f.approval))],
  ['OPERATION_OUT_OF_SCOPE', f => everyMove(f, (p, e) => p.step === e.step && p.path === e.path)],
  ['OPERATION_ON_ANOTHER_TARGET', f => everyMove(f, (p, _, needs) => p.revision === f.targets[needs.target])],
  ['OPENING_NOT_ACKNOWLEDGED', f => everyMove(f, (p, e) => e.what !== 'reopen-started' || p.acknowledgesOpen)],
  // Issued at the same moment cannot be placed before. The end counts for the start of the operation; proving it is reading
  ['OPERATION_WITHOUT_APPROVAL_IN_FORCE', f => everyMove(f, (p, e) => at(p.issuedAt) >= at(f.approval.roundStartedAt) && at(p.issuedAt) < at(e.at) && at(e.at) <= at(p.validUntil))],
  ['OPERATION_APPROVAL_OF_EARLIER_STEP', f => everyMove(f, (p, e) => !(at(p.issuedAt) < at(f.record.stepEnteredAt) && at(e.at) >= at(f.record.stepEnteredAt)))],
  ['EVENT_IN_ANOTHER_STEP', ({ record: r }) => r.events.every(e => at(e.at) < at(r.stepEnteredAt) || (e.step === r.step && e.path === r.path))],
  // Used means used, also when the operation failed
  ['OPERATION_APPROVAL_REUSED', f => unique(moves(f).map(m => m.event.ref))],
  ['APPROVAL_USE_NOT_RECORDED', f => everyMove(f, (_, e, needs) => f.record.usedApprovals.some(u => u.id === e.ref && u.operation === needs.approval && at(u.usedAt) === at(e.at)))],
  // The other way round: an approval of this round was used and nobody wrote down what for
  ['APPROVAL_USED_WITHOUT_EVENT', f => f.record.usedApprovals.every(u => !f.approvals.issued.some(p => p.id === u.id) || usedInAnEvent(f, u.id))],
  // Also one the owner's list does not have. Before this round it belongs to another round
  ['TRAFFIC_MOVED_WITHOUT_EVENT', f => f.record.usedApprovals.every(u => !u.operation.startsWith('traffic:') || at(u.usedAt) < at(f.approval.roundStartedAt) || usedInAnEvent(f, u.id))],
  // ── What the rules evidence says is of the moment it was settled ──
  ['RULES_OPERATION_SINCE', f => !f.record.usedApprovals.some(u => at(u.usedAt) >= f.started && u.operation.startsWith('rules:'))],
  ['RULES_CHECK_CONTRADICTS', f => !f.record.checks.some(c => c.check === 'rules' && didNotPass(c) && at(c.finishedAt!) > f.settled)],
  ['SOURCE_CHECK_CONTRADICTS', f => !f.record.checks.some(c => c.check === 'source' && didNotPass(c) && at(c.finishedAt!) >= at(f.approval.issuedAt))],
]

/** The reading that is named shows the state, against everything that ended earlier evidence, after `from` and before `to` */
function proves(f: Facts, id: string | null, api: Api, from: bigint, to: bigint | null): boolean {
  const x = f.record.readings.find(r => r.id === id)
  return x !== undefined && shows(f, x, api.floor, from > api.floor ? from : api.floor) === api.state && (to === null || at(x.readAt) < to)
}
const relied = (s: Api) => s.state === 'closed' || s.state === 'safe'

/** What the API was when the deploy began */
export const BEFORE: readonly Guard<Facts & States>[] = [
  ['OWNER_DECLINED', f => f.before.state !== 'declined'],
  ['API_MUST_CLOSE_FIRST', f => f.before.state !== 'must-close'],
  ['API_NOT_PROVEN', f => relied(f.before) || f.before.state === 'unresolved'],
  ['FULL_WITHOUT_SAFE_API', f => f.scope !== 'full' || relied(f.before)],
  ['PARTIAL_WITH_SAFE_API', f => f.scope !== 'partial' || f.before.state === 'unresolved'],
  ['API_EVIDENCE_MISSING', f => f.scope !== 'full' || proves(f, f.record.apiBefore, f.before, f.before.floor, f.started)],
  ['PARTIAL_IS_NEVER_FULL', f => f.scope !== 'partial' || f.record.proposedEnd === 'partial'],
]
/** Opening the API is never harmless here. Asked before any answer, a partial one too: a valid approval to reopen does not allow it at this point */
export const GUARD: readonly Guard<Facts & States>[] = [
  ['API_REOPENED_IN_THIS_STEP', f => !f.record.events.some(e => e.what === 'reopen-started' && at(e.at) >= f.started)],
  ['API_REOPENED_WHILE_UNRESOLVED', f => !f.after.reopenedWhileUnresolved],
]
/** What it is now. Only for a full approval: a partial one stays partial whatever happened since */
export const AFTER: readonly Guard<Facts & States>[] = [
  ['API_MUST_CLOSE_FIRST', f => f.after.state !== 'must-close'],
  ['API_NOT_PROVEN', f => relied(f.after)],
  ['API_NOT_READ_AFTER_DEPLOY', f => proves(f, f.record.apiAfter, f.after, f.settled, null)],
  // Its result can still take the answer away
  ['CHECK_NOT_FINISHED', f => !f.record.checks.some(c => c.result === 'running' && weigh(f, c, f.after.state) === 'loss')],
]

function run<T>(guards: readonly Guard<T>[], f: T): void {
  for (const [code, holds] of guards) if (!holds(f)) stop(code)
}

export function assessContainment(input: Input) {
  const base = { schema: SCHEMA, limits: LIMITS }
  let deployment: 'verified' | 'not-verified' = 'not-verified'
  try {
    const { exit, json } = input.rules
    // Its own words, exit 10 only. Without this there is nothing to weigh
    if (exit === 10 && json.decision === 'owner-decision' && json.problem === null && json.classifier?.chk05 === 'PASS') deployment = 'verified'
    const approval = readPaper(input.approval, 'APPROVAL')
    const targets = readPaper(input.targets, 'TARGETS')
    const approvals = readPaper(input.approvals, 'APPROVALS')
    const record = readPaper(input.record, 'RECORD')
    if (deployment !== 'verified') stop('DEPLOYMENT_NOT_VERIFIED')
    const sha = {
      targets: sha256(input.targets), approval: sha256(input.approval), approvals: sha256(input.approvals), record: sha256(input.record),
      rulesApproval: sha256(input.rulesApproval), rulesRecord: sha256(input.rulesRecord),
    }
    // The record names the very run record and log it was written for, so a lookalike pair does not fit
    if (json.inputSha256?.approval !== sha.rulesApproval || json.inputSha256.record !== sha.rulesRecord
      || record.rulesRecordSha256 !== sha.rulesRecord || record.transcriptSha256 !== json.inputSha256.transcript) stop('RULES_FILES_MISMATCH')
    // The very bytes `rules:evidence` accepted
    const rulesRun = parseRunRecord(input.rulesRecord, parseRunApproval(input.rulesApproval).source.project)
    const facts: Facts = {
      targets, approval, approvals, record, input, sha, scope: OPERATIONS[approval.operation].scope,
      rulesProject: parseRunApproval(input.rulesApproval).source.project,
      started: at(rulesRun.startedAt), settled: at((rulesRun.settled ?? stop('DEPLOYMENT_NOT_VERIFIED')).readAt),
    }
    run(IDENTITY, facts)
    const f = { ...facts, before: apiAt(facts, facts.started), after: apiAt(facts, null) }
    run(BEFORE, f)
    run(GUARD, f)
    // `approval` is what the owner allowed, `containment` is what came of it. The second never changes the first
    const named = {
      deployment,
      approval: { id: approval.id, type: approval.approval, operation: approval.operation, scope: f.scope },
      incident: approval.incident, round: approval.round, run: approval.run, attempt: approval.attempt, variant: approval.variant, commit: approval.commit,
      api: { beforeDeploy: f.before.state, now: f.after.state, closedBy: f.after.state === 'closed' ? f.after.closedBy ?? null : null },
      inputSha256: sha,
      // Did not pass, and nothing here rests on them. Named so that nobody has to find them in the record
      notWeighed: record.checks.filter(c => c.check === 'other' && didNotPass(c)).map(c => ({ id: c.id, result: c.result })),
    }
    const partial = (reason: string) => ({ ...base, ...named, decision: 'partial' as const, containment: 'partial' as const, problem: null, reason, exit: EXIT.partial })
    if (f.scope === 'partial') return partial('PARTIAL_APPROVAL')
    // The deploy was allowed as full; what the API did since then can still end the round
    if (f.after.state === 'unresolved') return partial('API_LOST_AFTER_DEPLOY')
    if (f.after.state === 'declined') return partial('OWNER_DECLINED_AFTER_DEPLOY')
    run(AFTER, f)
    return {
      ...base, ...named, ages: { atDeploy: ages(f, record.apiBefore, f.started), now: ages(f, record.apiAfter, input.now) },
      decision: 'owner-decision' as const, containment: 'full-candidate' as const, problem: null, reason: null, exit: EXIT.full,
    }
  } catch (e) {
    return { ...base, decision: 'stop' as const, deployment, containment: 'not-shown' as const, problem: e instanceof Stop ? e.code : 'UNEXPECTED', exit: EXIT.stop }
  }
}
