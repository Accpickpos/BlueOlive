# Backups and restore

## What gets backed up

Every night at 02:00 (`BACKUP_HOUR`), Celery beat runs `tenancy.tasks.backup_all_databases`. Each run creates its own folder:

```
$BACKUP_DIR/20261209T020000Z/
    manifest.json          status, sizes and a SHA-256 checksum for every file
    platform.dump          main DB: tenants, shops, subscriptions
    tenant-7-acme.dump     one file per business, with all of its shops
    media.tar.gz           uploaded files
```

- **Each business has its own dump file.** You can restore one customer without touching any other.
- **A failing database doesn't stop the run.** The run is marked `partial`, the task raises an error so monitoring sees it, and the other databases are still backed up.
- **Off-server copy:** after each run, the folder is copied off the server if `BACKUP_UPLOAD_COMMAND` is set.
- **Retention:** runs older than `BACKUP_RETENTION_DAYS` (14) are deleted. The newest `BACKUP_MIN_KEEP` (3) successful runs are always kept, even if they're older. If backups break for a month unnoticed, the last good copies still survive.
- **Sunday 04:00 restore test:** `verify_latest_backup` restores every dump in the newest run into a throwaway database, counts its tables, and drops it. A checksum only proves a file hasn't changed since it was written. This test proves the backup can actually be restored.

## Required setup in production

