# First-run setup and local sign-in

[Operator quick reference](README.md) · [Readiness checks](#check-this-computer) · [Troubleshooting](#troubleshooting)

## Start and stop

Use the [workspace installer](installers.md) or extract a verified source archive into a private, writable folder. Install Node.js 22.13 or newer with npm. Start Docker Desktop with Compose, or set `DATABASE_URL` in the project's private `.env` for a dedicated PostgreSQL database where the account can create and write tables. The first launch needs internet access to download dependencies and Chromium.

| System | Start | Stop after tests finish |
| --- | --- | --- |
| Windows | Double-click **Start QA Buddy.cmd** | Double-click **Stop QA Buddy.cmd** |
| macOS | Double-click **Start QA Buddy.command** | Double-click **Stop QA Buddy.command** |
| Linux | Run `npm run start:local` from the project folder | Run `npm run stop:local` there |

Confirm the first installation when prompted and keep the start window open. Later launches check the dependency lockfile and Node version and repair a changed installation. If a service exits unexpectedly, the launcher retries up to twice. Interrupted campaigns require review before you run them again. The launcher prepares missing settings, starts the managed database if needed and opens [Workspace](http://127.0.0.1:4175). Stop closes the services started by the launcher and leaves PostgreSQL and its data in place. For a [manual development start](../README.md#manual-development-start), use Ctrl+C in the terminal running `npm run dev`.

## Claim the local workspace

**Keep the dashboard and API on trusted loopback until setup is complete.** Anyone who can reach an unclaimed installation and knows the shared credentials could claim it. This step also applies to existing single-user databases on the first upgrade that adds sign-in. [Team installations](learning.md#shared-knowledge-and-optional-management) use their configured accounts from the start.

1. On **Set up QA Buddy**, enter the username `admin` and password `QA-Buddy-Setup!` including the exclamation mark. Select **Sign in**. These credentials only open setup.
2. On **Choose your own sign-in**, replace **both** fields. The new username must start with a letter or digit and contain 3–64 ASCII letters, digits, periods, underscores or hyphens. All forms of `admin` are reserved regardless of capitalization.
3. Choose a unique password of 15–512 characters. Leading and trailing spaces do not count toward the minimum. It must differ from the starter password and your new username. Confirm it and save it in a password manager. If you forget the password, [recovery requires access to this host](#recover-a-forgotten-owner-password).
4. Select **Save and check this computer**. This creates the local owner with manager access and invalidates all starter sessions. Use the new credentials from now on, including after a restart.

Setup expires after ten minutes. If nobody has completed it, sign in again to start over. Once activated, **Sign out** ends your browser session. Sessions also end after eight hours or when the API restarts.

The local owner is stored in PostgreSQL with a salted scrypt password hash. [Application backups](maintenance.md) exclude the owner and sessions. Set up a destination owner before restoring. [Test application profiles](authentication.md) are separate from dashboard sign-in.

## Change the local sign-in

An upgrade keeps the existing owner. To keep your username and password, sign in normally. If an upgrade unexpectedly shows **Set up QA Buddy** on a previously claimed workspace, stop and check the database connection and Compose project before creating another owner.

1. On **Sign in**, choose **Change username and password**. If the workspace is open, sign out first.
2. Enter your current username and password. Enter the username you want to use and confirm a different password. The [first-run rules](#claim-the-local-workspace) apply. You can keep your current username.
3. Choose **Save and sign in**. QA Buddy opens your existing workspace and signs out other sessions. Outstanding recovery codes expire. Update any reporter or automation using the old sign-in.

This changes only the local owner. The library, history, evidence, runner pairings, database password and state key stay in place. Team accounts still use their team configuration. If you forgot the current sign-in, use [host recovery](#recover-a-forgotten-owner-password) first.

## Recover a forgotten owner password

This works for an activated local owner. Team accounts are managed through the team configuration. The host utility needs the installation’s private database access. Anyone with that access can request a code, so protect the installation folder and the host account.

1. Leave QA Buddy running and open **Recover QA Buddy.cmd** on Windows or **Recover QA Buddy.command** on macOS from the installation folder. On Linux run `npm run recover:owner` there in a private terminal.
2. Type `RECOVER` when prompted. The console shows the owner username and a one-time code valid for ten minutes. A new code replaces the previous one. Keep the code private.
3. Choose **Forgot your password?** on the dashboard sign-in screen. Enter the code and confirm a different password of at least 15 characters. Select **Reset password and sign out all sessions**.
4. Sign in with the same username and new password. Update any local reporter credentials. All previous sessions and the code are invalid. The starter login remains disabled. The test library, settings and runner connections are unchanged.

## Check this computer

In **Workspace**, expand **Show details** if the setup card is collapsed. Managers can review each result and choose **Check again** after a fix.

| Check | What to do if it fails |
| --- | --- |
| Node.js runtime | Verify the launcher can find Node.js 22.13 or newer and npm. Reopen the launcher after installation. |
| Results database | Start the managed database or check the external connection and database permissions. Preserve the password used to initialize an existing volume. |
| Private local settings | Check the private `.env` and its `PACK_AUTH_STATE_KEY`. Restore the original key if it was lost. A replacement cannot unlock existing browser state or pairings. |
| Chromium browser | Select **Install Chromium**. The check launches and closes a browser. On Linux, verify the system libraries required by Playwright. |
| Demo application | Check the launcher window and the [demo on port 4173](http://127.0.0.1:4173). |
| Local evidence storage | Give the current account write access to the project's `data/` folder and check available disk space. |

When you see **This computer is ready**, choose **Open guided campaign**. Keep the coffee shop and Local planner, draft checks, review them and run with JSON delivery. Open the campaign journal and inspect the run. You can also [import a sample case](README.md#try-a-manual-case) or [pair a remote runner](pairing.md).

## Troubleshooting

- **QA Buddy is unavailable**. Check the start window for database or port errors. The demo uses 4173, the API 4174 and the dashboard 4175 by default. Once the API is running, choose **Retry connection**.
- **The starter sign-in is rejected**. Check whether the screen says **Sign in** instead of **Set up QA Buddy**. Use the replacement account for an activated database or your named team account in team mode. Wait for any retry delay before signing in again.
- **Missing setup or maintenance controls**. Sign in as the local owner or a team manager.
- **The launcher stops before Workspace opens**. Run `npm run setup:check` in the project folder to inspect prerequisites. With the app stopped, `npm run setup:guided` can reinstall dependencies and Chromium and prepare missing settings. Keep the existing database password and state key.

## Repeatable checks

Run `npm run test:self -- --regression` with Chromium and a local PostgreSQL server. The check uses `PACK_TEST_DATABASE_URL` or the local Compose password. It creates temporary schemas and credentials, starts a separate dashboard, pairs a web runner and uses QA Buddy to test QA Buddy. It also checks recovery onto a clean installation, then removes the temporary schemas. The campaign summary is in `artifacts/self-check.json`.
