/**
 * `rules:evidence` from its arguments to its output (A2-W2).
 *
 * Prints one JSON object made of the fields named in `report`: ids, hashes,
 * times and codes. After a stop before classification it is the code alone, and
 * for an approval already read as an emergency one also its limits.
 */

import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { contentSha256 } from '../rulesVerify/content'
import { failureCode, RulesVerifyError } from '../rulesVerify/contract'
import { readApprovedSource } from '../rulesVerify/gitSource'
import { assertAuthorized, assess, messageOf, type Assessment } from './assess'
import { describeProblem, EvidenceError, EXIT, EXIT_OF, limitsOf, type ProblemCode } from './contract'
import { parseRunApproval, parseRunRecord, type RunApproval } from './inputs'
import { readTranscript } from './transcript'

const FLAGS = ['--approval', '--record', '--transcript'] as const
type Flag = typeof FLAGS[number]
const MAX_BYTES: Record<Flag, number> = { '--approval': 64 * 1024, '--record': 64 * 1024, '--transcript': 8 * 1024 * 1024 }

export const USAGE = `Usage:
  npm run rules:evidence -- --approval <FILE> --record <FILE> --transcript <FILE>

Offline. Run it in a clean checkout of the approved commit; keep the files outside it.`

function parseArguments(argv: readonly string[]): Record<Flag, string> {
  const given = new Map<string, string>()
  for (let i = 0; i < argv.length; i += 2) {
    const [flag, value] = [argv[i]!, argv[i + 1]]
    if (!(FLAGS as readonly string[]).includes(flag) || given.has(flag) || !value || value.startsWith('--')) throw new EvidenceError('ARGUMENTS_INVALID')
    given.set(flag, value)
  }
  if (given.size !== FLAGS.length) throw new EvidenceError('ARGUMENTS_INVALID')
  return Object.fromEntries(given) as Record<Flag, string>
}

/** Read once: the bytes that are hashed are the bytes that are assessed */
function readInput(root: string, flag: Flag, name: string): { text: string, sha256: string } {
  let bytes: Buffer
  let real: string
  try {
    real = realpathSync(resolve(name))
    const file = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(file)
      if (!stat.isFile() || stat.size === 0 || stat.size > MAX_BYTES[flag]) throw new EvidenceError('FILE_UNREADABLE')
      bytes = readFileSync(file)
    } finally {
      closeSync(file)
    }
  } catch {
    throw new EvidenceError('FILE_UNREADABLE')
  }
  const inside = relative(realpathSync(root), real)
  if (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) throw new EvidenceError('FILE_IN_REPOSITORY')
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), sha256: createHash('sha256').update(bytes).digest('hex') }
  } catch {
    throw new EvidenceError('FILE_UNREADABLE')
  }
}

/** The whole output, field by field. Nothing is spread into it, so a new field elsewhere cannot appear here. */
function report(approval: RunApproval, a: Assessment, files: Record<'approval' | 'record' | 'transcript', string>) {
  const { evidence: e, outcome: o } = a
  const release = (r: { rulesetId: string, updateTime: string } | null) => r && { rulesetId: r.rulesetId, updateTime: r.updateTime }
  return {
    decision: a.decision,
    problem: a.problem,
    approvalId: approval.id,
    run: approval.run,
    attempt: approval.attempt,
    variant: approval.source.variant,
    commit: approval.source.commit,
    approvedSha256: e.approved,
    createdRulesetId: e.createdRulesetId,
    activation: release(e.activation),
    before: release(e.before),
    after: release(e.after),
    settled: release(e.settled),
    classifier: {
      case: o.case, reason: o.reason, operation: o.operation, content: o.content, attribution: o.attribution,
      effective: o.effective, incident: o.incident, chk05: o.chk05, next: o.next,
    },
    limits: limitsOf(approval.purpose),
    inputSha256: files,
  }
}

export interface Output { exit: number, out: string, err: string }

export function runEvidence(argv: readonly string[], root: string, env: NodeJS.ProcessEnv): Output {
  // Set only when the whole approval was accepted. Until then nobody knows the purpose, and none is assumed
  let purpose: RunApproval['purpose'] | null = null
  try {
    const names = parseArguments(argv)
    if (env.CI || env.GITHUB_ACTIONS) throw new EvidenceError('CI_REFUSED')
    const [approvalFile, recordFile, transcriptFile] = FLAGS.map(flag => readInput(root, flag, names[flag])) as [ReturnType<typeof readInput>, ReturnType<typeof readInput>, ReturnType<typeof readInput>]
    const approval = parseRunApproval(approvalFile.text)
    purpose = approval.purpose
    const record = parseRunRecord(recordFile.text, approval.source.project)
    // Before the log is read: a run nobody approved is not worth opening it for
    assertAuthorized(approval, record)
    const approved = contentSha256(readApprovedSource(root, approval.source).bytes)
    const transcript = readTranscript(transcriptFile.text, { project: approval.source.project, approved, message: messageOf(approval) })
    const result = assess(approval, record, transcript, approved)
    const body = report(approval, result, { approval: approvalFile.sha256, record: recordFile.sha256, transcript: transcriptFile.sha256 })
    return { exit: EXIT_OF[result.decision], out: JSON.stringify(body, null, 2), err: result.problem ? describeProblem(result.problem) : '' }
  } catch (error) {
    return stopped(error, purpose)
  }
}

export function stopped(error: unknown, purpose: RunApproval['purpose'] | null = null): Output {
  // The git checks have their own codes, as safe to print as these
  const code: ProblemCode | ReturnType<typeof failureCode> = error instanceof EvidenceError ? error.code : error instanceof RulesVerifyError ? failureCode(error) : 'UNEXPECTED'
  const err = error instanceof EvidenceError || error instanceof RulesVerifyError ? error.message : describeProblem('UNEXPECTED')
  const usage = code === 'ARGUMENTS_INVALID'
  const body = { decision: 'stop', problem: code, ...(purpose === 'emergency' ? { limits: limitsOf(purpose) } : {}) }
  return { exit: usage ? EXIT.ARGUMENTS : EXIT.STOP, out: JSON.stringify(body, null, 2), err: usage ? `${err}\n\n${USAGE}` : err }
}
