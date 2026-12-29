/**
 * `candidate:check` (A3-Pre) against throwaway repositories: what the recovery
 * design lets RC-1 and RC-3 change, and everything that has to be refused.
 * The requirements are in docs/REFERENCE/release-candidates.md.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { identify } from '../../scripts/releaseCandidate/artifact'
import { CLOSING_FILE, EXIT, POLICY, type Statement } from '../../scripts/releaseCandidate/contract'
import { runArtifact, runCheck } from '../../scripts/releaseCandidate/run'
import { CandidateRepo, CLOSING, LATER, NOW, OWN_TEST, PROJECT } from './fixtures/candidateRepo'

let r: CandidateRepo
beforeAll(() => { r = new CandidateRepo() })
afterAll(() => r.remove())

type Edit = (s: Statement & { schema: string } & Record<string, unknown>) => void
interface Asked { artifact?: string, argv?: string[], policy?: typeof r.policy, now?: string, raw?: string }

function check(statement: object, asked: Asked = {}) {
  const file = r.file('statement.json', asked.raw ?? JSON.stringify(statement))
  const argv = asked.argv ?? ['--statement', file, '--expected-project', PROJECT, ...(asked.artifact ? ['--artifact', asked.artifact] : [])]
  const result = runCheck(argv, r.root, { policy: asked.policy ?? r.policy, now: asked.now ?? NOW })
  return { exit: result.exit, err: result.err, text: result.out, ...JSON.parse(result.out) as { decision: string, problem: string | null, open?: string[], limits?: string[], changedFiles?: number } }
}
const edited = (s: Statement & { schema: string }, edit: Edit) => { edit(s as Parameters<Edit>[0]); return s }
const rc3 = (edit: Edit = () => {}) => edited(r.statement('RC-3', r.closed()), edit)
const rc1 = (edit: Edit = () => {}) => edited(r.statement('RC-1', r.restored()), edit)
const stops = (result: ReturnType<typeof check>, problem: string) => expect(result).toMatchObject({ exit: EXIT.STOP, decision: 'stop', problem })

/** A statement with a build output that matches it, and a review of that output */
function complete(kind: 'RC-1' | 'RC-3', edit: Edit = () => {}) {
  const s = kind === 'RC-3' ? rc3() : rc1()
  const directory = r.output(`out-${kind}`, kind === 'RC-3' ? CLOSING : 'open\n')
  const { files, sha256 } = identify(directory)
  s.artifact = { commit: s.source.commit, tree: s.source.tree, lockfile: r.repo.git('rev-parse', 'HEAD:package-lock.json'), node: 'v22.1.0', builtAt: LATER, files, sha256 }
  s.evidence.push({ kind: 'artifact-review', name: 'independent', commit: s.source.commit, artifact: sha256, result: 'passed', at: LATER })
  return { s: edited(s, edit), directory }
}

describe('a candidate that is what it should be', () => {
  it.each(['RC-1', 'RC-3'] as const)('%s, with everything there: the owner decides', (kind) => {
    const { s, directory } = complete(kind)
    expect(check(s, { artifact: directory })).toMatchObject({ exit: EXIT.OWNER_DECISION, decision: 'owner-decision', problem: null, open: [], limits: ['FILES_NOT_SIGNED', 'CHECK_RESULTS_ONLY_STATED', 'ARTIFACT_ORIGIN_ONLY_STATED', 'MAIN_ONLY_STATED', 'CONTENT_NOT_JUDGED', 'NOT_DEPLOYED'] })
  })

  it('may take several commits, as long as none is a merge', () => {
    r.closed()
    expect(check(r.statement('RC-3', r.step('fix', { 'tests/server/closed.test.ts': `${OWN_TEST}// more\n` }))).exit).toBe(EXIT.COMPLETE_CHECKS)
  })

  it('no exit code is 0, so && never goes on', () => {
    expect(Object.values(EXIT)).not.toContain(0)
  })
})

