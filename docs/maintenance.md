# Backup, recovery and updates

[Operator quick reference](README.md) · [Restore a backup](#restore-a-backup) · [Test recovery](#test-recovery-on-a-clean-installation)

Use **Connections → Maintenance** as the local owner or a team manager. Finish testing and reporting before creating or restoring a backup. **Restoring replaces the destination library, configuration records and history.** Save a current backup of the destination first.

## Choose a backup

Both options save the test library, campaigns, run history, registered sites, profile metadata and shared knowledge records. They also include database references to artifacts and visual baselines. Treat both backup formats as private.

| Goal | Before choosing **Download backup** | Requirements for restore |
| --- | --- | --- |
| Return to an earlier state on this installation | Leave encryption unchecked. The signed JSON is readable. | The original `PACK_AUTH_STATE_KEY` must match the signature. |
| Move to another computer or recover private settings | Select **Encrypt the backup and include configuration and runner pairings**. Enter a unique recovery passphrase of 16–512 characters. | The passphrase unlocks the backup even on an installation with a different state key. Store it separately. |

The encrypted file includes the project's `.env`, `data/apps.json` and `data/paired-runners.enc` when present. Select **Include screenshots and visual baselines** to also include regular PNG files below `data/evidence/` and the configured visual directory (only when it is inside this installation). This option is capped at 24 MiB of files and 2,000 files. The complete JSON remains capped at 45 MiB. The entire recovery file is encrypted. Symbolic links, non-PNG files, paths outside the installation and missing database-referenced visual files stop the backup.

**Keep separate copies** of evidence files, screenshots, baseline images, browser state, external configuration and other files you need. Backups exclude the local owner, active sign-in sessions and downloaded packages. A migration queue saved in the browser must be exported using **Save progress**. Use protected PostgreSQL backups for full database recovery or datasets over 45 MiB or 100,000 records per table.

## Restore a backup

1. Open **Restore a backup** and choose the trusted file under **Backup JSON**. A standard backup previews automatically. For an encrypted backup, enter the **Recovery passphrase** and select **Check backup**. You can retry a mistyped passphrase without reselecting the file.
2. Check the date and the counts of records, library entries, campaigns and runs. You can stop here to inspect a backup without changing data.
3. For encrypted backups, select **Recover configuration into a new private folder** only if you need those files. The confirmation changes when you change this choice.
4. For an encrypted evidence backup, select **Restore missing screenshots and visual baselines**. Type the exact confirmation shown on screen, including the final `CONFIG` and/or `EVIDENCE` words when requested. Select **Restore database records**. QA Buddy replaces the supported tables in one transaction. The destination owner's sign-in stays in place.
5. If recovering configuration, review the files under `data/recovered-config/recovery-*/` on the API host. QA Buddy leaves the live configuration untouched. Stop the application before merging any settings.
6. [Restart QA Buddy](setup-wizard.md#start-and-stop) to reload sites and profiles. Open a known library revision and a historical run. Verify target logins and [remote connections](pairing.md) before executing tests.

Evidence recovery validates PNG headers, hashes, paths and database references before it changes the database. It installs only missing regular files into `data/evidence/` and the configured visual store. It reuses identical files. Conflicting files and symbolic links stop recovery before database replacement. New files are removed if the database transaction fails. Screenshot references continue to use `data/evidence/`, and visual-baseline paths are redirected to the destination visual store. Do not use an evidence restore when the backup preview reports no evidence files.

| Staged file | What to review |
| --- | --- |
| `.env` | Preserve the destination database credentials. Check paths, integration secrets and the state key before merging any settings. |
| `data_apps.json` | Check app IDs, approved paths and endpoints before merging into `data/apps.json`. |
| `data_paired-runners.enc` | The matching source state key is required to read this file as `data/paired-runners.enc`. To keep the destination key and its existing encrypted state, pair the runners again. |

## Test recovery on a clean installation

Use a separate project folder and a **different, empty PostgreSQL database**. [Set up the destination owner](setup-wizard.md#claim-the-local-workspace) and restore an encrypted backup using the steps above. Keep the staged settings separate during the drill so the test instance cannot connect to the source database or send reports to live services. Compare the preview counts and sample records with the source. Use the local demo and JSON delivery for a trial run.

For an automated drill with temporary schemas and synthetic data, follow [Repeatable checks](setup-wizard.md#repeatable-checks).

## Check an update or collect diagnostics

- Under **Update status**, review the current version, revision when available and any local changes. Select the **QA Buddy source ZIP** up to 64 MiB, enter the expected SHA-256 from a trusted release provider and select **Check release file**. The browser checks the hash and displays the version locally. After a successful check only, use `infra/update/Stage Update.command` on macOS or `infra/update/Stage Update.cmd` on Windows to [stage the approved release](updates.md). Stop on a mismatch.
- Before [upgrading](beta.md#install-or-upgrade), back up the installation and stop it. Preserve private settings and data, then [rebuild the runner packages](components.md#prepare-downloads-on-the-api-host) if needed and recheck readiness.
- Open **Diagnostic preview** and review the runtime, platform, database status, record counts, campaign status and integration flags. Choose **Download redacted diagnostic** and review the downloaded file before sharing it.
