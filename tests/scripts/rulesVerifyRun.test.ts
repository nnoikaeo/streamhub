/**
 * rules:verify and rules:bundle from arguments to exit code, with a fake Rules
 * API (Phase 12, F153). Nothing here can reach Google: `connect` is a fake.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RulesApi } from '../../scripts/rulesVerify/activeRelease'
import { RulesVerifyError, type Approval } from '../../scripts/rulesVerify/contract'
import { contentSha256 } from '../../scripts/rulesVerify/content'
import { readApprovedSource } from '../../scripts/rulesVerify/gitSource'
import { runBundle, runVerify, type Dependencies } from '../../scripts/rulesVerify/run'
import { argvOf, PROJECT, RulesRepo, TEXT } from './fixtures/rulesRepo'

const RELEASE = `projects/${PROJECT}/releases/cloud.firestore`
const RULESET = `projects/${PROJECT}/rulesets/aaaa-1111`
const release = (over: object = {}) => ({ name: RELEASE, rulesetName: RULESET, createTime: '2026-01-01T00:00:00Z', updateTime: '2026-12-27T10:00:00.123456Z', ...over })
const file = (content: unknown) => ({ name: 'firestore.rules', content })
const ruleset = (content: unknown = TEXT['R-new'], over: object = {}) => ({ name: RULESET, createTime: '2025-05-05T05:05:05Z', source: { files: [file(content)] }, ...over })

let repo: RulesRepo
let approval: Approval
let bundles = ''
beforeAll(() => {
  repo = new RulesRepo({ 'firestore.rules': TEXT['R-new'], 'rules/emergency/er-1.rules': TEXT['ER-1'], 'rules/emergency/er-2.rules': TEXT['ER-2'] })
  approval = repo.approval()
})
afterAll(() => repo.remove())
beforeEach(() => {
  // Real path: /tmp is a link on macOS, and a bundle names its real directory
  bundles = realpathSync(mkdtempSync(join(tmpdir(), 'rules-run-')))
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(bundles, { recursive: true, force: true })
})

type Reply = unknown | (() => unknown)
const reply = async (r: Reply) => typeof r === 'function' ? r() : r

function setup(api: { release?: Reply[], ruleset?: Reply } = {}, over: Partial<Dependencies> = {}) {
  const releases = api.release ?? [release()]
  let n = 0
  const getRelease = vi.fn<RulesApi['getRelease']>(async () => reply(releases[Math.min(n++, releases.length - 1)]))
  const getRuleset = vi.fn<RulesApi['getRuleset']>(async () => reply('ruleset' in api ? api.ruleset : ruleset()))
  const connect = vi.fn<Dependencies['connect']>(async () => ({ getRelease, getRuleset }))
  const loadCredential = vi.fn<Dependencies['loadCredential']>(() => ({ projectId: PROJECT, clientEmail: 'canary-mail@example.invalid', privateKey: 'CANARY-PRIVATE-KEY' }))
  const lines: string[] = []
  const deps: Dependencies = {
    root: repo.root,
    out: l => void lines.push(l),
    err: l => void lines.push(l),
    now: () => new Date('2026-12-27T12:00:00Z'),
    readSource: readApprovedSource,
    loadCredential, connect, bundleParent: bundles,
    ...over,
  }
  return { deps, getRelease, getRuleset, connect, loadCredential, output: () => lines.join('\n') }
}

async function expectFailure(s: ReturnType<typeof setup>, code: string, exit: number, argv = argvOf(approval)) {
  expect(await runVerify(argv, s.deps)).toBe(exit)
  expect(s.output()).toContain(code)
  expect(s.output()).not.toContain('VERIFIED')
  expect(s.output()).not.toContain('CANARY')
  expect(s.output()).not.toContain('canary')
  expect(readdirSync(bundles)).toEqual([])
}

describe('exit 0', () => {
  it.each(['R-new', 'ER-1', 'ER-2'] as const)('%s active and approved', async (variant) => {
    const s = setup({ ruleset: ruleset(TEXT[variant]) })
    expect(await runVerify(argvOf(repo.approval(variant)), s.deps)).toBe(0)
    const out = s.output()
    const hash = contentSha256(Buffer.from(TEXT[variant]))
    expect(out).toContain(`source sha-256   : ${hash}\nbundle sha-256   : ${hash}`)
    expect(out).toContain(`active sha-256   : ${hash}`)
    expect(out).toContain('ruleset          : aaaa-1111')
    // N14: when the release moved, not when the ruleset was uploaded
    expect(out).toContain('release updated  : 2026-12-27T10:00:00.123456Z')
    expect(out).not.toContain('2025-05-05')
    expect(out).toContain('Propagation, functional checks and')
    expect(out).not.toMatch(/CANARY|canary/)
    expect(readdirSync(bundles)).toEqual([])
  })

  it('N14: the release is asked for by its full name, the ruleset by the name it gives', async () => {
    const s = setup()
    await runVerify(argvOf(approval), s.deps)
    expect(s.getRelease.mock.calls).toEqual([[RELEASE], [RELEASE]])
    expect(s.getRuleset.mock.calls).toEqual([[RULESET]])
  })
})

describe('nothing is contacted before the checks that do not need it', () => {
  const untouched = (s: ReturnType<typeof setup>, credential = false) => {
    expect(s.loadCredential).toHaveBeenCalledTimes(credential ? 1 : 0)
    expect(s.connect).not.toHaveBeenCalled()
    expect(s.getRelease).not.toHaveBeenCalled()
  }

  it('N25, N26: no arguments, or all but the project', async () => {
    for (const argv of [[], argvOf(approval).slice(2)]) {
      const s = setup()
      await expectFailure(s, 'ARGUMENT_MISSING', 2, argv)
      expect(s.output()).toContain('Usage:')
      untouched(s)
    }
  })

  it('N4: another database', async () => {
    const s = setup()
    await expectFailure(s, 'DATABASE_UNSUPPORTED', 4, argvOf(approval).with(3, 'other'))
    untouched(s)
  })

  it('N5: another blob', async () => {
    const s = setup()
    await expectFailure(s, 'BLOB_MISMATCH', 3, argvOf({ ...approval, blob: 'd'.repeat(40) }))
    untouched(s)
  })

  it('a bundle that cannot be written', async () => {
    const s = setup({}, { bundleParent: join(bundles, 'missing') })
    await expectFailure(s, 'BUNDLE_FAILED', 3)
    untouched(s)
  })

  it('N1, N2: a credential of another project', async () => {
    const wrong = setup({}, {})
    wrong.loadCredential.mockReturnValue({ projectId: 'demo-other-project', clientEmail: 'canary@example.invalid', privateKey: 'CANARY' })
    await expectFailure(wrong, 'CREDENTIAL_PROJECT_MISMATCH', 4)
    untouched(wrong, true)
    // The other way round: the right credential, the wrong project asked for
    const asked = setup()
    await expectFailure(asked, 'CREDENTIAL_PROJECT_MISMATCH', 4, argvOf({ ...approval, project: 'demo-other-project' }))
    untouched(asked, true)
  })

  it.each(['CREDENTIAL_EMPTY', 'CREDENTIAL_AMBIGUOUS', 'CREDENTIAL_UNREADABLE', 'CREDENTIAL_MISSING'] as const)('K08, K14: %s stops before the API', async (code) => {
    const s = setup()
    s.loadCredential.mockImplementation(() => {
      throw new RulesVerifyError(code)
    })
    await expectFailure(s, code, 2)
    untouched(s, true)
  })

  it('N3: a credential without a project', async () => {
    const s = setup()
    s.loadCredential.mockImplementation(() => {
      throw new RulesVerifyError('CREDENTIAL_PROJECT_MISSING')
    })
    await expectFailure(s, 'CREDENTIAL_PROJECT_MISSING', 2)
    untouched(s, true)
  })
})

/** Shaped like a gaxios error, with everything a log must not show */
const httpError = (status: number) => () => {
  throw Object.assign(new Error('CANARY request failed'), {
    status, config: { headers: { Authorization: 'Bearer CANARY' } }, response: { status, data: { error: 'CANARY' } },
  })
}

