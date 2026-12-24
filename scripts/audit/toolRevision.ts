/**
 * Which code produced a production report (P0-1 PR-0c.1, review F16): the
 * commit, and a refusal when the working tree differs from it — a report must
 * be traceable to reviewed code. Local git only; no network. Each git call
 * has its own 10 s timeout: it runs synchronously, where the run's deadline
 * timer cannot fire.
 */

import { execFileSync } from 'node:child_process'
import { AuditError } from './cliError'

export interface ToolRevision {
  gitSha: string
  dirty: false
  node: string
}

export type GitRunner = (args: string[]) => string

export const realGit = (repoRoot: string): GitRunner => args =>
  execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 })

export function toolRevision(git: GitRunner): ToolRevision {
  let sha: string
  let status: string
  try {
    sha = git(['rev-parse', 'HEAD']).trim()
    status = git(['status', '--porcelain', '--untracked-files=normal'])
  } catch {
    throw new AuditError('Could not read the git revision of the audit tool', 'TOOL_REVISION_UNREADABLE')
  }
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new AuditError('Could not read the git revision of the audit tool', 'TOOL_REVISION_UNREADABLE')
  if (status.trim() !== '') throw new AuditError('The working tree has changes — run the audit from a clean checkout of the approved commit', 'TOOL_TREE_DIRTY')
  return { gitSha: sha, dirty: false, node: process.version }
}