describe('missing evidence stays open and is never a pass', () => {
  it.each<[string, Edit, string[]]>([
    ['no artifact', (s) => { s.artifact = null; s.evidence.pop() }, ['ARTIFACT_NOT_STATED', 'ARTIFACT_REVIEW_MISSING']],
    ['no evidence at all', (s) => { s.evidence = [] }, ['CHECK_MISSING', 'SOURCE_REVIEW_MISSING', 'ARTIFACT_REVIEW_MISSING']],
    ['one check of two', (s) => { s.evidence = s.evidence.filter(e => e.name !== 'rules') }, ['CHECK_MISSING']],
    ['no review of the source', (s) => { s.evidence = s.evidence.filter(e => e.kind !== 'source-review') }, ['SOURCE_REVIEW_MISSING']],
    ['no review of the build output', (s) => { s.evidence = s.evidence.filter(e => e.kind !== 'artifact-review') }, ['ARTIFACT_REVIEW_MISSING']],
  ])('%s', (_name, edit, open) => {
    const { s, directory } = complete('RC-3', edit)
    expect(check(s, { artifact: directory })).toMatchObject({ exit: EXIT.COMPLETE_CHECKS, decision: 'complete-checks', open })
  })

  it('an artifact that is stated but not given', () => {
    expect(check(complete('RC-3').s)).toMatchObject({ exit: EXIT.COMPLETE_CHECKS, open: ['ARTIFACT_NOT_READ'] })
  })
})

