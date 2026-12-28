/**
 * Reads the debug log of one `firebase deploy --only firestore:rules` (A2-W2).
 *
 * FORMAT UNPROVEN. The line forms come from reading the source of
 * firebase-tools 15.39.0, not from a real deploy. In particular nobody has shown
 * yet that the update answer carries `updateTime`. Until a deploy to a
 * non-production project has been recorded, treat a success here as "agrees with
 * the expected form". Another CLI version is refused.
 *
 * Creating a ruleset and updating the release are two requests with two answers,
 * and are read apart: a created ruleset is not an active one.
 *
 * "Absent from the log" is reported only when the log shows its own end.
 * Everything else that is not known is `unknown`, never `none`.
 *
 * The log can hold an e-mail address, a token or the rules. Nothing of it is
 * ever put in an error, and only checked ids and times leave this module.
 */

import { contentSha256, type ContentSha256 } from '../rulesVerify/content'
import { isRulesetId } from '../rulesVerify/activeRelease'
import { parseUtc } from '../rulesVerify/utcTime'
import { parseStrictJson } from '../audit/strictJson'
import { EvidenceError, type ProblemCode } from './contract'

export const CLI_VERSION = '15.39.0'
const RULES_API = 'https://firebaserules.googleapis.com/v1/'

export interface TranscriptContext {
  project: string
  approved: ContentSha256
  /** `<approval id>.<run>.<attempt>`, given to the CLI as its --message */
  message: string
}

export interface Transcript {
  /** `complete`: the CLI said so. `error`: it ended with an error. `cut`: neither is there. */
  end: 'complete' | 'error' | 'cut'
  firstAt: bigint
  lastAt: bigint
  /** `skipped`: the CLI said it reuses a ruleset. `none`: no create request, or one that was refused. */
  creation: { state: 'created', rulesetId: string } | { state: 'skipped' | 'none' | 'unknown' }
  /**
   * `requestedAt` and `answeredAt` are the times of the log lines of the update
   * request and of the body of its own answer, each cut down to a millisecond.
   */
  activation: { state: 'updated', rulesetId: string, updateTime: string, requestedAt: bigint, answeredAt: bigint } | { state: 'none' | 'unknown' }
}

