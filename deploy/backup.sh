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
set -a; . ./.env; set +a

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