describe('the allowlist', () => {
  const listed = (kind: 'RC-1' | 'RC-3', files: Record<string, string | null>) => check(r.statement(kind, kind === 'RC-3' ? r.closed(files) : r.restored(files)))

  // Every other place in the repository, each listed honestly in the statement: listing does not allow it
  it.each(['shared/x.ts', 'scripts/x.mjs', 'tests/rules/x.ts', '.github/workflows/deploy.yml', 'package-lock.json', 'package.json', 'firestore.rules', 'rules/emergency/er-1.rules', 'firebase.json', 'nuxt.config.ts', 'server/api/x.get.ts', 'server/middleware/auth.ts', 'server/middleware/01.more.ts', 'docs/x.md', 'x'])('%s may not change in RC-1 or RC-3', (path) => {
    stops(listed('RC-3', { [path]: 'changed\n' }), 'PATH_NOT_ALLOWED')
    stops(listed('RC-1', { [path]: 'changed\n' }), 'PATH_NOT_ALLOWED')
  })

  it.each<[string, Record<string, string | null>, string]>([
    ['changes the client', { 'app/page.vue': 'x\n' }, 'PATH_NOT_ALLOWED'],
    ['changes a test of the release', { 'tests/server.test.ts': 'x\n' }, 'PATH_NOT_ALLOWED'],
    ['deletes a test of the release', { 'tests/server.test.ts': null }, 'PATH_NOT_ALLOWED'],
    ['changes a test next to its own', { 'tests/server/old.test.ts': `${OWN_TEST}// more\n` }, 'PATH_NOT_ALLOWED'],
    ['deletes a test next to its own', { 'tests/server/old.test.ts': null }, 'PATH_NOT_ALLOWED'],
    ['adds a test helper', { 'tests/setup2.ts': 'x\n' }, 'PATH_NOT_ALLOWED'],
    ['brings no test', { 'tests/server/closed.test.ts': null }, 'TEST_MISSING'],
    ['skips a test', { 'tests/server/more.test.ts': 'it.skip(\'x\', () => {})\n' }, 'TEST_DISABLED'],
    ['singles one out', { 'tests/server/more.test.ts': 'describe.sequential.only(\'x\', () => {})\n' }, 'TEST_DISABLED'],
    ['skips on a condition', { 'tests/server/more.test.ts': 'it.skipIf(true)(\'x\', () => {})\n' }, 'TEST_DISABLED'],
    ['skips with an option', { 'tests/server/more.test.ts': 'it(\'x\', { skip: true }, () => {})\n' }, 'TEST_DISABLED'],
    ['skips by another spelling', { 'tests/server/more.test.ts': 'it[\'skip\'](\'x\', () => {})\n' }, 'TEST_DISABLED'],
    ['skips from inside', { 'tests/server/more.test.ts': 'it(\'x\', (ctx) => { ctx.skip() })\n' }, 'TEST_DISABLED'],
    ['brings a test file without a test', { 'tests/server/closed.test.ts': '// later\n' }, 'TEST_MISSING'],
    ['adds a test of the rules', { 'tests/rules/more.test.ts': OWN_TEST }, 'PATH_NOT_ALLOWED'],
    ['adds a test of the configuration', { 'tests/config/more.test.ts': OWN_TEST }, 'PATH_NOT_ALLOWED'],
    ['adds a test for the emulator', { 'tests/emulator/more.test.ts': OWN_TEST }, 'PATH_NOT_ALLOWED'],
    ['leaves the middleware out', { [CLOSING_FILE]: null }, 'CLOSING_FILE_MISSING'],
  ])('RC-3 that %s', (_name, files, problem) => {
    const base: Record<string, string | null> = { [CLOSING_FILE]: CLOSING, 'tests/server/closed.test.ts': OWN_TEST, ...files }
    // A file that was never there cannot be deleted: leave it out instead
    const added = Object.fromEntries(Object.entries(base).filter(([p, c]) => c !== null || ['tests/server.test.ts', 'tests/server/old.test.ts'].includes(p)))
    stops(check(r.statement('RC-3', r.candidate(added))), problem)
  })

  // Nitro sorts with localeCompare, where `_` comes before a digit; by code unit it comes after
  it.each(['00.a.ts', '_x.ts'])('RC-3 on a release that already has a middleware in front of the closing one: %s', (name) => {
    const before = r.release
    r.repo.git('checkout', '-q', '--detach', before)
    r.release = r.step('early', { [`server/middleware/${name}`]: 'early\n' })
    try {
      stops(check(rc3()), 'CLOSING_FILE_NOT_FIRST')
    } finally {
      r.release = before
    }
  })

  it.each<[string, Record<string, string | null>, string]>([
    ['leaves a new client file', { 'app/session.ts': 'session\n' }, 'CLIENT_NOT_ANCHOR'],
    ['has another client', { 'app/page.vue': 'third\n' }, 'CLIENT_NOT_ANCHOR'],
    ['adds a client file', { 'app/extra.ts': 'x\n' }, 'CLIENT_NOT_ANCHOR'],
    ['leaves a new test', { 'tests/session.test.ts': 'session test\n' }, 'TEST_NOT_RESTORED'],
    ['has another version of an old test', { 'tests/page.test.ts': 'third\n' }, 'TEST_NOT_RESTORED'],
    ['changes a test PR-1c did not touch', { 'tests/server.test.ts': 'x\n' }, 'PATH_NOT_ALLOWED'],
    ['adds a test', { 'tests/more.test.ts': 'x\n' }, 'PATH_NOT_ALLOWED'],
    ['closes the API too', { [CLOSING_FILE]: CLOSING }, 'CLOSING_FILE_PRESENT'],
  ])('RC-1 that %s', (_name, files, problem) => stops(listed('RC-1', files), problem))

  it('RC-1 from a release that holds the closing middleware', () => {
    const before = r.release
    r.repo.git('checkout', '-q', '--detach', before)
    r.release = r.step('closed release', { [CLOSING_FILE]: CLOSING })
    try {
      stops(check(rc1()), 'CLOSING_FILE_PRESENT')
    } finally {
      r.release = before
    }
  })

  it('RC-1 when the release changed a test of PR-1c again: somebody has to decide what to go back to', () => {
    const before = r.release
    r.repo.git('checkout', '-q', '--detach', before)
    r.release = r.step('later test', { 'tests/session.test.ts': 'third\n' })
    try {
      stops(check(rc1()), 'TEST_CHANGED_SINCE')
    } finally {
      r.release = before
    }
  })

  it('RC-1 when the client changed after PR-1c as well: allowed by the design, and said', () => {
    const before = r.release
    r.repo.git('checkout', '-q', '--detach', before)
    r.release = r.step('later client', { 'app/kept.ts': 'later\n' })
    try {
      const result = check(r.statement('RC-1', r.restored({ 'app/kept.ts': 'kept\n' })))
      expect(result.exit).toBe(EXIT.COMPLETE_CHECKS)
      expect(result.limits).toContain('LATER_CLIENT_CHANGES_DROPPED')
    } finally {
      r.release = before
    }
  })

  it.each([['executable', '100755'], ['a link', '120000']])('a file that is %s', (_name, mode) => {
    r.closed()
    const blob = r.repo.git('rev-parse', `HEAD:${CLOSING_FILE}`)
    r.repo.git('update-index', '--cacheinfo', `${mode},${blob},${CLOSING_FILE}`)
    r.repo.git('commit', '-q', '--no-verify', '-m', 'mode')
    const s = r.statement('RC-3', r.head())
    r.repo.git('checkout', '-q', '-f', '--detach', r.release)
    stops(check(s), 'FILE_NOT_REGULAR')
  })

  // `ignore = all` in .gitmodules makes git leave a submodule out of a comparison, also when the file is not committed
  it.each(['committed', 'untracked'])('an added submodule that a %s .gitmodules hides', (how) => {
    const hide = '[submodule "x"]\n\tpath = x\n\turl = ./x\n\tignore = all\n'
    r.closed(how === 'committed' ? { '.gitmodules': hide } : {})
    r.repo.git('update-index', '--add', '--cacheinfo', `160000,${r.release},x`)
    r.repo.git('commit', '-q', '--no-verify', '-m', 'submodule')
    const s = r.statement('RC-3', r.head())
    s.changes = s.changes.filter(c => c.path !== 'x')
    r.repo.git('checkout', '-q', '-f', '--detach', r.release)
    const file = join(r.root, '.gitmodules')
    writeFileSync(file, hide)
    try {
      stops(check(s), 'FILE_NOT_REGULAR')
    } finally {
      rmSync(file)
    }
  })
})

