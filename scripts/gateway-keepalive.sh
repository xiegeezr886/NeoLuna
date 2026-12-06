#!/usr/bin/env bash
# Keeps the gateway logged in with a rhythm the server can read as deliberate
# rather than as a bot retrying as fast as it can:
#
#   - a session is restarted at NEOLUNA_PLANNED_SECONDS (110 min by default),
#     before the server ends it on its own terms;
#   - a gateway that is not running is started, but never more often than
#     NEOLUNA_MIN_GAP_SECONDS (5 min), and the gateway's own `acidify.safety`
#     policy is the real gate — this only decides when it is worth trying;
#   - every decision is written to data/<dataDir>/keepalive.log.
#
# The gateway is started in a transient scope of its own, so restarting this
# unit does not end a session that is already running (see GATEWAY_SCOPE below).
#
# It reads nothing from the network and sends nothing to the account: it only
# starts and stops the local process.
#
# Usage:  NEOLUNA_HOME=/home/Neoluna/NeoLuna bash scripts/gateway-keepalive.sh
set -u

HOME_DIR=${NEOLUNA_HOME:-/home/Neoluna/NeoLuna}
CONFIG=${NEOLUNA_CONFIG:-config.wsl.local.json}
PLANNED_SECONDS=${NEOLUNA_PLANNED_SECONDS:-6600}
OFFLINE_GRACE_SECONDS=${NEOLUNA_OFFLINE_GRACE_SECONDS:-180}
MIN_GAP_SECONDS=${NEOLUNA_MIN_GAP_SECONDS:-300}
# A start that dies before SHORT_LIVED_SECONDS is a failed attempt, not a
# session. Each one doubles the gap, up to MAX_GAP_SECONDS: a credential that
# the server has revoked produces a QR request on every start, and asking for
# another QR every five minutes is the one behaviour this script must not
# generate on its own.
MAX_GAP_SECONDS=${NEOLUNA_MAX_GAP_SECONDS:-3600}
SHORT_LIVED_SECONDS=${NEOLUNA_SHORT_LIVED_SECONDS:-180}
TICK=${NEOLUNA_TICK:-30}
NODE=${NEOLUNA_NODE:-node}
# Where the gateway runs relative to this script is a deliberate choice. Started
# as a plain child it lives in *this unit's* cgroup, and `systemctl restart
# neoluna-gateway-keepalive` (or an upgrade of the unit) kills that cgroup: on
# 2026-12-06 at 12:44 a restart took a live session down with it. A transient
# scope in the user manager puts the gateway in a unit of its own, so a restart
# of the watchdog can only ever end the watchdog. It needs
# `loginctl enable-linger <user>` for the user manager to outlive the last login;
# without it the plain child is still correct, only less protected.
GATEWAY_SCOPE=${NEOLUNA_GATEWAY_SCOPE:-1}
XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
export XDG_RUNTIME_DIR

cd "$HOME_DIR" || { echo "no such home: $HOME_DIR" >&2; exit 1; }

DATA_DIR=$(python3 -c "import json,sys;print(json.load(open('$CONFIG')).get('dataDir','data'))" 2>/dev/null || echo data)
LOG="$DATA_DIR/keepalive.log"
STATE="$DATA_DIR/keepalive.state"

log() {
  printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG"
}

# Every value that reaches `$(( ))` is validated first. A stray newline in a
# state file becomes an arithmetic syntax error, and bash ends the *whole script*
# on one — on 2026-12-06 19:47:52 this watchdog died exactly that way and then
# died again every 180 s, so the gateway it was watching never got restarted.
as_int() {
  case "${1:-}" in ''|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac
}

