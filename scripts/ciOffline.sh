#!/usr/bin/env bash
# Runs one command on the CI runner without a network: only loopback is there, for it and for all it starts.
#
#   bash scripts/ciOffline.sh <seconds> <command> [argument...]
#
# Packages and emulators are installed before this, in steps of their own. The command gets a network
# namespace with nothing but `lo`. It is not root, cannot become root and is in no group (the runner has
# sudo without a password and a Docker socket, both a way out), and it sees only the variables named below.
# ciOfflineProbe.mjs looks at all that from the inside first. Anything that is missing, or not as
# expected, is a refusal, and the command does not start: exit 90 here, 91 from the probe.
#
# After <seconds> everything that was started is stopped: exit 124, or 137 when it had to be killed.
# Linux with sudo only. It is for the CI of this repository, not a sandbox for code nobody trusts:
# files are not protected. See docs/REFERENCE/ci-offline-tests.md.
set -euo pipefail

refuse() { echo "❌ ciOffline: $1" >&2; exit 90; }
[ $# -ge 2 ] && [[ $1 =~ ^[1-9][0-9]{0,3}$ ]] || refuse 'usage: ciOffline.sh <seconds> <command> [argument...]'
[ "${GITHUB_ACTIONS:-}" = true ] || refuse 'only for GitHub Actions'
[ "$(uname -s)" = Linux ] || refuse 'needs Linux'
[ "$(id -u)" != 0 ] || refuse 'the command would run as root'
for tool in sudo pkill timeout unshare setpriv ip node; do command -v "$tool" > /dev/null || refuse "$tool is missing"; done
sudo -n true 2> /dev/null || refuse 'no sudo without a password'

LIMIT=$1
shift
KEEP=()
for name in PATH HOME LANG TMPDIR RUNNER_TEMP CI GITHUB_ACTIONS JAVA_HOME; do
  if [ -n "${!name:-}" ]; then KEEP+=("$name=${!name}"); fi
done
PROBE=$(cd "$(dirname "$0")" && pwd -P)/ciOfflineProbe.mjs

# Process 1 of the namespace stays a shell of root: `unshare` takes it along when it is stopped, and the
# kernel then ends everything else in there. So the command is not the last line: bash would replace
# itself with it, and changing the user makes the kernel forget that it has to end with `unshare`
# shellcheck disable=SC2016
INSIDE='
  set -euo pipefail
  PROBE=$1 AS_USER=(setpriv --reuid "$2" --regid "$3" --clear-groups --no-new-privs --inh-caps=-all --bounding-set=-all -- env -i)
  shift 3
  KEEP=()
  while [ "$1" != -- ]; do KEEP+=("$1"); shift; done
  shift
  ip link set lo up
  "${AS_USER[@]}" "${KEEP[@]}" node "$PROBE"
  STATUS=0
  "${AS_USER[@]}" "${KEEP[@]}" "$@" || STATUS=$?
  exit "$STATUS"
'
sudo -n "$(command -v timeout)" --kill-after=5 "$LIMIT" \
  unshare --net --pid --mount-proc --fork --kill-child -- \
  bash -c "$INSIDE" ciOffline "$PROBE" "$(id -u)" "$(id -g)" "${KEEP[@]}" -- "$@" &
RUN=$!

# What runs under sudo belongs to root, so a cancelled job could not stop it. sudo does not pass on a
# signal from its own process group either, so the signal goes to `timeout`, which it started
stop() {
  trap '' INT TERM HUP
  sudo -n pkill -TERM -P "$RUN" || true
  wait "$RUN" || true
  exit "$1"
}
trap 'stop 129' HUP
trap 'stop 130' INT
trap 'stop 143' TERM
wait "$RUN"
