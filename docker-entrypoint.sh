#!/bin/sh
# Entrypoint: restore the SQLite database from object storage (if configured),
# then run the app under Litestream so every write is replicated continuously.
# If no bucket is configured, the app still runs but storage is EPHEMERAL.
set -e

: "${DB_PATH:=/app/data/production.sqlite}"
export DB_PATH
: "${LITESTREAM_PATH:=production}"
export LITESTREAM_PATH
: "${LITESTREAM_REGION:=auto}"
export LITESTREAM_REGION

mkdir -p "$(dirname "$DB_PATH")"

if [ -n "$LITESTREAM_BUCKET" ] && [ -n "$LITESTREAM_ACCESS_KEY_ID" ]; then
  echo "[entrypoint] Litestream enabled (bucket=$LITESTREAM_BUCKET). Restoring if a replica exists..."
  litestream restore -if-replica-exists -if-db-not-exists "$DB_PATH"
  echo "[entrypoint] Starting app under Litestream replication."
  exec litestream replicate -exec "node server/index.mjs"
else
  echo "[entrypoint] WARNING: LITESTREAM_BUCKET/credentials not set — running WITHOUT persistence (data is ephemeral and will reset on restart)."
  exec node server/index.mjs
fi