describe('the statement against the source', () => {
  it.each<[string, Edit, string]>([
    ['leaves a change out', (s) => { s.changes.pop() }, 'CHANGE_NOT_LISTED'],
    ['lists one too many', (s) => { s.changes.push({ path: 'server/x.ts', change: 'added', blob: 'a'.repeat(40) }) }, 'CHANGE_NOT_MADE'],
    ['lists one twice', (s) => { s.changes.push({ ...s.changes[0]! }) }, 'CHANGE_LISTED_TWICE'],
    ['has other content', (s) => { s.changes[0]!.blob = 'a'.repeat(40) }, 'CHANGE_DIFFERS'],
    ['has another kind of change', (s) => { s.changes[0]!.change = 'modified' }, 'CHANGE_DIFFERS'],
    ['is for another project', (s) => { s.project = 'demo-other-project' }, 'PROJECT_MISMATCH'],
    ['has another release tree', (s) => { s.release.tree = 'a'.repeat(40) }, 'TREE_MISMATCH'],
    ['has another candidate tree', (s) => { s.source.tree = 'a'.repeat(40) }, 'TREE_MISMATCH'],
    ['names a commit that is not there', (s) => { s.source.commit = 'a'.repeat(40) }, 'COMMIT_UNKNOWN'],
    ['names a tree as a commit', (s) => { s.main = s.release.tree }, 'COMMIT_UNKNOWN'],
    ['calls RC-3 an RC-1', (s) => { s.candidate = 'RC-1' }, 'CLOSING_FILE_PRESENT'],
    ['has main outside the release', (s) => { s.main = s.source.commit }, 'MAIN_NOT_IN_RELEASE'],
    ['has the release as the candidate', (s) => { s.source = { commit: s.release.commit, tree: s.release.tree }; s.changes = [] }, 'RELEASE_NOT_BASE'],
  ])('that %s', (_name, edit, problem) => stops(check(rc3(edit)), problem))

  it('a candidate made from another commit than the release', () => {
    r.repo.git('checkout', '-q', '--detach', r.clientChange)
    const s = r.statement('RC-3', r.step('elsewhere', { [CLOSING_FILE]: CLOSING, 'tests/server/closed.test.ts': OWN_TEST }))
    stops(check(s), 'RELEASE_NOT_BASE')
  })

  it('a candidate with a merge in it', () => {
    const side = r.candidate({ 'tests/side.test.ts': OWN_TEST })
    r.closed()
    r.repo.git('merge', '-q', '--no-ff', '--no-edit', side)
    stops(check(r.statement('RC-3', r.head())), 'RELEASE_NOT_BASE')
  })

  it('a shallow clone cannot show ancestry', () => {
    const s = rc3()
    const shallow = join(r.repo.base, 'shallow')
    r.repo.git('branch', '-f', 'tip', s.source.commit)
    r.repo.git('clone', '-q', '--depth', '1', '--branch', 'tip', `file://${r.root}`, shallow)
    const result = runCheck(['--statement', r.file('s.json', JSON.stringify(s)), '--expected-project', PROJECT], shallow, { policy: r.policy, now: NOW })
    expect(JSON.parse(result.out)).toMatchObject({ problem: 'HISTORY_INCOMPLETE' })
  })

  it('a grafts file can make up ancestry', () => {
    const s = rc3((x) => { x.main = x.source.commit })
    const grafts = join(r.root, '.git/info/grafts')
    mkdirSync(join(r.root, '.git/info'), { recursive: true })
    writeFileSync(grafts, `${s.release.commit} ${s.main}\n`)
    try {
      stops(check(s), 'HISTORY_INCOMPLETE')
    } finally {
      rmSync(grafts)
    }
  })

  it('no repository, or a git that fails, is a stop', () => {
    const result = runCheck(['--statement', r.file('s.json', JSON.stringify(rc3())), '--expected-project', PROJECT], r.repo.base, { policy: r.policy, now: NOW })
    expect(JSON.parse(result.out)).toMatchObject({ decision: 'stop', problem: 'GIT_UNAVAILABLE' })
  })
})

