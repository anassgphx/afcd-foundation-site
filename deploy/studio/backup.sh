#!/usr/bin/env bash
# Nightly backup of AFCD Studio: PostgreSQL dump + data folder (media originals, keys, salts) + published content files.
# and the server settings (.env files, compose file, Caddy file). Keeps 14 days in /srv/afcd-studio/backups (readable by root only). Also includes the mail sender's DKIM keys (mailer-dkim)
# and writes data/server-backups.json, the list shown in Studio under System → Backups.
set -euo pipefail
cd /srv/afcd-studio
umask 077
D=backups/$(date +%Y%m%d-%H%M%S); mkdir -p "$D"
docker compose exec -T studio-pg pg_dump -U studio -d afcd_studio -Fc > "$D/db.dump"
tar -czf "$D/data.tgz" data $([ -d mailer-dkim ] && echo mailer-dkim)
tar -czf "$D/site-content.tgz" site/src/data site/assets/media 2>/dev/null || true
# Settings a new server needs (passwords and keys: readable by root only, like the rest of the backup)
tar -czf "$D/config.tgz" $(ls -d .env .env.db docker-compose.yml /srv/afcd-website/caddy/afcdfoundation.caddy 2>/dev/null)
# A dump that cannot be read is no backup: stop here, before the old ones are removed
docker compose exec -T studio-pg pg_restore --list < "$D/db.dump" > /dev/null
find backups -mindepth 1 -maxdepth 1 -type d -mtime +14 -exec rm -r {} +
# The list Studio shows under System → Backups (names, dates and sizes). Studio can download only each backup's db.dump.
python3 -I - > data/server-backups.json.tmp <<'PY'
import json, os, re, datetime
B, out = 'backups', []
iso = lambda t: datetime.datetime.fromtimestamp(t, datetime.timezone.utc).isoformat()
for n in sorted(os.listdir(B), reverse=True):
    p = os.path.join(B, n)
    if not (re.fullmatch(r'\d{8}-\d{6}', n) and os.path.isfile(os.path.join(p, 'db.dump'))): continue
    parts = {f: os.path.getsize(os.path.join(p, f)) for f in ('db.dump', 'data.tgz', 'site-content.tgz') if os.path.isfile(os.path.join(p, f))}
    out.append({'name': n, 'createdAt': iso(os.path.getmtime(os.path.join(p, 'db.dump'))), 'bytes': sum(parts.values()), 'parts': parts})
print(json.dumps({'updatedAt': iso(datetime.datetime.now().timestamp()), 'keepDays': 14, 'schedule': 'Every night at 03:30 (server time)', 'backups': out}))
PY
chown --reference=data data/server-backups.json.tmp && chmod 644 data/server-backups.json.tmp && mv data/server-backups.json.tmp data/server-backups.json
echo "$(date -Is) backup $D ($(du -sh "$D" | cut -f1))"
