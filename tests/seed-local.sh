#!/bin/bash
# Seed the LOCAL desktop database with minimal test data (owner user, two
# menu items, Cash/Card methods). LOCAL ONLY — never staging/live.
# Re-runnable (ON CONFLICT DO NOTHING). Passwords are local-only test
# values; they are printed nowhere except this script's own comments.
set -u
PW_HASH=$(node --input-type=module -e "
import bcrypt from '/home/hatch/workspace/asantech-pos/node_modules/bcryptjs/index.js';
console.log(bcrypt.hashSync('LocalOwner123!', 10));")
PIN_HASH=$(node --input-type=module -e "
import bcrypt from '/home/hatch/workspace/asantech-pos/node_modules/bcryptjs/index.js';
console.log(bcrypt.hashSync('1234', 10));")
# The postgres OS user cannot traverse ~/workspace (drwxrws---), so the
# SQL file is copied to /tmp first (same content).
cp ~/workspace/kkr-desktop-app/tests/seed-local.sql /tmp/kkr-seed-local.sql
chmod 644 /tmp/kkr-seed-local.sql
sudo -u postgres psql -d kkr_desktop_local -v ON_ERROR_STOP=1 -q \
  -v pw="$PW_HASH" -v pin="$PIN_HASH" \
  -f /tmp/kkr-seed-local.sql
echo "SEED_EXIT=$?"
sudo -u postgres psql -d kkr_desktop_local -tA -c \
  "SELECT 'tenants='||count(*) FROM tenants
   UNION ALL SELECT 'users='||count(*) FROM users
   UNION ALL SELECT 'items='||count(*) FROM menu_items
   UNION ALL SELECT 'paymethods='||count(*) FROM payment_methods;"