describe('artifact', () => {
  it.each<[string, Edit, string]>([
    ['another content', (s) => { s.artifact!.sha256 = s.evidence[3]!.artifact = 'a'.repeat(64) }, 'ARTIFACT_MISMATCH'],
    ['another number of files', (s) => { s.artifact!.files++ }, 'ARTIFACT_MISMATCH'],
    ['another commit', (s) => { s.artifact!.commit = s.release.commit }, 'ARTIFACT_OTHER_SOURCE'],
    ['another tree', (s) => { s.artifact!.tree = s.release.tree }, 'ARTIFACT_OTHER_SOURCE'],
    ['another lockfile', (s) => { s.artifact!.lockfile = 'a'.repeat(40) }, 'ARTIFACT_OTHER_SOURCE'],
    ['another Node', (s) => { s.artifact!.node = 'v24.3.0' }, 'ARTIFACT_NODE'],
  ])('%s', (_name, edit, problem) => {
    const { s, directory } = complete('RC-3', edit)
    stops(check(s, { artifact: directory }), problem)
    // The claims alone are compared as well, without the directory
    if (problem !== 'ARTIFACT_MISMATCH') stops(check(s), problem)
  })

  it('RC-3 built open, or RC-1 built closed, also when no artifact is stated', () => {
    for (const [kind, server] of [['RC-3', 'open\n'], ['RC-1', CLOSING]] as const) {
      const { s } = complete(kind)
      const directory = r.output(`wrong-${kind}`, server)
      stops(check(s, { artifact: directory }), 'ARTIFACT_WRONG_STATE')
      stops(check({ ...s, artifact: null }, { artifact: directory }), 'ARTIFACT_WRONG_STATE')
    }
  })

  // The hash would be right, and the question whether the server is closed would go to the wrong files
  it('a part of the output, or a directory around it, is not the output', () => {
    const directory = r.output('parts', CLOSING)
    const [noServer, noPublic] = [r.output('no-server', CLOSING), r.output('no-public', CLOSING)]
    rmSync(join(noServer, 'server/index.mjs'))
    rmSync(join(noPublic, 'public'), { recursive: true })
    for (const path of [noServer, noPublic, join(directory, 'server'), join(directory, 'public'), r.repo.base]) {
      expect(JSON.parse(runArtifact(['--artifact', path]).out)).toMatchObject({ problem: 'ARTIFACT_NOT_OUTPUT' })
    }
  })

  it('the answer of the closing middleware counts in every kind of server script', () => {
    for (const name of ['a.js', 'a.cjs']) {
      const directory = r.output(`kind-${name}`, 'open\n')
      writeFileSync(join(directory, 'server/chunks', name), CLOSING)
      expect(identify(directory).closed).toBe(true)
    }
  })

  it('the identity follows content, names and links, and nothing else', () => {
    const one = r.output('one', 'x\n')
    const base = identify(one).sha256
    expect(identify(r.output('two', 'x\n')).sha256).toBe(base)
    // Same size, other content
    expect(identify(r.output('three', 'y\n')).sha256).not.toBe(base)
    writeFileSync(join(one, 'server/empty'), '')
    const withEmpty = identify(one).sha256
    expect(withEmpty).not.toBe(base)
    rmSync(join(one, 'server/empty'))
    symlinkSync('index.mjs', join(one, 'server/link'))
    expect(identify(one).sha256).not.toBe(base)
  })

  it('a link out of the directory, an empty directory, a file and nothing are refused', () => {
    const one = r.output('links', 'x\n')
    symlinkSync('/etc/hosts', join(one, 'server/out'))
    mkdirSync(join(r.repo.base, 'empty'), { recursive: true })
    for (const path of [one, join(r.repo.base, 'empty'), join(r.repo.base, 'statement.json'), join(r.repo.base, 'not-there')]) {
      expect(runArtifact(['--artifact', path])).toMatchObject({ exit: EXIT.STOP })
    }
  })

  it('--list prints lines whose own hash is the identity', () => {
    const directory = r.output('listed', 'x\n')
    const { sha256 } = JSON.parse(runArtifact(['--artifact', directory]).out) as { sha256: string }
    const shasum = spawnSync('shasum', ['-a', '256'], { input: `${runArtifact(['--artifact', directory, '--list']).out}\n`, encoding: 'utf8' })
    expect(shasum.stdout.slice(0, 64)).toBe(sha256)
  })
})