describe('N13, N21: the API fails', () => {
  it.each([
    [401, 'API_PERMISSION_DENIED'], [403, 'API_PERMISSION_DENIED'], [429, 'API_RATE_LIMITED'],
    [500, 'API_SERVER_ERROR'], [503, 'API_SERVER_ERROR'], [400, 'API_FAILED'],
  ])('%i on either call is %s, exit 5', async (status, code) => {
    await expectFailure(setup({ release: [httpError(status)] }), code, 5)
    await expectFailure(setup({ ruleset: httpError(status) }), code, 5)
  })

  it('a network error', async () => {
    await expectFailure(setup({ release: [() => {
      throw Object.assign(new Error('CANARY getaddrinfo'), { code: 'ENOTFOUND' })
    }] }), 'API_FAILED', 5)
  })

  it('the client cannot be created', async () => {
    const s = setup()
    s.connect.mockRejectedValue(new Error('CANARY'))
    await expectFailure(s, 'UNEXPECTED', 5)
  })

  it('no answer', async () => {
    vi.useFakeTimers()
    const s = setup({ release: [() => new Promise(() => {})] })
    const done = runVerify(argvOf(approval), s.deps)
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await done).toBe(5)
    expect(s.output()).toContain('API_TIMEOUT')
  })

  it.each([
    ['null', null], ['text', '<html>CANARY</html>'], ['a list', { releases: [release()] }],
    ['no ruleset name', release({ rulesetName: undefined })], ['no update time', release({ updateTime: undefined })],
    ['an update time that is not one', release({ updateTime: 'CANARY' })], ['an impossible time', release({ updateTime: '2026-99-99T00:00:00Z' })], ['30 February', release({ updateTime: '2026-02-30T00:00:00Z' })],
    ['a ruleset name that is a path', release({ rulesetName: `${RULESET}/../x` })],
    ['a ruleset with no id', release({ rulesetName: `projects/${PROJECT}/rulesets/` })], ['a ruleset id with a space', release({ rulesetName: `${RULESET} ` })], ['a ruleset id with a dot', release({ rulesetName: `${RULESET}.x` })],
  ])('a release that is %s, exit 5', async (_, body) => {
    await expectFailure(setup({ release: [body] }), 'API_RESPONSE_INVALID', 5)
  })

  it.each([
    ['null', null], ['no source', { name: RULESET }], ['no files', ruleset('', { source: {} })],
    ['a file without content', ruleset('', { source: { files: [{ name: 'firestore.rules' }] } })], ['content that is not text', ruleset(42)], ['a lone surrogate', ruleset('\uD800')],
  ])('a ruleset that is %s, exit 5', async (_, body) => {
    await expectFailure(setup({ ruleset: body }), 'API_RESPONSE_INVALID', 5)
  })
})

