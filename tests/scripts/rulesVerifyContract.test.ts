/**
 * rules:verify — arguments, content rules, credential and what a failure prints
 * (Phase 12, F153). N-numbers are the negative tests of the approved design.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { describeFailure, exitCodeOf, failureCode, parseApproval, RulesVerifyError } from '../../scripts/rulesVerify/contract'
import { activeBytes, assertRulesSource, assertSameContent, contentSha256, gitBlobId } from '../../scripts/rulesVerify/content'
import { assertCredentialProject, loadServiceAccount } from '../../scripts/rulesVerify/credential'

const codeOf = (run: () => unknown): string => {
  try {
    run()
  } catch (error) {
    return failureCode(error)
  }
  return 'no failure'
}

const A = 'a'.repeat(40)
const VALID = ['--expected-project', 'demo-approved', '--database', '(default)', '--variant', 'R-new', '--commit', A, '--tree', 'b'.repeat(40), '--blob', 'c'.repeat(40)]
/** VALID with one flag's value replaced, or the flag dropped */
const having = (flag: string, value?: string) => {
  const i = VALID.indexOf(flag)
  return value === undefined ? VALID.toSpliced(i, 2) : VALID.with(i + 1, value)
}

describe('arguments', () => {
  it('accepts the complete contract, in any order', () => {
    const parsed = parseApproval(VALID)
    expect(parsed).toEqual({
      project: 'demo-approved', database: '(default)', variant: 'R-new', path: 'firestore.rules',
      commit: A, tree: 'b'.repeat(40), blob: 'c'.repeat(40),
    })
    expect(parseApproval([...VALID.slice(6), ...VALID.slice(0, 6)])).toEqual(parsed)
  })

  it.each([['ER-1', 'rules/emergency/er-1.rules'], ['ER-2', 'rules/emergency/er-2.rules']])('%s maps to its own path', (variant, path) => {
    expect(parseApproval(having('--variant', variant)).path).toBe(path)
  })

  it('N26: no arguments is a missing argument, exit 2', () => {
    expect(codeOf(() => parseApproval([]))).toBe('ARGUMENT_MISSING')
    expect(exitCodeOf('ARGUMENT_MISSING')).toBe(2)
  })

  it.each(['--expected-project', '--database', '--variant', '--commit', '--tree', '--blob'])('N4, N25: %s has no default', (flag) => {
    expect(codeOf(() => parseApproval(having(flag)))).toBe('ARGUMENT_MISSING')
    expect(codeOf(() => parseApproval(having(flag, '')))).toBe('ARGUMENT_MISSING')
    expect(codeOf(() => parseApproval(having(flag, '  ')))).toBe('ARGUMENT_MISSING')
  })

  it.each([
    ['unknown flag', [...VALID, '--force', 'yes'], 'ARGUMENT_UNKNOWN'],
    ['the removed --print', [...VALID, '--print'], 'ARGUMENT_UNKNOWN'],
    ['--flag=value', ['--expected-project=demo-approved', ...VALID.slice(2)], 'ARGUMENT_UNKNOWN'],
    ['positional', ['demo-approved', ...VALID], 'ARGUMENT_UNKNOWN'],
    ['duplicate, same value', [...VALID, '--commit', A], 'ARGUMENT_DUPLICATE'],
    ['a flag where a value belongs', ['--commit', '--tree', ...VALID], 'ARGUMENT_MISSING'],
    ['flag without value at the end', [...having('--blob'), '--blob'], 'ARGUMENT_MISSING'],
    ['project with a path', having('--expected-project', 'demo/../other'), 'PROJECT_MALFORMED'],
    ['project with a shell character', having('--expected-project', 'demo-a;ls'), 'PROJECT_MALFORMED'],
    ['project with a trailing newline', having('--expected-project', 'demo-approved\n'), 'PROJECT_MALFORMED'],
    ['short object id', having('--commit', 'abc1234'), 'OBJECT_ID_MALFORMED'],
    ['ref instead of an id', having('--commit', 'HEAD'), 'OBJECT_ID_MALFORMED'],
    ['uppercase id', having('--tree', 'B'.repeat(40)), 'OBJECT_ID_MALFORMED'],
    ['variant that does not exist', having('--variant', 'R-old'), 'VARIANT_UNSUPPORTED'],
    ['variant named like an object member', having('--variant', 'toString'), 'VARIANT_UNSUPPORTED'],
  ])('refuses: %s', (_, argv, code) => {
    expect(codeOf(() => parseApproval(argv))).toBe(code)
    expect(exitCodeOf(code as 'ARGUMENT_UNKNOWN')).toBe(2)
  })

  it.each(['other', 'default', '(default) ', '(DEFAULT)'])('N4: database %j is another target, exit 4', (database) => {
    expect(codeOf(() => parseApproval(having('--database', database)))).toBe('DATABASE_UNSUPPORTED')
    expect(exitCodeOf('DATABASE_UNSUPPORTED')).toBe(4)
  })

  it('N22: a content SHA-256 is refused where a git object id belongs', () => {
    const hash = contentSha256(Buffer.from('x\n'))
    for (const flag of ['--commit', '--tree', '--blob']) {
      expect(codeOf(() => parseApproval(having(flag, hash)))).toBe('OBJECT_ID_IS_CONTENT_HASH')
    }
  })
})

