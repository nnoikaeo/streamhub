#!/usr/bin/env bash
# Production effective-access audit — the owner's wrapper (P0-1 PR-0c.1).
#
#   bash scripts/run-production-audit.sh preflight
#   bash scripts/run-production-audit.sh run /absolute/path/outside/repo/effective-access-<date>.json
#
# NOT USABLE YET: production is closed until PR-0c.2 pins the audit service
# account, and a run needs the owner's approval (D7-A).
# Runbook: docs/OPERATIONS/effective-access-audit.md
#
# What it does, in order:
#   1. Identity lock (review F28): asks scripts/audit-identity-check.ts — the
#      same pinnedIdentity() the CLI uses — and refuses with
#      AUDIT_IDENTITY_NOT_PINNED before creating any directory or calling
#      gcloud. No flag or variable changes this.
#   2. Stops if an earlier audit directory is still in $TMPDIR — it never
#      deletes one it did not create (F22). A directory kept after a failed
#      revoke is exactly that: the run stays stopped until the owner recovers.
#   3. Creates a fresh, unique gcloud config directory (mktemp -d, mode 700),
#      so the owner's own gcloud login and ADC are never read, overwritten or
#      revoked (F13).
#   4. gcloud auth login inside that directory, then pipes a 900-second token
#      for streamhub-audit-ro straight into the audit's stdin. The token is
#      never in argv, the environment or a file.
#   5. Cleanup, always (exit, Ctrl-C, SIGTERM), only on the directory it made
#      (checked by inode, owner and a random marker file, again after revoke;
#      the wrapper never writes into it after creating the marker) (F29, F33):
#        - revoke succeeded, or no login was stored  → delete the directory;
#        - revoke FAILED                             → KEEP the directory
#          (mode 700) for manual recovery and say how to finish it;
#        - the directory is not the one it made      → touch nothing,
#          before revoke or after it.
#
# The audit result and the cleanup result are reported apart (F27). An
# incomplete cleanup is never hidden: CLEANUP INCOMPLETE, and a non-zero exit
# even when the audit itself succeeded (70). Nothing here retries.

set -uo pipefail
umask 077

readonly SA='streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com'
readonly PROJECT='streamhub-1c27a'
readonly LIFETIME=900
readonly EXIT_CLEANUP_INCOMPLETE=70

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1
readonly TSX="./node_modules/.bin/tsx"

usage() {
  echo "usage: bash scripts/run-production-audit.sh preflight | run <absolute .json path outside the repository>" >&2
  exit 64
}

MODE="${1:-}"
case "$MODE" in
  preflight) [ "$#" -eq 1 ] || usage; AUDIT_ARGS=(--preflight) ;;
  run) [ "$#" -eq 2 ] || usage; AUDIT_ARGS=(--out "$2") ;;
  *) usage ;;
esac

# 1. Identity lock — before any directory, before any gcloud call
if ! "$TSX" scripts/audit-identity-check.ts; then
  echo "AUDIT_RESULT=not-run (identity not pinned)"
  echo "CLEANUP_RESULT nothing to clean (no directory created, gcloud not called)"
  exit 1
fi

# 2. An earlier directory means an earlier run did not finish cleanly
BASE="${TMPDIR:-/tmp}"
BASE="${BASE%/}"
for old in "$BASE"/streamhub-audit.*; do
  if [ -e "$old" ] || [ -L "$old" ]; then
    echo "STOP: an earlier audit directory is still in \$TMPDIR. It is not deleted automatically." >&2
    echo "      Report it to the owner; recover it as the runbook says (§ Cleanup incomplete)." >&2
    exit 2
  fi
done