describe('the active release is not the approved one', () => {
  it('no release, or no ruleset behind it: exit 6', async () => {
    await expectFailure(setup({ release: [httpError(404)] }), 'RELEASE_MISSING', 6)
    await expectFailure(setup({ ruleset: httpError(404) }), 'RULESET_MISSING', 6)
  })

  it.each([
    ['a longer name with the same ending', `projects/${PROJECT}/releases/old-cloud.firestore`],
    ['a named database', `${RELEASE}/other`],
    ['another project', 'projects/demo-other-project/releases/cloud.firestore'],
  ])('N15: the API answers with %s, exit 6', async (_, name) => {
    await expectFailure(setup({ release: [release({ name })] }), 'RELEASE_NAME_MISMATCH', 6)
  })

  it('N1: a ruleset of another project, exit 4, before it is read', async () => {
    const s = setup({ release: [release({ rulesetName: 'projects/demo-other-project/rulesets/aaaa-1111' })] })
    await expectFailure(s, 'RULESET_PROJECT_MISMATCH', 4)
    expect(s.getRuleset).not.toHaveBeenCalled()
  })

  it('another ruleset than the one asked for, exit 6', async () => {
    await expectFailure(setup({ ruleset: ruleset(TEXT['R-new'], { name: `projects/${PROJECT}/rulesets/bbbb` }) }), 'RULESET_NAME_MISMATCH', 6)
  })

  it('N18, N32: two files, even when one or both match, and none: exit 6', async () => {
    for (const files of [[file(TEXT['R-new']), file('x\n')], [file(TEXT['R-new']), file(TEXT['R-new'])], []]) {
      await expectFailure(setup({ ruleset: ruleset('', { source: { files } }) }), 'RULESET_FILE_COUNT', 6)
    }
  })

  it.each([
    ['the ruleset', { rulesetName: `projects/${PROJECT}/rulesets/bbbb` }],
    ['only the update time', { updateTime: '2026-12-27T10:00:01Z' }],
  ])('N19: the release changes %s between two reads, exit 6', async (_, over) => {
    await expectFailure(setup({ release: [release(), release(over)] }), 'RELEASE_CHANGED', 6)
  })

  it('N16, N18, N20, N24: other rules are active, exit 1', async () => {
    // N16: the old rules, because the new ruleset was never released
    await expectFailure(setup({ ruleset: ruleset(TEXT['R-new'].replace('new', 'old')) }), 'CONTENT_MISMATCH', 1)
    // N20: emergency rules left in place after a return to R-new
    await expectFailure(setup({ ruleset: ruleset(TEXT['ER-2']) }), 'CONTENT_MISMATCH', 1)
  })

  it('N28: the same rules with other line endings, exit 1', async () => {
    await expectFailure(setup({ ruleset: ruleset(TEXT['R-new'].replaceAll('\n', '\r\n')) }), 'CONTENT_IDENTITY_UNPROVEN', 1)
    await expectFailure(setup({ ruleset: ruleset(TEXT['R-new'].trimEnd()) }), 'CONTENT_IDENTITY_UNPROVEN', 1)
  })

  it('does not print the active rules', async () => {
    await expectFailure(setup({ ruleset: ruleset('// CANARY\n') }), 'CONTENT_MISMATCH', 1)
  })
})

