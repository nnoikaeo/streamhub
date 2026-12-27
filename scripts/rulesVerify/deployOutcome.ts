/**
 * What a rules deploy did, from evidence somebody collected (F153, cases A–J of
 * the Rel-1 recovery design). Pure: it reads nothing and runs nothing.
 *
 * Questions that stay apart, because an answer to one is not an answer to another:
 *
 * - **operation**: did the CLI succeed? A failed CLI is a failure whatever is live.
 * - **content**: are the approved rules active? From the readings before (P0),
 *   after (P1) and after propagation (P2), never from the CLI.
 * - **attribution**: did this run activate that release? Matching content inside
 *   the run's time window does not show it: somebody else can deploy the same
 *   rules in the same minute.
 * - **propagation** and **functional**: has it settled, and does it work?
 *
 * Trust boundary: this checks that the evidence is complete and agrees with
 * itself. It cannot tell whether the evidence is true. The person running the
 * release collects it, during a freeze on other deploys. `rules:verify` cannot
 * see the CLI, so it never calls this.
 *
 * The types below are a promise the caller makes. Evidence is typed in by a
 * person or read from a file, so every value a result rests on is checked again
 * here: two empty ids are equal, and equal must not mean the same release.
 */

import { isRulesetId } from './activeRelease'
import { isContentSha256, type ContentSha256 } from './content'
import { parseUtc } from './utcTime'

/** Firebase documents up to ten minutes for new rules to reach every listener */
export const PROPAGATION_MS = 10 * 60_000
const PROPAGATION_NS = BigInt(PROPAGATION_MS) * 1_000_000n

export interface ReleaseReading {
  rulesetId: string
  /** Google's clock. All other times here are the operator's. */
  updateTime: string
  content: ContentSha256
  readAt: string
}

/**
 * A record of the activation itself: the answer the run's own release update got,
 * or the audit log entry for it. A record of *creating* a ruleset is not one;
 * creating it does not make it active.
 */
export interface ActivationRecord {
  rulesetId: string
  /** The release's updateTime as this record states it, not the time of the log line */
  updateTime: string
  /** Who the record names. `unverified` when it does not say, or it was not checked. */
  actor: 'this-run' | 'other' | 'unverified'
}

export interface DeployEvidence {
  /** As observed. `unknown`: killed, or nobody saw how it ended */
  cli: 'succeeded' | 'failed' | 'unknown'
  startedAt: string
  /** null: nobody knows when it stopped. Then nothing can be placed after it. */
  endedAt: string | null
  /**
   * The operator's clock was checked against network time for this run. There is
   * no tolerance for a clock that is off: a margin would be a guess, and would
   * let readings pass that contradict each other.
   */
  clockSynchronized: boolean
  /**
   * The ruleset this run created, when its output or the API shows one. null
   * when none is shown, which covers a reused one: a run can activate a ruleset
   * that was there before, but it did not create it.
   */
  createdRulesetId: string | null
  activation: ActivationRecord | null
  approved: ContentSha256
  /** For a return to R-new: the emergency rules that must not remain */
  emergency: readonly ContentSha256[]
  /** null: could not be read */
  before: ReleaseReading | null
  after: ReleaseReading | null
  settled: ReleaseReading | null
  functional: 'passed' | 'failed' | 'not-run'
  /** When the functional check ran; null when it did not */
  functionalAt: string | null
}

/** B, C, D and F say "failed": here, the CLI was not seen to succeed */
export type DeployCase = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J'

export type OutcomeReason =
  | 'READING_MISSING'
  /** A CLI result, functional result or actor that is not one of its values */
  | 'EVIDENCE_INVALID'
  /** A ruleset id or content hash that is missing or malformed */
  | 'IDENTITY_INVALID'
  /** The approved rules are also listed as ones that must not remain */
  | 'APPROVAL_CONTRADICTS'
  | 'TIME_INVALID'
  | 'CLOCK_UNVERIFIED'
  | 'CHRONOLOGY_IMPOSSIBLE'
  | 'READINGS_CONTRADICT'
  /** The ruleset this run is said to have created was already active in P0 */
  | 'CREATION_CONTRADICTS'
  | 'RELEASE_CHANGED'
  | 'RELEASE_NOT_FROM_RUN'
  | 'ACTIVATION_CONTRADICTS'
  | 'ACTIVATION_UNPROVEN'
  | 'CONTENT_NOT_APPROVED'
  | 'FUNCTIONAL_FAILED'
  | 'PROPAGATION_INCOMPLETE'
  | 'FUNCTIONAL_MISSING'
  | 'FUNCTIONAL_TOO_EARLY'
  | 'ALREADY_ACTIVE'