# keepalive.state: line 1 = last start (epoch), line 2 = consecutive short-lived
# starts, line 3 = the start that streak was last evaluated against, line 4 =
# the size of gateway.log when that start was made. The third line keeps one
# failed start from being counted again on every tick; the fourth is what lets
# the log of *this* start be read on its own, so "the policy refused the login"
# can be told from "the gateway died" (see start_refused_by_policy).
# Read it with `read_state`, never with `cat`: the file has four lines now, and
# a single-line `cat` is what put a newline into an arithmetic expression.
read_state() {
  last_start=$(as_int "$(sed -n '1p' "$STATE" 2>/dev/null)")
  fail_streak=$(as_int "$(sed -n '2p' "$STATE" 2>/dev/null)")
  evaluated_start=$(as_int "$(sed -n '3p' "$STATE" 2>/dev/null)")
  log_offset=$(as_int "$(sed -n '4p' "$STATE" 2>/dev/null)")
}
write_state() {
  printf '%s\n%s\n%s\n%s\n' "$last_start" "$fail_streak" "$evaluated_start" "$log_offset" > "$STATE"
}

# The pattern is anchored at the start of the command line on purpose: a failed
# `systemd-run --scope … node src/cli.js` carries the same words in its argv, and
# matching that would report "the gateway is up" while only the launcher is, and
# later `stop_gateway` would kill the launcher instead of the gateway.
#
# The optional directory prefix is for the program name systemd hands to execve:
# `node` is resolved to `/usr/local/bin/node` before the scope runs it. Without
# that prefix the watchdog failed to recognise its own live gateway on
# 2026-12-06 20:44:59 — it decided no gateway had come up, started a second one
# (which answered INSTANCE_IN_USE), and scored the real one as a 30 s failure.
escape_regex() { printf '%s' "$1" | sed 's/[][\.^$*+?(){}|]/\\&/g'; }
GATEWAY_MATCH="^(\\S*/)?$(escape_regex "$NODE") src/cli\\.js --config $(escape_regex "$CONFIG")"

pid_of_gateway() {
  pgrep -f "$GATEWAY_MATCH" | head -1
}

# A started gateway shows up as a pid within a few hundred milliseconds; ten
# seconds also covers a transient scope, which waits for the user manager.
wait_for_pid() {
  for _ in $(seq 1 40); do
    [ -n "$(pid_of_gateway)" ] && return 0
    sleep 0.25
  done
  [ -n "$(pid_of_gateway)" ]
}

backend_state() {
  # The last state the gateway printed; empty when it has not printed one yet.
  grep -o 'Backend state: [a-z_]*' "$DATA_DIR/gateway.log" 2>/dev/null | tail -1 | sed 's/Backend state: //'
}

log_size() {
  as_int "$(wc -c < "$DATA_DIR/gateway.log" 2>/dev/null | tr -d ' ')"
}

# A start the policy refused never reached the login service: it printed
# `STARTUP_FAILED: … (LOGIN_COOLDOWN)` and was gone in under a second. Counting
# that as a failed attempt would push the next try further away for a reason the
# gateway had no part in — the cooldown is already waited out on its own. Reads
# only what this start wrote, which is why the state file carries the offset.
start_refused_by_policy() {
  local from=${1:-0}
  [ -f "$DATA_DIR/gateway.log" ] || return 1
  if [ "$from" -gt 0 ]; then
    tail -c +$((from + 1)) "$DATA_DIR/gateway.log" 2>/dev/null | grep -Eq 'STARTUP_FAILED: .*\((LOGIN_COOLDOWN|LOGIN_BUDGET)\)'
  else
    grep -Eq 'STARTUP_FAILED: .*\((LOGIN_COOLDOWN|LOGIN_BUDGET)\)' "$DATA_DIR/gateway.log" 2>/dev/null
  fi
}

