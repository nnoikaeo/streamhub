/**
 * From the files about one rules deploy to a decision (A2-W2). Pure.
 *
 * `classifyDeploy` is used as it is. Its result and the decision here are two
 * things: the classifier says what happened if the evidence is true, and this
 * decides what may follow. This never allows a next step by itself: a
 * classifier `next-gate` becomes `owner-decision`, because the log's form is not
 * proven against a real deploy (see transcript.ts).
 *
 * Trust boundary: the files are typed in or saved by the person who ran the
 * deploy, and are not signed. Agreement between them rules out mistakes, a wrong
 * run and missing pieces. It does not rule out somebody who writes all three.
 */

import { classifyDeploy, type DeployEvidence, type DeployOutcome } from '../rulesVerify/deployOutcome'
import type { ContentSha256 } from '../rulesVerify/content'
import { parseUtc } from '../rulesVerify/utcTime'
import { EvidenceError, type Decision, type ProblemCode } from './contract'
import type { RunApproval, RunRecord } from './inputs'
import type { Transcript } from './transcript'

export interface Assessment {
  decision: Decision
  /** Why it is not further; null when only the owner's decision is left */
  problem: ProblemCode | null
  evidence: DeployEvidence
  outcome: DeployOutcome
}

const fail = (code: ProblemCode): never => {
  throw new EvidenceError(code)
}
/** What a log time leaves out: the CLI cuts its clock down to a whole millisecond */
const LOG_STEP_NS = 1_000_000n
const at = (value: string): bigint => parseUtc(value) ?? fail('RECORD_INVALID')

/** The --message the CLI has to be given, so that its log names the run */
export const messageOf = (approval: RunApproval) => `${approval.id}.${approval.run}.${approval.attempt}`

/** Everything about the run that can be refused before its log is opened */
export function assertAuthorized(approval: RunApproval, record: RunRecord): void {
  if (record.approvalId !== approval.id || record.run !== approval.run || record.attempt !== approval.attempt) fail('RUN_NOT_APPROVED')
  const [from, until] = [at(approval.validFrom), at(approval.validUntil)]
  if (at(record.startedAt) < from || at(record.endedAt ?? record.startedAt) > until) fail('APPROVAL_NOT_IN_FORCE')

  const { setting, settingsPresent, project } = record.credential
  if (setting !== 'GOOGLE_APPLICATION_CREDENTIALS' || settingsPresent !== 1 || project !== approval.source.project) fail('CREDENTIAL_NOT_APPROVED')

  // The freeze starts before P0, or somebody can deploy between the two unseen
  const covered = [
    record.startedAt, record.endedAt, record.functional.functionalAt,
    ...[record.before, record.after, record.settled].map(r => r?.readAt ?? null),
  ].filter(t => t !== null).map(at)
  const [frozen, confirmed] = [at(record.freeze.startedAt), at(record.freeze.confirmedAt)]
  if (record.freeze.otherChanges !== 0 || covered.some(t => t < frozen || t > confirmed)) fail('FREEZE_BROKEN')
}

function cliResult(record: RunRecord, transcript: Transcript): DeployEvidence['cli'] {
  if (record.exitCode === null) return 'unknown'
  if (record.exitCode === 0) {
    if (transcript.end === 'error') fail('TRANSCRIPT_CONTRADICTS_EXIT')
    // A success whose end is missing: the log was cut, whatever else it shows
    if (transcript.end === 'cut') fail('TRANSCRIPT_INCOMPLETE')
    return 'succeeded'
  }
  if (transcript.end === 'complete') fail('TRANSCRIPT_CONTRADICTS_EXIT')
  return 'failed'
}

export function assess(approval: RunApproval, record: RunRecord, transcript: Transcript, approved: ContentSha256): Assessment {
  assertAuthorized(approval, record)
  if (transcript.firstAt < at(record.startedAt)
    || (record.endedAt !== null && transcript.lastAt > at(record.endedAt))) fail('TRANSCRIPT_TIME')
  if (transcript.lastAt > at(approval.validUntil)) fail('APPROVAL_NOT_IN_FORCE')
  const cli = cliResult(record, transcript)

  // The classifier reads null as "there was none". Unknown is not none, so it is never asked.
  const { creation, activation: update } = transcript
  if (update.state === 'unknown') fail(transcript.end === 'cut' ? 'TRANSCRIPT_INCOMPLETE' : 'ACTIVATION_UNKNOWN')
  if (creation.state === 'unknown') fail('CREATION_UNKNOWN')
  // A deploy that succeeded sent an update, also when the rules were already there
  if (cli === 'succeeded' && update.state === 'none') fail('ACTIVATION_UNKNOWN')

  let activation: DeployEvidence['activation'] = null
  if (update.state === 'updated') {
    const { before } = record
    const unchanged = before !== null && before.rulesetId === update.rulesetId && at(before.updateTime) === at(update.updateTime)
    // The answer is the release P0 saw: accepted, and nothing moved
    if (!unchanged) {
      // The release moved after the request was logged and before its answer was. A logged time stands
      // for its whole millisecond, so the answer's ends where the next one starts. Google's clock is
      // compared with the operator's here: a difference between them stops, and is never corrected.
      const moved = at(update.updateTime)
      if (moved < update.requestedAt) fail('ACTIVATION_NOT_FROM_REQUEST')
      if (moved >= update.answeredAt + LOG_STEP_NS) fail('ACTIVATION_AFTER_ANSWER')
      activation = { rulesetId: update.rulesetId, updateTime: update.updateTime, actor: 'this-run' }
    }
  }

  const evidence: DeployEvidence = {
    cli,
    startedAt: record.startedAt,
    endedAt: record.endedAt,
    clockSynchronized: record.clockSynchronized,
    createdRulesetId: creation.state === 'created' ? creation.rulesetId : null,
    activation,
    approved,
    emergency: approval.emergency,
    before: record.before,
    after: record.after,
    settled: record.settled,
    ...record.functional,
  }
  const outcome = classifyDeploy(evidence)
  if (outcome.next === 'stop') return { decision: 'stop', problem: 'CLASSIFIED_STOP', evidence, outcome }
  if (outcome.attribution !== 'verified' && outcome.attribution !== 'not-applicable') return { decision: 'stop', problem: 'ATTRIBUTION_UNPROVEN', evidence, outcome }
  return { decision: outcome.next === 'complete-checks' ? 'complete-checks' : 'owner-decision', problem: null, evidence, outcome }
}
