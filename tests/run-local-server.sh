#!/bin/bash
# Start the POS Next.js standalone server on localhost against the LOCAL
# desktop Postgres (port 3100). LOCAL ONLY — no staging/live contact.
# Detached (nohup) so a runtime restart/disconnect cannot kill it.
# Logs: ~/workspace/kkr-desktop-app/tests/server.log
# PID tracked in tests/server.pid — killed by PID only, never by pattern
# (no pkill/pgrep -f anywhere: that form has killed agent shells before).
set -u
ENV_FILE=~/workspace/kkr-desktop-app/local/.env
LOG=~/workspace/kkr-desktop-app/tests/server.log
PIDFILE=~/workspace/kkr-desktop-app/tests/server.pid
if [ -f "$PIDFILE" ]; then
  OLD_PID=$(cat "$PIDFILE")
  if kill -0 "$OLD_PID" 2>/dev/null; then
    kill "$OLD_PID" 2>/dev/null || true
    sleep 2
    kill -9 "$OLD_PID" 2>/dev/null || true
  fi
  rm -f "$PIDFILE"
fi
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
export PORT="${POS_PORT:-3100}" HOSTNAME=127.0.0.1 NODE_ENV=production TZ=Asia/Karachi
cd ~/workspace/asantech-pos/apps/app/.next/standalone/apps/app || exit 1
nohup node server.js > "$LOG" 2>&1 < /dev/null &
echo "$!" > "$PIDFILE"
echo "server pid $(cat "$PIDFILE") on http://127.0.0.1:$PORT"
for i in $(seq 1 40); do
  if curl -sk -o /dev/null -w "%{http_code}" "http://127.0.0.1:$PORT/login" 2>/dev/null | grep -q 200; then
    echo "LOGIN PAGE 200 after ${i}s"
    exit 0
  fi
  sleep 1
done
echo "SERVER DID NOT ANSWER /login within 40s — see $LOG"
tail -20 "$LOG"
exit 1