# 3. A private directory for this run only
AUDIT_DIR="$(mktemp -d "$BASE/streamhub-audit.XXXXXXXX")" || { echo "Could not create the audit directory" >&2; exit 1; }
inode_of() { ls -di "$1" 2>/dev/null | awk '{print $1}'; }
owner_of() { ls -dn "$1" 2>/dev/null | awk '{print $3}'; }
AUDIT_INODE="$(inode_of "$AUDIT_DIR")"
AUDIT_UID="$(id -u)"
# A random marker inside the directory: inode and owner alone do not prove it
# is the same directory — a filesystem may hand a recreated one the old inode.
MARKER_FILE="$AUDIT_DIR/.streamhub-audit-marker"
AUDIT_MARKER="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
if [ -z "$AUDIT_MARKER" ] || ! printf '%s' "$AUDIT_MARKER" > "$MARKER_FILE"; then
  echo "Could not mark the audit directory" >&2
  rm -rf -- "$AUDIT_DIR"
  exit 1
fi

AUDIT_STATUS='not-run'
PIPE_PID=''
CLEANED=0
CLEANUP_CODE=0

# Read-only: is $AUDIT_DIR still the directory this run created? Inode, owner
# and the random marker must all match. Checked before every step that acts on
# the directory, including after revoke (F33).
dir_is_ours() {
  [ -d "$AUDIT_DIR" ] && [ ! -L "$AUDIT_DIR" ] \
    && [ "$(inode_of "$AUDIT_DIR")" = "$AUDIT_INODE" ] && [ "$(owner_of "$AUDIT_DIR")" = "$AUDIT_UID" ] \
    && [ -f "$MARKER_FILE" ] && [ ! -L "$MARKER_FILE" ] && [ "$(cat "$MARKER_FILE" 2>/dev/null)" = "$AUDIT_MARKER" ]
}

cleanup() {
  [ "$CLEANED" = 1 ] && return "$CLEANUP_CODE"
  CLEANED=1
  CLEANUP_CODE=0
  if [ -n "$PIPE_PID" ] && kill -0 "$PIPE_PID" 2>/dev/null; then
    pkill -TERM -P "$PIPE_PID" 2>/dev/null
    wait "$PIPE_PID" 2>/dev/null
  fi

  # Decisions use these states, never the display text (F35):
  #   identity: ours | changed-before-revoke | changed-during-revoke
  #   revoke:   ok | failed | skipped | not-attempted
  #   dir:      removed | remove-failed | kept | not-touched
  local identity=ours revoke=not-attempted dir=not-touched
  if ! dir_is_ours; then
    identity=changed-before-revoke
  else
    if [ -e "$AUDIT_DIR/credentials.db" ]; then
      if CLOUDSDK_CONFIG="$AUDIT_DIR" gcloud auth revoke --all >/dev/null 2>&1; then
        revoke=ok
      else
        revoke=failed
      fi
    else
      revoke=skipped
    fi
    # Check again: the directory could have changed while gcloud ran
    if ! dir_is_ours; then
      identity=changed-during-revoke
    elif [ "$revoke" = failed ]; then
      # Keep it: the stored login can only be revoked from here
      chmod 700 "$AUDIT_DIR" 2>/dev/null
      dir=kept
    elif rm -rf -- "$AUDIT_DIR" && [ ! -e "$AUDIT_DIR" ]; then
      dir=removed
    else
      dir=remove-failed
    fi
  fi
  if [ "$identity" != ours ] || [ "$revoke" = failed ] || [ "$dir" = remove-failed ]; then
    CLEANUP_CODE=1
  fi

  local revoke_text dir_text
  case "$revoke" in
    ok) revoke_text='ok' ;;
    failed) revoke_text='FAILED' ;;
    skipped) revoke_text='skipped (no login stored)' ;;
    *) revoke_text='not attempted (directory is not the one this run created)' ;;
  esac
  case "$identity:$dir" in
    changed-during-revoke:*) dir_text='not touched (it changed during revoke)' ;;
    changed-before-revoke:*) dir_text='not touched' ;;
    *:removed) dir_text='removed' ;;
    *:kept) dir_text='KEPT for manual recovery (mode 700)' ;;
    *) dir_text='FAILED to remove' ;;
  esac

  echo "AUDIT_RESULT=$AUDIT_STATUS"
  echo "CLEANUP_RESULT revoke=$revoke_text dir=$dir_text"
  if [ "$CLEANUP_CODE" != 0 ]; then
    {
      echo "CLEANUP INCOMPLETE — tell the owner now. Do not rerun."
      # Identity first: never point a revoke or rm at a directory that is not ours
      if [ "$identity" != ours ]; then
        echo "  The directory at $AUDIT_DIR is not the one this run created (it changed $([ "$identity" = changed-during-revoke ] && echo 'during revoke' || echo 'during the run'))."
        echo "  The wrapper did not delete or change it. Inspect that path by hand."
        case "$revoke" in
          ok) echo "  This run's gcloud login was revoked before the change was detected." ;;
          failed) echo "  Revoking this run's gcloud login FAILED, and where that login is now cannot be confirmed." ;;
          *) echo "  This run's gcloud login was not revoked, and where it is now cannot be confirmed." ;;
        esac
        if [ "$revoke" != ok ]; then
          echo "  Remove it in Google Account → Security → Third-party connections (Google Cloud SDK)."
        fi
      elif [ "$revoke" = failed ]; then
        echo "  The gcloud login of this run is still stored in: $AUDIT_DIR"
        echo "  Recover it (runbook § Cleanup incomplete):"
        echo "    CLOUDSDK_CONFIG=\"$AUDIT_DIR\" gcloud auth revoke --all && rm -rf -- \"$AUDIT_DIR\""
        echo "  If revoke keeps failing, remove the access in Google Account → Security → Third-party connections (Google Cloud SDK), then delete the directory."
      else
        echo "  The directory could not be removed: $AUDIT_DIR"
      fi
    } >&2
  fi
  return "$CLEANUP_CODE"
}

