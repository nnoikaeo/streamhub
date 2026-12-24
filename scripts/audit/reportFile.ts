/**
 * The production report file (P0-1 PR-0c.1, review F16, F22, F27).
 *
 * - Created private from the first byte: umask 077 for the process, and the
 *   file opened with O_CREAT|O_EXCL|O_NOFOLLOW, mode 0600 — never a file
 *   that existed before, never through a symlink.
 * - The directory must already exist, be a real directory (not a link),
 *   belong to the user running the audit and be closed to group and others.
 *   It must not be inside the repository, by its real path.
 * - Written to `<out>.partial` first. Only a finished run — complete or a
 *   failure that was recorded — moves it to `<out>`, with link() so an existing
 *   `<out>` is never replaced. A kill or power cut leaves the `.partial`
 *   behind, which tells the owner the run is incomplete; the next run refuses
 *   while either name exists.
 * - All writes are synchronous so a timeout or signal handler finishes the
 *   failure record before the process exits.
 *
 * This is the only file the audit writes. Messages are fixed text: the path
 * given is never repeated.
 */

import { constants, closeSync, fsyncSync, linkSync, lstatSync, openSync, realpathSync, unlinkSync, writeSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { AuditError } from './cliError'

export interface ReportWriter {
  /**
   * Write the final JSON and publish it under the requested name. Once only.
   * Throws AuditError REPORT_WRITE_FAILED (fixed text, no path, no raw error)
   * when a write, fsync or link fails — nothing published. Throws
   * REPORT_PARTIAL_CLEANUP_FAILED when the report is published but its
   * `.partial` could not be removed. The writer is spent either way.
   */
  finish(report: unknown): void
  /** True once finish() has been called, whatever the outcome */
  readonly finished: boolean
  /** True when the report is on disk under its final name */
  readonly published: boolean
  /** Published, but the `.partial` could not be removed: an incomplete run */
  readonly partialLeft: boolean
}

function refuse(code: string, message: string): never {
  throw new AuditError(message, code)
}

const missing = (path: string): boolean => {
  try {
    lstatSync(path)
    return false
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT'
  }
}

export function prepareReportFile(outPath: string, repoRoot: string): ReportWriter {
  if (!isAbsolute(outPath)) refuse('OUT_NOT_ABSOLUTE', '--out must be an absolute path (not shown)')
  if (!outPath.endsWith('.json') || basename(outPath).startsWith('.')) refuse('OUT_NAME', '--out must name a .json file that is not hidden')
  const dir = dirname(outPath)

  let st
  try {
    st = lstatSync(dir)
  } catch {
    return refuse('OUT_DIR_MISSING', 'The --out directory does not exist — create it with mode 700 first')
  }
  if (st.isSymbolicLink() || !st.isDirectory()) refuse('OUT_DIR_NOT_DIRECTORY', 'The --out directory is a link or not a directory')
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) refuse('OUT_DIR_NOT_OWNED', 'The --out directory belongs to another user')
  if ((st.mode & 0o077) !== 0) refuse('OUT_DIR_OPEN', 'The --out directory is readable or writable by others — chmod 700 it')

  const realDir = realpathSync(dir)
  const realRepo = realpathSync(repoRoot)
  const rel = relative(realRepo, realDir)
  if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) || realDir.startsWith(realRepo + sep)) {
    refuse('OUT_INSIDE_REPO', 'The report must be kept outside the repository')
  }

  const finalPath = resolve(realDir, basename(outPath))
  const partialPath = `${finalPath}.partial`
  if (!missing(finalPath)) refuse('OUT_EXISTS', 'A report with that name already exists — it is never overwritten')
  if (!missing(partialPath)) refuse('OUT_PARTIAL_EXISTS', 'An unfinished report (.partial) exists — an earlier run did not finish; report it, do not rerun')

  process.umask(0o077)
  let fd: number
  try {
    fd = openSync(partialPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600)
  } catch {
    return refuse('OUT_CREATE_FAILED', 'The report file could not be created (details withheld)')
  }

  // open → published, or open → write-failed. Either way it is final: nothing
  // is written twice, and a failed write never claims a record exists.
  let state: 'open' | 'published' | 'published-partial-left' | 'write-failed' = 'open'
  return {
    get finished() {
      return state !== 'open'
    },
    get published() {
      return state === 'published' || state === 'published-partial-left'
    },
    get partialLeft() {
      return state === 'published-partial-left'
    },
    finish(report: unknown) {
      if (state !== 'open') return
      try {
        const data = Buffer.from(`${JSON.stringify(report, null, 2)}\n`)
        let off = 0
        while (off < data.length) off += writeSync(fd, data, off)
        fsyncSync(fd)
        closeSync(fd)
        // link() refuses an existing name: the final report is never replaced
        linkSync(partialPath, finalPath)
      } catch {
        state = 'write-failed'
        try {
          closeSync(fd)
        } catch {
          // already closed, or the descriptor is gone — nothing more to do
        }
        // The .partial stays: it is the sign of an incomplete run. No path or raw error is shown.
        throw new AuditError('The report could not be written — no report and no failure record exist; the .partial file marks the run as incomplete', 'REPORT_WRITE_FAILED')
      }
      try {
        unlinkSync(partialPath)
      } catch {
        // The report is on disk under its final name, but a .partial is left:
        // by the runbook that is an incomplete run, so it must not end as success (F34)
        state = 'published-partial-left'
        throw new AuditError('The report was written under its final name, but its .partial file could not be removed — the run is incomplete', 'REPORT_PARTIAL_CLEANUP_FAILED')
      }
      state = 'published'
    },
  }
}