describe('content', () => {
  it('N22: a git blob id and a content SHA-256 are different values of the same bytes', () => {
    const bytes = Buffer.from('hello\n')
    expect(gitBlobId(bytes)).toBe('ce013625030ba8dba906f756967f9e9ca394464a')
    expect(contentSha256(bytes)).toBe('5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03')
  })

  it.each([
    ['a BOM', Buffer.from('\uFEFFrules\n'), 'SOURCE_BOM'],
    ['a BOM inside', Buffer.from('ru\uFEFFles\n'), 'SOURCE_BOM'],
    ['CRLF', Buffer.from('rules\r\n'), 'SOURCE_LINE_ENDING'],
    ['a lone CR', Buffer.from('ru\rles\n'), 'SOURCE_LINE_ENDING'],
    ['invalid UTF-8', Buffer.from([0x72, 0xC3, 0x28, 0x0A]), 'SOURCE_ENCODING'],
    ['no bytes', Buffer.alloc(0), 'SOURCE_EMPTY'],
    ['only whitespace', Buffer.from(' \n'), 'SOURCE_EMPTY'],
    ['no final line feed', Buffer.from('rules'), 'SOURCE_FINAL_NEWLINE'],
    ['two final line feeds', Buffer.from('rules\n\n'), 'SOURCE_FINAL_NEWLINE'],
    ['a NUL', Buffer.from('ru\0les\n'), 'SOURCE_CONTROL_CHARACTER'],
    ['a line separator', Buffer.from('ru\u2028les\n'), 'SOURCE_CONTROL_CHARACTER'],
  ])('N27: refuses %s, exit 3', (_, bytes, code) => {
    expect(codeOf(() => assertRulesSource(bytes))).toBe(code)
    expect(exitCodeOf(code as 'SOURCE_BOM')).toBe(3)
  })

  it('accepts UTF-8 with one final line feed', () => {
    expect(codeOf(() => assertRulesSource(Buffer.from('// ── กฎ ──\n\tallow\n')))).toBe('no failure')
  })

  it.each([
    ['one letter', 'allow Read;\n', 'CONTENT_MISMATCH'],
    ['CRLF', 'allow read;\r\n', 'CONTENT_IDENTITY_UNPROVEN'],
    ['no final line feed', 'allow read;', 'CONTENT_IDENTITY_UNPROVEN'],
    ['trailing space', 'allow read; \n', 'CONTENT_IDENTITY_UNPROVEN'],
    ['nothing', '', 'CONTENT_MISMATCH'],
  ])('N24, N28: active rules that differ by %s never pass, exit 1', (_, active, code) => {
    expect(codeOf(() => assertSameContent(Buffer.from('allow read;\n'), Buffer.from(active)))).toBe(code)
    expect(exitCodeOf(code as 'CONTENT_MISMATCH')).toBe(1)
  })

  it('a lone surrogate has no bytes to compare', () => {
    expect(codeOf(() => activeBytes('a\uD800'))).toBe('API_RESPONSE_INVALID')
  })
})

