/**
 * `rules:evidence` as a process (Phase 12, A2-W2), in a throwaway repository with
 * a copy of the scripts. loopbackOnly.mjs logs every connection and lookup and
 * refuses all that leave this machine; there must be none at all.
 */
import { spawnSync } from 'node:child_process'
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { approvalFile, ID, logFile, logLines, MOVED, recordFile, sha } from './fixtures/rulesEvidence'
import { PROJECT, RulesRepo, TEXT } from './fixtures/rulesRepo'
import type { Variant } from '../../scripts/rulesVerify/contract'

const ROOT = resolve(import.meta.dirname, '../..')
const PRELOAD = resolve(import.meta.dirname, 'fixtures/loopbackOnly.mjs')
const ENTRY = 'scripts/assess-rules-deploy.mjs'
const SECRET = 'SENTINEL-ya29.secret'
const LIMITS = ['LOG_FORMAT_UNPROVEN', 'FILES_NOT_SIGNED']
let repo: RulesRepo
let runs = 0

beforeAll(() => {
  repo = new RulesRepo({
    'firestore.rules': TEXT['R-new'],
    // Stand-ins. The real files go through the tools in tests/config/emergencyRules.test.ts
    'rules/emergency/er-1.rules': TEXT['ER-1'],
    'rules/emergency/er-2.rules': TEXT['ER-2'],
    '.gitignore': 'node_modules\n*.log\n',
    'package.json': readFileSync(join(ROOT, 'package.json')),
    [ENTRY]: readFileSync(join(ROOT, ENTRY)),
  })
  for (const part of ['rulesVerify', 'rulesEvidence', 'audit']) cpSync(join(ROOT, 'scripts', part), join(repo.root, 'scripts', part), { recursive: true })
  repo.commit('scripts')
  symlinkSync(join(ROOT, 'node_modules'), join(repo.root, 'node_modules'))
})
afterAll(() => repo.remove())

interface Files { approval?: string, record?: string, log?: string | Buffer }
function cli(files: Files = {}, o: { variant?: Variant, env?: Record<string, string>, dir?: string, argv?: string[] } = {}) {
  const variant = o.variant ?? 'R-new'
  const dir = o.dir ?? join(repo.base, `run-${++runs}`)
  mkdirSync(dir, { recursive: true })
  const paths = ['approval.json', 'record.json', 'debug.log'].map(name => join(dir, name)) as [string, string, string]
  writeFileSync(paths[0], files.approval ?? JSON.stringify(approvalFile(repo.approval(variant))))
  writeFileSync(paths[1], files.record ?? JSON.stringify(recordFile(TEXT[variant])))
  writeFileSync(paths[2], files.log ?? logFile())
  const connections = join(repo.base, `connections-${runs}`)
  writeFileSync(connections, '')
  const r = spawnSync(process.execPath, ['--import', PRELOAD, '--import', 'tsx', ENTRY, ...(o.argv ?? ['--approval', paths[0], '--record', paths[1], '--transcript', paths[2]])], {
    cwd: repo.root, env: { PATH: process.env.PATH ?? '', HOME: dir, TMPDIR: dir, CONNECT_LOG: connections, ...o.env }, encoding: 'utf8', timeout: 60_000,
  })
  expect(readFileSync(connections, 'utf8')).toBe('')
  expect(r.status).not.toBe(0)
  return { exit: r.status, json: JSON.parse(r.stdout) as Record<string, unknown>, err: r.stderr, all: r.stdout + r.stderr, dir }
}

