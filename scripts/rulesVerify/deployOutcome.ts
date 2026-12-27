/**
 * What a rules deploy did, from evidence somebody collected (F153, cases A–J of
 * the Rel-1 recovery design). Pure: it reads nothing and runs nothing.
 *
 * Two questions stay apart. **Operation**: did the CLI succeed? A failed CLI is
 * a failure whatever is live afterwards. **Effective state**: which rules are
 * active? That comes from the releases read before (P0), after (P1) and after
 * propagation (P2), never from the CLI. `rules:verify` cannot see the CLI, so it
 * never calls this; the person running the release fills in the evidence.
 */

import type { FailureCode } from './contract'
import type { ContentSha256 } from './content'

/** Firebase documents up to ten minutes for new rules to reach every listener */
export const PROPAGATION_MS = 10 * 60_000

export interface ReleaseReading {
  rulesetId: string
  updateTime: string
  content: ContentSha256
  /** When it was read, by the clock of the person reading */
  readAt: string
}

export interface DeployEvidence {
  /** As observed. `unknown`: killed, or nobody saw how it ended */
  cli: 'succeeded' | 'failed' | 'unknown'
  /** When the CLI ran */
  startedAt: string
  endedAt: string
  /** The ruleset this run created, when its output or the API shows one */
  createdRulesetId: string | null
  approved: ContentSha256
  /** For a return to R-new: the emergency rules that must not remain */
  emergency: readonly ContentSha256[]
  /** null: could not be read */
  before: ReleaseReading | null
  after: ReleaseReading | null
  settled: ReleaseReading | null
  functional: 'passed' | 'failed' | 'not-run'
}

export type DeployCase = 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I' | 'J'

export interface DeployOutcome {
  case: DeployCase
  /** The CLI's own result, unchanged by anything found afterwards */
  operation: DeployEvidence['cli']
  /**
   * - `approved`: the approved rules are active, settled and checked
   * - `pending`: they are active; propagation or the functional check is open
   * - `other`: known, and not the approved rules
   * - `unknown`: cannot be stated
   */
  effective: 'approved' | 'pending' | 'other' | 'unknown'
  incident: boolean
  chk05: 'PASS' | 'PASS_WITH_INCIDENT' | 'PENDING' | 'FAIL' | 'UNKNOWN'
  /**
   * Never a permission to deploy. `next-gate`: this check no longer blocks;
   * `owner-decision`: only after the owner accepts the incident; `stop`.
   */
  next: 'next-gate' | 'complete-checks' | 'owner-decision' | 'stop'
}

const sameRelease = (a: ReleaseReading, b: ReleaseReading) =>
  a.rulesetId === b.rulesetId && a.updateTime === b.updateTime && a.content === b.content

/** Why P1 and P2 do not show a settled release, or null when they do */
export function propagationProblem(after: ReleaseReading, settled: ReleaseReading | null): FailureCode | 'PROPAGATION_INCOMPLETE' | null {
  if (!settled) return 'PROPAGATION_INCOMPLETE'
  if (!sameRelease(after, settled)) return 'RELEASE_CHANGED'
  // Written so that an unreadable time (NaN) counts as not waited
  return Date.parse(settled.readAt) - Date.parse(after.readAt) >= PROPAGATION_MS ? null : 'PROPAGATION_INCOMPLETE'
}

/** The release moved, and not by this run */
function movedByOthers(e: DeployEvidence, after: ReleaseReading): boolean {
  if (e.createdRulesetId !== null && after.rulesetId !== e.createdRulesetId) return true
  const moved = Date.parse(after.updateTime)
  return !(moved >= Date.parse(e.startedAt) && moved <= Date.parse(e.endedAt))
}

/**
 * First match wins:
 * G unreadable, H changed while waiting, J moved by somebody else — with any of
 * these, matching content does not show what this run did — then the content.
 */
function classify(e: DeployEvidence): DeployCase {
  const { before, after, settled } = e
  if (!before || !after) return 'G'
  if (settled && !sameRelease(after, settled)) return 'H'

  const moved = !sameRelease(before, after)
  if (moved && movedByOthers(e, after)) return 'J'

  if (after.content === e.approved) {
    if (e.cli === 'succeeded') return 'A'
    return moved ? 'B' : 'D'
  }
  if (e.emergency.includes(after.content)) return 'I'
  if (moved) return 'E'
  if (e.createdRulesetId !== null) return 'F'
  return e.cli === 'succeeded' ? 'E' : 'C'
}

export function classifyDeploy(e: DeployEvidence): DeployOutcome {
  const kind = classify(e)
  const base = { case: kind, operation: e.cli, incident: true }

  switch (kind) {
    case 'G':
    case 'H':
      return { ...base, effective: 'unknown', chk05: kind === 'G' ? 'UNKNOWN' : 'FAIL', next: 'stop' }
    case 'J':
      return { ...base, effective: e.after!.content === e.approved ? 'pending' : 'other', chk05: 'FAIL', next: 'stop' }
    case 'A':
    case 'B':
    case 'D': {
      const incident = kind !== 'A'
      if (e.functional === 'failed') return { ...base, effective: 'pending', chk05: 'FAIL', next: 'stop' }
      if (e.functional !== 'passed' || propagationProblem(e.after!, e.settled) !== null) {
        return { ...base, incident, effective: 'pending', chk05: 'PENDING', next: 'complete-checks' }
      }
      return incident
        ? { ...base, effective: 'approved', chk05: 'PASS_WITH_INCIDENT', next: 'owner-decision' }
        : { ...base, incident, effective: 'approved', chk05: 'PASS', next: 'next-gate' }
    }
    default:
      return { ...base, effective: 'other', chk05: 'FAIL', next: 'stop' }
  }
}
