# Issue reporting and build notices

Choose **Report an issue** from Results. Describe how to reproduce the issue, what you expected and what happened. Leaving Desktop ends the supervised session. Its last available preview can be selected on the issue form. Alternatively select one saved QA Buddy PNG up to 1 MB. Review the image before sending. Only synthetic data belongs here. Exclude passwords, credentials, patient records and personal data.

The dashboard sends the title, notes, version, an optional PNG, a random issue ID and an opaque reporter key to JCA. JCA uses Codex to review your notes and any attached screenshot. The key is scoped to the installation, project, signed-in account and browser profile. Clearing site storage or switching profiles breaks that association. No raw account name, email address, runner credentials, browser storage or other run history is added by the reporter.

While open, the dashboard checks at startup and every five minutes. Opening the form and submitting a report also refresh status. A build notice links to the GitHub prerelease for that report. Installation is manual. No update is downloaded or applied in the background.

## Connect an installation

The server reads QA_BUDDY_SUPPORT_URL and QA_BUDDY_SUPPORT_TOKEN from its private environment. Use the JCA-issued reporting credential and the HTTPS base ending in /api/qa-buddy. Keep PACK_AUTH_STATE_KEY unique per installation. Restart the API after provisioning. Never distribute a review token, state key or a configured .env with a public release. Missing relay configuration disables reporting. Managers and testers can submit reports.

## Review on a Mac

Use a dedicated main checkout with the QA Buddy HTTPS origin and GitHub authentication. Install Node, Git, GitHub CLI, Chromium for Playwright, and Gitleaks. Keep the review environment file private (mode 600) outside the checkout. Set QA_BUDDY_SUPPORT_URL, QA_BUDDY_REVIEW_TOKEN, and an absolute QA_BUDDY_SUPPORT_INBOX. Optional local review uses QA_BUDDY_SUPPORT_LOCAL_MODEL with the loopback Ollama generate URL and QA_BUDDY_SUPPORT_MODEL naming an installed model. The optional local Ollama path receives no screenshot. Its summary cannot authorize changes.

Run `node scripts/support/install-macos-launchd.mjs /private/path/review.env` from the checkout. Load the generated plist with launchctl bootstrap in the logged-in GUI domain. The job runs once at load and every 300 seconds while logged in and awake. Each poll claims one issue. A claim expires after 45 minutes. A completed local review receipt lets a later claim retry the status update without republishing. Local evidence remains in the private inbox until removed by its operator. Relay entries expire from view after 30 days and are cleaned on subsequent writes or claims. Review the inbox before deleting evidence.

### Codex pilot

With `QA_BUDDY_SUPPORT_CODEX=1`, the listener sends the report title, description, version, opaque issue ID and any opted-in screenshot to Codex. Use only synthetic examples. The listener starts a new Astra 6.3 medium session using the Codex CLI bundled with ChatGPT on macOS. Keep ChatGPT signed in and Docker Desktop running. The author can delegate to up to three subagents. Its shell has no network access, the checkout is disposable, and the review token and relay lease stay out of the prompt. The private inbox includes a per-issue .codex.json with the thread ID, findings and stage. Codex may retain the session separately.

The listener checks for matching active work using the normalized title and notes, build version and capture digest. It reuses verified results for identical reports. For manual sessions use `node scripts/support/coordination.mjs reserve ISSUE_UUID INBOX 120` before starting and `node scripts/support/coordination.mjs release ISSUE_UUID INBOX` on completion. INBOX is the private inbox path. Unregistered sessions and differently worded reports cannot be matched reliably. Deferred claims are eligible again after the relay lease expires.

Product enhancements and bug fixes can change multiple files. A network-isolated Docker container first runs unit and integration tests using locked dependencies. A separate read-only session then checks scope, compatibility and regression coverage. If a unit test fails or review finds defects, the listener passes failing source locations or review findings to a fresh correction session in the same disposable checkout. Each revision must pass the tests and independent review again. The listener allows up to two corrections within the claim deadline and reserves nine minutes for publication. If time runs out, infrastructure fails, or the change still needs review, it stops without announcing a build. The private review record lists each attempt. Automated changes to the listener, CI workflows and release controls require manual review. The listener only publishes with both `QA_BUDDY_SUPPORT_AUTOFIX=1` and `QA_BUDDY_SUPPORT_PUBLISH=1`. It checks the release archive, pushes to main without force, waits for GitHub Beta checks and Release safety, and verifies the prerelease ZIP digest and tag before marking the submitting report ready. If publication stops after push, inspect GitHub and the private review record before completing manually. Failed or inconclusive runs remain in needs-review. No email or automatic installation occurs.

For diagnosis without publication, set QA_BUDDY_SUPPORT_PUBLISH to 0. When Codex mode is off, the legacy reviewer only supports curated spelling and navigation repairs. Disable publication as well to stop all automatic pushes.

After a manual fix has passed review and its release is published, run `node --env-file=/private/path/review.env scripts/support/complete.mjs ISSUE_UUID 0.2.0-beta.5` with the actual issue and version. The reviewer checks the release and marks only that issue ready. To stop the listener use `launchctl bootout gui/$(id -u)/com.jca.qa-buddy-support-review`.

## Maintain the JCA endpoint

The private qa-buddy-support container is separate from contact data. The intake app uses its managed identity. The access.json blob holds distinct clientHash and reviewHash SHA-256 digests. Keep the matching random bearer credentials out of artifacts, logs and source control. Only the reviewer can claim, resolve or complete reports. Blob ETags protect concurrent claims and writes.

For each future JCA intake release run `python3 infra/support/package.py INTAKE.zip WITH_SUPPORT.zip` against the intended CommonJS Azure Functions v4 Node package before deployment. A plain intake-only deployment can remove the route. Preserve the active package for rollback. Verify the three existing intake functions, contact preflight, unauthorized status rejection, and scoped synthetic reporting before closing the release. Run `node scripts/support-integration.mjs` to check the contract offline.