on_signal() {
  local code="$1"
  AUDIT_STATUS="interrupted (exit $code)"
  cleanup
  exit "$code"
}
trap 'on_signal 130' INT
trap 'on_signal 143' TERM

finish() {
  local audit_code="$1"
  if cleanup; then
    exit "$audit_code"
  fi
  # Cleanup incomplete: never report success
  if [ "$audit_code" = 0 ]; then exit "$EXIT_CLEANUP_INCOMPLETE"; fi
  exit "$audit_code"
}

export CLOUDSDK_CONFIG="$AUDIT_DIR"

# 4. Login, token, audit
if ! gcloud auth login --quiet; then
  AUDIT_STATUS='not-run (gcloud login failed)'
  finish 1
fi

# The pipeline's result travels as the subshell's exit code, never through a
# file: nothing is written into the audit directory, which may have been
# replaced by the time the pipeline ends (F33). 254 = no token could be minted.
readonly TOKEN_FAILED=254
(
  gcloud auth print-access-token --impersonate-service-account="$SA" --lifetime="$LIFETIME" \
    | "$TSX" scripts/audit-effective-access.ts --target production --project "$PROJECT" \
        --confirm-production-read --json "${AUDIT_ARGS[@]}"
  codes=("${PIPESTATUS[@]}")
  if [ "${codes[0]}" != 0 ]; then exit "$TOKEN_FAILED"; fi
  exit "${codes[1]}"
) &
PIPE_PID=$!
wait "$PIPE_PID"
PIPE_CODE=$?
PIPE_PID=''

if [ "$PIPE_CODE" = "$TOKEN_FAILED" ]; then
  AUDIT_STATUS='failed (token could not be minted)'
  finish 1
fi
if [ "$PIPE_CODE" = 0 ]; then AUDIT_STATUS='ok'; else AUDIT_STATUS="failed (audit exit $PIPE_CODE)"; fi
finish "$PIPE_CODE"