describe('checks, review and order', () => {
  it.each<[string, Edit, string]>([
    ['on another commit', (s) => { s.evidence[0]!.commit = s.release.commit }, 'EVIDENCE_OTHER_COMMIT'],
    ['that failed', (s) => { s.evidence[1]!.result = 'failed' }, 'EVIDENCE_FAILED'],
    ['a review that failed', (s) => { s.evidence[2]!.result = 'failed' }, 'EVIDENCE_FAILED'],
    ['stated twice', (s) => { s.evidence.push({ ...s.evidence[0]! }) }, 'EVIDENCE_DUPLICATE'],
    ['nobody asked for', (s) => { s.evidence[0]!.name = 'something' }, 'EVIDENCE_UNKNOWN'],
    ['before the candidate existed', (s) => { s.evidence[0]!.at = '2020-01-02T00:00:00Z' }, 'ORDER_INVALID'],
    ['in the future', (s) => { s.evidence[0]!.at = '2090-01-03T00:00:00Z' }, 'ORDER_INVALID'],
    ['a build before the candidate existed', (s) => { s.artifact!.builtAt = '2020-01-02T00:00:00Z' }, 'ORDER_INVALID'],
    ['a release frozen before its commit', (s) => { s.release.frozenAt = '2020-01-01T00:00:00Z' }, 'ORDER_INVALID'],
    ['a release frozen after the candidate', (s) => { s.release.frozenAt = LATER }, 'ORDER_INVALID'],
  ])('%s', (_name, edit, problem) => {
    const { s, directory } = complete('RC-3', edit)
    stops(check(s, { artifact: directory }), problem)
  })

  // Codex, A3-580-01: everything was checked on 1 January, and the artifact was built on 2 January
  describe.each(['RC-1', 'RC-3'] as const)('%s: a review of the build output holds for that build only', (kind) => {
    const review = (s: Statement) => s.evidence[3]!
    const run = (edit: Edit, now = NOW) => { const { s, directory } = complete(kind, edit); return check(s, { artifact: directory, now }) }

    it('built after every review: a stop, never the owner', () => {
      stops(run((s) => { s.artifact!.builtAt = NOW }), 'EVIDENCE_BEFORE_ARTIFACT')
    })
    it('built after the checks and the source review, with no review of the build: open', () => {
      expect(run((s) => { s.artifact!.builtAt = NOW; s.evidence.pop() })).toMatchObject({ exit: EXIT.COMPLETE_CHECKS, decision: 'complete-checks', open: ['ARTIFACT_REVIEW_MISSING'] })
    })
    it('checks and source review before the build, artifact review after it: complete', () => {
      expect(run((s) => { s.artifact!.builtAt = '2090-01-01T12:00:00Z'; review(s).at = '2090-01-01T13:00:00Z' })).toMatchObject({ exit: EXIT.OWNER_DECISION, open: [] })
    })
    it('built again with the same content: the old review does not hold', () => {
      stops(run((s) => { review(s).at = '2090-01-01T01:00:00Z'; s.artifact!.builtAt = '2090-01-01T02:00:00Z' }), 'EVIDENCE_BEFORE_ARTIFACT')
    })
    it('built again with other content, or another output in its place', () => {
      const { s, directory } = complete(kind)
      const other = r.output(`other-${kind}`, kind === 'RC-3' ? CLOSING : 'open\n', 'other page\n')
      stops(check(s, { artifact: other }), 'ARTIFACT_MISMATCH')
      const { files, sha256 } = identify(other)
      Object.assign(s.artifact!, { files, sha256 })
      stops(check(s, { artifact: other }), 'EVIDENCE_OTHER_ARTIFACT')
      stops(check(s, { artifact: directory }), 'ARTIFACT_MISMATCH')
    })
    it('a review of another output, or of an artifact that is not stated', () => {
      stops(run((s) => { review(s).artifact = 'a'.repeat(64) }), 'EVIDENCE_OTHER_ARTIFACT')
      stops(run((s) => { s.artifact = null }), 'EVIDENCE_OTHER_ARTIFACT')
    })
    it('a review on another commit, one that failed, and one stated twice', () => {
      stops(run((s) => { review(s).commit = s.release.commit }), 'EVIDENCE_OTHER_COMMIT')
      stops(run((s) => { review(s).result = 'failed' }), 'EVIDENCE_FAILED')
      stops(run((s) => { s.evidence.push({ ...review(s) }) }), 'EVIDENCE_DUPLICATE')
    })
    it('one good review does not cover for another that is too old', () => {
      stops(run((s) => { s.artifact!.builtAt = '2090-01-01T12:00:00Z'; review(s).at = NOW; s.evidence.push({ ...review(s), name: 'second', at: LATER }) }), 'EVIDENCE_BEFORE_ARTIFACT')
    })
    it('compares to the nanosecond; the same moment is not before', () => {
      const at = (built: string, reviewed: string) => run((s) => { s.artifact!.builtAt = built; review(s).at = reviewed })
      expect(at('2090-01-01T00:00:00.000000001Z', '2090-01-01T00:00:00.000000001Z').exit).toBe(EXIT.OWNER_DECISION)
      stops(at('2090-01-01T00:00:00.000000002Z', '2090-01-01T00:00:00.000000001Z'), 'EVIDENCE_BEFORE_ARTIFACT')
    })
    it('a review from the future that is also of another artifact: the order is said first', () => stops(run((s) => { Object.assign(review(s), { at: '2090-01-03T00:00:00Z', artifact: 'a'.repeat(64) }) }), 'ORDER_INVALID'))
    it('a review from the future', () => stops(run((s) => { review(s).at = '2090-01-02T00:00:00.000000001Z' }), 'ORDER_INVALID'))
  })

  it('a candidate committed after now', () => stops(check(rc3((s) => { s.evidence = [] }), { now: '2021-01-01T00:00:00Z' }), 'ORDER_INVALID'))
})

