/**
 * The emergency rules files stay out of every normal deploy, and the tools that
 * would be used for an approved one accept these files and tell them apart.
 *
 * No emulator and no network. What the rules allow is tested on the emulator in
 * tests/rules/emergency*.rules.test.ts; requirements: docs/REFERENCE/emergency-rules.md.
 */

import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { RulesApi } from '../../scripts/rulesVerify/activeRelease'
import { withRulesBundle } from '../../scripts/rulesVerify/bundle'
import { assertRulesSource, contentSha256 } from '../../scripts/rulesVerify/content'
import { VARIANTS, type Approval, type Variant } from '../../scripts/rulesVerify/contract'
import { readApprovedSource } from '../../scripts/rulesVerify/gitSource'
import { runVerify } from '../../scripts/rulesVerify/run'
import { assess, messageOf } from '../../scripts/rulesEvidence/assess'
import { parseRunApproval, parseRunRecord } from '../../scripts/rulesEvidence/inputs'
import { runEvidence } from '../../scripts/rulesEvidence/run'
import { readTranscript } from '../../scripts/rulesEvidence/transcript'
import { approvalFile, ID, logFile, MOVED, P0, reading, recordFile } from '../scripts/fixtures/rulesEvidence'
import { argvOf, PROJECT, RulesRepo } from '../scripts/fixtures/rulesRepo'

const ROOT = resolve(__dirname, '../..')
const read = (path: string) => readFileSync(join(ROOT, path))
const FILES = Object.fromEntries((Object.keys(VARIANTS) as Variant[]).map(v => [v, read(VARIANTS[v])])) as Record<Variant, Buffer>
const text = (v: Variant) => FILES[v].toString('utf8')
const code = (v: Variant) => text(v).replace(/\/\/.*$/gm, '')
const EMERGENCY = ['ER-1', 'ER-2'] as const

