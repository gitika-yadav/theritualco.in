#!/usr/bin/env bash
# Runs the wallet migration and tests against a throwaway local PostgreSQL.
# Usage: tests/wallet/run.sh            (needs initdb/pg_ctl/psql on PATH or PG_BIN)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
PG_BIN="${PG_BIN:-$(dirname "$(command -v initdb 2>/dev/null || ls /usr/lib/postgresql/*/bin/initdb | tail -1)")}"
DIR="$(mktemp -d)"; PORT="${PGPORT_TEST:-55432}"
cleanup() { "$PG_BIN/pg_ctl" -D "$DIR/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$DIR"; }
trap cleanup EXIT

"$PG_BIN/initdb" -D "$DIR/data" -A trust -U postgres >/dev/null
"$PG_BIN/pg_ctl" -D "$DIR/data" -o "-k $DIR -p $PORT -c listen_addresses=''" -l "$DIR/log" -w start >/dev/null
PSQL=("$PG_BIN/psql" -h "$DIR" -p "$PORT" -U postgres -d postgres -X -q -v ON_ERROR_STOP=1)

export PGOPTIONS="-c client_min_messages=warning"
"${PSQL[@]}" -f "$HERE/stub.sql"
for f in "$ROOT"/supabase/migrations/20261130_wallet_coins.sql "$ROOT"/supabase/migrations/20261201_cancel_orders.sql; do "${PSQL[@]}" -f "$f"; done
# migration must be safe to run twice
for f in "$ROOT"/supabase/migrations/20261130_wallet_coins.sql "$ROOT"/supabase/migrations/20261201_cancel_orders.sql; do "${PSQL[@]}" -f "$f"; done
PGOPTIONS="" "${PSQL[@]}" -f "$HERE/wallet_test.sql" 2>&1 | grep -E 'ok  |FAIL|ERROR|PASSED' | sed -E 's/^psql:[^ ]+ NOTICE:  /  /'

# Concurrency: two checkouts spending the same ₹20 at once — only one may get it.
"${PSQL[@]}" <<'SQL'
delete from public.wallet_issues; delete from public.wallet_redemptions; delete from public.wallet_credit_lots; delete from public.orders; delete from auth.users;
insert into auth.users values ('00000000-0000-0000-0000-0000000000c3');
insert into public.wallet_credit_lots (user_id, amount_paise, source, expires_at) values ('00000000-0000-0000-0000-0000000000c3', 2000, 'manual', now() + interval '30 days');
SQL
race() { "${PSQL[@]}" -At -c "begin; select redeemed_paise from public.wallet_redeem('00000000-0000-0000-0000-0000000000c3', 2000); select pg_sleep(1); commit;" | head -1; }
race > "$DIR/r1" & race > "$DIR/r2" & wait
got="$(cat "$DIR/r1" "$DIR/r2" | sort -n | tr '\n' ' ')"
if [ "$got" = "0 2000 " ]; then echo "  ok  concurrent checkouts: one gets ₹20, the other ₹0"; else echo "FAIL concurrent checkouts: $got"; exit 1; fi
echo "ALL WALLET DATABASE TESTS PASSED"

# Stock change log (planning pages migration), twice to check it re-runs cleanly.
"${PSQL[@]}" -c "alter table public.inventory add column if not exists damaged integer default 0;"
for i in 1 2; do "${PSQL[@]}" -f "$ROOT/supabase/migrations/20261211_planning_pages.sql"; done
PGOPTIONS="" "${PSQL[@]}" -f "$ROOT/tests/stock-log/stock_log_test.sql" 2>&1 | grep -E 'ok  |FAIL|ERROR' | sed -E 's/^psql:[^ ]+ NOTICE:  /  /'

# Netlify functions end to end against the same database.
export WALLET_PSQL="[\"$PG_BIN/psql\",\"-h\",\"$DIR\",\"-p\",\"$PORT\",\"-U\",\"postgres\",\"-d\",\"postgres\",\"-X\",\"-q\"]"
cd "$ROOT" && node --test --test-reporter=spec tests/wallet/functions.test.js tests/wallet/cancel.test.js tests/wallet/checkout-browser.test.js tests/wallet/admin-cancel-browser.test.js
node tests/ga4/items.test.js
node tests/ga4/utm.test.js
node tests/ga4/socks-emi.test.js
node tests/admin/staff.test.js
node tests/admin/team.test.js
node tests/waitlist/waitlist.test.js
node tests/meta/emq.test.js
node tests/meta/pixel.test.js
node tests/payments/settle.test.js
node tests/admin/kit-pack.test.js
node tests/admin/pool-move.test.js
node tests/admin/ship-boxes.test.js
node tests/admin/ship-duplicate.test.js
node tests/admin/customers.test.js
node tests/admin/briefing.test.js
node tests/analytics/margins.test.js
node tests/inventory/insights.test.js
node tests/planning/planning.test.js
node tests/event-ops/event-ops.test.js
node tests/newsletter/newsletter.test.js