1. **`BACKUP_DIR` on a different disk from the database.** In `docker-compose.prod.yml` this is the `backups` volume.
2. **Set `BACKUP_UPLOAD_COMMAND`.** A backup that only exists on the same server is lost with that server. See [Off-server copies](#off-server-copies-backup_upload_command) below.
3. **Matching PostgreSQL client tools.** `pg_dump` must be the same major version as the database server or newer. The Docker image ships v17.
4. **Alerting:** run this hourly from cron or your monitoring tool:
   ```
   python manage.py verify_backup --max-age-hours 26
   ```
   It exits non-zero if the newest good backup is more than a day old or a file is corrupt. This is the check to alert on. A failed nightly task also logs an `ERROR` from the worker.

5. **Keep `FIELD_ENCRYPTION_KEYS` somewhere other than the server** (a password manager). Tenant DB passwords and Stockfinder/webhook keys are stored encrypted, so the dumps hold only ciphertext. If you restore without the key, those values can't be read.

`python manage.py check` warns (`blueolive.W003`) when no upload command is set.

## Off-server copies (`BACKUP_UPLOAD_COMMAND`)

After each run, the worker runs this command with `{path}` set to the run folder and `{name}` set to its timestamp. The command isn't run through a shell, so pipes and `&&` won't work. A non-zero exit marks the run as failed, which raises an alert.

The image includes **rclone**, which can upload to almost any storage service. It reads its whole configuration from environment variables, so you don't need a config file. A bucket in a different region or provider from the server is the safest choice.

### 1. Create a bucket and a key that can only write to it

| Provider | Create | Notes |
|---|---|---|
| AWS S3 | S3 bucket plus an IAM user with `s3:PutObject` and `s3:ListBucket` on that bucket | Region `af-south-1` (Cape Town) if it's allowed for your data |
| Cloudflare R2 | R2 bucket plus an API token with "Object Read & Write" for that bucket | No egress fees, so a restore costs nothing |
| Backblaze B2 | Bucket plus an application key limited to that bucket | Cheapest storage |

Turn on **versioning** or **object lock** (retention of about 30 days) on the bucket. Then a compromised server can't delete or overwrite the off-server copies: the key can only add files.

### 2. Add to `deploy/.env.prod`

```bash
BACKUP_UPLOAD_COMMAND=rclone copy {path} offsite:my-bucket/blueolive/{name}

RCLONE_CONFIG_OFFSITE_TYPE=s3
RCLONE_CONFIG_OFFSITE_PROVIDER=AWS
RCLONE_CONFIG_OFFSITE_ACCESS_KEY_ID=AKIA...
RCLONE_CONFIG_OFFSITE_SECRET_ACCESS_KEY=...
RCLONE_CONFIG_OFFSITE_REGION=af-south-1
RCLONE_CONFIG_OFFSITE_NO_CHECK_BUCKET=true
```

**Cloudflare R2:** set `PROVIDER=Cloudflare`, `REGION=auto` and `RCLONE_CONFIG_OFFSITE_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com`.
**Backblaze B2 (S3 API):** set `PROVIDER=Other` and `ENDPOINT=https://s3.<region>.backblazeb2.com`.

`offsite` is just a name. `RCLONE_CONFIG_OFFSITE_*` defines a remote called `offsite`, and the command refers to it as `offsite:`.

### 3. Restart the worker and test

```bash
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod up -d worker
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod exec worker rclone lsd offsite:my-bucket
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod exec worker python manage.py backup_databases
docker compose -f docker-compose.prod.yml --env-file deploy/.env.prod exec worker rclone ls offsite:my-bucket/blueolive
```

The last command should list the new run's `manifest.json` and dump files. `python manage.py check --deploy` should no longer show `W003`.

### Getting a run back

```bash
rclone copy offsite:my-bucket/blueolive/20261209T020000Z $BACKUP_DIR/20261209T020000Z
python manage.py verify_backup 20261209T020000Z --restore-test
```

### Optional: encrypt before upload

The dumps contain customer data. Bucket-side encryption (on by default for S3, R2 and B2) protects them at rest at the provider. To make sure the provider never sees the data unencrypted, add an rclone `crypt` remote over `offsite` and upload to that instead:

```bash
RCLONE_CONFIG_SEALED_TYPE=crypt
RCLONE_CONFIG_SEALED_REMOTE=offsite:my-bucket/blueolive
RCLONE_CONFIG_SEALED_PASSWORD=<output of: rclone obscure 'a-long-passphrase'>
BACKUP_UPLOAD_COMMAND=rclone copy {path} sealed:{name}
```

Store the passphrase next to `FIELD_ENCRYPTION_KEYS`. Without it, the offsite copies can't be read.

## Commands

```bash
python manage.py backup_databases                     # run a backup now
python manage.py backup_databases --tenant acme       # one business only
python manage.py list_backups --detail
python manage.py verify_backup latest --restore-test  # prove it restores
```

## Restoring

**Every restore first goes into a brand-new database.** The live data is only replaced in the final step, and only if you ask for it.

### Recover a few records ("we deleted an invoice yesterday")

```bash
python manage.py restore_tenant latest --tenant acme --as-new-db acme_recovery
```

Nothing live changes. Connect to `acme_recovery`, copy the records you need back, then drop it.

### Roll a whole business back ("their data is wrong since last night")

```bash
python manage.py restore_tenant 20261209T020000Z --tenant acme --replace --yes
```

1. The backup is restored into `<db>__restoring_<ts>`. If that fails, nothing live has changed.
2. New connections to the live DB are blocked and open sessions are disconnected. That business's users see errors for a few seconds.
3. The live DB is renamed to `<db>__pre_restore_<ts>`, and the restored copy takes its name.

**Anything entered after the backup was taken is no longer in the live data.** It's still in the `__pre_restore_` copy. To undo, rename the two databases back. Drop the `__pre_restore_` copy once you're sure.

Tell the customer before running this.

### Platform database (disaster recovery)

```bash
python manage.py restore_tenant latest --tenant platform --as-new-db blue_olive_restored
```

Then set `DB_NAME=blue_olive_restored` and restart web, worker and beat. In-place replacement isn't offered for the platform DB, because the running app holds connections to it.

### Lost server: rebuild from offsite copies

1. Bring up the stack (`docker-compose.prod.yml`) on the new server.
2. Copy a backup run folder from offsite storage into `BACKUP_DIR`.
3. Restore the platform DB using the platform steps above.
4. For each tenant: create its database (empty), then run `restore_tenant <run> --tenant <slug> --replace --yes`. Alternatively, restore with plain `pg_restore`:
   ```
   pg_restore --no-owner --no-privileges -d <db_name> tenant-<id>-<slug>.dump
   ```
5. Extract `media.tar.gz` into the media volume.

**Practise this once on a spare server before you need it, and time it.** That time is how long your customers can't trade after a disaster.