export interface DeployOutcome {
  /** null: the evidence does not support any case, see `reason` */
  case: DeployCase | null
  /** What decided the result; null for an ordinary A or B */
  reason: OutcomeReason | null
  /** The CLI's own result, unchanged by anything found afterwards. `unknown` when the evidence holds no such result. */
  operation: DeployEvidence['cli']
  content: 'match' | 'mismatch' | 'unknown'
  /** `not-applicable`: the release did not move, so there is no activation to attribute */
  attribution: 'verified' | 'unknown' | 'inconsistent' | 'not-applicable'
  /**
   * Which rules are active, whoever activated them:
   * - `approved`: the approved ones, settled and checked
   * - `pending`: the approved ones; propagation or the functional check is open
   * - `other`: known, and not the approved ones
   * - `unknown`: cannot be stated
   */
  effective: 'approved' | 'pending' | 'other' | 'unknown'
  incident: boolean
  chk05: 'PASS' | 'PASS_WITH_INCIDENT' | 'PENDING' | 'FAIL' | 'UNKNOWN'
  /**
   * Never a permission to deploy. `next-gate`: this check no longer blocks;
   * `owner-decision`: the owner accepts what `reason` says, or asks for the
   * missing evidence; `stop`.
   */
  next: 'next-gate' | 'complete-checks' | 'owner-decision' | 'stop'
}

const sameTime = (a: string, b: string) => parseUtc(a) !== null && parseUtc(a) === parseUtc(b)
const sameRelease = (a: ReleaseReading, b: ReleaseReading) => a.rulesetId === b.rulesetId && sameTime(a.updateTime, b.updateTime)

const oneOf = (values: readonly unknown[], value: unknown) => values.includes(value)
const CLI_RESULTS = ['succeeded', 'failed', 'unknown'] as const satisfies readonly DeployEvidence['cli'][]
const FUNCTIONAL_RESULTS = ['passed', 'failed', 'not-run'] as const satisfies readonly DeployEvidence['functional'][]
const ACTORS = ['this-run', 'other', 'unverified'] as const satisfies readonly ActivationRecord['actor'][]

const hasIdentity = (r: ReleaseReading) => isRulesetId(r.rulesetId) && isContentSha256(r.content)

/** Only null says "none". Anything else in its place, undefined included, has to be a real value. */
function identityProblem(e: DeployEvidence, before: ReleaseReading, after: ReleaseReading): OutcomeReason | null {
  const identified = hasIdentity(before) && hasIdentity(after)
    && (e.settled === null || hasIdentity(e.settled ?? {}))
    && (e.activation === null || isRulesetId(e.activation?.rulesetId))
    && (e.createdRulesetId === null || isRulesetId(e.createdRulesetId))
    && isContentSha256(e.approved)
    // Spread, because `every` skips the holes in a list
    && Array.isArray(e.emergency) && [...e.emergency].every(isContentSha256)
  if (!identified) return 'IDENTITY_INVALID'
  return e.emergency.includes(e.approved) ? 'APPROVAL_CONTRADICTS' : null
}

/** Why P1 and P2 do not show a settled release, or null when they do */
export function propagationProblem(after: ReleaseReading, settled: ReleaseReading | null): OutcomeReason | null {
  if (!settled) return 'PROPAGATION_INCOMPLETE'
  if (!hasIdentity(after) || !hasIdentity(settled)) return 'IDENTITY_INVALID'
  const [first, second] = [parseUtc(after.readAt), parseUtc(settled.readAt)]
  if (first === null || second === null) return 'TIME_INVALID'
  if (!sameRelease(after, settled) || after.content !== settled.content) return 'RELEASE_CHANGED'
  return second - first >= PROPAGATION_NS ? null : 'PROPAGATION_INCOMPLETE'
}

