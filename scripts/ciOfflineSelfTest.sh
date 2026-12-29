#!/usr/bin/env bash
# Shows on the runner itself that ciOffline.sh does what it says. Run by pr-checks.yml before the tests.
# Uses no address of a real server.
set -euo pipefail
cd "$(dirname "$0")/.."
guard() { bash scripts/ciOffline.sh "$@"; }
code() { local c=0; "$@" > "$OUT" 2>&1 || c=$?; echo "$c"; }
OUT=$(mktemp)
fail() { echo "❌ $1"; cat "$OUT"; exit 1; }
# What still runs, with who started it: without this a failure on the runner says nothing
left() { pgrep -f "$1" | xargs -r ps -o pid,ppid,pgid,stat,user,etimes,args -p; fail "$2"; }

[ "$(code node scripts/ciOfflineProbe.mjs)" = 91 ] || fail 'the probe has to refuse a process with a network'
grep -q INTERFACES "$OUT" || fail 'the probe has to say why'

[ "$(code guard 60 bash -c 'exit 7')" = 7 ] || fail 'the exit code of the command has to come through'
[ "$(code guard 60 printf '%s|' 'a b' '$HOME' '')" = 0 ] && grep -qF 'a b|$HOME||' "$OUT" || fail 'arguments have to arrive as they are'

# A child of a child of the command, with other programs than Node
[ "$(code guard 60 bash -c 'bash -c "curl --silent --max-time 5 http://192.0.2.1/"')" = 7 ] || fail 'a grandchild must not get out'
[ "$(code guard 60 bash -c 'git ls-remote https://guard.invalid/x')" = 128 ] || fail 'git must not get out'
[ "$(code guard 60 sudo -n true)" != 0 ] || fail 'the command must not become root'
[ "$(code guard 60 unshare --net true)" != 0 ] || fail 'the command must not make a namespace of its own'
[ "$(code guard 60 nsenter --net=/proc/1/ns/net true)" != 0 ] || fail 'the command must not enter another namespace'

export GUARD_CANARY=visible
[ "$(code guard 60 env)" = 0 ] || fail 'env has to run'
if grep -qE '^(GUARD_CANARY|GITHUB_TOKEN|ACTIONS_)' "$OUT"; then fail 'only named variables may pass'; fi

# Time runs out: everything is gone, also what ignores the signal and what was put in the background
START=$SECONDS
STATUS=$(code guard 2 bash -c 'trap "" TERM INT; (trap "" TERM INT HUP; exec -a guard-leftover sleep 300) & sleep 300')
[ "$STATUS" = 124 ] || [ "$STATUS" = 137 ] || fail "a command that takes too long ended with $STATUS"
echo "stopped with $STATUS after $((SECONDS - START)) s"
[ $((SECONDS - START)) -lt 40 ] || fail 'stopping took too long'
sleep 1
if pgrep -f guard-leftover > /dev/null; then left guard-leftover 'a process was left running'; fi

# Cancelled from outside, as when the job is stopped
bash scripts/ciOffline.sh 300 bash -c 'exec -a guard-cancelled sleep 300' > "$OUT" 2>&1 &
RUN=$!
for _ in $(seq 50); do pgrep -f 'guard-cancelled 300' > /dev/null && break; sleep 0.2; done
pgrep -f 'guard-cancelled 300' > /dev/null || fail 'the command to cancel did not start'
kill -TERM "$RUN"
wait "$RUN" && fail 'a cancelled run must not be a success'
for _ in $(seq 75); do pgrep -f 'guard-cancelled 300' > /dev/null || break; sleep 0.2; done
if pgrep -f 'guard-cancelled 300' > /dev/null; then left 'guard-cancelled 300' 'a cancelled command went on'; fi

rm -f "$OUT"
echo '✅ ciOffline: self-test passed'