describe('the form of the statement', () => {
  it.each<[string, Edit]>([
    ['an unknown field', (s) => { s.approved = true }],
    ['a missing field', (s) => { delete (s as Partial<Statement>).main }],
    ['an unknown field inside', (s) => { Object.assign(s.release, { note: 'x' }) }],
    ['another schema', (s) => { s.schema = 'release-candidate/3' }],
    ['the first schema, where a review did not say what it was of', (s) => { s.schema = 'release-candidate/1' }],
    ['a review that does not say what it is of', (s) => { s.evidence[2]!.kind = 'review' as 'check' }],
    ['an artifact review without the artifact', (s) => { s.evidence[2]!.kind = 'artifact-review' }],
    ['a source review that names an artifact', (s) => { s.evidence[2]!.artifact = 'a'.repeat(64) }],
    ['a check that names an artifact', (s) => { s.evidence[0]!.artifact = 'a'.repeat(64) }],
    ['evidence without the artifact field', (s) => { delete (s.evidence[0] as Partial<Statement['evidence'][0]>).artifact }],
    ['another candidate', (s) => { s.candidate = 'RC-2' as 'RC-1' }],
    ['a short commit', (s) => { s.source.commit = s.source.commit.slice(0, 7) }],
    ['a branch name', (s) => { s.main = 'main' }],
    ['a local time', (s) => { s.release.frozenAt = '2026-12-29T10:00:00+07:00' }],
    ['a date that does not exist', (s) => { s.release.frozenAt = '2026-02-30T10:00:00Z' }],
    ['a deleted file with content', (s) => { s.changes[0]!.change = 'deleted' }],
    ['an added file without', (s) => { s.changes[0]!.blob = null }],
    ['an absolute path', (s) => { s.changes[0]!.path = '/etc/hosts' }],
    ['a path that climbs', (s) => { s.changes[0]!.path = 'tests/../server/x.ts' }],
    ['a list that is an object', (s) => { s.changes = {} as [] }],
    ['a result that is a boolean', (s) => { s.evidence[0]!.result = true as unknown as 'passed' }],
    ['no files', (s) => { s.artifact = { commit: s.source.commit, tree: s.source.tree, lockfile: s.source.tree, node: 'v22.1.0', builtAt: LATER, files: 0, sha256: 'a'.repeat(64) } }],
  ])('%s', (_name, edit) => stops(check(rc3(edit)), 'STATEMENT_INVALID'))

  it.each([['nothing', ' '], ['no JSON', '{'], ['a list', '[]'], ['null', 'null'], ['a field given twice', '{"schema":"release-candidate/2","schema":"release-candidate/2"}']])('%s', (_name, raw) => {
    stops(check({}, { raw }), 'STATEMENT_INVALID')
  })

  it('the file itself: missing, empty, a directory, a link, not UTF-8, too large', () => {
    const good = r.file('good.json', JSON.stringify(rc3()))
    const link = join(r.repo.base, 'link.json')
    rmSync(link, { force: true })
    symlinkSync(good, link)
    writeFileSync(join(r.repo.base, 'latin.json'), Buffer.from([0x7B, 0xFF, 0x7D]))
    for (const file of [join(r.repo.base, 'no.json'), r.file('empty.json', ''), r.repo.base, link, join(r.repo.base, 'latin.json'), r.file('large.json', ' '.repeat(64 * 1024 + 1))]) {
      stops(check({}, { argv: ['--statement', file, '--expected-project', PROJECT] }), 'FILE_UNREADABLE')
    }
  })
})