/**
 * Why the evidence cannot be used at all, or null. Readings that did not happen
 * in the only possible order say nothing about this deploy, however good their
 * content looks.
 */
function evidenceProblem(e: DeployEvidence, before: ReleaseReading, after: ReleaseReading): OutcomeReason | null {
  // First, because every comparison below takes two equal ids for the same thing
  const identity = identityProblem(e, before, after)
  if (identity) return identity
  const known = oneOf(CLI_RESULTS, e.cli) && oneOf(FUNCTIONAL_RESULTS, e.functional) && (e.activation === null || oneOf(ACTORS, e.activation.actor))
  if (!known) return 'EVIDENCE_INVALID'

  const readings = [before, after, ...(e.settled ? [e.settled] : [])]

  // The operator's own sequence: P0, start, end, P1, P2
  const sequence = [before.readAt, e.startedAt, e.endedAt, ...readings.slice(1).map(r => r.readAt)].map(parseUtc)
  const updates = readings.map(r => parseUtc(r.updateTime))
  const extra = [
    ...(e.functionalAt === null ? [] : [parseUtc(e.functionalAt)]),
    ...(e.activation ? [parseUtc(e.activation.updateTime)] : []),
  ]
  const areTimes = (times: (bigint | null)[]): times is bigint[] => times.every(t => t !== null)
  if (!areTimes(sequence) || !areTimes(updates) || !areTimes(extra)) return 'TIME_INVALID'
  // `true` itself: the text "false" is truthy
  if (e.clockSynchronized !== true) return 'CLOCK_UNVERIFIED'

  // A ruleset never changes, and a release has one ruleset at one time
  for (const a of readings) {
    for (const b of readings) {
      if (a.rulesetId === b.rulesetId && a.content !== b.content) return 'READINGS_CONTRADICT'
      if (sameTime(a.updateTime, b.updateTime) && a.rulesetId !== b.rulesetId) return 'READINGS_CONTRADICT'
    }
  }

  if (sequence.some((time, i) => i > 0 && time < sequence[i - 1]!)) return 'CHRONOLOGY_IMPOSSIBLE'
  const readAt = readings.map(r => parseUtc(r.readAt)!)
  for (const [i, updated] of updates.entries()) {
    // Nobody reads a release before it was made …
    if (updated > readAt[i]!) return 'CHRONOLOGY_IMPOSSIBLE'
    // … and one that moved after the last reading did so after that reading
    if (i > 0 && !sameRelease(readings[i - 1]!, readings[i]!) && updated <= readAt[i - 1]!) return 'CHRONOLOGY_IMPOSSIBLE'
  }

  // Ids are unique and a ruleset never changes, so what P0 saw active was not
  // created afterwards. Last, because only the order above puts P0 before the run.
  return e.createdRulesetId !== null && e.createdRulesetId === before.rulesetId ? 'CREATION_CONTRADICTS' : null
}

type Attribution = Pick<DeployOutcome, 'attribution' | 'reason'>

/**
 * Whether this run activated the release in P1. Verified takes one thing: a
 * record of the activation that names this run and this exact release. The
 * ruleset id and the time window can only rule the run out.
 */
function attribute(e: DeployEvidence, moved: boolean, after: ReleaseReading): Attribution {
  const { activation, createdRulesetId } = e
  if (!moved) {
    // A run that succeeded with a new ruleset, or has a record of activating it, moved the release
    const contradicts = activation !== null || (createdRulesetId !== null && e.cli === 'succeeded')
    return contradicts
      ? { attribution: 'inconsistent', reason: 'ACTIVATION_CONTRADICTS' }
      : { attribution: 'not-applicable', reason: null }
  }

  const updated = parseUtc(after.updateTime)!
  const inWindow = updated >= parseUtc(e.startedAt)! && updated <= parseUtc(e.endedAt)!
  const ruledOut = !inWindow || (createdRulesetId !== null && createdRulesetId !== after.rulesetId)
  const describesP1 = activation !== null && activation.rulesetId === after.rulesetId && sameTime(activation.updateTime, after.updateTime)

  if (activation?.actor === 'this-run' && (ruledOut || !describesP1)) return { attribution: 'inconsistent', reason: 'ACTIVATION_CONTRADICTS' }
  if (ruledOut || (activation?.actor === 'other' && describesP1)) return { attribution: 'inconsistent', reason: 'RELEASE_NOT_FROM_RUN' }
  if (activation?.actor === 'this-run') return { attribution: 'verified', reason: null }
  return { attribution: 'unknown', reason: 'ACTIVATION_UNPROVEN' }
}

