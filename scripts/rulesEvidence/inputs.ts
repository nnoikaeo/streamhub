/**
 * The two files people write for `rules:evidence` (A2-W2): the owner's approval
 * and the operator's record. Every field is required, none has a default, and an
 * unknown one is refused. That is why the record has no `actor`: who activated a
 * release is worked out from the CLI's own log, never taken from a form.
 */

import { isContentSha256, type ContentSha256 } from '../rulesVerify/content'
import { parseApproval, type Approval } from '../rulesVerify/contract'
import type { DeployEvidence, ReleaseReading } from '../rulesVerify/deployOutcome'
import { isRulesetId } from '../rulesVerify/activeRelease'
import { parseUtc } from '../rulesVerify/utcTime'
import { parseStrictJson } from '../audit/strictJson'
import { EvidenceError, type ProblemCode } from './contract'

export interface RunApproval {
  id: string
  purpose: 'normal' | 'emergency'
  source: Approval
  run: string
  attempt: number
  validFrom: string
  validUntil: string
  /** Rules that must not remain active. May be empty, never left out. */
  emergency: ContentSha256[]
}

export interface RunRecord {
  approvalId: string
  run: string
  attempt: number
  startedAt: string
  /** null: nobody saw when it stopped */
  endedAt: string | null
  /** null: nobody saw how it ended */
  exitCode: number | null
  clockSynchronized: boolean
  freeze: { startedAt: string, confirmedAt: string, otherChanges: number }
  /** Which setting named the credential. The credential itself is never read here. */
  credential: { setting: string, settingsPresent: number, project: string }
  before: ReleaseReading | null
  after: ReleaseReading | null
  settled: ReleaseReading | null
  functional: Pick<DeployEvidence, 'functional' | 'functionalAt'>
}

const ID = /^[A-Z][A-Z0-9-]{2,39}$/
const RUN = /^[a-z0-9][a-z0-9-]{2,39}$/

type Check<T> = (value: unknown) => T

/** Checks for one file: every refusal is that file's code and says nothing of the value */
function checks(code: ProblemCode) {
  const refuse = (): never => {
    throw new EvidenceError(code)
  }
  const text = (form: RegExp): Check<string> => v => typeof v === 'string' && form.test(v) ? v : refuse()
  const time: Check<string> = v => parseUtc(v) !== null ? v as string : refuse()
  const integer = (min: number, max: number): Check<number> => v => Number.isInteger(v) && (v as number) >= min && (v as number) <= max ? v as number : refuse()
  const orNull = <T>(check: Check<T>): Check<T | null> => v => v === null ? null : check(v)
  /** Exactly these keys */
  const fields = <T extends Record<string, Check<unknown>>>(value: unknown, shape: T): { [K in keyof T]: ReturnType<T[K]> } => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse()
    const names = Object.keys(shape)
    if (Object.keys(value).length !== names.length || !names.every(name => Object.hasOwn(value, name))) return refuse()
    return Object.fromEntries(names.map(name => [name, shape[name]!((value as Record<string, unknown>)[name])])) as { [K in keyof T]: ReturnType<T[K]> }
  }
  const parse = (file: string): unknown => {
    try {
      return parseStrictJson(file)
    } catch {
      return refuse()
    }
  }
  return { refuse, text, time, integer, orNull, fields, parse }
}

const string: Check<string> = v => typeof v === 'string' ? v : ''

export function parseRunApproval(file: string): RunApproval {
  const c = checks('APPROVAL_INVALID')
  const a = c.fields(c.parse(file), {
    id: c.text(ID), purpose: c.text(/^(?:normal|emergency)$/),
    project: string, database: string, variant: string, commit: string, tree: string, blob: string,
    run: c.text(RUN), attempt: c.integer(1, 99), validFrom: c.time, validUntil: c.time,
    emergency: v => Array.isArray(v) && [...v].every(isContentSha256) && new Set(v).size === v.length ? v as ContentSha256[] : c.refuse(),
  })
  let source: Approval
  try {
    source = parseApproval(['--expected-project', a.project, '--database', a.database, '--variant', a.variant, '--commit', a.commit, '--tree', a.tree, '--blob', a.blob])
  } catch {
    return c.refuse()
  }
  const purpose = a.purpose as RunApproval['purpose']
  if ((purpose === 'normal') !== (source.variant === 'R-new')) throw new EvidenceError('PURPOSE_MISMATCH')
  return { id: a.id, purpose, source, run: a.run, attempt: a.attempt, validFrom: a.validFrom, validUntil: a.validUntil, emergency: a.emergency }
}

export function parseRunRecord(file: string, project: string): RunRecord {
  const c = checks('RECORD_INVALID')
  const release = `projects/${project}/releases/cloud.firestore`
  const reading = c.orNull((v): ReleaseReading => {
    const r = c.fields(v, {
      releaseName: string, rulesetId: x => isRulesetId(x) ? x : c.refuse(), updateTime: c.time,
      contentSha256: x => isContentSha256(x) ? x : c.refuse(), readAt: c.time,
    })
    if (r.releaseName !== release) throw new EvidenceError('RELEASE_NAME_MISMATCH')
    return { rulesetId: r.rulesetId, updateTime: r.updateTime, content: r.contentSha256, readAt: r.readAt }
  })
  const r = c.fields(c.parse(file), {
    approvalId: c.text(ID), run: c.text(RUN), attempt: c.integer(1, 99),
    startedAt: c.time, endedAt: c.orNull(c.time), exitCode: c.orNull(c.integer(0, 255)),
    clockSynchronized: v => typeof v === 'boolean' ? v : c.refuse(),
    freeze: v => c.fields(v, { startedAt: c.time, confirmedAt: c.time, otherChanges: c.integer(0, 9999) }),
    credential: v => c.fields(v, { setting: string, settingsPresent: c.integer(0, 99), project: string }),
    before: reading, after: reading, settled: reading,
    functional: v => c.fields(v, { result: c.text(/^(?:passed|failed|not-run)$/), checkedAt: c.orNull(c.time) }),
  })
  // A result without a time, or a time without a result, is half a check
  if ((r.functional.result === 'not-run') !== (r.functional.checkedAt === null)) return c.refuse()
  return { ...r, functional: { functional: r.functional.result as DeployEvidence['functional'], functionalAt: r.functional.checkedAt } }
}
