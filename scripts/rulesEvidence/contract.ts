/**
 * The contract of `npm run rules:evidence` (Phase 12, A2-W2): what it decides,
 * its exit codes, and everything it may say when it stops.
 *
 * It reads three files about one rules deploy somebody already made by hand and
 * says whether they are complete and agree. It has no network code, reads no
 * credential and cannot deploy, retry or start anything.
 *
 * No exit code is 0. A script that chains `&&` after this must not go on: the
 * best result there is hands the decision to the owner.
 */
export const EXIT = {
  /** Arguments: nothing was assessed */
  ARGUMENTS: 2,
  /** The evidence is complete. The owner decides, also after a CHK-05 PASS */
  OWNER_DECISION: 10,
  /** Good so far; propagation or the functional check is still open */
  COMPLETE_CHECKS: 11,
  STOP: 12,
} as const

export type Decision = 'owner-decision' | 'complete-checks' | 'stop'

export const EXIT_OF: Record<Decision, number> = {
  'owner-decision': EXIT.OWNER_DECISION,
  'complete-checks': EXIT.COMPLETE_CHECKS,
  'stop': EXIT.STOP,
}

/**
 * What a result cannot say, whatever its decision. An emergency deploy has one
 * more: that the approved rules are active is not that the incident is contained.
 * The server API uses the Admin SDK, which rules do not cover, and nothing here
 * has looked at it.
 */
export function limitsOf(purpose: 'normal' | 'emergency'): string[] {
  const limits = ['LOG_FORMAT_UNPROVEN', 'FILES_NOT_SIGNED']
  return purpose === 'emergency' ? [...limits, 'CONTAINMENT_NOT_ASSESSED'] : limits
}

const PROBLEMS = {
  // ── arguments and files ──
  ARGUMENTS_INVALID: 'Exactly --approval, --record and --transcript are needed, each once, each with a file',
  CI_REFUSED: 'This does not run in CI: the debug log must not reach a runner, its logs or its artifacts',
  FILE_UNREADABLE: 'An input is not a readable regular file of an acceptable size in UTF-8',
  FILE_IN_REPOSITORY: 'An input lies inside the repository; keep evidence outside it',
  // ── approval and record ──
  APPROVAL_INVALID: 'The approval is not strict JSON with exactly the required fields and forms',
  RECORD_INVALID: 'The record is not strict JSON with exactly the required fields and forms',
  PURPOSE_MISMATCH: 'The purpose does not allow this rules variant',
  RUN_NOT_APPROVED: 'The run, attempt or approval id of the record is not the approved one',
  APPROVAL_NOT_IN_FORCE: 'The run was not entirely inside the approval period',
  CREDENTIAL_NOT_APPROVED: 'The credential selection is ambiguous, of another kind, or for another project',
  FREEZE_BROKEN: 'The freeze has a recorded change, or does not cover every reading, the run and the checks',
  RELEASE_NAME_MISMATCH: 'A reading is not of the default database of the approved project',
  // ── transcript ──
  TRANSCRIPT_MALFORMED: 'The debug log does not have the form this adapter knows',
  TRANSCRIPT_SESSIONS: 'The debug log does not hold exactly one CLI session',
  TRANSCRIPT_VERSION: 'The debug log is not from the pinned Firebase CLI',
  TRANSCRIPT_COMMAND: 'The logged command is not the approved command for this run and attempt',
  TRANSCRIPT_OVERRIDES: 'The CLI ran with environment overrides',
  TRANSCRIPT_TIME: 'The log runs backwards, or lies outside the recorded start and end',
  TRANSCRIPT_INCOMPLETE: 'The log ends early, so what is absent from it proves nothing',
  TRANSCRIPT_CONTRADICTS_EXIT: 'The log and the recorded exit code disagree',
  REQUEST_RETRIED: 'The CLI repeated a request; which one took effect is unknown',
  REQUEST_DUPLICATE: 'A create or update request or its answer appears more than once',
  REQUEST_UNEXPECTED: 'The CLI sent a write that a rules-only deploy to this project does not need',
  RELEASE_FALLBACK: 'The release update failed and the CLI tried to create a release instead',
  CREATION_UNKNOWN: 'Whether this run created a ruleset cannot be shown',
  CREATED_SOURCE_MISMATCH: 'The created ruleset does not hold the approved source',
  ACTIVATION_UNKNOWN: 'Whether this run updated the release cannot be shown',
  ACTIVATION_INCOMPLETE: 'The update answer lacks its release, ruleset or updateTime',
  ACTIVATION_MISMATCH: 'The update request, its answer and the created ruleset do not name the same thing',
  /** The answer describes a release that was there before the request, and P0 did not see it */
  ACTIVATION_NOT_FROM_REQUEST: 'The release in the update answer is older than the request',
  /** No answer can hold a time that had not come yet: the clocks differ, or the files are not of one run */
  ACTIVATION_AFTER_ANSWER: 'The release in the update answer is newer than the logged answer itself',
  // ── after classification ──
  ATTRIBUTION_UNPROVEN: 'The active release is not shown to come from this run',
  CLASSIFIED_STOP: 'The classifier stops; see its case and reason',
  UNEXPECTED: 'Unexpected error, details withheld because they may contain data',
} as const

export type ProblemCode = keyof typeof PROBLEMS

export class EvidenceError extends Error {
  override name = 'EvidenceError'
  constructor(readonly code: ProblemCode) {
    super(PROBLEMS[code])
  }
}

export const describeProblem = (code: ProblemCode): string => PROBLEMS[code]
