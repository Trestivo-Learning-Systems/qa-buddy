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

## Next iterations, in order

1. **Release evidence.** Capture revision and environment on each run. Allow teams to pin a baseline and configure gates for critical failures, missing coverage and stability. Show every contributing check and record who approved an exception. Add scheduled delivery after access controls are in place.
2. **Broader learning:** version source evidence, compare approved expectations with observed changes, extend identity coverage to live SSO fixtures and opt-in multi-page journeys. Measure coverage by requirement and flag untested requirements.
3. **Triage:** attach screenshots/traces to campaign failures, deduplicate tracker issues by scenario, record deployment revisions and link successful verification back to the issue. Add durable delivery retries with idempotency and receipt reconciliation.
4. **Shared deployment:** add user authentication, project permissions, isolated browser workers, secret references, audit history, migrations and retention. Replace the single runner with leased jobs and paginated history before scaling. Validate native apps on dedicated interactive runners and add more OS-specific fixtures.