describe('rules:evidence', () => {
  it.each(['R-new', 'ER-1', 'ER-2'] as const)('%s: complete evidence exits 10 and prints the listed fields only', (variant) => {
    const r = cli({}, { variant })
    expect(r.exit).toBe(10)
    expect(r.err).toBe('')
    const release = { rulesetId: ID.created, updateTime: MOVED }
    expect(r.json).toEqual({
      decision: 'owner-decision', problem: null, approvalId: 'REL-1-0001', run: 'run-a', attempt: 1, variant,
      commit: repo.approval().commit, approvedSha256: sha(TEXT[variant]), createdRulesetId: ID.created,
      activation: release, before: expect.objectContaining({ rulesetId: ID.old }), after: release, settled: release,
      classifier: { case: 'A', reason: null, operation: 'succeeded', content: 'match', attribution: 'verified', effective: 'approved', incident: false, chk05: 'PASS', next: 'next-gate' },
      limits: variant === 'R-new' ? LIMITS : [...LIMITS, 'CONTAINMENT_NOT_ASSESSED'],
      inputSha256: { approval: expect.stringMatching(/^[0-9a-f]{64}$/), record: expect.stringMatching(/^[0-9a-f]{64}$/), transcript: expect.stringMatching(/^[0-9a-f]{64}$/) },
    })
    // Nothing is written next to the inputs, and no copy of the log stays behind
    expect(readdirSync(r.dir).filter(n => !n.startsWith('tsx-')).sort()).toEqual(['approval.json', 'debug.log', 'record.json'])
  })

  it('open checks exit 11, a stop after classification 12 with its case', () => {
    const open = cli({ record: JSON.stringify(recordFile(TEXT['R-new'], { settled: null, functional: { result: 'not-run', checkedAt: null } })) })
    expect([open.exit, open.json.decision, open.json.settled]).toEqual([11, 'complete-checks', null])
    const stop = cli({ record: JSON.stringify(recordFile(TEXT['R-new'], { clockSynchronized: false })) })
    expect([stop.exit, stop.json.problem]).toEqual([12, 'CLASSIFIED_STOP'])
  })

  it.each(['2030-01-01T10:01:09Z', '2030-01-01T10:01:02.500000001Z'])('CR-577-01: an updateTime after the logged answer, %s, exits 12 with the code alone', (time) => {
    const r = cli({ log: logFile({ updateTime: time }), record: JSON.stringify(recordFile(TEXT['R-new'], {}, ID.created, time)) })
    expect(r.json).toEqual({ decision: 'stop', problem: 'ACTIVATION_AFTER_ANSWER' })
    expect(r.exit).toBe(12)
  })

  it('a secret anywhere in the log or in a refused file is never printed', () => {
    const lines = logLines()
    const noisy = [...lines.slice(0, 7), `${lines[5]!.slice(0, 35)}${SECRET}`, SECRET, `[info] ${SECRET}`, `[warn] ${SECRET}`, ...lines.slice(7)]
    const accepted = cli({ log: `${noisy.join('\n')}\n` })
    expect(accepted.exit).toBe(10)
    const refused = [
      cli({ log: `${SECRET}\n` }),
      cli({ log: logFile().replace('15.39.0', SECRET) }),
      cli({ log: logFile({ updateTime: SECRET }) }),
      cli({ log: logFile({ message: SECRET }) }),
      cli({ approval: SECRET }),
      cli({ record: JSON.stringify(recordFile(TEXT['R-new'], { [SECRET]: SECRET })) }),
      cli({}, { argv: ['--approval', SECRET, '--record', SECRET, '--transcript', SECRET] }),
      cli({}, { argv: [SECRET, SECRET] }),
    ]
    for (const r of refused) {
      expect(Object.keys(r.json)).toEqual(['decision', 'problem'])
      expect(r.json.decision).toBe('stop')
    }
    for (const r of [accepted, ...refused]) expect(r.all).not.toContain('SENTINEL')
  })

  it.each([
    ['no arguments', []],
    ['a missing one', ['--approval', 'a', '--record', 'b']],
    ['a repeated one', ['--approval', 'a', '--record', 'b', '--transcript', 'c', '--approval', 'd']],
    ['an unknown one', ['--approval', 'a', '--record', 'b', '--force', 'c']],
  ])('%s: exit 2 with the usage', (_, argv) => {
    const r = cli({}, { argv })
    expect(r.exit).toBe(2)
    expect(r.err).toContain('Usage:')
  })

  it.each([['CI', 'true'], ['GITHUB_ACTIONS', 'true']])('refuses to run with %s set, before it opens a file', (name, value) => {
    expect(cli({}, { env: { [name]: value } }).json.problem).toBe('CI_REFUSED')
  })

  it('refuses inputs inside the repository, also through a link, and also ignored ones', () => {
    // node_modules is ignored by git, so the clean-checkout check alone would not see it
    const inside = join(repo.root, 'evidence')
    const direct = cli({}, { dir: inside })
    expect(direct.json.problem).toBe('FILE_IN_REPOSITORY')
    const link = join(repo.base, 'link')
    symlinkSync(inside, link)
    expect(cli({}, { dir: link }).json.problem).toBe('FILE_IN_REPOSITORY')
    repo.git('clean', '-fdq', 'evidence')
  })

  it('refuses a directory, an empty file, bad UTF-8 and a file that is too large', () => {
    expect(cli({}, { argv: ['--approval', repo.base, '--record', repo.base, '--transcript', repo.base] }).json.problem).toBe('FILE_UNREADABLE')
    for (const log of ['', Buffer.from([0x5B, 0xFF, 0x0A]), Buffer.alloc(8 * 1024 * 1024 + 1, 0x20)]) expect(cli({ log }).json.problem).toBe('FILE_UNREADABLE')
  })

  it('the approved source comes from git: another blob, commit or a changed file stops', () => {
    const at = (over: Record<string, unknown>) => cli({ approval: JSON.stringify(approvalFile(repo.approval(), over)) }).json.problem
    expect(at({ blob: 'a'.repeat(40) })).toBe('BLOB_MISMATCH')
    expect(at({ commit: 'a'.repeat(40) })).toBe('COMMIT_MISMATCH')
    expect(at({ tree: 'a'.repeat(40) })).toBe('TREE_MISMATCH')
    expect(at({ project: 'demo-other-project' })).toBe('RELEASE_NAME_MISMATCH')
    writeFileSync(join(repo.root, 'firestore.rules'), 'changed\n')
    try {
      expect(at({})).toBe('WORKTREE_DIRTY')
    } finally {
      writeFileSync(join(repo.root, 'firestore.rules'), TEXT['R-new'])
    }
  })
})

