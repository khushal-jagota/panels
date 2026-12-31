#!/usr/bin/env sh
set -eu

: "${REGULAR_STAFF_CURRENT_ROOT:?set REGULAR_STAFF_CURRENT_ROOT}"
: "${REGULAR_STAFF_BACKUP_SOURCE_DB:?set REGULAR_STAFF_BACKUP_SOURCE_DB}"
: "${REGULAR_STAFF_BACKUP_DIRECTORY:?set REGULAR_STAFF_BACKUP_DIRECTORY}"

current_app=$REGULAR_STAFF_CURRENT_ROOT/app

exec "$current_app/bin/panels" environment backup-current \
  --source-db "$REGULAR_STAFF_BACKUP_SOURCE_DB" \
  --backup-dir "$REGULAR_STAFF_BACKUP_DIRECTORY" \
  --current-app "$current_app"
