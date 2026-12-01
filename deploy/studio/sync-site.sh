#!/usr/bin/env bash
# Copies the website Studio last built (/srv/afcd-studio/site) to the folder Caddy serves (/srv/afcd-website/public),
# public files only. Runs every minute from cron; does nothing unless a public file changed.
set -euo pipefail
cd /srv/afcd-studio
SITE=site; PUB=/srv/afcd-website/public; STAMP=data/.last-sync
[ -f "$SITE/index.html" ] || exit 0
# Copy when any public file changed: a page, the sitemap, or a shared file (the application form's script and styles,
# images) — not only the homepage. A fingerprint of names, sizes and times is kept, because a deploy unpacks files with
# their commit time, which can be older than the last copy.
FP=data/.last-sync-fingerprint
fp=$( { find "$SITE" -maxdepth 1 -type f \( -name '*.html' -o -name 'robots.txt' -o -name 'sitemap.xml' \) -printf '%P %s %T@\n'
        for d in assets fr ar; do [ ! -d "$SITE/$d" ] || find "$SITE/$d" -type f -printf '%P %s %T@\n'; done; } | LC_ALL=C sort | sha256sum | cut -c1-64 )
if [ -f "$STAMP" ] && [ -f "$FP" ] && [ "$(cat "$FP")" = "$fp" ]; then exit 0; fi
# never ship a preview build (noindex) to the live site
grep -q 'name="robots" content="noindex' "$SITE/index.html" && { echo "$(date -Is) skipped: preview build"; exit 0; }
docker compose exec -T studio-app node /app/deploy/build-dist.mjs >/dev/null
rsync -a --delete --exclude .htaccess "$SITE/dist/" "$PUB/"
touch "$STAMP"
echo "$fp" > "$FP"
echo "$(date -Is) synced"
