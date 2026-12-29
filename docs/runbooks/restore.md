# Restoring AFCD Studio from a backup

Backups are made every night at 03:30 in `/srv/afcd-studio/backups/<date>-<time>/`:

| File | Holds |
|---|---|
| `db.dump` | the database: applications, check-in lists, staff accounts, content |
| `data.tgz` | uploaded files, keys and salts, email settings |
| `site-content.tgz` | the website's content files and pictures |
| `config.tgz` | `.env` files, compose file, Caddy file (contains passwords) |

All of them stay on the server's own disk. **If the server is lost, they are lost too**, until a copy elsewhere is set up.

## Check that a backup works (safe at any time)

    bash /srv/afcd-studio/restore-check.sh

It must end with `OK`. The live database is not touched.

## Put a backup back (replaces current data: ask the administrator first)

1. Save the current state: run `backup.sh`.
2. Stop Studio, keep the database running: `cd /srv/afcd-studio && docker compose stop studio-app`
3. Load the dump into a new database, so the current one is kept until the end:

       B=backups/<date>-<time>
       docker compose exec -T studio-pg createdb -U studio afcd_restored
       docker compose exec -T studio-pg pg_restore -U studio -d afcd_restored --no-owner --exit-on-error < $B/db.dump

4. Swap the two names:

       docker compose exec -T studio-pg psql -U studio -d postgres -c 'alter database afcd_studio rename to afcd_before_restore' -c 'alter database afcd_restored rename to afcd_studio'

5. Only if files were lost too: unpack `data.tgz` and `site-content.tgz` in `/srv/afcd-studio`.
6. Start Studio: `docker compose up -d studio-app`. Sign in, open a call and a check-in list, and look at the numbers.
7. Emails that were waiting when the backup was made may be sent again. If that matters, set `"enabled": false`
   in `data/mail-settings.json` before step 6, look at the waiting emails in Studio, then switch sending on again.
