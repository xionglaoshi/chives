#!/bin/bash
set -euo pipefail
cd /opt/chives-hub
export PATH="$PWD/pg/usr/lib/postgresql/16/bin:$PATH"
export LD_LIBRARY_PATH="$PWD/pg/usr/lib/x86_64-linux-gnu"
for env in stage prod; do
 user=chives-hub-$env
 dir=/var/lib/$user
 id "$user" >/dev/null 2>&1 || useradd --system --home-dir "$dir" --shell /usr/sbin/nologin "$user"
 install -d -m700 -o "$user" -g "$user" "$dir" "$dir/files"
 runuser -u "$user" -- env PATH="$PATH" LD_LIBRARY_PATH="$LD_LIBRARY_PATH" DIR="$dir" bash -se <<'END'
umask 077
cd "$DIR"
if ! test -f db/PG_VERSION; then
 initdb -D db --auth-local=peer --auth-host=reject --locale=C.UTF-8 --encoding=UTF8 >/dev/null
fi
if ! test -f signing.pem; then openssl genpkey -algorithm Ed25519 -out signing.pem; fi
openssl pkey -in signing.pem -pubout -out verify.pem
sha256sum verify.pem
END
done
