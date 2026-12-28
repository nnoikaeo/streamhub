/**
 * The identity of a build output: one hash over the name, size and content of
 * every file (A3-Pre). It says that two directories are the same. It cannot say
 * which commit a directory was built from; that part of a statement is a claim.
 */

import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { CandidateError, CLOSING_MARK } from './contract'

export interface ArtifactIdentity {
  files: number
  sha256: string
  /** `<sha256> <size> <path>` per file in byte order of the path; a link has its target in place of content */
  lines: string[]
  /** The server bundle contains the answer of the closing middleware */
  closed: boolean
}

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')

export function identify(directory: string): ArtifactIdentity {
  try {
    return read(realpathSync(directory))
  } catch (error) {
    throw error instanceof CandidateError ? error : new CandidateError('ARTIFACT_UNREADABLE')
  }
}

function read(root: string): ArtifactIdentity {
  const lines: string[] = []
  const pathOf = (l: string) => l.slice(l.indexOf(' ', 65) + 1)
  let closed = false
  const walk = (directory: string) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name)
      const shown = relative(root, path).split(sep).join('/')
      const stat = lstatSync(path)
      // A line break in a name could make two different trees read the same
      if (/[\r\n]/.test(name)) throw new Error('name')
      if (stat.isDirectory()) {
        walk(path)
      } else if (stat.isSymbolicLink()) {
        const target = realpathSync(path)
        if (!target.startsWith(root + sep)) throw new Error('outside')
        lines.push(`${sha256(`link ${readlinkSync(path)}`)} link ${shown}`)
      } else if (stat.isFile()) {
        const bytes = readFileSync(path)
        if (/^server\/(?!node_modules\/).*\.[cm]?js$/.test(shown) && bytes.includes(CLOSING_MARK)) closed = true
        lines.push(`${sha256(bytes)} ${bytes.length} ${shown}`)
      } else {
        throw new Error('type')
      }
    }
  }
  if (!lstatSync(root).isDirectory()) throw new Error('directory')
  walk(root)
  // Hashing one part of the output, or what is around it, would ask the wrong files whether the server is closed
  if (!lines.some(l => /^[0-9a-f]{64} \d+ server\/index\.mjs$/.test(l)) || !lines.some(l => pathOf(l).startsWith('public/'))) throw new CandidateError('ARTIFACT_NOT_OUTPUT')
  lines.sort((a, b) => Buffer.compare(Buffer.from(pathOf(a)), Buffer.from(pathOf(b))))
  return { files: lines.length, sha256: sha256(`${lines.join('\n')}\n`), lines, closed }
}
