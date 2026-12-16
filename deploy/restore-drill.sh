#!/usr/bin/env bash
# Proves that the newest backup can be restored, without touching the live database:
# restores it into a scratch database, checks that the data is there, and drops the
# scratch database again. Run it after setting backups up and then every month.
#
#   ./deploy/restore-drill.sh                 # the newest backup
#   ./deploy/restore-drill.sh path/to/file    # a particular one
set -euo pipefail

cd "$(dirname "$0")"
# Reads the settings this script needs from .env without running the file as a
# shell script: a line such as EMAIL_FROM_NAME=Market Auction is valid for Docker
# Compose but stops a shell that sources it.
env_value() { sed -n "s/^$1=//p" .env | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'$/\1/"; }
POSTGRES_USER="$(env_value POSTGRES_USER)"
POSTGRES_DB="$(env_value POSTGRES_DB)"
: "${POSTGRES_USER:?POSTGRES_USER is not set in deploy/.env}"
: "${POSTGRES_DB:?POSTGRES_DB is not set in deploy/.env}"
BACKUP_DIR="${BACKUP_DIR:-$(env_value BACKUP_DIR)}"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/market-auction}"
file="${1:-$(ls -1t "$BACKUP_DIR"/auction-*.dump | head -n 1)}"
scratch="restore_drill_$(date -u +%s)"
compose=(docker compose -f docker-compose.yml --env-file .env exec -T postgres)
query() { "${compose[@]}" psql -U "$POSTGRES_USER" -d "$1" -At -v ON_ERROR_STOP=1 -c "$2"; }

echo "Restoring $file into $scratch ..."
query postgres "create database $scratch"
trap 'query postgres "drop database if exists $scratch" > /dev/null' EXIT

"${compose[@]}" pg_restore -U "$POSTGRES_USER" -d "$scratch" --no-owner --exit-on-error < "$file"

# The same numbers from the backup and from the live database, side by side. They
# differ by what happened since the backup was taken, and by nothing else.
for table in users cars auctions bids deals fees invoices; do
  restored="$(query "$scratch" "select count(*) from $table")"
  live="$(query "$POSTGRES_DB" "select count(*) from $table")"
  printf '%-10s restored %8s   live %8s\n' "$table" "$restored" "$live"
done

migrations="$(query "$scratch" "select count(*) from drizzle.__drizzle_migrations")"
newest_bid="$(query "$scratch" "select coalesce(max(created_at)::text, 'none') from bids")"
echo "migrations applied in the backup: $migrations"
echo "newest bid in the backup:         $newest_bid"

if [ "$(query "$scratch" "select count(*) from users")" -eq 0 ]; then
  echo "FAILED: the restored database has no users." >&2
  exit 1
fi
echo "Restore drill passed."
