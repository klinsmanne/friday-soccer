#!/usr/bin/env bash
# Starts the throwaway local Postgres that the tests and the preview use (socket in /tmp/pg).
# Safe to run again: it does nothing if the database is already up.
set -euo pipefail
BIN=${PG_BIN:-/usr/lib/postgresql/16/bin}
DIR=/tmp/pg
[ -x "$BIN/pg_ctl" ] || { echo "Postgres 16 is not installed (looked in $BIN)." >&2; exit 1; }
if "$BIN/pg_isready" -q -h "$DIR"; then exit 0; fi

mkdir -p "$DIR"
# Postgres refuses to run as root, so hand over to the postgres user when we are root.
if [ "$(id -u)" = 0 ]; then
  chown postgres "$DIR"
  as_pg() { su postgres -c "$1"; }
else
  as_pg() { bash -c "$1"; }
fi
cd "$DIR"
[ -d "$DIR/data" ] || as_pg "$BIN/initdb -D $DIR/data -U postgres -A trust" >/dev/null
as_pg "$BIN/pg_ctl -D $DIR/data -l $DIR/log -w -o '-k $DIR -c listen_addresses= -c timezone=UTC' start" >/dev/null