describe('ER-EV-1: an emergency result says that containment was not assessed', () => {
  const EMERGENCY = [...LIMITS, 'CONTAINMENT_NOT_ASSESSED']
  const open = { settled: null, functional: { result: 'not-run', checkedAt: null } }
  /** name, exit, decision, problem, the files, whether it was classified */
  const paths: [string, number, string, string | null, (v: Variant) => Files, boolean][] = [
    ['verified', 10, 'owner-decision', null, () => ({}), true],
    ['CLI failed after the activation', 10, 'owner-decision', null, v => ({ record: JSON.stringify(recordFile(TEXT[v], { exitCode: 1 })), log: logFile({ end: 'error' }) }), true],
    ['checks open', 11, 'complete-checks', null, v => ({ record: JSON.stringify(recordFile(TEXT[v], open)) }), true],
    ['stopped by the classifier', 12, 'stop', 'CLASSIFIED_STOP', v => ({ record: JSON.stringify(recordFile(TEXT[v], { clockSynchronized: false })) }), true],
    ['record missing a field', 12, 'stop', 'RECORD_INVALID', v => ({ record: JSON.stringify(recordFile(TEXT[v], { freeze: undefined })) }), false],
    ['another run', 12, 'stop', 'RUN_NOT_APPROVED', v => ({ record: JSON.stringify(recordFile(TEXT[v], { run: 'run-b' })) }), false],
    ['another blob', 12, 'stop', 'BLOB_MISMATCH', v => ({ approval: JSON.stringify(approvalFile(repo.approval(v), { blob: 'a'.repeat(40) })) }), false],
    ['log cut', 12, 'stop', 'TRANSCRIPT_INCOMPLETE', () => ({ log: logFile({ end: 'cut' }) }), false],
    ['log without the update answer', 12, 'stop', 'ACTIVATION_UNKNOWN', () => ({ log: logFile({ update: false }) }), false],
  ]

  it.each(paths)('%s: the limit is added once for ER-1 and ER-2, and nothing else differs from R-new', (_, exit, decision, problem, files, classified) => {
    const normal = cli(files('R-new'))
    expect([normal.exit, normal.json.decision, normal.json.problem]).toEqual([exit, decision, problem])
    // As before this limit existed: a stop before classification has two fields
    if (classified) expect(normal.json.limits).toEqual(LIMITS)
    else expect(normal.json).toEqual({ decision, problem })
    for (const variant of ['ER-1', 'ER-2'] as const) {
      const r = cli(files(variant), { variant })
      expect(r.json.limits).toEqual(EMERGENCY)
      expect([r.exit, r.err]).toEqual([normal.exit, normal.err])
      expect(Object.keys(r.json)).toEqual(classified ? Object.keys(normal.json) : ['decision', 'problem', 'limits'])
      expect(r.json).toMatchObject({ decision, problem })
      expect(r.json.classifier).toEqual(normal.json.classifier)
    }
  })

  it.each([
    ['ER-2 called normal', 'ER-2', { purpose: 'normal' }, 'PURPOSE_MISMATCH'],
    ['ER-1 called normal', 'ER-1', { purpose: 'normal' }, 'PURPOSE_MISMATCH'],
    ['R-new called an emergency', 'R-new', { purpose: 'emergency' }, 'PURPOSE_MISMATCH'],
    ['a purpose that does not exist', 'ER-2', { purpose: 'Emergency' }, 'APPROVAL_INVALID'],
    ['no purpose', 'ER-2', { purpose: undefined }, 'APPROVAL_INVALID'],
    ['a variant that does not exist', 'ER-2', { variant: 'ER-3' }, 'APPROVAL_INVALID'],
    ['an extra field', 'ER-2', { containment: 'full' }, 'APPROVAL_INVALID'],
  ] as const)('%s: refused with the code alone, no purpose is guessed', (_, variant, over, problem) => {
    const r = cli({ approval: JSON.stringify(approvalFile(repo.approval(variant), over)) }, { variant })
    expect([r.exit, r.json]).toEqual([12, { decision: 'stop', problem }])
  })

  it('a stop before the approval is read has the code alone, also for an emergency', () => {
    const variant = 'ER-2'
    expect(cli({ log: '' }, { variant }).json).toEqual({ decision: 'stop', problem: 'FILE_UNREADABLE' })
    expect(cli({}, { variant, env: { CI: 'true' } }).json).toEqual({ decision: 'stop', problem: 'CI_REFUSED' })
    const usage = cli({}, { variant, argv: [] })
    expect([usage.exit, usage.json]).toEqual([2, { decision: 'stop', problem: 'ARGUMENTS_INVALID' }])
  })

  it('no secret in an emergency result, and no word of a containment that succeeded', () => {
    const files: Files[] = [{}, { log: `${SECRET}\n` }, { log: logFile({ message: SECRET }) }, { record: JSON.stringify(recordFile(TEXT['ER-2'], { [SECRET]: SECRET })) }]
    for (const f of files) {
      const r = cli(f, { variant: 'ER-2', env: { GOOGLE_APPLICATION_CREDENTIALS: `/nowhere/${SECRET}` } })
      expect(r.json.limits).toEqual(EMERGENCY)
      expect(r.all).not.toContain('SENTINEL')
      expect(r.all.replace('CONTAINMENT_NOT_ASSESSED', '')).not.toMatch(/contain(?:ed|ment)|\bT2\b/i)
    }
  })
})