/** What is still open once the approved rules are known to be active */
function openCheck(e: DeployEvidence, after: ReleaseReading): OutcomeReason | null {
  if (e.functional === 'failed') return 'FUNCTIONAL_FAILED'
  const propagation = propagationProblem(after, e.settled)
  if (propagation !== null) return propagation
  if (e.functional !== 'passed' || e.functionalAt === null) return 'FUNCTIONAL_MISSING'
  // A check made before the rules had settled may have met the old ones
  return parseUtc(e.functionalAt)! - parseUtc(after.readAt)! >= PROPAGATION_NS ? null : 'FUNCTIONAL_TOO_EARLY'
}

/**
 * First match wins: a reading is missing (G), the evidence is unusable
 * (identities before anything that compares them), the release changed while
 * waiting (H), it is not this run's (J), the content is wrong (I, E, F, C), the
 * activation is contradictory or unproven, and only then A, B or D.
 */
export function classifyDeploy(e: DeployEvidence): DeployOutcome {
  const { before, after, settled } = e
  // Never repeats a value it does not know
  const operation = oneOf(CLI_RESULTS, e.cli) ? e.cli : 'unknown'
  const stop = { operation, incident: true, next: 'stop' } as const
  const unknown = { ...stop, content: 'unknown', attribution: 'unknown', effective: 'unknown' } as const

  if (!before || !after) return { ...unknown, case: 'G', reason: 'READING_MISSING', chk05: 'UNKNOWN' }
  const unusable = evidenceProblem(e, before, after)
  if (unusable) return { ...unknown, case: null, reason: unusable, chk05: 'UNKNOWN' }
  if (settled && !sameRelease(after, settled)) return { ...unknown, case: 'H', reason: 'RELEASE_CHANGED', chk05: 'FAIL' }

  const moved = !sameRelease(before, after)
  const { attribution, reason } = attribute(e, moved, after)
  const matches = after.content === e.approved
  const content = matches ? 'match' : 'mismatch'

  if (reason === 'RELEASE_NOT_FROM_RUN') {
    return { ...stop, case: 'J', reason, content, attribution, effective: matches ? 'pending' : 'other', chk05: 'FAIL' }
  }
  if (!matches) {
    const kind = e.emergency.includes(after.content) ? 'I'
      : moved || e.cli === 'succeeded' ? 'E'
        : e.createdRulesetId !== null ? 'F' : 'C'
    return { ...stop, case: kind, reason: 'CONTENT_NOT_APPROVED', content, attribution, effective: 'other', chk05: 'FAIL' }
  }
  if (reason === 'ACTIVATION_CONTRADICTS') {
    return { ...stop, case: null, reason, content, attribution, effective: 'pending', chk05: 'UNKNOWN' }
  }

  const open = openCheck(e, after)
  const effective = open ? 'pending' : 'approved'
  const found = { operation, content, attribution, effective } as const
  const kind = attribution === 'unknown' ? null : e.cli === 'succeeded' ? 'A' : moved ? 'B' : 'D'
  const incident = kind !== 'A'

  if (open === 'FUNCTIONAL_FAILED') return { ...found, case: kind, reason: open, incident: true, chk05: 'FAIL', next: 'stop' }
  // The rules are right and nobody has shown that this run activated them
  if (kind === null) return { ...found, case: null, reason, incident, chk05: 'UNKNOWN', next: open ? 'complete-checks' : 'owner-decision' }
  if (open) return { ...found, case: kind, reason: open, incident, chk05: 'PENDING', next: 'complete-checks' }
  const settledReason = moved ? null : 'ALREADY_ACTIVE'
  return incident
    ? { ...found, case: kind, reason: settledReason, incident, chk05: 'PASS_WITH_INCIDENT', next: 'owner-decision' }
    : { ...found, case: kind, reason: settledReason, incident, chk05: 'PASS', next: 'next-gate' }
}