describe('credential', () => {
  let dir = ''
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rules-credential-'))
  })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  const key = { project_id: 'demo-approved', client_email: 'fake@example.invalid', private_key: 'FAKE-KEY' }
  const account = { projectId: 'demo-approved', clientEmail: 'fake@example.invalid', privateKey: 'FAKE-KEY' }

  it('reads the key from the environment, a file, or .env.local, the environment first', () => {
    writeFileSync(join(dir, 'key.json'), JSON.stringify(key))
    writeFileSync(join(dir, '.env.local'), `# note\nOTHER=1\nGOOGLE_SERVICE_ACCOUNT_KEY='${JSON.stringify(key)}'\n`)
    expect(loadServiceAccount(dir, {})).toEqual(account)
    expect(loadServiceAccount(dir, { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ ...key, project_id: 'demo-env' }) }).projectId).toBe('demo-env')
    rmSync(join(dir, '.env.local'))
    expect(loadServiceAccount(dir, { GOOGLE_APPLICATION_CREDENTIALS: join(dir, 'key.json') })).toEqual(account)
  })

  it('does not put anything from .env.local into the process', () => {
    writeFileSync(join(dir, '.env.local'), `RULES_VERIFY_CANARY=1\nGOOGLE_SERVICE_ACCOUNT_KEY=${JSON.stringify(key)}\n`)
    const before = { ...process.env }
    loadServiceAccount(dir, {})
    expect(process.env).toEqual(before)
  })

  it.each([
    ['nothing configured', {}, 'CREDENTIAL_MISSING'],
    ['not JSON', { GOOGLE_SERVICE_ACCOUNT_KEY: 'SECRET-TEXT' }, 'CREDENTIAL_UNREADABLE'],
    ['no such file', { GOOGLE_APPLICATION_CREDENTIALS: '/nonexistent/key.json' }, 'CREDENTIAL_UNREADABLE'],
    ['no key', { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ project_id: 'demo-approved' }) }, 'CREDENTIAL_UNREADABLE'],
    ['N3: no project', { GOOGLE_SERVICE_ACCOUNT_KEY: JSON.stringify({ ...key, project_id: undefined }) }, 'CREDENTIAL_PROJECT_MISSING'],
    ['N3: JSON null', { GOOGLE_SERVICE_ACCOUNT_KEY: 'null' }, 'CREDENTIAL_PROJECT_MISSING'],
  ])('%s is exit 2', (_, env, code) => {
    expect(codeOf(() => loadServiceAccount(dir, env))).toBe(code)
    expect(exitCodeOf(code as 'CREDENTIAL_MISSING')).toBe(2)
  })

  // CR-575-03. Every key names its place, so the test sees which one was chosen
  const INLINE = 'GOOGLE_SERVICE_ACCOUNT_KEY'
  const PATH = 'GOOGLE_APPLICATION_CREDENTIALS'
  const keyOf = (place: string) => JSON.stringify({ ...key, project_id: `demo-${place}` })
  const keyFile = (place: string) => {
    writeFileSync(join(dir, `${place}.json`), keyOf(place))
    return join(dir, `${place}.json`)
  }
  const local = (...lines: string[]) => writeFileSync(join(dir, '.env.local'), `${lines.join('\n')}\n`)
  const chosen = (env: NodeJS.ProcessEnv) => loadServiceAccount(dir, env).projectId

  it('K01: a path in the environment wins over an inline key in .env.local', () => {
    local(`${INLINE}=${keyOf('local')}`)
    expect(chosen({ [PATH]: keyFile('explicit') })).toBe('demo-explicit')
  })

  it('K02: an inline key in the environment wins over a path in .env.local', () => {
    local(`${PATH}=${keyFile('local')}`)
    expect(chosen({ [INLINE]: keyOf('explicit') })).toBe('demo-explicit')
  })

  it.each<[string, () => NodeJS.ProcessEnv, string]>([
    ['K03: both in the environment', () => ({ [INLINE]: keyOf('one'), [PATH]: keyFile('one') }), 'CREDENTIAL_AMBIGUOUS'],
    ['K04, K09: an explicit key that is not JSON', () => ({ [INLINE]: '{' }), 'CREDENTIAL_UNREADABLE'],
    ['K05: an explicit file that is not there', () => ({ [PATH]: join(dir, 'missing.json') }), 'CREDENTIAL_UNREADABLE'],
    ['K06: an explicit key that is empty', () => ({ [INLINE]: '' }), 'CREDENTIAL_EMPTY'],
    ['K06: an explicit path that is blank', () => ({ [PATH]: '  ' }), 'CREDENTIAL_EMPTY'],
    ['K06: one blank and one good', () => ({ [INLINE]: '', [PATH]: keyFile('one') }), 'CREDENTIAL_AMBIGUOUS'],
  ])('%s fails although .env.local has a good one, exit 2', (_, env, code) => {
    local(`${INLINE}=${keyOf('local')}`)
    expect(codeOf(() => loadServiceAccount(dir, env()))).toBe(code)
    expect(exitCodeOf(code as 'CREDENTIAL_EMPTY')).toBe(2)
  })

  it('K07: .env.local is used when the environment names nothing', () => {
    local('# GOOGLE_SERVICE_ACCOUNT_KEY=commented out', 'GOOGLE_SERVICE_ACCOUNT_KEY_ID=another name', `  export ${PATH} = "${keyFile('local')}"`)
    expect(chosen({})).toBe('demo-local')
  })

  it('K11: with an explicit credential .env.local is not opened', () => {
    // A directory cannot be read as a file, so opening it would fail
    mkdirSync(join(dir, '.env.local'))
    expect(chosen({ [INLINE]: keyOf('explicit') })).toBe('demo-explicit')
    expect(codeOf(() => loadServiceAccount(dir, {}))).toBe('CREDENTIAL_UNREADABLE')
  })

  it.each([
    ['K12: the same setting twice', [`${INLINE}=${keyOf('one')}`, `${INLINE}=${keyOf('two')}`], 'CREDENTIAL_AMBIGUOUS'],
    ['K12: both settings', [`${INLINE}=${keyOf('one')}`, `${PATH}=/somewhere.json`], 'CREDENTIAL_AMBIGUOUS'],
    ['a blank setting', [`${INLINE}=""`], 'CREDENTIAL_EMPTY'],
    ['a setting without =', [INLINE], 'CREDENTIAL_UNREADABLE'],
    ['a quote that is not closed', [`${INLINE}='${keyOf('one')}`], 'CREDENTIAL_UNREADABLE'],
  ])('%s in .env.local, exit 2', (_, lines, code) => {
    local(...lines)
    expect(codeOf(() => loadServiceAccount(dir, {}))).toBe(code)
    expect(exitCodeOf(code as 'CREDENTIAL_EMPTY')).toBe(2)
  })

  it('N2: another project is exit 4', () => {
    expect(codeOf(() => assertCredentialProject(account, 'demo-other'))).toBe('CREDENTIAL_PROJECT_MISMATCH')
    expect(exitCodeOf('CREDENTIAL_PROJECT_MISMATCH')).toBe(4)
  })
})

describe('N21: what a failure says', () => {
  it('is fixed text; an unknown error says nothing about itself', () => {
    const leaky = Object.assign(new Error('Bearer ya29.SECRET'), { config: { headers: { Authorization: 'Bearer ya29.SECRET' } } })
    expect(failureCode(leaky)).toBe('UNEXPECTED')
    expect(describeFailure(failureCode(leaky))).not.toContain('SECRET')
    expect(exitCodeOf('UNEXPECTED')).toBe(5)
    expect(new RulesVerifyError('GIT_UNAVAILABLE').cause).toBeUndefined()
  })
})
