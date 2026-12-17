# Host a QA Buddy team server

One installation can serve a team through an HTTPS dashboard. The server administrator sets up projects, manages accounts and assigns runners. A local installation stays in standalone mode until you enable central mode.

## Set up the server

1. Use a dedicated host on your trusted network. Install the current source and dependencies following the [local setup guide](setup-wizard.md). Start once on loopback, claim the owner and pass readiness. If you already have an owner, keep the database, private settings, state key and data folder. If you already use a team file, see [Existing identities](#existing-identities) below.
2. Finish campaigns, stop the application and back up PostgreSQL and the private installation files. Leave PostgreSQL running. The database account needs permission to create schemas. Ensure your server hostname resolves from client machines and prepare a matching certificate chain and private key for ongoing use. Store both outside the project folder.
3. In the installation folder run `npm run setup:central`. Enter one team HTTPS address such as `https://qa.example.org:8443`. Choose one or more server addresses by number or IP, separated by commas. Press Enter for local access only. For a lab, choose the 30-day self-signed certificate option. Otherwise provide the certificate chain and private key in PEM format.
4. Confirm the setup, then run `npm run setup:central -- --check` to check settings and display the SHA-256 certificate fingerprint. Start with **Start QA Buddy** or `npm run start:local`. For a foreground start with dependencies and PostgreSQL already running use `npm run start:central`. Use one running instance per installation.
5. Open the configured HTTPS address from a client. Sign in with your existing owner account. Check an existing saved test and a previous result in **Default Project** before inviting colleagues.

## Select server addresses

Only the team HTTPS listener uses these addresses. PostgreSQL, project APIs, the demo and the readiness listener stay private. Use a dedicated dashboard hostname and restrict the HTTPS port to intended networks. The readiness port defaults to 4175 and the demo to 4173. Choose a different HTTPS port.

- Open **Administration → Network** as a server administrator. The page shows the active listeners and the current connection. Select the addresses you want, choose **Save for next restart**, then stop and start QA Buddy on the server. The change applies to all projects. Use **Refresh** to see newly attached interfaces.
- All selected interfaces serve the **same URL, certificate and port**. Keep using that URL even if multiple addresses are selected. For clients on different networks, use a hostname that resolves to a reachable selected address on each network. A certificate for one IP does not cover an unrelated IP. If the configured URL uses an IP directly, keep that IP selected.
- To inspect the choices from the server run `npm run setup:central -- --list-addresses`. If an address disappears, use `npm run setup:central -- --addresses` to select replacements, then restart. Startup fails if a selected address is missing or its port cannot be opened. It never expands the selection automatically.
- For a deployment-managed configuration, set `PACK_CENTRAL_BIND` to a single IP or a comma-separated list such as `127.0.0.1,192.0.2.15`, substituting the server's own IPs. This overrides the local selection and makes the picker read-only. If an earlier setup wrote this setting, remove it from the private environment and run the address picker on the server before restarting to enable dashboard management. Avoid wildcard binds. Guided settings are stored in `data/central-bind.json` and default to `127.0.0.1` on a new installation.
- For unattended setup also set `QA_BUDDY_MODE=central`, `PACK_CENTRAL_ORIGIN`, `PACK_CENTRAL_CERT` and `PACK_CENTRAL_KEY`. Use an exact HTTPS origin without a trailing slash. See the [settings example](../.env.example). Restrict the server's access to approved test applications.

## Self-signed lab certificate

The setup wizard uses OpenSSL with `-addext` support to generate a test certificate for the exact team hostname or IP and a private key under `data/central-tls/`. Supply your own PEM files if OpenSSL is unavailable. Keep the private key on the server. Before the certificate expires, replace the certificate and key paths in the private settings, recheck and restart.

Both clients verify certificates by default. With a trusted certificate you can also use your usual browser. For self-signed testing, obtain the fingerprint from the administrator through a trusted channel. The administrator can read it in **Administration → Network → Certificate** or run `npm run setup:central -- --check` directly on the server.

1. **Dashboard client**. Run `npm run client` from the source folder, or **Open Dashboard.cmd** on Windows or **Open Dashboard.command** on an Apple silicon Mac from a [verified portable package](components.md). If the usual browser blocks the self-signed server, use this launcher. The test session requires Chrome, Edge or a locally installed Playwright Chromium.
2. **Desktop runner**. Use **Start Runner** from the package and enter the same team HTTPS address. See [outbound pairing](pairing.md#outbound-https-on-a-team-server).
3. On each client, explicitly opt into the testing exception. Compare the entire displayed fingerprint before accepting. Stop on a mismatch. The exception applies to the selected test certificate or its public key for that session. The browser opens a temporary profile. Close it and stop the runner to end the exceptions. This leaves system trust and certificates for applications under test unchanged.

Use synthetic accounts and data for testing. Use a trusted certificate for ongoing team use.

## Existing identities

With local sign-in, the existing owner becomes the server administrator. Starter credentials cannot claim an installation over HTTPS. For owner recovery, stop central mode, temporarily return to standalone mode on loopback, follow [host recovery](setup-wizard.md#recover-a-forgotten-owner-password), then re-enable central mode.

With [file-based team accounts](learning.md#shared-knowledge-and-optional-management), use the configured username and token in the central sign-in form. Existing **managers become server administrators** with access to every project. Existing testers and viewers keep their role in Default Project only. Review the file before enabling central mode. Manage those pre-existing names in the file. Create distinct managed accounts for project-specific access. Keep identity names unique across the two sources.

## Create a project and invite the team

1. Open **Administration → Projects**. Create a project. Use the project menu to switch. The page reloads, so save unfinished work before switching. Open a second project in another tab to compare them.
2. Under **Users**, add a username and temporary password of at least 15 characters. Deliver them privately. The user must change the password on first sign-in. They can later select **My password** in the project bar. Administrators can reset a local password or disable an account, which signs out existing sessions.
3. Under **Groups**, create a group and add members. Under **Access**, choose a project, a group or individual, and a role. Choose **Save access**. Creating an account alone grants no project access.
4. Test with a separate browser profile. Confirm the expected project list and a saved test. If access changes while a tab is open, refresh it. The server checks grants on each request.

| Role | Scope |
| --- | --- |
| Viewer | View the project's test library, reports, evidence, shared tests and run queue. |
| Tester | Also save tests, import shared revisions, run JSON campaigns, schedule unattended tests and cancel own pending jobs. |
| Manager | Also handle project approvals and retests, publish shared revisions, inspect activity and manage pending jobs. |
| Server administrator | Manage all projects, users, permissions, runner assignments, installation settings and backups. |

The highest direct or group role applies. Revoking one grant leaves any other grants effective. **Archive** hides a project, blocks new access and cancels pending jobs. Finish active campaigns before archiving. Reopen it under **Projects** to make the saved data available again. **Activity** shows recent project actions. **Administration → Server activity** shows the latest 100 recorded actions across projects, including actor, time and HTTP outcome.

## Run tests and share revisions

- **Remote runners**. Select a project, then open **Connections → Remote runners** and [pair a runner](pairing.md). To use a paired application in a second project, select the original project and open **Administration → Runners**. Choose the application and destination and select **Assign runner**. The assignment includes the configured profiles. Disconnect in each project separately. Assign a physical desktop only to trusted groups that can share its application state.
- **Parallel execution**. Central mode allows campaigns on separate runners to run at the same time by default, including after an upgrade. Under **Administration → Runners**, clear **Enable parallel execution for all projects** to limit each project to one campaign at a time. Save the setting, finish active campaigns and restart QA Buddy. This setting applies within each project. Separate projects can still run concurrently. Set `PACK_PARALLEL_RUNNERS=0` or `1` to force the setting off or on and lock the dashboard control. Remove the override and restart to restore the saved choice. Use separate test accounts and data when concurrent tests could interfere.
- **Run queue**. Save an unattended test in the project library. Select a revision and leave the time blank for the next available slot or enter a date and time in your browser’s time zone. The server checks the author’s current access and saved revision at dispatch. A busy runner slot postpones dispatch. Jobs launch once with JSON delivery and no automated repair or automatic disposable-data confirmation. Select **Refresh** and **Open campaign** for the result. If dispatch was interrupted, review the journal before manually resubmitting. Interactive recording, MFA and supervised steps still require a person.
- **Shared tests**. A project manager with at least tester access in the destination can share a specific revision. Check its script and data for private values first. The recipient reviews it, chooses an application and saves a copy. Credentials, runner assignments and execution history stay in the source. Withdrawing the share removes the offer. Copies already imported remain in the destination.
- **Drafts**. Central mode holds unsaved review drafts and report filters in tab memory. Save to the library or export migration progress before a reload or switch.

## Microsoft Entra sign-in

Register a single-tenant web application with the exact Web callback `https://qa.example.org:8443/api/account/entra/callback`, substituting your HTTPS origin. Set `PACK_ENTRA_TENANT` to the directory ID, `PACK_ENTRA_CLIENT_ID` to the application ID and `PACK_ENTRA_CLIENT_SECRET` to its secret in the protected server environment. Restart QA Buddy. Under **Administration → Users**, enter a username and the user's object ID from that tenant. Assign access and verify **Sign in with Microsoft** with a pilot account. The server checks the signed ID token, tenant and object ID. Accounts and groups are provisioned in QA Buddy. Directory group synchronization is outside this flow.

See [Microsoft's authorization code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow) and [ID token claims](https://learn.microsoft.com/en-us/entra/identity-platform/id-token-claims-reference) for the provider configuration.

## Backup and rollback

Default Project uses the original database schema and evidence paths. Additional projects have distinct PostgreSQL schemas, application processes, encrypted runner files and storage under `data/projects/`. They start with the demo applications. Configure other applications and runner access per project. Only Default Project inherits the original installation's application catalog and external integrations.

A [dashboard backup](maintenance.md) covers the selected project's supported records. For complete recovery, stop the server and preserve **all PostgreSQL schemas**, the entire private `data/` directory, the private `.env`, any external storage and TLS configuration together. This protects accounts, groups, grants, scheduled jobs, shares and audit records as well. Treat Default Project configuration backups as server secrets. Protect the original state key.

To return to standalone operation, stop the central server, set `QA_BUDDY_MODE=local` in the private settings and restart on loopback. This opens Default Project and leaves the other projects stored. Standalone access uses the original local or file-based team accounts. Review outstanding jobs before resuming central mode. Existing reporter and deployment callback clients that require direct access to the standalone API need separate planning before switching.

## Repeat the acceptance test

With Chromium installed, OpenSSL available and a loopback test PostgreSQL database, run `npm run test:central`. It creates a temporary TLS certificate, workspace and schemas, exercises browser access and a real paired web runner over outbound HTTPS, and cleans up the fixtures. It checks both certificate choices, network permissions, restart and multiple loopback addresses where IPv6 is available. Set `QA_BUDDY_TEST_TUNNEL=1` to exercise the original runner transport. `npm run test:unit` includes signed mock Entra token checks. Verify the real tenant, certificate chain and remote desktop separately before wider rollout.
