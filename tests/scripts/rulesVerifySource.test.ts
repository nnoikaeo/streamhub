/**
 * rules:verify — the approved git source and the deployment bundle (Phase 12,
 * F153). Every repository here is a throwaway one; see fixtures/rulesRepo.ts.
 */
import { chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { checkRulesBundle, createRulesBundle, deployCommandTemplate, withRulesBundle } from '../../scripts/rulesVerify/bundle'
import { exitCodeOf, failureCode, RulesVerifyError, type Approval, type FailureCode } from '../../scripts/rulesVerify/contract'
import { contentSha256 } from '../../scripts/rulesVerify/content'
import { gitEnvironment, readApprovedSource, realGit, type GitRunner } from '../../scripts/rulesVerify/gitSource'
import { RulesRepo, TEXT, rulesText } from './fixtures/rulesRepo'

let repo: RulesRepo
afterEach(() => repo?.remove())

const codeOf = (run: () => unknown): FailureCode | 'no failure' => {
  try {
    run()
  } catch (error) {
    return failureCode(error)
  }
  return 'no failure'
}
const refusal = (approval: Approval, git?: GitRunner) => {
  const code = codeOf(() => readApprovedSource(repo.root, approval, git))
  if (code !== 'no failure') expect(exitCodeOf(code)).toBe(3)
  return code
}

describe('git source', () => {
  beforeEach(() => {
    repo = new RulesRepo()
  })

  it('reads the exact bytes of the approved blob from a clean checkout', () => {
    const approval = repo.approval()
    const source = readApprovedSource(repo.root, approval)
    expect(source.bytes.equals(Buffer.from(TEXT['R-new']))).toBe(true)
    expect(source).toMatchObject({ commit: approval.commit, tree: approval.tree, blob: approval.blob })
  })

  it.each(['ER-1', 'ER-2'] as const)('reads %s from its own path', (variant) => {
    repo.write(repo.approval().path, TEXT['R-new'])
    repo.write(`rules/emergency/${variant.toLowerCase()}.rules`, TEXT[variant])
    repo.commit('emergency')
    expect(readApprovedSource(repo.root, repo.approval(variant)).bytes.toString()).toBe(TEXT[variant])
  })

  it('N12: a variant without a file, and the blob of another variant', () => {
    const approval = repo.approval()
    expect(refusal({ ...approval, variant: 'ER-1', path: 'rules/emergency/er-1.rules' })).toBe('SOURCE_MISSING')
    repo.write('rules/emergency/er-1.rules', TEXT['ER-1'])
    repo.write('rules/emergency/er-2.rules', TEXT['ER-2'])
    repo.commit('emergency')
    expect(refusal({ ...repo.approval('ER-1'), blob: repo.approval('ER-2').blob })).toBe('BLOB_MISMATCH')
  })

  it('N31: R-new asked for with the blob of the emergency rules', () => {
    repo.write('rules/emergency/er-2.rules', TEXT['ER-2'])
    repo.commit('emergency')
    expect(refusal({ ...repo.approval('R-new'), blob: repo.approval('ER-2').blob })).toBe('BLOB_MISMATCH')
  })

  it.each([['commit', 'COMMIT_MISMATCH'], ['tree', 'TREE_MISMATCH'], ['blob', 'BLOB_MISMATCH']])('N5: wrong %s', (field, code) => {
    expect(refusal({ ...repo.approval(), [field]: 'd'.repeat(40) })).toBe(code)
  })

  it('N5: the approved commit exists but is not HEAD', () => {
    const approved = repo.approval()
    repo.commit('later')
    expect(refusal(approved)).toBe('COMMIT_MISMATCH')
  })

  it('N6: a change that is only staged', () => {
    const approval = repo.approval()
    repo.write('firestore.rules', rulesText('staged'))
    repo.git('add', 'firestore.rules')
    repo.write('firestore.rules', TEXT['R-new'])
    expect(refusal(approval)).toBe('WORKTREE_DIRTY')
  })

  it('an unstaged change, in the rules or anywhere else', () => {
    repo.write('other.txt', 'one\n')
    repo.commit('other')
    const approval = repo.approval()
    repo.write('other.txt', 'two\n')
    expect(refusal(approval)).toBe('WORKTREE_DIRTY')
    repo.write('other.txt', 'one\n')
    repo.write('firestore.rules', rulesText('edited'))
    expect(refusal(approval)).toBe('WORKTREE_DIRTY')
  })

  it('N7: an untracked file, also in a subdirectory', () => {
    const approval = repo.approval()
    repo.write('new/file.txt', 'x\n')
    expect(refusal(approval)).toBe('WORKTREE_DIRTY')
  })

  it('N7: a file under scripts/ that only .git/info/exclude hides', () => {
    const approval = repo.approval()
    writeFileSync(join(repo.root, '.git/info/exclude'), 'local.*\n')
    repo.write('local.json', '{}\n')
    expect(refusal(approval)).toBe('no failure')
    repo.write('scripts/local.ts', 'x\n')
    expect(refusal(approval)).toBe('WORKTREE_DIRTY')
  })

  it.each(['--assume-unchanged', '--skip-worktree'])('N8: %s hides an edit from git status', (flag) => {
    const approval = repo.approval()
    repo.git('update-index', flag, 'firestore.rules')
    repo.write('firestore.rules', rulesText('hidden'))
    expect(repo.git('status', '--porcelain')).toBe('')
    expect(refusal(approval)).toBe('INDEX_FLAGS_SET')
  })

  it('the file on disk is compared without git filters', () => {
    // A clean filter makes git see the committed content whatever is on disk
    repo.write('.gitattributes', 'firestore.rules filter=fake\n')
    repo.commit('attributes')
    const approval = repo.approval()
    writeFileSync(join(repo.base, 'committed'), TEXT['R-new'])
    repo.git('config', 'filter.fake.clean', `cat '${join(repo.base, 'committed')}'`)
    repo.write('firestore.rules', rulesText('wen')) // same size as the original, or git skips the filter
    expect(repo.git('status', '--porcelain')).toBe('')
    expect(refusal(approval)).toBe('WORKTREE_SOURCE_DIFFERS')
  })

  it('a replace object does not stand in for the approved commit', () => {
    const approval = repo.approval()
    repo.write('firestore.rules', rulesText('replacement'))
    repo.commit('replacement')
    const replacement = repo.git('rev-parse', 'HEAD')
    repo.git('reset', '--quiet', '--hard', approval.commit)
    repo.git('replace', approval.commit, replacement)
    expect(repo.git('show', `${approval.commit}:firestore.rules`)).toContain('replacement')
    expect(readApprovedSource(repo.root, approval).bytes.toString()).toBe(TEXT['R-new'])
  })

  it('a symlink or an executable is not a rules file', () => {
    unlinkSync(join(repo.root, 'firestore.rules'))
    symlinkSync('elsewhere.rules', join(repo.root, 'firestore.rules'))
    repo.commit('link')
    expect(refusal(repo.approval())).toBe('SOURCE_NOT_REGULAR')
    unlinkSync(join(repo.root, 'firestore.rules'))
    repo.write('firestore.rules', TEXT['R-new'])
    chmodSync(join(repo.root, 'firestore.rules'), 0o755)
    repo.commit('executable')
    expect(refusal(repo.approval())).toBe('SOURCE_NOT_REGULAR')
  })

  it.each([
    ['BOM', '\uFEFFrules\n', 'SOURCE_BOM'],
    ['CRLF', 'rules\r\n', 'SOURCE_LINE_ENDING'],
    ['no final line feed', 'rules', 'SOURCE_FINAL_NEWLINE'],
    ['empty', '', 'SOURCE_EMPTY'],
    ['invalid UTF-8', Buffer.from([0xC3, 0x28, 0x0A]), 'SOURCE_ENCODING'],
  ])('N27: approved but unusable content: %s', (_, content, code) => {
    repo.write('firestore.rules', content)
    repo.commit('content')
    expect(refusal(repo.approval())).toBe(code)
  })

  it('a directory inside another repository is not that repository', () => {
    const approval = repo.approval()
    mkdirSync(join(repo.root, 'inner'))
    expect(codeOf(() => readApprovedSource(join(repo.root, 'inner'), approval))).toBe('REPOSITORY_MISMATCH')
  })

  it('GIT_* variables of the caller do not choose the repository', () => {
    const other = new RulesRepo({ 'firestore.rules': rulesText('other repository') })
    try {
      const env = { ...process.env, GIT_DIR: join(other.root, '.git'), GIT_WORK_TREE: other.root, GIT_INDEX_FILE: '/nonexistent' }
      const approval = repo.approval()
      expect(readApprovedSource(repo.root, approval, realGit(repo.root, { env })).bytes.toString()).toBe(TEXT['R-new'])
      expect(Object.keys(gitEnvironment(env)).filter(k => /DIR|WORK_TREE|INDEX/.test(k) && k.startsWith('GIT_'))).toEqual([])
    } finally {
      other.remove()
    }
  })
})

describe('N9, N10: git that does not answer', () => {
  let bin = ''
  beforeEach(() => {
    repo = new RulesRepo()
    bin = join(repo.base, 'bin')
    mkdirSync(bin)
  })
  /** A `git` that runs this shell line, for realGit's own handling */
  const fakeGit = (body: string, timeoutMs?: number) => {
    writeFileSync(join(bin, 'git'), `#!/bin/sh\n${body}\n`, { mode: 0o755 })
    return realGit(repo.root, { env: { PATH: `${bin}:/usr/bin:/bin` }, timeoutMs })
  }

  it('not installed', () => {
    expect(refusal(repo.approval(), realGit(repo.root, { env: { PATH: bin } }))).toBe('GIT_UNAVAILABLE')
  })
  it('N10: fails with empty output', () => {
    expect(refusal(repo.approval(), fakeGit('exit 128'))).toBe('GIT_UNAVAILABLE')
  })
  it('fails after printing something', () => {
    expect(codeOf(() => fakeGit('echo fine; exit 1')(['status']))).toBe('GIT_UNAVAILABLE')
  })
  it('killed by a signal', () => {
    expect(codeOf(() => fakeGit('kill -9 $$')(['status']))).toBe('GIT_UNAVAILABLE')
  })
  it('hangs', () => {
    expect(codeOf(() => fakeGit('exec sleep 20', 200)(['status']))).toBe('GIT_UNAVAILABLE')
  })

  it.each(['rev-parse', 'ls-tree', 'ls-files', 'status', 'cat-file'])('N10: %s alone fails; nothing reads that as empty', (command) => {
    const real = realGit(repo.root)
    const git: GitRunner = (args) => {
      if (args[0] === command) throw new RulesVerifyError('GIT_UNAVAILABLE')
      return real(args)
    }
    expect(refusal(repo.approval(), git)).toBe('GIT_UNAVAILABLE')
  })

  it('bytes that do not hash to the approved blob', () => {
    const real = realGit(repo.root)
    const git: GitRunner = args => args[0] === 'cat-file' ? Buffer.concat([real(args), Buffer.from('\n')]) : real(args)
    expect(refusal(repo.approval(), git)).toBe('BLOB_CORRUPT')
  })
})

describe('bundle', () => {
  const source = Buffer.from(TEXT['R-new'])
  const target = { database: '(default)' } as const
  let parent = ''
  beforeEach(() => {
    parent = mkdtempSync(join(tmpdir(), 'rules-bundle-test-'))
  })
  afterEach(() => rmSync(parent, { recursive: true, force: true }))

  it('holds the approved bytes and one rules target, in a new private directory', () => {
    const bundle = createRulesBundle(source, target, parent)
    expect(readdirSync(bundle.dir).sort()).toEqual(['firebase.json', 'firestore.rules'])
    expect(readFileSync(join(bundle.dir, 'firestore.rules')).equals(source)).toBe(true)
    expect(JSON.parse(readFileSync(bundle.configPath, 'utf8'))).toEqual({ firestore: { database: '(default)', rules: 'firestore.rules' } })
    expect(statSync(bundle.dir).mode & 0o777).toBe(0o700)
    expect(bundle.content).toBe(contentSha256(source))
    bundle.remove()
    expect(readdirSync(parent)).toEqual([])
  })

  it('is removed after use, also when the use fails', () => {
    expect(withRulesBundle(source, target, b => b.content, parent)).toBe(contentSha256(source))
    expect(() => withRulesBundle(source, target, () => {
      throw new Error('x')
    }, parent)).toThrow('x')
    expect(readdirSync(parent)).toEqual([])
  })

  it('a parent that does not exist', () => {
    expect(codeOf(() => createRulesBundle(source, target, join(parent, 'missing')))).toBe('BUNDLE_FAILED')
  })

  const tampered = (change: (dir: string) => void) => {
    const { dir } = createRulesBundle(source, target, parent)
    change(dir)
    const code = codeOf(() => checkRulesBundle(dir, source, '(default)'))
    if (code !== 'no failure') expect(exitCodeOf(code)).toBe(3)
    return code
  }

  it('N23: one byte more, less or different', () => {
    for (const bytes of [Buffer.concat([source, Buffer.from('\n')]), source.subarray(1), Buffer.from(TEXT['R-new'].replace('2', '1'))]) {
      expect(tampered(dir => writeFileSync(join(dir, 'firestore.rules'), bytes))).toBe('BUNDLE_CONTENT_MISMATCH')
    }
  })

  it.each([
    ['another rules path', { firestore: { database: '(default)', rules: '../firestore.rules' } }],
    ['another database', { firestore: { database: 'other', rules: 'firestore.rules' } }],
    ['several databases', { firestore: [{ database: '(default)', rules: 'firestore.rules' }] }],
    ['hosting as well', { firestore: { database: '(default)', rules: 'firestore.rules' }, hosting: { public: '.' } }],
    ['a predeploy hook', { firestore: { database: '(default)', rules: 'firestore.rules', predeploy: 'x' } }],
    ['nothing', {}],
  ])('N11: a configuration with %s', (_, config) => {
    expect(tampered(dir => writeFileSync(join(dir, 'firebase.json'), JSON.stringify(config)))).toBe('BUNDLE_CONFIG_UNEXPECTED')
  })

  it('N11: a configuration that is not JSON', () => {
    expect(tampered(dir => writeFileSync(join(dir, 'firebase.json'), '{'))).toBe('BUNDLE_CONFIG_UNEXPECTED')
  })

  it.each([
    ['an extra file', (dir: string) => writeFileSync(join(dir, '.env'), 'X=1')],
    ['a missing file', (dir: string) => unlinkSync(join(dir, 'firebase.json'))],
    ['a symlink to the same content', (dir: string) => {
      writeFileSync(join(parent, 'same'), source)
      unlinkSync(join(dir, 'firestore.rules'))
      symlinkSync(join(parent, 'same'), join(dir, 'firestore.rules'))
    }],
    ['a hard link to the same content', (dir: string) => {
      writeFileSync(join(parent, 'same'), source)
      unlinkSync(join(dir, 'firestore.rules'))
      linkSync(join(parent, 'same'), join(dir, 'firestore.rules'))
    }],
  ])('N11: %s', (_, change) => {
    expect(tampered(change)).toBe('BUNDLE_UNEXPECTED_FILE')
  })

  it('the command template names one target and has no --force', () => {
    expect(deployCommandTemplate({ configPath: '/tmp/it\'s here/firebase.json' }, { project: 'demo-approved' }))
      .toBe(`firebase deploy --only firestore:rules --project demo-approved --config '/tmp/it'\\''s here/firebase.json'`)
  })
})
