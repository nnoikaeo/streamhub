/**
 * The contract of `npm run rules:containment` (Phase 12, ER-EV-2): what one deploy of the
 * emergency rules ER-2 means while the server API was closed, safe or neither.
 *
 * Two answers that never stand for each other:
 *   deployment   did ER-2 become active through the approved run? `rules:evidence` decides, unchanged
 *   containment  what does that mean with the API as it was? decided here
 *
 * No exit code is 0, and no answer says that an incident is contained. The best one hands the
 * decision to the owner; a partial one never becomes a full one, and is no approval either.
 */
export const EXIT = { arguments: 2, full: 10, stop: 12, partial: 13 } as const
export const SCHEMA = 3

/** What a result cannot say, whatever it is */
export const LIMITS = ['FILES_NOT_SIGNED', 'LEDGER_IS_TYPED', 'READINGS_ARE_TYPED', 'OTHER_WAYS_IN_NOT_ASSESSED', 'NO_AGE_LIMIT', 'OWNER_DECIDES', 'RESULT_IS_NOT_AN_APPROVAL'] as const

/** The step of the owner's procedure this is about. An approval for another step does not fit */
export const STEP = 'emergency-rules'

export type Scope = 'full' | 'partial'
/** Operation → the approval that allows it. Missing or unknown never means full */
export const OPERATIONS = {
  'deploy ER-2': { approval: 'rules:ER-2:full', scope: 'full' },
  'deploy ER-2 only': { approval: 'rules:ER-2:partial', scope: 'partial' },
} as const satisfies Record<string, { approval: string, scope: Scope }>
export type Operation = keyof typeof OPERATIONS

/** Operation on the API traffic → the approval it needs, and which registered revision it has to go to */
export const TRAFFIC = {
  'close-started': { approval: 'traffic:closing', target: 'closing', code: 'CLOSING_NOT_APPROVED' },
  'reopen-started': { approval: 'traffic:serving', target: 'serving', code: 'REOPENING_NOT_APPROVED' },
} as const
export type Move = keyof typeof TRAFFIC

export const EVENTS = ['evidence-lost', 'found-unsafe', 'close-started', 'close-proven', 'close-failed', 'reopen-started', 'safe-proven', 'owner-declined'] as const
export type EventKind = typeof EVENTS[number]
/** `controls`: the access controls of the serving revision. `traffic`: one revision has all of it. `source` and `rules` belong to the rules deploy */
export const CHECKS = ['source', 'traffic', 'controls', 'rules', 'other'] as const
/** What the closing release answers, see docs/REFERENCE/release-candidates.md */
export const CLOSED_ANSWER = '503 SERVER_CLOSED'

/** Ends the assessment with a code. The code is all that is printed */
export class Stop extends Error {
  override name = 'Stop'
  constructor(readonly code: string) { super(code) }
}
export const stop = (code: string): never => { throw new Stop(code) }
