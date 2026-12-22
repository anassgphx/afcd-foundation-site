# S-04 runbook: run the Studio container as a normal user

**Status:** drafted, not applied. Run this only after the user approves this specific server change. It changes nothing in AFCD Connect and needs no Caddy reload.

**Why:** the container runs as root today. If an attacker ever found a way to run code inside Studio, root would let them change anything in the container and in the folders it mounts. Running as the image's `node` user (uid 1000) limits that.

## Before
1. Take a backup and confirm it finished: `/srv/afcd-studio/backup.sh` (or wait for the nightly run). Check the newest folder in `/srv/afcd-studio/backups`.
2. Note who owns the files now: `stat -c '%U %u' /srv/afcd-studio/site /srv/afcd-studio/data`.

## Change (a few minutes of downtime)
```
cd /srv/afcd-studio
docker compose stop studio-app
chown -R 1000:1000 site data
chmod 755 backups && chmod -R a+rX backups   # Studio reads only db.dump from here (read-only mount)
# put the new Dockerfile in place (deploy/studio/Dockerfile from the repo), then:
docker compose build studio-app && docker compose up -d studio-app
docker compose ps        # studio-app should become "healthy"
```

## Check
- Sign in to Studio. Upload a test image, publish a small change, and open Settings → Backups.
- `docker compose exec studio-app id` should print `uid=1000(node)`.
- If the site checkout is ever updated with `git` as root, git refuses ("dubious ownership"). Run git as uid 1000 (`sudo -u '#1000' git …`), or add `git config --global --add safe.directory /srv/afcd-studio/site` for root.

## Undo
Remove the `USER node` line, then `docker compose build studio-app && docker compose up -d studio-app`. The file ownership can stay as it is: root can still read and write everything.

## Not tested
This was not built or run locally: Docker would have had to download the Node base image, and the folder ownership only exists on the server. The code change is one line.