const fail = (code: ProblemCode): never => {
  throw new EvidenceError(code)
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function json(text: string): Record<string, unknown> {
  let value: unknown
  try {
    value = parseStrictJson(text)
  } catch {
    return fail('TRANSCRIPT_MALFORMED')
  }
  return isRecord(value) ? value : fail('TRANSCRIPT_MALFORMED')
}

interface Entry { level: string, at: bigint | null, text: string }

/**
 * One entry per logged message. A line without a level continues the message
 * above it and is dropped. The CLI's logger ends many info lines with a space.
 * Its times come from `toISOString()`, always with three decimals. Any other
 * precision is not this logger, and the limits in assess.ts would not hold.
 */
function entries(log: string): Entry[] {
  const found: Entry[] = []
  for (const line of log.split('\n')) {
    const match = /^\[(debug|info|warn|error)\] ?(?:\[(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z)\] ?)?(.*)$/.exec(line)
    if (!match) continue
    const at = match[2] === undefined ? null : parseUtc(match[2])
    // Only an empty debug message comes without a time
    if (match[1] === 'debug' && at === null && match[3]!.trim() !== '') fail('TRANSCRIPT_MALFORMED')
    found.push({ level: match[1]!, at, text: match[3]!.trimEnd() })
  }
  return found
}

type Part = 'request' | 'request-body' | 'status' | 'body'
const ORDER: readonly Part[] = ['request', 'request-body', 'status', 'body']
interface Exchange { parts: { part: Part, value: string, at: bigint, index: number }[] }

/** The parts have to be the beginning of the only possible order. How many there are says how far it got. */
function assertOrder(exchange: Exchange): void {
  const parts = exchange.parts.map(p => p.part)
  if (new Set(parts).size !== parts.length) fail('REQUEST_DUPLICATE')
  if (parts.some((part, i) => part !== ORDER[i])) fail('TRANSCRIPT_MALFORMED')
}

const valueOf = (exchange: Exchange, part: Part) => exchange.parts.find(p => p.part === part)

/** `--config` is the bundle's file: absolute, and nothing that could be read as another argument */
function assertCommand(text: string, context: TranscriptContext): void {
  const expected = [
    'deploy', '--only', 'firestore:rules', '--project', context.project, '--config', null,
    '--non-interactive', '--debug', '--message', context.message,
  ]
  // The first two are node and the CLI's own path, which may contain a space
  const given = text.slice(text.search(/ deploy(?: |$)/) + 1).split(' ')
  const same = given.length === expected.length
    && expected.every((want, i) => want === null ? /^\/[\w./+-]+\/firebase\.json$/.test(given[i]!) : given[i] === want)
  if (!same) fail('TRANSCRIPT_COMMAND')
}

const headerOf = (all: Entry[], name: string) => all.filter(e => e.text.startsWith(name)).map(e => e.text.slice(name.length).trim())

export function readTranscript(log: string, context: TranscriptContext): Transcript {
  const all = entries(log)

  // ── which run is this? ──
  const commands = headerOf(all, 'Command:')
  if (commands.length !== 1) fail('TRANSCRIPT_SESSIONS')
  const versions = headerOf(all, 'CLI Version:')
  if (versions.length !== 1 || versions[0] !== CLI_VERSION) fail('TRANSCRIPT_VERSION')
  if (headerOf(all, 'Env Overrides:').length > 0) fail('TRANSCRIPT_OVERRIDES')
  assertCommand(commands[0]!, context)
  // A signed-in user or a token wins over the service account, and the CLI says which it took
  if (all.some(e => e.text.startsWith('> authorizing via ')) || !all.some(e => e.text === 'Running auto auth')) fail('CREDENTIAL_NOT_APPROVED')

  const times = all.flatMap(e => e.at === null ? [] : [e.at])
  if (times.some((at, i) => i > 0 && at < times[i - 1]!)) fail('TRANSCRIPT_TIME')

  // ── the requests ──
  if (all.some(e => e.text.startsWith('*** [apiv2]') || e.text.startsWith('Got a 401 Unauthenticated error'))) fail('REQUEST_RETRIED')
  const root = `${RULES_API}projects/${context.project}`
  const create: Exchange = { parts: [] }
  const update: Exchange = { parts: [] }
  let lastRequest = -1
  for (const [index, entry] of all.entries()) {
    if (!/^(?:>>>|<<<)/.test(entry.text)) continue
    const match = /^(>>>|<<<) \[apiv2\]\[(query|\(partial\)header|body|status)\] ([A-Z]+) (https:\/\/\S+)(?: (.*))?$/.exec(entry.text)
    if (!match || entry.at === null) return fail('TRANSCRIPT_MALFORMED')
    const [, direction, kind, method, url, value = ''] = match as unknown as [string, string, string, string, string, string?]
    lastRequest = index
    if (method === 'POST' && url === `${root}/releases`) fail('RELEASE_FALLBACK')
    const exchange = method === 'POST' && url === `${root}/rulesets` ? create
      : method === 'PATCH' && url === `${root}/releases/cloud.firestore` ? update : null
    if (!exchange) {
      const harmless = method === 'GET'
        || (method === 'POST' && (url === `${root}:test` || url === `https://cloudresourcemanager.googleapis.com/v1/projects/${context.project}:testIamPermissions`))
      if (!harmless) fail('REQUEST_UNEXPECTED')
      continue
    }
    if (kind === '(partial)header') continue
    const part: Part | null = direction === '>>>'
      ? (kind === 'query' ? 'request' : kind === 'body' ? 'request-body' : null)
      : (kind === 'status' ? 'status' : kind === 'body' ? 'body' : null)
    if (!part) return fail('TRANSCRIPT_MALFORMED')
    exchange.parts.push({ part, value, at: entry.at, index })
  }
  assertOrder(create)
  assertOrder(update)
  if (all.some(e => e.text.startsWith('[rules] ruleset update failed') || e.text.startsWith('[rules] created release'))) fail('RELEASE_FALLBACK')

  // ── how did it end? ──
  const after = all.slice(lastRequest + 1)
  const whole = log.endsWith('\n')
  const completions = all.filter(e => e.level === 'info' && /Deploy complete!$/.test(e.text)).length
  const end = whole && completions === 1 && after.some(e => /Deploy complete!$/.test(e.text)) && !all.some(e => e.level === 'error') ? 'complete'
    : whole && completions === 0 && after.some(e => e.level === 'error') ? 'error' : 'cut'
  const ended = end !== 'cut'

  const creation = readCreation(all, create, context, ended)
  const activation = readActivation(all, update, context, ended)
  if (activation.state === 'updated') {
    if (creation.state === 'unknown' || creation.state === 'none') fail('CREATION_UNKNOWN')
    if (creation.state === 'created' && creation.rulesetId !== activation.rulesetId) fail('ACTIVATION_MISMATCH')
    if (create.parts.some(p => p.index > update.parts[0]!.index)) fail('TRANSCRIPT_MALFORMED')
  }
  return { end, firstAt: times[0]!, lastAt: times.at(-1)!, creation, activation }
}

/** `projects/<approved>/rulesets/<id>` as its id, or null */
function rulesetIdOf(name: unknown, project: string): string | null {
  const prefix = `projects/${project}/rulesets/`
  if (typeof name !== 'string' || !name.startsWith(prefix)) return null
  const id = name.slice(prefix.length)
  return isRulesetId(id) ? id : null
}

/** What the CLI says in its own words, next to the answer it got */
const said = (all: Entry[], prefix: string) => all.filter(e => e.level === 'debug' && e.text.startsWith(prefix)).map(e => e.text.slice(prefix.length))

function readCreation(all: Entry[], create: Exchange, context: TranscriptContext, ended: boolean): Transcript['creation'] {
  const skips = all.filter(e => e.level === 'info' && /latest version of \S+ already up to date, skipping upload\.\.\.$/.test(e.text)).length
  const names = said(all, '[rules] created ruleset ')
  const status = valueOf(create, 'status')?.value
  const body = valueOf(create, 'body')?.value

  if (create.parts.length === 0) {
    if (names.length > 0 || skips > 1) return fail('TRANSCRIPT_MALFORMED')
    return { state: skips === 1 ? 'skipped' : ended ? 'none' : 'unknown' }
  }
  if (skips > 0) return fail('TRANSCRIPT_MALFORMED')
  if (status !== '200') {
    if (names.length > 0) return fail('TRANSCRIPT_MALFORMED')
    // A refusal is an answer. A server error or no answer at all is not.
    return { state: ended && status !== undefined && /^4\d\d$/.test(status) ? 'none' : 'unknown' }
  }
  if (body === undefined) return { state: 'unknown' }
  const answer = json(body)
  const rulesetId = rulesetIdOf(answer.name, context.project)
  if (rulesetId === null || names.length !== 1 || names[0] !== answer.name) return fail('CREATION_UNKNOWN')
  if (answer.source !== undefined) {
    const files = isRecord(answer.source) ? answer.source.files : null
    const file: unknown = Array.isArray(files) && files.length === 1 ? files[0] : null
    const content = isRecord(file) ? file.content : null
    if (typeof content !== 'string' || contentSha256(Buffer.from(content, 'utf8')) !== context.approved) return fail('CREATED_SOURCE_MISMATCH')
  }
  return { state: 'created', rulesetId }
}

function readActivation(all: Entry[], update: Exchange, context: TranscriptContext, ended: boolean): Transcript['activation'] {
  const releaseName = `projects/${context.project}/releases/cloud.firestore`
  const announced = said(all, '[rules] releasing ')
  const confirmed = said(all, '[rules] updated release ')
  if (update.parts.length === 0) {
    if (confirmed.length > 0) return fail('TRANSCRIPT_MALFORMED')
    // Announced and not sent: the log is missing something
    return { state: ended && announced.length === 0 ? 'none' : 'unknown' }
  }
  const [request, requestBody, status, body] = ORDER.map(part => valueOf(update, part))
  if (!request || !requestBody || status?.value !== '200' || !body) return { state: 'unknown' }

  const asked = json(requestBody.value).release
  const answer = json(body.value)
  if (!isRecord(asked)) return fail('TRANSCRIPT_MALFORMED')
  const rulesetId = rulesetIdOf(answer.rulesetName, context.project)
  if (rulesetId === null || typeof answer.name !== 'string' || typeof answer.updateTime !== 'string' || parseUtc(answer.updateTime) === null) {
    return fail('ACTIVATION_INCOMPLETE')
  }
  const agree = answer.name === releaseName && asked.name === releaseName && asked.rulesetName === answer.rulesetName
    && announced.length === 1 && announced[0] === `cloud.firestore with ruleset ${answer.rulesetName as string}`
    && confirmed.length === 1 && confirmed[0] === releaseName
  if (!agree) return fail('ACTIVATION_MISMATCH')
  return { state: 'updated', rulesetId, updateTime: answer.updateTime, requestedAt: request.at, answeredAt: body.at }
}
