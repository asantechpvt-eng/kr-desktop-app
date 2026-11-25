#!/bin/bash
# Apply all POS migrations (infra/db/init/*.sql, numeric order) to the LOCAL
# desktop database only. Read-only use of the repo files; never touches
# staging/live. The postgres OS user cannot traverse ~/workspace (mode
# drwxrws---), so the files are copied to /tmp first — same content, same
# order, same psql invocation the VPS provision script uses.
# RESUME-SAFE: skips any migration whose version is already recorded in
# _meta.schema_version, so a killed run can be re-run safely.
set -u
rm -rf /tmp/kkr-desktop-migrations
mkdir -p /tmp/kkr-desktop-migrations
cp ~/workspace/asantech-pos/infra/db/init/*.sql /tmp/kkr-desktop-migrations/
chmod 755 /tmp/kkr-desktop-migrations
chmod a+r /tmp/kkr-desktop-migrations/*.sql
cd /tmp/kkr-desktop-migrations || exit 1
APP_PW=$(grep '^POS_APP_PASSWORD=' ~/workspace/kkr-desktop-app/local/.env | cut -d= -f2)
LOG=~/workspace/kkr-desktop-app/tests/migrations.log
: > "$LOG"
APPLIED=$(sudo -u postgres psql -d kkr_desktop_local -tA -c "SELECT version FROM _meta.schema_version;" 2>/dev/null | tr '\n' ' ')
echo "already applied: $APPLIED" >> "$LOG"
n=0; skipped=0; done_n=0
for f in $(ls *.sql | sort -V); do
  ver=${f%%_*}
  ver=$((10#$ver))
  n=$((n+1))
  if echo " $APPLIED " | grep -q " $ver "; then
    skipped=$((skipped+1)); continue
  fi
  echo "[$n] $f" >> "$LOG"
  sudo -u postgres psql -d kkr_desktop_local -v ON_ERROR_STOP=1 -v pos_app_password="$APP_PW" -q -f "$f" >> "$LOG" 2>&1
  if [ $? -ne 0 ]; then
    echo "FAILED at $f (see $LOG)" | tee -a "$LOG"
    exit 1
  fi
  done_n=$((done_n+1))
done
echo "MIGRATIONS DONE: $done_n applied, $skipped skipped, $n total" | tee -a "$LOG"