describe('arguments', () => {
  it.each([[[]], [['--statement', 'x']], [['--expected-project', PROJECT]], [['--statement', 'x', '--expected-project', PROJECT, '--force', 'yes']], [['--statement', 'x', '--statement', 'x', '--expected-project', PROJECT]], [['--statement', '--expected-project', PROJECT]]])('%j', (argv) => {
    expect(check({}, { argv })).toMatchObject({ exit: EXIT.ARGUMENTS, problem: 'ARGUMENTS_INVALID', err: expect.stringContaining('Usage') as string })
  })
})

describe('what it prints', () => {
  it('never the project, a path or a value of the statement', () => {
    const { s, directory } = complete('RC-3')
    for (const result of [check(s, { artifact: directory }), check(edited(s, (x) => { x.project = 'demo-other-project' }))]) {
      expect(result.text + result.err).not.toMatch(/demo-|statement\.json|rules-repo-|closed\.test/)
    }
  })
})

/** The real command on this repository, with the commits the design names */
describe('the command', () => {
  const root = join(import.meta.dirname, '../..')
  const run = (...args: string[]) => spawnSync(process.execPath, ['--import', 'tsx', 'scripts/check-release-candidate.mjs', ...args], { cwd: root, encoding: 'utf8' })

  it('refuses without arguments, and the artifact form ends with 0', () => {
    expect(run('check').status).toBe(EXIT.ARGUMENTS)
    expect(run().status).toBe(EXIT.ARGUMENTS)
    expect(JSON.parse(run('artifact', '--artifact', r.output('cli', 'x\n')).stdout)).toMatchObject({ files: 3, closed: false })
  })

  it('names commits, not branches', () => {
    expect([POLICY.anchor, POLICY.clientChange].every(id => /^[0-9a-f]{40}$/.test(id))).toBe(true)
  })

  it('nothing in a workflow, firebase.json or another script starts it', () => {
    const uses = spawnSync('git', ['grep', '-lE', 'check-release-candidate|candidate:(check|artifact)'], { cwd: root, encoding: 'utf8' }).stdout.split('\n').filter(Boolean)
    expect(uses.filter(f => /^\.github\/|firebase\.json|\.sh$/.test(f))).toEqual([])
  })
})