describe('the files', () => {
  it('are the only two, where the rules tools look for them', () => {
    expect(readdirSync(join(ROOT, 'rules'), { recursive: true, withFileTypes: true }).filter(e => !e.isDirectory()).map(e => relative(ROOT, join(e.parentPath, e.name))).sort())
      .toEqual([VARIANTS['ER-1'], VARIANTS['ER-2']])
  })

  it.each(EMERGENCY)('%s has the exact form the rules tools demand', variant => assertRulesSource(FILES[variant]))

  it('are regular files in git, not links or executables', () => {
    const listed = execFileSync('git', ['ls-files', '--stage', '--', 'rules'], { cwd: ROOT, encoding: 'utf8' }).trim().split('\n')
    expect(listed.map(l => l.split(/\s+/)[0])).toEqual(['100644', '100644'])
  })

  it('three variants, three contents', () => {
    expect(new Set(Object.values(FILES).map(contentSha256)).size).toBe(3)
  })

  it.each(EMERGENCY)('%s names itself, says that it is not in normal use and that the Admin SDK is not covered', (variant) => {
    expect(text(variant)).toContain(`// ${variant}: `)
    expect(text(variant)).toContain('EMERGENCY RULES, not the rules in normal use.')
    expect(text(variant)).toContain('Rules do not apply to the Admin SDK.')
    for (const other of EMERGENCY) if (other !== variant) expect(text(variant)).not.toContain(other)
  })

  it.each(EMERGENCY)('%s has one block per collection, no wildcard over collections, and no open condition', (variant) => {
    const blocks = [...code(variant).matchAll(/match \/([^\s{]*\{?\w*)/g)].map(m => m[1])
    expect(new Set(blocks).size).toBe(blocks.length)
    expect(code(variant)).not.toMatch(/=\*\*|if true|allow [\w, ]+;/)
  })
})

describe('no normal deploy can pick them', () => {
  it('firebase.json and firebase.emulator.json name firestore.rules and nothing else for Firestore', () => {
    for (const path of ['firebase.json', 'firebase.emulator.json']) {
      expect(JSON.parse(read(path).toString()).firestore).toEqual({ rules: 'firestore.rules' })
    }
  })

  it('there is no other Firebase configuration in the repository', () => {
    const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0')
    expect(tracked.filter(p => /(^|\/)firebase[^/]*\.json$/.test(p)).sort()).toEqual(['firebase.emulator.json', 'firebase.json'])
    expect(tracked.filter(p => p.endsWith('.rules')).sort()).toEqual(['firestore.rules', VARIANTS['ER-1'], VARIANTS['ER-2']])
  })

  const NAMED = /rules\/emergency|er-[12]\.rules|\bER-[12]\b/
  it('no workflow, npm script or build configuration names them, and no workflow deploys rules', () => {
    const workflows = readdirSync(join(ROOT, '.github/workflows')).map(f => `.github/workflows/${f}`)
    expect(workflows.length).toBeGreaterThan(2)
    for (const path of [...workflows, 'package.json', '.firebaserc', 'nuxt.config.ts']) expect(read(path).toString(), path).not.toMatch(NAMED)
    for (const path of workflows) expect(read(path).toString().replace(/#.*$/gm, ''), path).not.toMatch(/--only[ =]\S*firestore(?!.*demo-)/)
  })

  it('among the scripts only the rules tools know them, and they take the variant from an argument', () => {
    const scripts = readdirSync(join(ROOT, 'scripts'), { recursive: true, withFileTypes: true }).filter(e => e.isFile()).map(e => relative(ROOT, join(e.parentPath, e.name)))
    const naming = scripts.filter(path => NAMED.test(read(path).toString()))
    expect(naming.length).toBeGreaterThan(0)
    // rulesContainment only weighs the evidence of a deploy; its own tests show that it starts nothing
    expect(naming.filter(path => !/^scripts\/rules(Verify|Evidence|Containment)\//.test(path))).toEqual([])
    for (const dir of ['app', 'server', 'shared', 'public']) {
      const files = readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true }).filter(e => e.isFile() && /\.(ts|vue|mjs|js|json|html)$/.test(e.name))
      expect(files.filter(e => NAMED.test(readFileSync(join(e.parentPath, e.name), 'utf8'))).map(e => e.name)).toEqual([])
    }
  })
})

describe('the rules tools with the real files', () => {
  let repo: RulesRepo
  beforeAll(() => {
    repo = new RulesRepo(Object.fromEntries((Object.keys(VARIANTS) as Variant[]).map(v => [VARIANTS[v], FILES[v]])))
  })
  afterAll(() => repo.remove())

  const variants = Object.keys(VARIANTS) as Variant[]
  const pairs = variants.flatMap(a => variants.filter(b => b !== a).map(b => [a, b] as const))

  /** `rules:verify` with a Rules API that says `active` is live. Nothing is contacted */
  async function verify(approval: Approval, active: Variant) {
    const lines: string[] = []
    const name = `projects/${PROJECT}/releases/cloud.firestore`
    const rulesetName = `projects/${PROJECT}/rulesets/aaaa-1111`
    const api: RulesApi = {
      getRelease: async () => ({ name, rulesetName, createTime: '2030-01-01T00:00:00Z', updateTime: MOVED }),
      getRuleset: async () => ({ name: rulesetName, source: { files: [{ name: 'firestore.rules', content: text(active) }] } }),
    } as unknown as RulesApi
    const exit = await runVerify(argvOf(approval), {
      root: repo.root, out: l => void lines.push(l), err: l => void lines.push(l), now: () => new Date('2030-01-01T10:00:00Z'),
      readSource: readApprovedSource, connect: async () => api,
      loadCredential: () => ({ projectId: PROJECT, clientEmail: 'fixture@example.invalid', privateKey: 'not a key' }),
    })
    return { exit, out: lines.join('\n') }
  }

  /** `rules:evidence` for one synthetic run. The hashes that must not remain are those of the variants not approved */
  function evidence(approved: Variant, active: Variant) {
    const approval = parseRunApproval(JSON.stringify(approvalFile(repo.approval(approved), {
      emergency: EMERGENCY.filter(v => v !== approved).map(v => contentSha256(FILES[v])),
    })))
    const at = (time: string) => reading(ID.created, MOVED, text(active), time)
    const record = parseRunRecord(JSON.stringify(recordFile(text(active), { before: P0, after: at('2030-01-01T10:02:00Z'), settled: at('2030-01-01T10:12:00Z') })), PROJECT)
    const hash = contentSha256(FILES[approved])
    return assess(approval, record, readTranscript(logFile(), { project: PROJECT, approved: hash, message: messageOf(approval) }), hash)
  }

  it.each([...variants.map(v => [v, v] as const), ...pairs])('%s approved, %s active: rules:evidence says containment was not assessed, for an emergency only', (approved, active) => {
    const dir = mkdtempSync(join(repo.base, 'evidence-'))
    const approval = approvalFile(repo.approval(approved), { emergency: EMERGENCY.filter(v => v !== approved).map(v => contentSha256(FILES[v])) })
    const files = { approval: JSON.stringify(approval), record: JSON.stringify(recordFile(text(active))), transcript: logFile() }
    const argv = Object.entries(files).flatMap(([name, content]) => {
      writeFileSync(join(dir, name), content)
      return [`--${name}`, join(dir, name)]
    })
    const r = runEvidence(argv, repo.root, {})
    const limits = ['LOG_FORMAT_UNPROVEN', 'FILES_NOT_SIGNED', ...(approved === 'R-new' ? [] : ['CONTAINMENT_NOT_ASSESSED'])]
    expect(JSON.parse(r.out)).toMatchObject({ variant: approved, approvedSha256: contentSha256(FILES[approved]), decision: approved === active ? 'owner-decision' : 'stop', limits })
    expect(r.exit).toBe(approved === active ? 10 : 12)
  })

  it.each(variants)('%s: read from its approved blob, bundled as firestore.rules, verified when active, and left to the owner', async (variant) => {
    const approval = repo.approval(variant)
    const source = readApprovedSource(repo.root, approval)
    expect(source.bytes.equals(FILES[variant])).toBe(true)
    withRulesBundle(source.bytes, approval, (bundle) => {
      expect(readdirSync(bundle.dir).sort()).toEqual(['firebase.json', 'firestore.rules'])
      expect(readFileSync(join(bundle.dir, 'firestore.rules')).equals(FILES[variant])).toBe(true)
      expect(JSON.parse(readFileSync(bundle.configPath, 'utf8'))).toEqual({ firestore: { database: '(default)', rules: 'firestore.rules' } })
    })
    const verified = await verify(approval, variant)
    expect([verified.exit, verified.out]).toEqual([0, expect.stringContaining('VERIFIED')])
    expect(evidence(variant, variant)).toMatchObject({ decision: 'owner-decision', problem: null })
  })

  it.each(pairs)('%s approved, the blob of %s given: refused before a bundle exists', (approved, given) => {
    expect(() => readApprovedSource(repo.root, { ...repo.approval(approved), blob: repo.approval(given).blob })).toThrow(expect.objectContaining({ code: 'BLOB_MISMATCH' }))
  })

  it.each(pairs)('%s approved, %s active: neither tool accepts it', async (approved, active) => {
    const r = await verify(repo.approval(approved), active)
    expect([r.exit, r.out]).toEqual([1, expect.stringContaining('CONTENT_MISMATCH')])
    expect(evidence(approved, active)).toMatchObject({ decision: 'stop' })
  })

  it('an emergency file cannot be approved as normal, nor R-new as an emergency', () => {
    for (const variant of variants) {
      const purpose = variant === 'R-new' ? 'emergency' : 'normal'
      expect(() => parseRunApproval(JSON.stringify(approvalFile(repo.approval(variant), { purpose })))).toThrow(expect.objectContaining({ code: 'PURPOSE_MISMATCH' }))
    }
  })

  it('a copy of an emergency file in the place of firestore.rules is not R-new', () => {
    const wrong = new RulesRepo({ 'firestore.rules': FILES['ER-2'] })
    try {
      expect(() => readApprovedSource(wrong.root, { ...wrong.approval('R-new'), blob: repo.approval('R-new').blob })).toThrow(expect.objectContaining({ code: 'BLOB_MISMATCH' }))
    } finally {
      wrong.remove()
    }
  })
})
