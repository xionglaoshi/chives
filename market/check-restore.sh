#!/bin/bash
set -eu
cd /opt/chives-hub
runuser -u chives-hub-stage -- env CHIVES_RESTORE_PUBLIC_KEY="${CHIVES_RESTORE_PUBLIC_KEY:-}" CHIVES_RESTORE_EXPECTED="${CHIVES_RESTORE_EXPECTED:-20}" PATH="/opt/chives-hub/pg/usr/lib/postgresql/16/bin:$PATH" LD_LIBRARY_PATH="$PWD/pg/usr/lib/x86_64-linux-gnu" PGHOST=/var/lib/chives-hub-stage bash -se <<'END'
set -o pipefail
umask 077
cd "$PGHOST"
backup=$(mktemp ./backup.XXXXXXXX)
pg_dump -Fc postgres > "$backup"
check=restore_$RANDOM$RANDOM
createdb "$check"
trap 'dropdb "$check"' EXIT
pg_restore --exit-on-error -d "$check" "$backup"
tables="select tablename from pg_tables where schemaname='public' order by 1"
names=$(psql postgres -XAtc "$tables")
test -n "$names"
test "$names" = "$(psql "$check" -XAtc "$tables")"
for t in $names; do
 [[ "$t" =~ ^[a-z_]+$ ]]
 query="copy (select to_jsonb(t)::text from public.$t t order by 1) to stdout"
 a=$(psql postgres -XqAtc "$query" | sha256sum)
 b=$(psql "$check" -XqAtc "$query" | sha256sum)
 test "$a" = "$b"
 echo "$t ok"
done
node /opt/chives-hub/stage/restore-guard.mjs "$check"
test "$(psql "$check" -XAtc 'select count(*) from devices where revoked_at is null or token_hash is not null')" = 0
test "$(psql "$check" -XAtc 'select count(*) from bots where ledger_device is not null or auto_publish or share_usage')" = 0
echo "restored database isolated"
if [[ -n "$CHIVES_RESTORE_PUBLIC_KEY" ]]; then
 node /opt/chives-hub/stage/restore-clones.mjs "$check" "$CHIVES_RESTORE_EXPECTED"
else
 echo "SKIP release verification: no independent public key"
fi
sha256sum "$backup"
END
