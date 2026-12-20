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

A network-isolated Docker container runs unit and support integration tests using locked dependencies. A separate read-only session checks scope, compatibility and regression coverage. It should report all reproducible blocking defects together. The next author gets the latest result and up to four earlier findings. Each revision must pass the tests and independent review again. The listener reserves nine minutes for publication and allows up to ten minutes for reviews touching 15 or more files. There is no fixed correction count. Starting at attempt ten, author and reviewer sessions remain on Astra 6.3 and use high reasoning. The reviewer consolidates only substantiated remaining blockers so resolved findings do not restart the loop.

### Recover interrupted reviews

For the first 90 minutes after intake, a candidate touching the same application, package or infrastructure source files as an earlier active checkpoint yields to it. The saved changes stay private to each report. A completed or stale review cannot block a later one. A formatting failure at inspection goes back to the author while the last inspected checkpoint remains intact. Protected paths and unexpected filesystem entries still require review.

On a manual reservation, the listener keeps the scoped relay lease in a private file in `.coordination/leases` for up to 44 minutes. It checks for a matching staged release on the next poll. An expired or conflicting lease falls back to normal claims. The review credential remains outside the inbox. A delivery receipt records relay acceptance only. Clients check for notices every five minutes and installation remains manual.

For Windows agent, navigation and runner changes, publication also waits for the **Windows navigation** workflow on the exact revision. This runs the disposable desktop fixture on a GitHub-hosted Windows runner without customer data or credentials.

The listener saves the inspected diff and attempt history privately in `.pending.json` before testing and again after a rejection. Windows `bin` and `obj` build output is excluded from candidate inspection and checkpoints. A session timeout or a short remaining work window defers the issue until its 45-minute lease expires. A fresh checkout can restore an inspected candidate across a fast-forward if none of its files changed upstream. Overlapping changes or divergent history preserve the previous checkpoint as `.superseded` and start a fresh investigation. Never apply those archives over a live worker. The private audit stores a bounded safe failure category instead of raw tool output. A missing actionable finding, uncertain implementation or unclassified infrastructure failure requires review.

Check the timestamp, stage, files and attempt count in `.codex.json`. The listener log flags deferred reviews after ten attempts with `attention: true` while allowing work to continue. Compare consecutive findings before intervening. If Windows desktop behavior is involved, run the [interactive Windows checks](../tests/windows/README.md) on a disposable, signed-in test desktop. The Docker gate cannot exercise Windows UI Automation.

### Verify publication and delivery

Automated changes to the listener, CI workflows and release controls require manual review. The listener publishes only with both `QA_BUDDY_SUPPORT_AUTOFIX=1` and `QA_BUDDY_SUPPORT_PUBLISH=1`. It checks the release archive, pushes to main without force, waits for GitHub Beta checks and Release safety, and verifies the prerelease ZIP digest and tag. If publication stops after push, inspect GitHub and the private review record before completing manually. A local `.review.json` is the saved decision. The worker writes `.delivery.json` after the relay accepts the resolution. A subsequent claim retries a saved decision without publishing again. Only the original client profile can confirm that the notice was displayed. No email or automatic installation occurs.

For diagnosis without publication, set QA_BUDDY_SUPPORT_PUBLISH to 0. When Codex mode is off, the legacy reviewer only supports curated spelling and navigation repairs. Disable publication as well to stop all automatic pushes.

After manual testing, review and publication, check the report state before linking a build.

- For a report already held in `needs-review`, run `node --env-file=/private/path/review.env scripts/support/complete.mjs ISSUE_UUID VERSION` with the actual ID and version. This updates the relay directly.
- For a deferred report with a manual reservation and no final receipt, include `QA-Buddy-Issue: ISSUE_UUID` as a trailer in the release commit. Run the same command with `--stage` after the release is verified. The command checks the tag, commit, archive metadata and issue trailer, saves the result locally and releases the reservation. The next eligible listener claim delivers the notice. A staged result can wait for the current lease to expire.

To stop the listener use `launchctl bootout gui/$(id -u)/com.jca.qa-buddy-support-review`.

## Maintain the JCA endpoint

The private qa-buddy-support container is separate from contact data. The intake app uses its managed identity. The access.json blob holds distinct clientHash and reviewHash SHA-256 digests. Keep the matching random bearer credentials out of artifacts, logs and source control. Only the reviewer can claim, resolve or complete reports. Blob ETags protect concurrent claims and writes.

For each future JCA intake release run `python3 infra/support/package.py INTAKE.zip WITH_SUPPORT.zip` against the intended CommonJS Azure Functions v4 Node package before deployment. A plain intake-only deployment can remove the route. Preserve the active package for rollback. Verify the three existing intake functions, contact preflight, unauthorized status rejection, and scoped synthetic reporting before closing the release. Run `node scripts/support-integration.mjs` to check the contract offline.
