/**
 * The fake gcloud and the PATH every wrapper test runs under (P0-1 PR-0c.1
 * F32; PR-0c.2a F51). Test code only.
 *
 * The PATH is ONE directory the test made: the fake gcloud plus links to the
 * exact tools the wrapper, the fakes and the audit need. Nothing else — not
 * /usr/bin: GitHub's Ubuntu runner ships a real gcloud there (CI showed
 * /usr/bin/gcloud and /bin/gcloud behind the fake). `gcloudOnPath()` lets every
 * test prove the fake is the only one.
 */

import { execFileSync } from 'node:child_process'
import { chmodSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const SNAPSHOT_FN = `# Records what the replaced directory holds, for the test to compare after the run
snapshot() {
  ( cd "$CLOUDSDK_CONFIG" && for f in $(ls -A | sort); do
      if [ -L "$f" ]; then echo "$f -> $(readlink "$f")"; else echo "$f: $(cat "$f")"; fi
    done ) > "$FAKE_LOG.before"
}
`

// FAKE_PRINT: unset → a token that passes TOKEN_SHAPE (only ever read by the
// fixture's fake audit CLI); 'empty' / 'invalid' → exit 0 with nothing, or
// with something that is not a token, for the REAL audit CLI (F51): it must
// stop at stdin, before tokeninfo.
export const FAKE_GCLOUD = `#!/usr/bin/env bash
${SNAPSHOT_FN}
echo "gcloud|$CLOUDSDK_CONFIG|$*" >> "$FAKE_LOG"
case "$1 $2" in
  "auth login")
    [ "\${FAKE_LOGIN:-ok}" = fail ] && exit 1
    touch "$CLOUDSDK_CONFIG/credentials.db"; exit 0 ;;
  "auth print-access-token")
    case "\${FAKE_PRINT:-}" in
      empty) exit 0 ;;
      invalid) echo "not-a-token-FAKEPRINT"; exit 0 ;;
      "") echo "ya29.WRAPPERSYNTHETIC0123456789abcdef"; exit 0 ;;
    esac
    exit 9 ;;
  "auth revoke")
    [ "\${FAKE_REVOKE:-ok}" = fail ] && exit 1
    if [ "\${FAKE_REVOKE:-ok}" = swap ] || [ "\${FAKE_REVOKE:-ok}" = swap-fail ]; then
      # The directory is replaced while revoke runs; swap-fail then also fails the revoke
      rm -rf "$CLOUDSDK_CONFIG"; mkdir -m 700 "$CLOUDSDK_CONFIG"; printf 'during-revoke' > "$CLOUDSDK_CONFIG/keep.txt"
      [ -n "\${FAKE_SENTINEL:-}" ] && ln -s "$FAKE_SENTINEL" "$CLOUDSDK_CONFIG/credentials.db"
      snapshot
      [ "\${FAKE_REVOKE}" = swap-fail ] && exit 1
      exit 0
    fi
    rm -f "$CLOUDSDK_CONFIG/credentials.db"; exit 0 ;;
esac
exit 9
`

// What run-production-audit.sh, the fake gcloud, the fixture's fake tsx, the
// guarded shim and the audit CLI call — and nothing more
const TOOLS = ['bash', 'sh', 'env', 'dirname', 'ls', 'awk', 'id', 'od', 'tr', 'mktemp', 'cat', 'rm', 'chmod', 'pkill',
  'touch', 'mkdir', 'ln', 'sort', 'readlink', 'sleep', 'git']
const resolved = new Map(TOOLS.map((t) => {
  const path = execFileSync('/bin/sh', ['-c', `command -v ${t}`], { encoding: 'utf8' }).trim()
  if (!path.startsWith('/')) throw new Error(`test PATH: ${t} not found`)
  return [t, path]
}))

/** Fills `bin` with the fake gcloud and links to node and the tools above. */
export function makeTestBin(bin: string): void {
  writeFileSync(join(bin, 'gcloud'), FAKE_GCLOUD, { flag: 'wx' })
  chmodSync(join(bin, 'gcloud'), 0o755)
  symlinkSync(process.execPath, join(bin, 'node'))
  for (const [tool, path] of resolved) symlinkSync(path, join(bin, tool))
}

export const testPath = (bin: string) => bin

/** Every gcloud the wrapper could find on this PATH, in order. */
export function gcloudOnPath(bin: string): string[] {
  const out = execFileSync('/bin/bash', ['-c', 'type -ap gcloud || true'], { env: { PATH: testPath(bin) }, encoding: 'utf8' })
  return out.split('\n').filter(Boolean)
}
