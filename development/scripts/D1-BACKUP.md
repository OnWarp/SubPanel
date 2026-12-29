# D1 backup and restore on hwsg

See the [periodic restore drill](../../docs/backup-restore-drill.md) for preflight, acceptance and cutover decisions.

Run from the SubPanel checkout with Python 3.11+, Wrangler, and AWS CLI if using R2. Store the D1 export and checksum in a private directory on hwsg. Restrict access to the exported data independently of the Worker.

## Install after coordinator approval

1. Create a private directory, for example `install -d -m 700 /root/subpanel-backups`. In the existing hwsg dev-config, use a root-readable shell environment file that exports the D1 account credentials required by Wrangler and the AWS CLI credential variables or profile for R2. Set `SUBPANEL_R2_ENDPOINT` to that account's S3-compatible HTTPS endpoint, `SUBPANEL_R2_BUCKET` to the approved bucket, and optionally `SUBPANEL_R2_PREFIX` (defaults to `subpanel/d1`). Use bucket-scoped credentials. For an independent account copy, prefer a dedicated OnSaas SubPanel bucket if available, or its existing `edgemarks-backups` bucket with a private dedicated prefix and an approved access policy. A dedicated OnWarp bucket provides storage separation within the same account.
2. Run the crontab command once under the same environment after approval. Verify the checksum locally with `sha256sum -c` from the backup directory. Verify the SQL and checksum object pair exists in R2 and download a pair for an isolated restore before relying on the schedule.
3. Add the following single line with `crontab -e`, replacing checkout and dev-config paths with hwsg's actual paths. The schedule runs at 03:17 in hwsg's cron timezone. Wrangler warns that a remote export can make D1 temporarily unavailable. Review the low-traffic window before installing the unattended schedule. To suspend or uninstall, remove only this line. Keep existing exports until the agreed retention expires.

```cron
17 3 * * * /bin/bash -c 'umask 077; source /root/dev-config/subpanel-backup.env && cd /root/SubPanel && exec /usr/bin/python3 development/scripts/d1-backup.py --remote-export --wrangler ./node_modules/.bin/wrangler --directory /root/subpanel-backups --r2' >>/root/subpanel-backup.log 2>&1
```

The script holds a local lock, writes a new UTC-stamped file with key-table DDL and SHA-256 checks, and keeps 14 daily export files and one successful export per UTC ISO week for 8 weeks. Rotation matches only the script's exact daily and weekly filenames and matching checksum sidecars. It runs only after a successful local export and, when requested, a successful R2 upload. R2 failures retry twice after 10 and 20 seconds, then exit with the local pair intact. The optional uploader uploads the timestamped daily pair. Configure lifecycle independently on the dedicated R2 prefix, for example 60 days for the daily pairs, and retain known recovery points for longer as needed. Review the cron log and free disk space, particularly during an R2 outage.

In `/root/redeploy_subpanel.py` generate the predeploy export filename in UTC using `datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")` and `subpanel-d1-predeploy-<stamp>.sql`. Preserve the existing dynamically discovered routes and preserve `triggers` in the same parsed Wrangler config object. Keep the predeploy snapshot and checksum through deployment verification.

## Restore rehearsal

Run against a new scratch path. For a real SQL backup, keep its `.sql.sha256` sidecar and supply count evidence captured from the same backup point.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 development/scripts/d1-restore-rehearsal.py --make-fixture /path/to/new-fixture --output /path/to/restored.sqlite
PYTHONDONTWRITEBYTECODE=1 python3 development/scripts/d1-restore-rehearsal.py --sql /path/to/backup.sql --expected-counts /path/to/counts.json --output /path/to/new-restored.sqlite
```

The restore verifies SHA-256, key table DDL, SQLite integrity and foreign keys, table count and key row counts. It loads triggers after views because Wrangler can export an INSTEAD OF trigger before its view. Use optional `--ordered-sql /path/to/ordered.sql` to save a checked copy with this ordering for import into a new D1 database when the input was a Wrangler D1 export. A restore without a counts manifest still reports the counts for review. The schema-only or SQL restore goes to an isolated database first. For a service recovery, create a new D1 database, restore and verify it, preserve or restore the D1 ledger separately, reconnect the surviving KV data and object bindings or restore their snapshots, then configure the original Worker secrets before switching traffic. Keep the original backing stores through cutover verification. Rehearse bootstrap or login, one subscription render, a plan/entitlement read, configured mail and Telegram, and readiness before traffic moves.

## Keys and other state

D1 export does not contain Worker secrets. Recover original values through protected hwsg dev-config, the site's secret manager or separately encrypted escrow.

- `DATA_ENCRYPTION_KEY` decrypts protected catalog source URLs and headers, node credentials where encrypted, subscription token material and sensitive MCP deliveries. Loss makes existing encrypted data unreadable and requires replacing credentials or reissuing affected links.
- `SESSION_KEY` authenticates sessions. Loss invalidates existing sessions. Use the original encryption and session keys as a pair when preserving existing data and sessions. Legacy installations using KV `system:crypto` need that record or its original keys.
- `REDEMPTION_HMAC_KEYS` includes the active and historical versions needed by outstanding codes and replays. `P5_REDEMPTION_FINGERPRINT_KEY` preserves redemption request fingerprint/replay verification. Loss requires reissue or invalidates replay verification for existing operations.
- `BOOTSTRAP_SECRET` is for empty-instance bootstrap. An initialized restore uses existing account data.
- `MAIL_FROM`, `RESEND_API_KEY` or `SMTP_URL`, and referenced mail secrets (`MCP_MAIL_RESEND_KEY_*` or `MCP_MAIL_SMTP_URL_*`) restore account mail. Use the existing Telegram `TELEGRAM_BOT_*` and `TELEGRAM_WEBHOOK_*` Worker secrets referenced by notification configuration to restore Telegram.
- Inventory surviving KV state and recover any referenced assets, queue bindings and required vars separately. Preserve deployment-domain routing separately from the SQL export.
