/**
 * `rules:containment` from its arguments to its output (ER-EV-2). Offline: files in, one JSON object out.
 * Never prints what a file says beyond ids, hashes, times and codes, also when it fails.
 */

import { runEvidence, type Output } from '../rulesEvidence/run'
import { assessContainment, sha256, type RulesAnswer } from './assess'
import { EXIT } from './contract'
import { readOnce } from './inputs'

const NOTES = ['--approval-sha256', '--approvals-sha256'] as const
const FILES = ['--targets', '--approval', '--approvals', '--record', '--rules-approval', '--rules-record', '--transcript'] as const
const FLAGS = [...NOTES, ...FILES]
type Flag = typeof FLAGS[number]
type FileFlag = typeof FILES[number]
const MAX_BYTES = 64 * 1024
const MAX_LOG_BYTES = 8 * 1024 * 1024

export const USAGE = `Usage:
  npm run rules:containment -- --approval-sha256 <SHA-256> --approvals-sha256 <SHA-256> \\
    --targets <FILE> --approval <FILE> --approvals <FILE> --record <FILE> \\
    --rules-approval <FILE> --rules-record <FILE> --transcript <FILE>

Offline. Run it in a clean checkout of the approved commit; keep the files outside it.`

export const stopped = (problem: string, exit: number = EXIT.stop): Output =>
  ({ exit, out: JSON.stringify({ decision: 'stop', problem }, null, 2), err: exit === EXIT.arguments ? USAGE : '' })

function parseArguments(argv: readonly string[]): Record<Flag, string> | null {
  const given = new Map<string, string>()
  for (let i = 0; i < argv.length; i += 2) {
    const [name, value] = [argv[i]!, argv[i + 1]]
    if (!(FLAGS as readonly string[]).includes(name) || given.has(name) || !value || value.startsWith('--')) return null
    given.set(name, value)
  }
  if (given.size !== FLAGS.length || !NOTES.every(n => /^[0-9a-f]{64}$/.test(given.get(n)!))) return null
  return Object.fromEntries(given) as Record<Flag, string>
}

export function runContainment(argv: readonly string[], root: string, env: NodeJS.ProcessEnv, now: bigint, evidence: typeof runEvidence = runEvidence): Output {
  const given = parseArguments(argv)
  if (!given) return stopped('ARGUMENTS_INVALID', EXIT.arguments)
  if (env.CI || env.GITHUB_ACTIONS) return stopped('CI_REFUSED')
  const text = {} as Record<FileFlag, string>
  const hash = {} as Record<FileFlag, string>
  const seen = new Set<string>()
  try {
    for (const flag of FILES) {
      const file = readOnce(given[flag], flag === '--transcript' ? MAX_LOG_BYTES : MAX_BYTES, root)
      if (seen.has(file.id)) return stopped('SAME_FILE_TWICE')
      seen.add(file.id)
      hash[flag] = sha256(file.bytes)
      text[flag] = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(file.bytes)
    }
  } catch {
    return stopped('FILE_REFUSED')
  }
  // That tool opens its three files itself. Its hashes say whether it saw the bytes read above
  let rules: { exit: number, json: RulesAnswer }
  try {
    const got = evidence(['--approval', given['--rules-approval'], '--record', given['--rules-record'], '--transcript', given['--transcript']], root, env)
    rules = { exit: got.exit, json: JSON.parse(got.out) as RulesAnswer }
  } catch {
    return stopped('RULES_EVIDENCE_FAILED')
  }
  if (rules.exit === 10 && rules.json.inputSha256?.transcript !== hash['--transcript']) return stopped('RULES_FILES_MISMATCH')
  const { exit, ...out } = assessContainment({
    targets: text['--targets'], approval: text['--approval'], approvals: text['--approvals'], record: text['--record'],
    rulesApproval: text['--rules-approval'], rulesRecord: text['--rules-record'], rules,
    approvalSha256: given['--approval-sha256'], approvalsSha256: given['--approvals-sha256'], now,
  })
  return { exit, out: JSON.stringify(out, null, 2), err: '' }
}
