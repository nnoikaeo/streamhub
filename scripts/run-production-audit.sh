#!/usr/bin/env bash
# Production effective-access audit — the owner's wrapper (P0-1 PR-0c.1).
#
#   bash scripts/run-production-audit.sh preflight
#   bash scripts/run-production-audit.sh run /absolute/path/outside/repo/effective-access-<date>.json
#
# NOT USABLE YET: the audit refuses every production run with
# AUDIT_IDENTITY_NOT_PINNED until PR-0c.2 pins the service account, and a run
# needs the owner's approval (D7-A). Runbook: docs/OPERATIONS/effective-access-audit.md
#
# What it does, in order:
#   1. Stops if an earlier audit directory is still in $TMPDIR — it never
#      deletes one it did not create (review F22).
#   2. Creates a fresh, unique gcloud config directory (mktemp -d, mode 700),
#      so the owner's own gcloud login and ADC are never read, overwritten or
#      revoked (F13).
#   3. gcloud auth login inside that directory, then pipes a 900-second token
#      for streamhub-audit-ro straight into the audit's stdin. The token is
#      never in argv, the environment or a file.
#   4. Cleanup, always (exit, Ctrl-C, SIGTERM): revoke the login it made, then
#      delete only the directory it made (checked by inode and owner).
#
# The audit result and the cleanup result are reported apart (F27). A failed
# revoke is never hidden: the summary says CLEANUP INCOMPLETE and the exit code
# is non-zero even when the audit itself succeeded. Nothing here retries.

set -uo pipefail
umask 077

readonly SA='streamhub-audit-ro@streamhub-1c27a.iam.gserviceaccount.com'
readonly PROJECT='streamhub-1c27a'
readonly LIFETIME=900
readonly EXIT_CLEANUP_INCOMPLETE=70

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT" || exit 1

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

BASE="${TMPDIR:-/tmp}"
BASE="${BASE%/}"
for old in "$BASE"/streamhub-audit.*; do
  if [ -e "$old" ] || [ -L "$old" ]; then
    echo "STOP: an earlier audit directory is still in \$TMPDIR. It is not deleted automatically." >&2
    echo "      Report it to the owner; see the runbook (cleanup after an interrupted run)." >&2
    exit 2
  fi
done

AUDIT_DIR="$(mktemp -d "$BASE/streamhub-audit.XXXXXXXX")" || { echo "Could not create the audit directory" >&2; exit 1; }
inode_of() { ls -di "$1" 2>/dev/null | awk '{print $1}'; }
owner_of() { ls -dn "$1" 2>/dev/null | awk '{print $3}'; }
AUDIT_INODE="$(inode_of "$AUDIT_DIR")"
AUDIT_UID="$(id -u)"

AUDIT_STATUS='not-run'
PIPE_PID=''
CLEANED=0

cleanup() {
  [ "$CLEANED" = 1 ] && return
  CLEANED=1
  if [ -n "$PIPE_PID" ] && kill -0 "$PIPE_PID" 2>/dev/null; then
    pkill -TERM -P "$PIPE_PID" 2>/dev/null
    wait "$PIPE_PID" 2>/dev/null
  fi

  local revoke='skipped (no login stored)' dir='left in place'
  local ok=1
  if [ ! -d "$AUDIT_DIR" ] || [ -L "$AUDIT_DIR" ] \
    || [ "$(inode_of "$AUDIT_DIR")" != "$AUDIT_INODE" ] || [ "$(owner_of "$AUDIT_DIR")" != "$AUDIT_UID" ]; then
    revoke='not attempted (directory is not the one this run created)'
    dir='not touched'
    ok=0
  else
    if [ -e "$AUDIT_DIR/credentials.db" ]; then
      if CLOUDSDK_CONFIG="$AUDIT_DIR" gcloud auth revoke --all >/dev/null 2>&1; then
        revoke='ok'
      else
        revoke='FAILED'
        ok=0
      fi
    fi
    if rm -rf -- "$AUDIT_DIR" && [ ! -e "$AUDIT_DIR" ]; then
      dir='removed'
    else
      dir='FAILED to remove'
      ok=0
    fi
  fi

  echo "AUDIT_RESULT=$AUDIT_STATUS"
  echo "CLEANUP_RESULT revoke=$revoke dir=$dir"
  if [ "$ok" != 1 ]; then
    echo "CLEANUP INCOMPLETE — tell the owner. Do not rerun. Revoke the login by hand (gcloud auth revoke with CLOUDSDK_CONFIG pointing at the directory) and remove it." >&2
    return 1
  fi
  return 0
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

if ! gcloud auth login --quiet; then
  AUDIT_STATUS='not-run (gcloud login failed)'
  finish 1
fi

STATUS_FILE="$AUDIT_DIR/pipe-status"
(
  gcloud auth print-access-token --impersonate-service-account="$SA" --lifetime="$LIFETIME" \
    | ./node_modules/.bin/tsx scripts/audit-effective-access.ts --target production --project "$PROJECT" \
        --confirm-production-read --json "${AUDIT_ARGS[@]}"
  echo "${PIPESTATUS[0]} ${PIPESTATUS[1]}" > "$STATUS_FILE"
) &
PIPE_PID=$!
wait "$PIPE_PID"
PIPE_PID=''

read -r TOKEN_CODE AUDIT_CODE < "$STATUS_FILE" || { TOKEN_CODE='?'; AUDIT_CODE=1; }
if [ "$TOKEN_CODE" != 0 ]; then
  AUDIT_STATUS="failed (token could not be minted: gcloud exit $TOKEN_CODE; audit exit $AUDIT_CODE)"
  finish 1
fi
if [ "$AUDIT_CODE" = 0 ]; then AUDIT_STATUS='ok'; else AUDIT_STATUS="failed (audit exit $AUDIT_CODE)"; fi
finish "$AUDIT_CODE"