describe('the code itself', () => {
  const files = readdirSync(join(ROOT, 'scripts/rulesEvidence')).map(name => [name, readFileSync(join(ROOT, 'scripts/rulesEvidence', name), 'utf8')] as const)
  it.each([...files, ['entry', readFileSync(join(ROOT, ENTRY), 'utf8')] as const])('%s imports nothing that can reach a network, a credential or another program', (_, text) => {
    const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*'([^']+)'/g)].map(m => m[1]!)
    const allowed = /^(?:node:(?:fs|path|crypto)|\.\.?\/(?:rulesVerify\/(?:activeRelease|content|contract|deployOutcome|gitSource|utcTime)|audit\/strictJson|rulesEvidence\/run|assess|contract|inputs|run|transcript))$/
    expect(imports.filter(name => !allowed.test(name))).toEqual([])
    expect(text).not.toMatch(/\bfetch\(|require\(|GOOGLE_SERVICE_ACCOUNT_KEY|child_process/)
  })
  it('no workflow runs it', () => {
    const dir = join(ROOT, '.github/workflows')
    for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name), 'utf8')).not.toMatch(/rules:evidence|assess-rules-deploy/)
  })
  it('the project of the fixtures is a demo project', () => expect(PROJECT).toMatch(/^demo-/))
})
