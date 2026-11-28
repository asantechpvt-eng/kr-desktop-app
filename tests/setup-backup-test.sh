#!/bin/bash
set -u
export PGPASSWORD=synctestpw123
PSQL="psql -h 127.0.0.1 -p 55434 -U postgres -v ON_ERROR_STOP=1 -q"
APP_PW=$(grep '^POS_APP_PASSWORD=' ~/workspace/kkr-desktop-app/local/.env | cut -d= -f2)
$PSQL -d postgres -c "DROP DATABASE IF EXISTS kkr_backup_test;" -c "CREATE DATABASE kkr_backup_test;" || exit 1
cd ~/workspace/pos-popup-verify2/infra/db/init || exit 1
n=0
for f in $(ls *.sql | sort -V); do
  $PSQL -d kkr_backup_test -v pos_app_password="$APP_PW" -f "$f" > /tmp/mig-$f.log 2>&1 || { echo "MIGRATION FAILED: $f"; tail -5 /tmp/mig-$f.log; exit 1; }
  n=$((n+1))
done
echo "migrations applied: $n"
for f in 900_desktop_live_schema_parity.sql 901_desktop_demand_client_sent_at.sql 902_desktop_data_reset_month_closing.sql; do
  $PSQL -d kkr_backup_test -v pos_app_password="$APP_PW" -f ~/workspace/kkr-desktop-app/db-init/$f > /tmp/mig-$f.log 2>&1 || { echo "DESKTOP MIG FAILED: $f"; tail -5 /tmp/mig-$f.log; exit 1; }
done
echo "desktop migrations applied"
BC=/home/hatch/workspace/pos-popup-verify2/apps/app/.next/standalone/node_modules/bcryptjs
PW_HASH=$(node -e "console.log(require('$BC').hashSync('KkrOwner123!', 10))" 2>/dev/null)
PIN_HASH=$(node -e "console.log(require('$BC').hashSync('1234', 10))" 2>/dev/null)
$PSQL -d kkr_backup_test -v pw="$PW_HASH" -v pin="$PIN_HASH" -f ~/workspace/kkr-desktop-app/db-init/seed-first-run.sql > /tmp/seed1.log 2>&1 || { echo "SEED FAILED"; tail -5 /tmp/seed1.log; exit 1; }
$PSQL -d kkr_backup_test -f ~/workspace/kkr-desktop-app/db-init/seed-extra.sql > /tmp/seed2.log 2>&1 || { echo "SEED-EXTRA FAILED"; tail -5 /tmp/seed2.log; exit 1; }
echo "seed done"
CASH_HASH=$(node -e "console.log(require('$BC').hashSync('CashierTest123!', 10))" 2>/dev/null)
$PSQL -d kkr_backup_test -v cash="$CASH_HASH" <<'SQL'
UPDATE user_credentials uc SET password_hash = :'cash'
FROM users u WHERE uc.user_id = u.id AND u.email = 'abdulhannan@kkrrestaurant.com';
SQL
$PSQL -d kkr_backup_test -At -c "SELECT 'orders='||count(*) FROM orders UNION ALL SELECT 'items='||count(*) FROM order_items UNION ALL SELECT 'payments='||count(*) FROM order_payments UNION ALL SELECT 'users='||count(*) FROM users UNION ALL SELECT 'months='||string_agg(DISTINCT to_char(trading_day,'YYYY-MM'), ',') FROM orders;"
