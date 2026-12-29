/**
 * A throwaway history in the shape of develop: the client before PR-1c, the
 * client change, a later server change (the release), then a candidate. Test
 * code only; nothing in it is of this repository or of production.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CLOSING_FILE, SCHEMA, type CandidateName, type Policy, type Statement } from '../../../scripts/releaseCandidate/contract'
import { RulesRepo } from './rulesRepo'

export const PROJECT = 'demo-approved-project'
export const CLOSING = 'export default () => ({ success: false, code: \'SERVER_CLOSED\' })\n'
export const OWN_TEST = 'it(\'is closed\', () => {})\n'

export class CandidateRepo {
  readonly repo = new RulesRepo({
    '.nvmrc': '22\n', 'package-lock.json': '{}\n', 'firestore.rules': 'rules\n',
    'app/page.vue': 'old page\n', 'app/kept.ts': 'kept\n',
    'server/middleware/auth.ts': 'auth\n', 'tests/page.test.ts': 'old test\n', 'tests/server.test.ts': 'server test\n',
  })

  readonly anchor = this.head()
  readonly clientChange = this.step('client change', {
    'app/page.vue': 'new page\n', 'app/session.ts': 'session\n', 'tests/page.test.ts': 'new test\n', 'tests/session.test.ts': 'session test\n',
  })

  release = this.step('server change', { 'server/api/x.get.ts': 'x\n', 'tests/x.test.ts': 'x test\n', 'tests/server/old.test.ts': OWN_TEST })
  readonly policy: Policy = { anchor: this.anchor, clientChange: this.clientChange, checks: ['checks', 'rules'] }

  get root() { return this.repo.root }
  head() { return this.repo.git('rev-parse', 'HEAD') }

  /** null deletes the file */
  step(message: string, files: Record<string, string | null>): string {
    for (const [path, content] of Object.entries(files)) {
      if (content === null) this.repo.git('rm', '-q', '--', path)
      else this.repo.write(path, content)
    }
    this.repo.commit(message)
    return this.head()
  }

  /** Starts again from the release */
  candidate(files: Record<string, string | null>): string {
    this.repo.git('checkout', '-q', '--detach', this.release)
    return this.step('candidate', files)
  }

  closed(more: Record<string, string | null> = {}) {
    return this.candidate({ [CLOSING_FILE]: CLOSING, 'tests/server/closed.test.ts': OWN_TEST, ...more })
  }

  restored(more: Record<string, string | null> = {}) {
    return this.candidate({ 'app/page.vue': 'old page\n', 'app/session.ts': null, 'tests/page.test.ts': 'old test\n', 'tests/session.test.ts': null, ...more })
  }

  /** What a correct statement about `source` says, changes included */
  statement(candidate: CandidateName, source: string): Statement & { schema: string } {
    const { git } = { git: (...args: string[]) => this.repo.git(...args) }
    const names = { A: 'added', M: 'modified', D: 'deleted' } as const
    const changes = git('diff', '--no-renames', '--name-status', this.release, source).split('\n').filter(Boolean).map((l) => {
      const [letter, path] = l.split('\t') as [keyof typeof names, string]
      return { path, change: names[letter], blob: letter === 'D' ? null : git('rev-parse', `${source}:${path}`) }
    })
    const passed = (kind: 'check' | 'source-review', name: string) => ({ kind, name, commit: source, artifact: null, result: 'passed' as const, at: LATER })
    return {
      schema: SCHEMA, candidate, project: PROJECT, main: this.anchor,
      release: { commit: this.release, tree: git('rev-parse', `${this.release}^{tree}`), frozenAt: new Date(Number(git('show', '-s', '--format=%ct', this.release)) * 1000).toISOString() },
      source: { commit: source, tree: git('rev-parse', `${source}^{tree}`) },
      changes, artifact: null,
      evidence: [passed('check', 'checks'), passed('check', 'rules'), passed('source-review', 'independent')],
    }
  }

  /** A made-up build output outside the repository */
  output(name: string, server: string, page = 'page\n'): string {
    const root = join(this.repo.base, name)
    for (const [path, content] of [['server/index.mjs', 'import \'./chunks/a.mjs\'\n'], ['server/chunks/a.mjs', server], ['public/index.html', page]] as const) {
      mkdirSync(dirname(join(root, path)), { recursive: true })
      writeFileSync(join(root, path), content)
    }
    return root
  }

  file(name: string, content: string): string {
    const path = join(this.repo.base, name)
    writeFileSync(path, content)
    return path
  }

  remove() { this.repo.remove() }
}

/** After every commit of a test run, before NOW */
export const LATER = '2090-01-01T00:00:00Z'
export const NOW = '2090-01-02T00:00:00Z'
