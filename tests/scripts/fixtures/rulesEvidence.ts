/**
 * Synthetic files for the rules:evidence tests (Phase 12, A2-W2). Every id, time
 * and hash is made up. The log lines follow the source of firebase-tools
 * 15.39.0 and the output of its own logger; none comes from a deploy.
 */

import { contentSha256 } from '../../../scripts/rulesVerify/content'
import type { Approval } from '../../../scripts/rulesVerify/contract'
import { PROJECT, TEXT } from './rulesRepo'

export const RULES = 'https://firebaserules.googleapis.com/v1'
export const RELEASE = `projects/${PROJECT}/releases/cloud.firestore`
export const sha = (text: string) => contentSha256(Buffer.from(text))
export const ID = { old: 'aaaa-old', created: 'bbbb-created', reused: 'cccc-reused' }
export const named = (id: string) => `projects/${PROJECT}/rulesets/${id}`
export const CONFIG = '/tmp/rules-bundle-x/firebase.json'
export const MESSAGE = 'REL-1-0001.run-a.1'

/** The moment the release moved, with nanoseconds: between the update request (.250Z) and its answer (.280Z) */
export const MOVED = '2030-01-01T10:01:01.270500001Z'

export const approvalFile = (source: Approval, over: Record<string, unknown> = {}) => ({
  id: 'REL-1-0001', purpose: source.variant === 'R-new' ? 'normal' : 'emergency',
  project: source.project, database: source.database, variant: source.variant, commit: source.commit, tree: source.tree, blob: source.blob,
  run: 'run-a', attempt: 1, validFrom: '2030-01-01T09:00:00Z', validUntil: '2030-01-01T12:00:00Z',
  emergency: source.variant === 'R-new' ? [sha(TEXT['ER-1']), sha(TEXT['ER-2'])] : [],
  ...over,
})

export const reading = (id: string, updateTime: string, text: string, readAt: string, releaseName = RELEASE) =>
  ({ releaseName, rulesetId: id, updateTime, contentSha256: sha(text), readAt })

const OLD = ['2029-12-01T00:00:00.123456789Z', 'the rules before\n'] as const
export const P0 = reading(ID.old, OLD[0], OLD[1], '2030-01-01T10:00:00Z')

export function recordFile(text: string, over: Record<string, unknown> = {}, id = ID.created, updated = MOVED) {
  return {
    approvalId: 'REL-1-0001', run: 'run-a', attempt: 1,
    startedAt: '2030-01-01T10:01:00Z', endedAt: '2030-01-01T10:01:10Z', exitCode: 0, clockSynchronized: true,
    freeze: { startedAt: '2030-01-01T09:30:00Z', confirmedAt: '2030-01-01T10:30:00Z', otherChanges: 0 },
    credential: { setting: 'GOOGLE_APPLICATION_CREDENTIALS', settingsPresent: 1, project: PROJECT },
    before: P0,
    after: reading(id, updated, text, '2030-01-01T10:02:00Z'),
    settled: reading(id, updated, text, '2030-01-01T10:12:00Z'),
    functional: { result: 'passed', checkedAt: '2030-01-01T10:13:00Z' },
    ...over,
  }
}

/** Lines are timed one after another; a test can replace, drop or repeat any of them */
export interface LogOptions {
  creation?: 'created' | 'skipped' | 'none'
  update?: boolean
  id?: string
  updateTime?: string | null
  end?: 'complete' | 'error' | 'cut'
  /** Ruleset source in the create answer; undefined leaves it out */
  source?: string
  message?: string
  project?: string
  /** Time zero of the log. The update request is at +250 ms, the body of its answer at +280 ms. */
  start?: string
}

export function logLines(o: LogOptions = {}): string[] {
  const project = o.project ?? PROJECT
  const id = o.id ?? (o.creation === 'skipped' ? ID.reused : ID.created)
  const ruleset = `projects/${project}/rulesets/${id}`
  const release = `projects/${project}/releases/cloud.firestore`
  const at = (ms: number) => new Date(Date.parse(o.start ?? '2030-01-01T10:01:01.000Z') + ms).toISOString()
  let clock = 0
  const debug = (text: string, ms = 10) => `[debug] [${at(clock += ms)}] ${text}`
  const http = (method: string, url: string, body: string | null, status: number, answer: string) => [
    debug(`>>> [apiv2][query] ${method} ${url} [none]`),
    ...(body === null ? [] : [debug(`>>> [apiv2][body] ${method} ${url} ${body}`)]),
    debug(`<<< [apiv2][status] ${method} ${url} ${status}`),
    debug(`<<< [apiv2][body] ${method} ${url} ${answer}`),
  ]
  const creation = o.creation ?? 'created'
  return [
    debug('----------------------------------------------------------------------'),
    debug(`Command:       /usr/local/bin/node /opt/my tools/firebase deploy --only firestore:rules --project ${project} --config ${CONFIG} --non-interactive --debug --message ${o.message ?? MESSAGE}`),
    debug('CLI Version:   15.39.0'),
    debug('Platform:      linux'),
    debug('Time:          Tue Jan 01 2030 10:01:01 GMT+0000'),
    debug('----------------------------------------------------------------------'),
    '[debug] ',
    debug('Running auto auth'),
    ...http('POST', `https://cloudresourcemanager.googleapis.com/v1/projects/${project}:testIamPermissions`, '{"permissions":[]}', 200, '{}'),
    '[info] ',
    `[info] === Deploying to '${project}'...`,
    '[info] i  firestore: checking firestore.rules for compilation errors... ',
    ...http('POST', `${RULES}/projects/${project}:test`, '[omitted]', 200, '{}'),
    ...http('GET', `${RULES}/projects/${project}/releases`, null, 200, '{"releases":[]}'),
    ...(creation === 'created'
      ? [
          '[info] i  firestore: uploading rules firestore.rules... ',
          ...http('POST', `${RULES}/projects/${project}/rulesets`, '[omitted]', 200, JSON.stringify({
            name: ruleset, ...(o.source === undefined ? {} : { source: { files: [{ name: 'firestore.rules', content: o.source }] } }), createTime: at(clock),
          })),
          debug(`[rules] created ruleset ${ruleset}`),
        ]
      : creation === 'skipped' ? ['[info] i  firestore: latest version of firestore.rules already up to date, skipping upload... '] : []),
    ...(o.update === false
      ? []
      : [
          // At the same time whether or not a ruleset was created before it
          debug(`[rules] releasing cloud.firestore with ruleset ${ruleset}`, 240 - clock),
          ...http('PATCH', `${RULES}/${release}`, JSON.stringify({ release: { name: release, rulesetName: ruleset } }), 200, JSON.stringify({
            name: release, rulesetName: ruleset, createTime: '2029-01-01T00:00:00Z', ...(o.updateTime === null ? {} : { updateTime: o.updateTime ?? MOVED }),
          })),
          debug(`[rules] updated release ${release}`),
          '[info] ✔  firestore: released rules firestore.rules to cloud.firestore ',
        ]),
    ...(o.end === 'cut' ? [] : o.end === 'error' ? ['[error] ', '[error] Error: something'] : ['[info] ', '[info] ✔  Deploy complete! ', '[info] ']),
  ]
}

export const logFile = (o: LogOptions = {}) => `${logLines(o).join('\n')}\n`
