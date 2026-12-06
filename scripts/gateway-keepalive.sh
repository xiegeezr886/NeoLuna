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
TICK=${NEOLUNA_TICK:-30}
NODE=${NEOLUNA_NODE:-node}

cd "$HOME_DIR" || { echo "no such home: $HOME_DIR" >&2; exit 1; }

DATA_DIR=$(python3 -c "import json,sys;print(json.load(open('$CONFIG')).get('dataDir','data'))" 2>/dev/null || echo data)
LOG="$DATA_DIR/keepalive.log"
STATE="$DATA_DIR/keepalive.state"

log() {
  printf '%s %s\n' "$(date '+%F %T')" "$*" >> "$LOG"
}

pid_of_gateway() {
  pgrep -f "node src/cli.js --config $CONFIG" | head -1
}

backend_state() {
  # The last state the gateway printed; empty when it has not printed one yet.
  grep -o 'Backend state: [a-z_]*' "$DATA_DIR/gateway.log" 2>/dev/null | tail -1 | sed 's/Backend state: //'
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
# asking again every tick: `login_not_before` is that moment, in seconds.
login_not_before() {
  python3 - "$DATA_DIR/session-health.json" <<'PY' 2>/dev/null
import json, sys
try:
    state = json.load(open(sys.argv[1])).get('account_safety', {})
    print(int((state.get('login_not_before') or 0) // 1000))
except Exception:
    print(0)
PY
}

start_gateway() {
  export NEOLUNA_SIGNER_TOKEN="$(cat data/signer.token)"
  export NEOLUNA_ONEBOT_TOKEN="$(cat data/onebot.token)"
  setsid nohup "$NODE" src/cli.js --config "$CONFIG" --live >> "$DATA_DIR/gateway.log" 2>&1 < /dev/null &
  disown || true
  date +%s > "$STATE"
  log "started gateway (pid $!)"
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

while true; do
  now=$(date +%s)
  pid=$(pid_of_gateway)
  last_start=$(cat "$STATE" 2>/dev/null || echo 0)

  if [ -z "$pid" ]; then
    not_before=$(login_not_before)
    if [ "$not_before" -gt "$now" ]; then
      log "gateway down; the safety policy holds the next login until $(date -d "@$not_before" '+%F %T')"
    elif [ $((now - last_start)) -ge "$MIN_GAP_SECONDS" ]; then
      start_gateway
    else
      log "gateway down; waiting $((MIN_GAP_SECONDS - (now - last_start)))s before trying again"
    fi
  else
    state=$(backend_state)
    since=$(online_since)
    if [ "$state" = "online" ]; then
      offline_since=0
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
        not_before=$(login_not_before)
        if [ "$not_before" -gt "$now" ]; then
          log "offline since $(date -d "@$offline_since" '+%F %T'); the safety policy holds the next login until $(date -d "@$not_before" '+%F %T')"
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
