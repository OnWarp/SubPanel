#!/bin/sh
# Reset the local D1 state used by the Phase 7-B Playwright run.
# Stops any dev server on the given port, wipes .wrangler/state, replays every
# migration, and re-seeds the module readiness flags.
set -e
cd "$(dirname "$0")/.."
PORT="${1:-4173}"

PIDS=$(ss -ltnp 2>/dev/null | sed -n "s/.*:$PORT .*pid=\([0-9]*\).*/\1/p")
if [ -n "$PIDS" ]; then
  for pid in $PIDS; do kill "$pid" 2>/dev/null || true; done
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    ss -ltn 2>/dev/null | grep -q ":$PORT" || break
    sleep 1
  done
fi
pkill -f "vite.js --host 127.0.0.1 --port $PORT" 2>/dev/null || true

rm -rf .wrangler/state
npx wrangler d1 migrations apply subpanel-d1 --local >/dev/null
npx wrangler d1 execute subpanel-d1 --local --command "INSERT INTO system_settings(key,value,updated_at) VALUES ('accounts_d1_ready','true','1970-01-01T00:00:00.000Z'),('catalog_d1_ready','true','1970-01-01T00:00:00.000Z'),('apps_d1_ready','true','1970-01-01T00:00:00.000Z'),('delivery_d1_ready','true','1970-01-01T00:00:00.000Z'),('shares_d1_ready','true','1970-01-01T00:00:00.000Z'),('unified_subscription_ready','true','1970-01-01T00:00:00.000Z'),('unified_subscription_public_ready','true','1970-01-01T00:00:00.000Z') ON CONFLICT(key) DO UPDATE SET value=excluded.value" >/dev/null
echo reset-ok
