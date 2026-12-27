/**
 * A throwaway git repository with synthetic rules, for the rules:verify tests
 * (Phase 12, F153). Test code only: it never touches this repository's index or
 * working tree, and nothing in it comes from production.
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { VARIANTS, type Approval, type Variant } from '../../../scripts/rulesVerify/contract'

export const PROJECT = 'demo-approved-project'

/** Not valid for any purpose; the non-ASCII dash checks that bytes, not characters, are compared */
export const rulesText = (label: string) =>
  `rules_version = '2';\n// ── ${label} ──\nservice cloud.firestore {\n  match /databases/{database}/documents {\n  }\n}\n`

export const TEXT: Record<Variant, string> = { 'R-new': rulesText('new'), 'ER-1': rulesText('emergency one'), 'ER-2': rulesText('emergency two') }

const env = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
}

export class RulesRepo {
  readonly base = realpathSync(mkdtempSync(join(tmpdir(), 'rules-repo-')))
  readonly root = join(this.base, 'repo')

  constructor(files: Record<string, string | Buffer> = { 'firestore.rules': TEXT['R-new'] }) {
    mkdirSync(this.root)
    this.git('init', '--quiet', '--object-format=sha1')
    for (const [path, content] of Object.entries(files)) this.write(path, content)
    this.commit('initial')
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  }

  write(path: string, content: string | Buffer): void {
    mkdirSync(dirname(join(this.root, path)), { recursive: true })
    writeFileSync(join(this.root, path), content)
  }

  commit(message: string): void {
    this.git('add', '--all')
    this.git('commit', '--quiet', '--allow-empty', '--no-verify', '-m', message)
  }

  /** The approval that matches HEAD as it is now */
  approval(variant: Variant = 'R-new'): Approval {
    const path = VARIANTS[variant]
    return {
      project: PROJECT,
      database: '(default)',
      variant,
      path,
      commit: this.git('rev-parse', 'HEAD'),
      tree: this.git('rev-parse', 'HEAD^{tree}'),
      blob: this.git('rev-parse', `HEAD:${path}`),
    }
  }

  remove(): void {
    rmSync(this.base, { recursive: true, force: true })
  }
}

export const argvOf = (a: Approval): string[] => [
  '--expected-project', a.project, '--database', a.database, '--variant', a.variant,
  '--commit', a.commit, '--tree', a.tree, '--blob', a.blob,
]
