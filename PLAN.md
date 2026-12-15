# JCA QA Buddy delivery plan · 15 December 2026

## Review and decisions

The starting point was a working storefront, eight browser/API checks, a Playwright reporter, SQLite run history, a separate Savant gateway and Windows runner scaffolding. There was no workflow connecting requirements, approved plans, tracker delivery and deployment verification. The README also implied the API started automatically with tests.

Use PostgreSQL as the system of record. Keep the existing reporter contract and test history. Store campaign state and rounds as JSONB, with run IDs linking to normalized results. Distinguish retries within a Playwright run from new verifications after deployment. Keep model choice independent of issue routing and repair credentials. Reuse the exact approved script on each retest so a changed expectation cannot silently turn a failure green.

## Delivered locally

- [Reporting](docs/reporting.md) with a current campaign queue, period comparison, daily and role breakdowns, failure and timing rankings, retry diagnostics, run comparisons and portable exports.

- [Online web testing and 2FA](docs/authentication.md#add-an-online-web-application) with saved HTTPS targets, per-identity prompt recognition, operator verification and a mandatory pause on each new round.

- [Authenticated testing](docs/authentication.md) with role-specific plans, encrypted browser state, sign-in verification and same-round recovery. The local Coffee staff fixture passed eight manager and reader checks. Live provider and native identity validation remain environment-specific.
- [Desktop automation](docs/desktop.md): Chromium, Electron, Windows UI Automation, macOS Accessibility, guided capture, OCR, PNG matching, step approvals and a loopback VM runner.

- PostgreSQL 17 Compose service, transactional legacy import, persistent history and campaign state.
- Responsive workspace, guided drafting and review, connection readiness, per-round diagnostics, JSON export and reusable plans.
- Initial-page discovery and requirements input, deterministic rules or configurable planners, restricted step language and fresh Chromium contexts.
- Desktop and narrow keyboard execution, adversarial-only edge cases, optional GitHub, Jira or [Azure Boards failure delivery](docs/azure-devops.md), repair handoff and authenticated deployment callbacks. A database lock serializes round claims; stop, success and maximum rounds terminate a loop.

## Acceptance gates

Run the [verification commands](README.md#verification) against an isolated database. Check that a new installation runs without a model, a legacy import preserves counts, a failed check remains downloadable, a bad callback is rejected, concurrent callbacks claim one run, and unchanged failures stop at budget. Verify hosted adapters against designated sandbox accounts before enabling them for a team. Do not use real customer data in test scripts.

## Local verification · 15 December 2026

The [Flight log demo](docs/desktop.md#try-the-electron-demo) passed both standard and adversarial checks on macOS using Electron. The supervised run clicked Save, checked the renderer text and verified the screen with Tesseract. The saved round remained visible after a reload. Native macOS and Windows helpers compiled, with live native app validation still pending. Remote execution was tested with a second process on the same machine.

## Self-hosted beta · 0.2.0-beta.1

The [beta guide](docs/beta.md) covers installation, local operation and remaining limits. Release decisions now use recorded build information, coverage, timing, visual review and optional requirement links. Immutable evidence supports stable case identifiers, cursor exports and pinned comparisons. Campaigns support approved learning versions, fixture callbacks, browser conditions and tracker follow-ups.

## Remaining evaluation and later work

- Validate live Jira, GitHub and Azure Boards behavior in dedicated sandboxes, including ambiguous delivery and permissions. Keep closure and reopening manual during the beta.
- Evaluate larger application maps, semantic requirement matching, visual masks, assistive technology review, native mobile, application-specific database assertions and real Windows and macOS desktop environments.
- Defer enterprise identity, role permissions, tenant isolation, independent signing, fleet scheduling and distributed workers. Keep the dashboard on loopback. Review access controls before offering shared hosting.
