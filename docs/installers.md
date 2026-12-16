# Install QA Buddy on a second computer

Use the **workspace installer** for a new computer that will host the dashboard, API and database. For a Windows or Mac machine that will only run desktop tests, use the smaller [portable runner](components.md) from **Connections → Downloads**. Existing workspace owners should [stage an update](updates.md) and keep their current database.

## Install the workspace

1. Obtain a trusted installer and its SHA-256 from your release provider. On Windows use `Get-FileHash -Algorithm SHA256 -LiteralPath .\installer.exe` in PowerShell. On macOS use `shasum -a 256 installer.zip`. Substitute the actual file name. Stop if the hash differs or your computer blocks the package. Test builds do not have a verified publisher identity.
2. Install Node.js 22.13 or newer with npm. Start Docker Desktop with Compose, or prepare a dedicated PostgreSQL database. For a separate installation, keep the database independent from the original.
3. On Windows x64, open the setup EXE. On Apple silicon, extract the ZIP and open **QA Buddy Setup.app**. Confirm the per-user installation. The installer verifies its embedded payload and refuses to replace an existing folder.
4. In the folder that opens, start **Start QA Buddy.cmd** on Windows or **Start QA Buddy.command** on macOS. Set `DATABASE_URL` in a private `.env` there before starting if you use external PostgreSQL. Allow the first download of dependencies and Chromium.
5. Follow [first-run setup](setup-wizard.md#claim-the-local-workspace). After the checks pass, run [the sample coffee cart case](README.md#try-a-manual-case). No external model or issue tracker is needed.

| Host | Default folder |
| --- | --- |
| Windows x64 | `%LOCALAPPDATA%\QA Buddy\Workspace` |
| macOS arm64 | `~/Applications/QA Buddy` |

## Windows acceptance check

Use a disposable Windows installation and synthetic data. Record the installer hash and Windows version with the results.

- [ ] Run Setup as a standard user. Confirm the folder opens and a second installation leaves it intact.
- [ ] Use Start, change **both** starter credentials and pass all six readiness checks. Sign out and verify the starter credentials no longer work.
- [ ] Import the sample, save to the library, run it and inspect the journal. Stop and start again. Confirm the library and previous run remain.
- [ ] After a [staged update](updates.md), choose **Change username and password** on **Sign in**. Verify the old credentials fail and the new ones reopen the same sample and journal after a restart.
- [ ] Exercise [owner recovery](setup-wizard.md#recover-a-forgotten-owner-password) on the test account. Check an older browser session must sign in again.
- [ ] Download and [pair the Windows runner](pairing.md). On the unlocked desktop, open the approved sample EXE, inspect a control, click it and verify the result. Reopen the runner, reuse the saved connection, verify and disconnect.
- [ ] [Restore an encrypted backup](maintenance.md) into a separate empty test installation. Verify a known run and open its screenshot. Keep restored private settings separate.

For an issue, record the failed step and exact message. Review **Connections → Maintenance → Diagnostic preview** before sharing redacted diagnostics. Keep recovery codes, pairing codes, screenshots with sensitive data and private settings out of issue reports.

## Build and sign installers

For release builds, start with [a checked source ZIP](../README.md#source-release-checks). Run `npm ci` on the build host. The Windows build uses the .NET 10 SDK and supports cross-publishing. The macOS build requires Apple silicon and Swift. Supply the release file and its trusted SHA-256. Add `--with-runners` to include both [verified runner packages](components.md#prepare-downloads-on-the-api-host) in Downloads.

```sh
npm run package:installer -- windows SOURCE.zip SHA256 --with-runners
npm run package:installer -- macos SOURCE.zip SHA256 --with-runners
```

Default builds are labeled `test`. Use them only in a trusted test environment. The build runs an isolated extraction and verifies existing folders are preserved. Windows builds on a Mac still require interactive Windows testing.

For signed distribution, append `--sign` on the corresponding platform. Windows requires the SDK's `signtool.exe`, `QA_BUDDY_WINDOWS_THUMBPRINT` for the installed signing certificate and an approved HTTPS `QA_BUDDY_TIMESTAMP_URL`. macOS uses `QA_BUDDY_MAC_SIGN_IDENTITY` for an installed Developer ID Application identity. Signing requests fail if the required settings are missing. The script verifies the resulting signature. Apple notarization and publishing are separate release steps. Keep private keys outside the project. The installers and adjacent SHA-256 files are written under `artifacts/installers/`.
