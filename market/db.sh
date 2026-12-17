#!/bin/bash
set -eu
case "$1" in stage|prod) user=chives-hub-$1;; *) exit 2;; esac
shift
cd /opt/chives-hub
exec runuser -u "$user" -- env LD_LIBRARY_PATH="$PWD/pg/usr/lib/x86_64-linux-gnu" "$PWD/pg/usr/lib/postgresql/16/bin/psql" -X -v ON_ERROR_STOP=1 -h "/var/lib/$user" -d postgres "$@"
