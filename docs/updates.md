# Stage an update and roll back

For a [central server](central.md#backup-and-rollback), stop the entire service, preserve every PostgreSQL schema, all project folders and the original state key. Keep external TLS files in their existing location. This updater carries locally generated test certificates and keys in `data/central-tls/` and the address selection in `data/central-bind.json`. Older updaters may need these private files copied separately. Check the active listeners and certificate after the upgrade.

The updater creates a **new folder beside the current installation**. The old folder stays in place. The two copies share the same PostgreSQL database when you switch, so run only one at a time.

1. From **Connections → Maintenance → Update status**, check the approved QA Buddy source ZIP against the SHA-256 obtained from your trusted release provider. Use a source ZIP up to 64 MiB with the `qa-buddy/` root. The desktop installer and runner downloads are different packages.
2. Finish active campaigns. [Back up the installation](maintenance.md) and preserve a PostgreSQL snapshot before an upgrade that changes the schema. Stop QA Buddy before copying settings and evidence.
3. In the old installation, open **infra/update/Stage Update.command** on macOS or **infra\update\Stage Update.cmd** on Windows. On Linux, run `npm run update:stage` in that installation. Enter the ZIP path and trusted SHA-256. The updater independently verifies the hash and checks the archive structure before carrying settings forward.
4. Review `UPDATE-READY.txt` in the new sibling folder. Check external paths, configured database and runner aliases. Open **Start QA Buddy** there. It refreshes the project dependencies and Chromium when required.
5. Use the current local owner or choose [Change username and password](setup-wizard.md#change-the-local-sign-in) on **Sign in**. Enter the current and replacement credentials and select **Save and sign in**. An installation that predates local sign-in requires [one-time setup](setup-wizard.md#claim-the-local-workspace). Team accounts keep their configuration.
6. Verify readiness, a saved campaign, evidence and a demo run. Check **Connections → Downloads** and **Remote runners → Verify** before resuming testing.

The updater copies the private `.env`, local app catalog, encrypted pairing and browser state, fixtures, evidence, visual baselines, local knowledge and briefings when present. It preserves checksum-verified runner downloads. Rebuild those packages if the release requires a newer runner. It leaves external files and custom storage paths in place. A missing `COMPOSE_PROJECT_NAME` in the copied settings is filled from the previous folder name. If you used a custom project name outside `.env`, set that name in the new copy before starting it.

**Rollback**. Stop the new launcher. Restore the matching database snapshot if needed and start the original folder. Switching folders keeps the latest owner sign-in in the shared database. Restoring a PostgreSQL snapshot also restores the owner from that snapshot. The original files reflect the point when you staged the update. Reconcile any data and files created since then before resuming automation.

For unattended staging use `node scripts/stage-update.mjs --current CURRENT --archive SOURCE.zip --sha SHA256`. An optional `--destination` must name a new sibling folder. Existing destinations are refused.
