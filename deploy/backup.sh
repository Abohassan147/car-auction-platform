#!/usr/bin/env bash
# Takes a backup of the database into BACKUP_DIR and deletes backups older than
# KEEP_DAYS. Run it from cron on the host, as often as you can afford to lose data:
#
#   15 * * * *  /opt/market-auction/deploy/backup.sh >> /var/log/market-auction-backup.log 2>&1
#
# A backup on the same machine protects against a mistake, not against losing the
# machine: copy BACKUP_DIR somewhere else as well (the last lines show where).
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
KEEP_DAYS="${KEEP_DAYS:-$(env_value KEEP_DAYS)}"
S3_ENDPOINT="${S3_ENDPOINT:-$(env_value S3_ENDPOINT)}"

BACKUP_DIR="${BACKUP_DIR:-/var/backups/market-auction}"
KEEP_DAYS="${KEEP_DAYS:-14}"
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
file="$BACKUP_DIR/auction-$stamp.dump"

# The custom format is compressed and lets a restore pick tables or run in parallel.
docker compose -f docker-compose.yml --env-file .env exec -T postgres \
  pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" --format=custom --no-owner > "$file.partial"
mv "$file.partial" "$file"

# A dump that cannot be listed is not a backup.
docker compose -f docker-compose.yml --env-file .env exec -T postgres pg_restore --list < "$file" > /dev/null

find "$BACKUP_DIR" -name 'auction-*.dump' -mtime "+$KEEP_DAYS" -delete
echo "$(date -u +%FT%TZ) backup written: $file ($(du -h "$file" | cut -f1))"

# Off the machine, for example to an S3-compatible bucket:
#   aws s3 cp "$file" "s3://YOUR-BACKUP-BUCKET/auction/" --endpoint-url "$S3_ENDPOINT"