online_since() {
  python3 - "$DATA_DIR/session-health.json" <<'PY' 2>/dev/null
import json, sys
try:
    print(int(json.load(open(sys.argv[1]))['online_since'] // 1000))
except Exception:
    print(0)
PY
}

# When the account-safety policy says a login is too soon, waiting for it beats
# asking again every tick. Its own state file is the source of truth: the copy in
# session-health.json is only written while a gateway runs, and on 2026-12-06 at
# 19:44 the process that recorded a kick was not the one that wrote that file, so
# the watchdog kept restarting a gateway that could only answer STARTUP_FAILED
# (LOGIN_COOLDOWN) — 13 minutes of pointless starts. This reads the moment from
# every account's safety.sqlite (read-only) and from the snapshot, and prints
# "<epoch seconds> <where>", where the second field has no spaces.
login_policy() {
  python3 - "$DATA_DIR/session-health.json" <<'PY' 2>/dev/null
import glob, json, os, sqlite3, sys

def from_state():
    root = os.path.join(os.path.expanduser('~'), '.neoluna', 'accounts')
    found = []
    for path in glob.glob(os.path.join(root, '*', 'safety.sqlite')):
        try:
            con = sqlite3.connect('file:%s?mode=ro' % path, uri=True)
            row = con.execute('select body from safety where id=1').fetchone()
            con.close()
            state = json.loads(row[0]) if row and row[0] else {}
        except Exception:
            continue
        at = max(state.get('loginNotBefore') or 0, state.get('offlineNotBefore') or 0)
        if isinstance(at, (int, float)) and at > 0:
            found.append((float(at) / 1000.0, 'safety:' + os.path.basename(os.path.dirname(path))[:8]))
    return max(found) if found else (0.0, 'none')

def from_snapshot(path):
    try:
        state = json.load(open(path)).get('account_safety') or {}
        return float(state.get('login_not_before') or 0) / 1000.0, 'session-health'
    except Exception:
        return 0.0, 'none'

state_at, state_where = from_state()
snap_at, snap_where = from_snapshot(sys.argv[1])
at, where = (state_at, state_where) if state_at >= snap_at else (snap_at, snap_where)
print(int(at), where)
PY
}

start_gateway() {
  export NEOLUNA_SIGNER_TOKEN="$(cat data/signer.token)"
  export NEOLUNA_ONEBOT_TOKEN="$(cat data/onebot.token)"
  # Everything before this byte was written by an earlier process; the log of
  # *this* start begins here, and that is what `start_refused_by_policy` reads.
  log_offset=$(log_size)
  local via="its own scope"
  if [ "$GATEWAY_SCOPE" != 0 ] && command -v systemd-run >/dev/null 2>&1; then
    # `--user --scope` needs the per-user manager and its runtime directory. In a
    # system unit neither is set, so point at the path logind would use; if no
    # manager answers, the fallback below starts the gateway the old way.
    setsid systemd-run --user --scope --quiet --collect --unit="neoluna-gateway-$(date +%s)" \
      "$NODE" src/cli.js --config "$CONFIG" --live >> "$DATA_DIR/gateway.log" 2>&1 < /dev/null &
    if ! wait_for_pid; then
      via="a plain child of this unit (no user manager answered)"
      log 'systemd-run --user --scope produced no gateway; starting it as a plain child instead'
      setsid nohup "$NODE" src/cli.js --config "$CONFIG" --live >> "$DATA_DIR/gateway.log" 2>&1 < /dev/null &
      wait_for_pid || true
    fi
  else
    via="a plain child of this unit"
    setsid nohup "$NODE" src/cli.js --config "$CONFIG" --live >> "$DATA_DIR/gateway.log" 2>&1 < /dev/null &
    wait_for_pid || true
  fi
  disown || true
  last_start=$(date +%s)
  write_state
  log "started gateway in $via (pid $(pid_of_gateway))"
}

stop_gateway() {
  local pid
  pid=$(pid_of_gateway)
  [ -n "$pid" ] || return 0
  kill "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    [ -z "$(pid_of_gateway)" ] && break
    sleep 0.5
  done
  log "stopped gateway (pid $pid)"
}

log "keepalive watching $HOME_DIR ($CONFIG), planned restart at ${PLANNED_SECONDS}s, offline grace ${OFFLINE_GRACE_SECONDS}s, gap ${MIN_GAP_SECONDS}s"

offline_since=0
# The policy line is a heartbeat, not a drip: the moment it holds does not move,
# so it is written when it changes (or once every five minutes) instead of on
# every 30-second tick.
cooldown_logged_at=0
cooldown_logged_for=0

while true; do
  now=$(date +%s)
  pid=$(pid_of_gateway)
  read_state
  policy=$(login_policy)
  policy_at=$(as_int "${policy%% *}")
  policy_src=${policy#* }
  [ -n "$policy_src" ] || policy_src=none

  if [ -z "$pid" ]; then
    # Score the previous start exactly once. A start that the policy refused is
    # not scored: it never reached the login service, and the cooldown it hit is
    # waited out by the branch below on its own. Anything else that dies young
    # counts as a failure; a start that reached a session is a normal end.
    if [ "$last_start" -ne "$evaluated_start" ]; then
      alive=$((now - last_start))
      if [ "$last_start" -gt 0 ] && [ "$alive" -ge 0 ] && [ "$alive" -lt "$SHORT_LIVED_SECONDS" ]; then
        if start_refused_by_policy "$log_offset"; then
          log "the previous start was refused by the safety policy; not a failed attempt (short-start streak $fail_streak)"
        else
          fail_streak=$((fail_streak + 1))
          log "previous start lived ${alive}s; consecutive short starts: $fail_streak"
        fi
      fi
      evaluated_start=$last_start
      write_state
    fi
    step=$fail_streak
    [ "$step" -gt 4 ] && step=4
    gap=$((MIN_GAP_SECONDS << step))
    [ "$gap" -gt "$MAX_GAP_SECONDS" ] && gap=$MAX_GAP_SECONDS
    if [ "$policy_at" -gt "$now" ]; then
      if [ "$policy_at" -ne "$cooldown_logged_for" ] || [ $((now - cooldown_logged_at)) -ge 300 ]; then
        log "gateway down; the safety policy holds the next login until $(date -d "@$policy_at" '+%F %T') (from $policy_src), $((policy_at - now))s from now"
        cooldown_logged_at=$now
        cooldown_logged_for=$policy_at
      fi
    elif [ $((now - last_start)) -ge "$gap" ]; then
      start_gateway
    else
      log "gateway down; waiting $((gap - (now - last_start)))s before trying again (short-start streak $fail_streak, gap ${gap}s)"
    fi
  else
    state=$(backend_state)
    since=$(as_int "$(online_since)")
    if [ "$state" = "online" ]; then
      offline_since=0
      read_state
      if [ "$fail_streak" -ne 0 ]; then
        fail_streak=0; evaluated_start=$last_start; write_state
        log "session reached online; short-start streak cleared"
      fi
      if [ "$since" -gt 0 ] && [ $((now - since)) -ge "$PLANNED_SECONDS" ]; then
        log "session is $(((now - since) / 60)) min old: planned restart"
        stop_gateway
        sleep 2
        start_gateway
      fi
    elif [ "$state" = "awaiting_user" ]; then
      # A QR is on screen waiting for a phone. Restarting now would replace it
      # under the operator's nose, so this counts as a session in progress.
      if [ "$offline_since" -ne 0 ]; then
        log 'a QR is waiting: leaving it alone'
      fi
      offline_since=0
    else
      # The process can outlive its session: when the server ends one, the
      # gateway keeps running and says offline, and nothing reconnects by itself.
      if [ "$offline_since" -eq 0 ]; then
        offline_since=$now
        log "gateway is $state and holding no session; watching for ${OFFLINE_GRACE_SECONDS}s"
      elif [ $((now - offline_since)) -ge "$OFFLINE_GRACE_SECONDS" ]; then
        if [ "$policy_at" -gt "$now" ]; then
          if [ "$policy_at" -ne "$cooldown_logged_for" ] || [ $((now - cooldown_logged_at)) -ge 300 ]; then
            log "offline since $(date -d "@$offline_since" '+%F %T'); the safety policy holds the next login until $(date -d "@$policy_at" '+%F %T') (from $policy_src)"
            cooldown_logged_at=$now
            cooldown_logged_for=$policy_at
          fi
          offline_since=0
        elif [ $((now - last_start)) -ge "$MIN_GAP_SECONDS" ]; then
          log "offline since $(date -d "@$offline_since" '+%F %T'): restarting the gateway"
          stop_gateway
          sleep 2
          start_gateway
          offline_since=0
        else
          log "offline, but the last start was $((now - last_start))s ago; waiting"
          offline_since=0
        fi
      fi
    fi
  fi

  sleep "$TICK"
done
