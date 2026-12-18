# Issue reporting and build notices

Choose **Report an issue** from Results. Describe how to reproduce the issue, what you expected and what happened. Leaving Desktop ends the supervised session. Its last available preview can be selected on the issue form. Alternatively select one saved QA Buddy PNG up to 1 MB. Review the image before sending. Only synthetic data belongs here. Exclude passwords, credentials, patient records and personal data.

The dashboard sends the title, notes, version, an optional PNG, a random issue ID and an opaque reporter key to JCA. The key is scoped to the installation, project, signed-in account and browser profile. Clearing site storage or switching profiles breaks that association. No raw account name, email address, runner credentials, browser storage or other run history is added by the reporter.

While open, the dashboard checks at startup and every five minutes. Opening the form and submitting a report also refresh status. A build notice links to the GitHub prerelease for that report. Installation is manual. No update is downloaded or applied in the background.

## Connect an installation

The server reads QA_BUDDY_SUPPORT_URL and QA_BUDDY_SUPPORT_TOKEN from its private environment. Use the JCA-issued reporting credential and the HTTPS base ending in /api/qa-buddy. Keep PACK_AUTH_STATE_KEY unique per installation. Restart the API after provisioning. Never distribute a review token, state key or a configured .env with a public release. Missing relay configuration disables reporting. Managers and testers can submit reports.

## Review on a Mac

Use a dedicated main checkout with the QA Buddy HTTPS origin and GitHub authentication. Install Node, Git, GitHub CLI, Chromium for Playwright, and Gitleaks. Keep the review environment file private (mode 600) outside the checkout. Set QA_BUDDY_SUPPORT_URL, QA_BUDDY_REVIEW_TOKEN, and an absolute QA_BUDDY_SUPPORT_INBOX. Optional local review uses QA_BUDDY_SUPPORT_LOCAL_MODEL with the loopback Ollama generate URL and QA_BUDDY_SUPPORT_MODEL naming an installed model. No screenshot goes to the model. Its summary cannot authorize changes.

Run `node scripts/support/install-macos-launchd.mjs /private/path/review.env` from the checkout. Load the generated plist with launchctl bootstrap in the logged-in GUI domain. The job runs once at load and every 300 seconds while logged in and awake. Each poll claims one issue. A claim expires after 45 minutes. A completed local review receipt lets a later claim retry the status update without republishing. Local evidence remains in the private inbox until removed by its operator. Relay entries expire from view after 30 days and are cleaned on subsequent writes or claims. Review the inbox before deleting evidence.

Automatic publication requires both QA_BUDDY_SUPPORT_AUTOFIX and QA_BUDDY_SUPPORT_PUBLISH set to 1. Only a unique spelling correction from the curated dictionary in approved documentation or a case-only navigation repair to a known, unique dashboard section is eligible. The worker rechecks the defect on origin/main in a separate worktree, bumps the beta version, runs tests and the source release scan, pushes without force and verifies the published tag and source ZIP digest. It never executes reporter or model instructions. Other requests require human review. Check GitHub before retrying an interrupted release.

After a manual fix has passed review and its release is published, run `node --env-file=/private/path/review.env scripts/support/complete.mjs ISSUE_UUID 0.2.0-beta.5` with the actual issue and version. The reviewer checks the release and marks only that issue ready. To stop the listener use `launchctl bootout gui/$(id -u)/com.jca.qa-buddy-support-review`.

## Maintain the JCA endpoint

The private qa-buddy-support container is separate from contact data. The intake app uses its managed identity. The access.json blob holds distinct clientHash and reviewHash SHA-256 digests. Keep the matching random bearer credentials out of artifacts, logs and source control. Only the reviewer can claim, resolve or complete reports. Blob ETags protect concurrent claims and writes.

For each future JCA intake release run `python3 infra/support/package.py INTAKE.zip WITH_SUPPORT.zip` against the intended CommonJS Azure Functions v4 Node package before deployment. A plain intake-only deployment can remove the route. Preserve the active package for rollback. Verify the three existing intake functions, contact preflight, unauthorized status rejection, and scoped synthetic reporting before closing the release. Run `node scripts/support-integration.mjs` to check the contract offline.
