# Self-hosted beta · 0.2.0-beta.1

QA Buddy is a local application for one trusted operator and one active campaign at a time. The dashboard, API and PostgreSQL stay on loopback. A target login authenticates your test identity inside that application. It does not restrict access to QA Buddy. Do not publish the dashboard or entire API to the internet.

## Install or upgrade

1. Extract the checked source archive on the runner. Install Node 22.13 or later and Docker Compose. Run `npm ci`, `npm run db:up` and `npm run install:browsers`. Use `npm run install:matrix` for Firefox and WebKit too. Linux may also require Playwright system dependencies.
2. For an upgrade, stop the old API between tests and back up PostgreSQL plus the private configuration and data directories. Keep the existing database, credentials and authentication encryption key. Startup adds evidence columns and indexes. Releases ship without credentials or a prepared database.
3. Run `npm run dev` and open [Workspace](http://127.0.0.1:4175). Use **Guide** for the full workflow. Keep the included demo, select Local and leave advanced settings closed to start.
4. To roll back, stop the beta, restore the earlier application and its matching backup, then check saved campaigns before restarting automation. A backup can contain private material. Protect it separately from source releases.

## Try the release workflow

Create a demo campaign using **Documentation**. Use this plan with **Both** selected.

```text
see Pack Coffee Co.
api GET /api/items | status 200
edge: absent Error
```

Expand **Test conditions** and allow read-only API assertions. Enable navigation timing and basic accessibility checks. Choose **Draft checks**, review the plan and continue. The delivery page shows two standard and three adversarial checks. Expand **Build & release criteria** and supply the environment and build. Choose JSON to keep the test local.

Separate the campaign result from the release decision. Ready means the operator-supplied build metadata and test evidence satisfy the configured criteria. QA Buddy does not inspect the deployed binary to verify a developer's claim. A missing build, incomplete coverage, unmatched approved requirement, pending visual comparison or a 2FA pause prevents Ready. The default failure allowance is zero. An exception is a recorded statement by the operator. It cannot change the original test result. Use **Print release report** for a local PDF.

- [Review and approve what the system learns](knowledge.md)
- [Use browser conditions and visual comparisons](testing-options.md)
- [Verify a repair and update the tracker](verification.md)
- [Understand metrics and exports](reporting.md)

## Repeat tests with disposable data

Use a dedicated sandbox. **Test data** appears for clicks, uploads and form entry. With an authenticated identity or a repair loop these actions require an explicit disposable-data confirmation or managed fixtures. Confirmation records your judgment and does not erase records. Changes may also occur in workflows the heuristic cannot detect. A single scenario can run more than once across roles or lanes.

For managed fixtures, provide a trusted HTTPS service or a loopback HTTP endpoint in `PACK_FIXTURE_URL` and a separate secret in `PACK_FIXTURE_TOKEN`. The API sends a bearer-authenticated JSON POST for setup before each execution and cleanup in a finally block, including when a test pauses. Each action has a distinct idempotency key. The request includes `campaign`, `round`, `namespace`, `target` and `action`. The fixture service must isolate that namespace, handle retries safely and return JSON like this using the received values.

```json
{"ok":true,"namespace":"qa-<received-id>","action":"setup"}
```

Return the same shape with action `cleanup` after removing only this execution's records. Use `{{caseId}}` in approved step values to refer to the generated namespace. The value is shared across the execution. Add explicit suffixes for separate records. Missing acknowledgments stop the run. If the host exits abruptly, use the recorded namespace to check cleanup before restarting. The service should expire abandoned records. QA Buddy does not infer how your application's database should be modified.

## Scheduled local briefs

Run `npm run briefing` from the checkout. It creates a private offline HTML report under `data/briefings` using the same PostgreSQL data. Set `PACK_REPORT_DAYS` to 7, 30, 90 or all, and optionally set `PACK_REPORT_PROJECT` and `PACK_REPORT_TARGET`. Schedule the command with the runner's task scheduler. For example, a weekly cron entry on a host with Node and npm on its cron PATH is

```cron
0 8 * * 1 cd /path/to/qa-buddy && npm run briefing
```

For optional aggregate email only, set one `PACK_REPORT_EMAIL` and use `npm run briefing -- --mail` on a machine with configured /usr/sbin/sendmail. The HTML stays local. Submission to a mail service does not guarantee delivery. No schedule or recipient is active by default.

## CI and test isolation

**Beta checks** uses a disposable hosted Linux runner with PostgreSQL. It exercises browser tests and dashboard workflows. The manual self-hosted workflow retains its separate interactive Windows job. Web shards each write a manifest and a report. The merge runner must have a local results API at port 4174. Missing, duplicated or inconsistent shard evidence, runner errors and mismatched receipts fail the merge. A rerun needs the full shard set from one attempt. Keep pipeline artifacts private and synthetic.

For local development use an isolated database and API. The Studio and beta smoke tests create demo history. Set `PACK_DASHBOARD_URL` to that dashboard and `QA_BUDDY_DISPOSABLE=1` before `npm run test:beta`. Set `PACK_TEST_DATABASE_URL` for the PostgreSQL integration tests. `QA_BUDDY_TEST_BROWSERS=1` exercises all three browser launchers. `QA_BUDDY_BROWSERS=chromium,firefox,webkit` runs the bundled storefront matrix.

## Beta limits

This release uses a single trusted operator, local evidence storage and one active campaign. Local approvals are not independently authenticated. Tracker updates are scoped to each campaign. Issue closure and deployment remain external. Visual comparison is pixel-based and expects stable guest screens. Accessibility checks are limited heuristics. The testing modes cover functional behavior and ordinary edge cases. Validate integrations with your own sandbox before using them for a release decision.