describe('rules:bundle', () => {
  it('T01, T02, T04, T05: leaves a bundle and says what and where it is, without a credential or a connection', () => {
    const s = setup()
    expect(runBundle(argvOf(approval), s.deps)).toBe(0)
    const [name, ...rest] = readdirSync(bundles)
    expect(rest).toEqual([])
    const dir = join(bundles, name!)
    expect(readFileSync(join(dir, 'firestore.rules'), 'utf8')).toBe(TEXT['R-new'])
    const hash = contentSha256(Buffer.from(TEXT['R-new']))
    for (const line of [
      `project          : ${PROJECT}`, 'database         : (default)', 'variant          : R-new (firestore.rules)',
      `commit           : ${approval.commit}`, `tree             : ${approval.tree}`, `git blob id      : ${approval.blob}`,
      `source sha-256   : ${hash}`, `bundle sha-256   : ${hash}`,
      `bundle directory : ${JSON.stringify(dir)}`, `bundle config    : ${JSON.stringify(join(dir, 'firebase.json'))}`,
    ]) expect(s.output().split('\n')).toContain(line)
    // CR-575-04: no command, pinned or not, and no word of a deploy having worked
    expect(s.output()).not.toMatch(/firebase deploy|firebase-tools|npx|--only|--force|✅|success/i)
    expect(s.output()).toContain('nothing was deployed')
    expect(s.output()).toContain('separate owner authorization')
    expect(s.loadCredential).not.toHaveBeenCalled()
    expect(s.connect).not.toHaveBeenCalled()
  })

  it('T07: a path is printed as quoted data, on one line', () => {
    const parent = join(bundles, 'it\'s "here" $(id)\nrm -rf x')
    mkdirSync(parent)
    const s = setup({}, { bundleParent: parent })
    expect(runBundle(argvOf(approval), s.deps)).toBe(0)
    expect(s.output()).toContain(`bundle config    : ${JSON.stringify(join(parent, readdirSync(parent)[0]!, 'firebase.json'))}`)
    expect(s.output()).not.toMatch(/^rm/m)
  })

  it('N23: no path and no directory when the source is not the approved one', () => {
    const s = setup()
    expect(runBundle(argvOf({ ...approval, tree: 'd'.repeat(40) }), s.deps)).toBe(3)
    expect(s.output()).toContain('TREE_MISMATCH')
    expect(s.output()).not.toContain('bundle config')
    expect(existsSync(bundles) && readdirSync(bundles)).toEqual([])
  })
})
