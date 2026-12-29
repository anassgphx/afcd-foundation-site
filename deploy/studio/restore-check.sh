#!/usr/bin/env bash
# Proves that a backup can be restored: loads its db.dump into a throwaway PostgreSQL container (no network, removed at the
# end), then counts what came back. The live database is not touched.
# Usage: restore-check.sh [backup folder]      (default: the newest one in /srv/afcd-studio/backups)
set -euo pipefail
B=${1:-$(ls -d /srv/afcd-studio/backups/[0-9]*-[0-9]* | sort | tail -1)}
IMAGE=${PG_IMAGE:-postgres:17-alpine}
[ -s "$B/db.dump" ] || { echo "No db.dump in $B"; exit 1; }
N=afcd-restore-check-$$
trap 'docker rm -f "$N" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$N" --network none --memory 512m -e POSTGRES_USER=studio -e POSTGRES_PASSWORD=check "$IMAGE" >/dev/null
for i in $(seq 1 60); do docker exec "$N" pg_isready -q -h 127.0.0.1 -U studio && break; sleep 1; done
docker exec "$N" createdb -U studio -T template0 restore
docker exec -i "$N" pg_restore -U studio -d restore --no-owner --exit-on-error < "$B/db.dump"
q() { docker exec "$N" psql -U studio -d restore -Atc "$1"; }
U=$(q 'select count(*) from users')
echo "Restored $B: $U staff accounts, $(q 'select count(*) from apply_submissions') applications, $(q 'select count(*) from apply_attendees') people on check-in lists, $(q 'select count(*) from audit_log') activity entries"
[ "$U" -gt 0 ] || { echo 'FAILED: no staff account came back'; exit 1; }
for f in data.tgz site-content.tgz config.tgz; do
  if [ -f "$B/$f" ]; then tar -tzf "$B/$f" >/dev/null && echo "$f can be read"; else echo "$f is missing"; fi
done
echo OK
