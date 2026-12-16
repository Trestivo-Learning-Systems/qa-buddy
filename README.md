# JCA QA Buddy

**Self-hosted beta · 0.2.0-beta.1** · [Install or upgrade](docs/beta.md) · [Learn a system](docs/knowledge.md) · [Test conditions](docs/testing-options.md) · [Release decisions](docs/verification.md)

Test web, Electron, macOS and Windows workflows with the same campaign journal. [Set up desktop applications, guided recording, OCR and remote runners](docs/desktop.md).

By [James Cloud Advisory](https://www.jamescloudadvisory.com/), a DBA of [Trestivo Learning Systems LLC](https://www.trestivo.com/) · [GitHub repository](https://github.com/Trestivo-Learning-Systems/qa-buddy)

Did the fix work? QA Buddy keeps the browser checks you approved and runs them again when a new build is ready. Start with written requirements or let the local planner inspect a page. Review the steps before they run, then follow the results in your **Campaign journal**.

![JCA QA Buddy campaign journal showing example checkout, receipt and keyboard checks](docs/journal.png)

Read the circles from left to right. Each one represents a round. In this example, **Checkout totals** failed (×) and then passed (✓). **Receipt after refresh** is waiting for a fix. Open either campaign to inspect the individual steps or download its JSON report.

[Start locally](#start-locally) · [Configure a campaign](#configure-a-campaign) · [Verify a fix](#test-until-fixed) · [Development plan](PLAN.md)

**[MIT License](LICENSE) · © 2026 Trestivo Learning Systems LLC d/b/a James Cloud Advisory.** Commercial use, modification, redistribution and resale are permitted free of charge. Include the copyright and permission notices in all copies or substantial portions of the software.

Existing installations can keep their PostgreSQL database and Docker volume. Configure the current database password in `PACK_DB_PASSWORD` or supply `DATABASE_URL` before upgrading. The sample storefront retains its Pack Coffee Co. name so saved test plans continue to work.

## Self-hosted workflow

Use an isolated test tenant and keep the dashboard on loopback. Start with local JSON. Opt into [replay controls and managed test data](docs/beta.md#repeat-tests-with-disposable-data) before repeating workflows that create records. Configure [scheduled private briefings](docs/beta.md#scheduled-local-briefs) on the runner if needed.

## Test library

Choose **New campaign → Write or edit steps** or draft with an optional planner. In Review, enter a library name and choose **Save to library**. The same name and target append a PostgreSQL revision. The latest edited review draft is also recoverable in this browser. Use synthetic data only. Discard a draft from the library when finished.

Open **Test library → Open test** to review and run without discovery, a model or an API key. Earlier revisions remain selectable. Each revision stores the script, target, identity references, execution mode, coverage, browser conditions and test data. Delivery, build details and reset policy are chosen per campaign. Exact replays carry a library revision ID in campaign and run reports. Changes to resolved steps or conditions produce an independent plan unless saved again.

Under **Reusable steps and test data**, insert a same-target workflow as a copy. A single ordinary scenario joins the current line. Multiple scenarios and role or edge scenarios append as separate lines. Later revisions never silently alter earlier scripts. For example, use `click {{control}} | see $13.75` with `{"control":"Add to cart"}`. Inspect **Steps to run** before running. Use `{{caseId}}` for a fresh round identifier and managed fixtures for cleanup. **Insert reload and verify** adds a refresh and visible-text check for web or Electron. Add navigation steps explicitly when reopening a record requires more than a refresh.

Run `node scripts/library-check.mjs` against a disposable local demo installation to exercise draft recovery, versioning and repeated browser execution.

### Automatic recovery on replay

**Auto-heal renamed controls** is selected in Delivery for local web and Electron library replays. Clear it for strict label matching. The first passing scenario with recovery enabled records hashes of unique control identities in PostgreSQL. A revision has separate observations per scenario, coverage lane and role. Existing tests need a successful run with this feature before they can recover.

When a click or fill label disappears, the runner can use a unique equivalent label such as Save → Save changes or Email → Email address. It requires the same page, unique data-testid or DOM ID and matching control details. Ambiguous alternatives, changed identities and unrelated labels require review. The runner never retries an action after dispatch or relaxes assertions. Check the campaign round and run steps for auto-healed actions. Saved scripts stay intact. Save a new revision to adopt a changed workflow.

To test with a disposable installation, start the API with `PACK_TARGETS=http://127.0.0.1:4577/` and run `node scripts/healing-check.mjs`. The test serves its own temporary application and includes deliberate failures.

## Application knowledge

Open **Knowledge** for autonomous visual navigation of guest web sandboxes, persistent decision history, approved rules, workflow diagrams, the generated application handbook and eight progress metrics. Use `choose Pickup / Delivery | see Order summary` to document a workflow decision. A person can select an exception or teach a narrowly scoped default. Existing supervised checks continue to require human approval.

[Decision scope, discovery limits, documentation and metric definitions](docs/application-knowledge.md).

## Testing gaps and the test assistant

**Testing gaps** automatically ranks up to five potential omissions in the selected library test, draft, campaign or linked run. Check missing role coverage, previously failing scenarios, unmatched requirements, transaction totals, duplicate submissions, persistence, input validation and untested controls. Saved scenarios come from the latest revisions for the same target and identities. The ranking uses local rules and text matching. A suggestion may already be covered indirectly, and an empty list does not prove complete coverage.

Choose **Review** to inspect reusable steps or **Discuss** to ask about a risk. **Ask AI** opens the assistant at any stage. Local mode works offline with gap explanations, status and pending-step questions, or an explicit instruction such as `Add: available Add to cart`. For open-ended questions, select a configured model. Check **Review shared context** before asking. The provider receives your question, recent conversation with that provider and the displayed context. Fill values and upload paths in steps are masked, but labels and expected text can still contain sensitive information. Use synthetic data.

Edit the proposed scenario and add it to Review. The assistant never executes a proposal. During a supervised campaign you can approve the pending step or abort the run yourself. A suggestion from a saved test, running campaign or report opens a new review draft, preserving the original and its results.

For the browser integration check, start a disposable demo instance with `AI_GATEWAY_PORT=4576` on the API, then run `node scripts/advisor-check.mjs`. The check starts a mock model on that port.

## Quality reports

Open [Reports](http://127.0.0.1:4175/#reports) for the current campaign queue, daily results, pass rate versus the previous period, results by role, recurring failures, flaky passes and slow checks. Open a run to inspect its previous result, individual attempts, campaign steps and evidence. Export an offline HTML briefing, print to PDF, download CSV or JSON, or use JUnit XML for a single run.

[Learn how to review a release, interpret the metrics and share results safely](docs/reporting.md).

## Start locally

On your first visit, **Getting started** walks you through a checkout test with no API keys. Choose **Start demo** to open the campaign builder, or **Skip introduction** to dismiss it in this browser. To bring it back, open **Guide → Getting started → Show getting started in Workspace**.

Open **Guide** from any screen to search the built-in manual without leaving your draft. Try “Jira”, “edge:” or “callback”. The guide is served by the local dashboard and works even if the results API is unavailable.

Use Node 22.13+ and Docker Compose, or supply `DATABASE_URL` for an existing dedicated PostgreSQL database with schema creation privileges. The API creates its tables at startup.

```sh
npm ci
npm run install:browsers
npm run db:up      # PostgreSQL 17, loopback port 55475, named volume
npm run dev        # demo :4173, API :4174, dashboard :4175
```

On a new Compose installation, `db:up` first runs `npm run setup:local`. It generates independent random values for `PACK_DB_PASSWORD` and `PACK_AUTH_STATE_KEY` in the private local `.env` file. Existing values are preserved. For an external database, set `DATABASE_URL` and run `npm run setup:local` to prepare the local state key. Keep encrypted backups of your configuration. The example settings contain no usable credentials.

**Existing Compose volumes** retain the original database password. To retire the previous shared development password, use `docker exec -it <postgres-container> psql -U pack -d pack` and enter `\password pack` at the prompt. Store the same new password in your private `.env`, then restart Compose and the API. Never change the state key unless you are ready to verify all saved browser sessions again.

Open [Workspace](http://127.0.0.1:4175). Choose **New campaign → Explore page → Draft checks**. Inspect the suggested storefront checks, choose **Delivery → JSON**, then run. Each round links to per-check results. Download the campaign JSON or reuse its approved plan. Run history also includes standalone Playwright reports.

For an existing installation, stop the old API and run `npm run db:import -- data/pack.db` **once before the first new run**. This reads SQLite without changing it, rounds fractional milliseconds, and imports runs, tests, attempts and artifact references in one transaction. It refuses a nonempty runs table. PostgreSQL is the only runtime store. `docker compose stop` keeps the volume.

## Test signed-in applications

Use **Connections → Add an online web application** to register an HTTPS test site and trusted login origins. [Two-factor authentication](docs/authentication.md#when-a-campaign-needs-2fa) pauses saved plans and deployment retests for human verification. Try the Coffee staff Operator simulation to practice without a real device.

Open **Connections → Authentication profiles**. Try the built-in Coffee staff demo with Manager and Reader, or create an interactive sign-in for an approved local web app. Select the identities in New campaign and assign role-specific checks with `as reader: absent Manage team`. A lost login pauses the round before tracker delivery. Verify sign-in and resume the same round from the beginning.

[Configure profiles, SSO, MFA, bearer tokens, client certificates and desktop identities](docs/authentication.md). Use synthetic test accounts. Keep credentials out of plans and only expose the dashboard to a trusted local operator.

## Configure a campaign

Copy `.env.example` to `.env` if needed. Restart `npm run dev` and reload **Connections** after changes. Server settings control the available choices; configured means settings are present, not that credentials have been tested. The local planner, demo and JSON need no service credentials.

1. **Learn.** Add comma-separated sandbox entry URLs to `PACK_TARGETS`. Explore reads the initial page's accessibility tree, headings and controls without clicking. Local proposes text, control and fragment-link checks; the demo includes curated cart expectations. Or paste/import up to 16,000 characters of text or Markdown. Local turns each bullet or line into a visible-text assertion unless it already contains steps. For narrative requirements choose a model. It receives the requirements or accessibility snapshot when drafting.
2. **Review.** Edit the draft before running. One line starts one clean browser context. Use `|` between steps, exact accessible button/link names (first match), exact input labels and visible text fragments. End with `see`, `absent` or `available` (visible and enabled). Maximum 16 lines, 24 steps per line, 250 characters per step, 12,000 total. Use synthetic values: steps persist in reports.
3. **Choose coverage.** Standard uses normal clicks. Adversarial uses Enter for named controls and checks narrow rendering in Chromium and Electron. Native windows retain their size. Prefix negative paths, repeated inputs or interrupted flows with `edge:` to run them only in adversarial coverage. Both runs unprefixed lines twice.
4. **Deliver.** JSON is always stored. Select a tracker separately to create a campaign issue with the target, identifiers, steps and errors. Later rounds append evidence to that issue. Delivery errors remain visible alongside results. Repair dispatch is independent of tracker success.

```text
available Add to cart
click Add to cart | see $13.75
edge: click Add to cart | reload | absent Coffee beans x1
```

| Planner or destination | Server settings |
|---|---|
| Savant | Start the gateway below; `SAVANT_MODEL` |
| Ollama | `OLLAMA_MODEL` on localhost port 11434 |
| OpenAI, Claude, Gemini | Set both `*_MODEL` and `*_API_KEY` using `OPENAI`, `ANTHROPIC` or `GEMINI` |
| Custom | `PACK_MODEL_URL` (full chat completions URL), `PACK_MODEL`, optional `PACK_MODEL_KEY` |
| GitHub Issues | `PACK_GITHUB_REPO=owner/repo` and `PACK_GITHUB_TOKEN` with issue creation access |
| [Azure DevOps Boards (ADO)](docs/azure-devops.md) | `PACK_ADO_ORG`, `PACK_ADO_PROJECT`, `PACK_ADO_PAT` (Work Items read/write), optional `PACK_ADO_TYPE` (Bug by default; Issue for Basic). Azure DevOps Services only. |
| Jira Cloud | `PACK_JIRA_SITE`, `PACK_JIRA_PROJECT`, `PACK_JIRA_EMAIL`, `PACK_JIRA_TOKEN`, optional `PACK_JIRA_TYPE` (default Bug). Use a project that accepts summary and description without extra required fields. |

## Test until fixed

**[Azure Boards setup, demo and Azure Pipelines example](docs/azure-devops.md)** · In the app, open **Guide** and search for “ADO” or “feedback loop”.

1. **Test and report.** Choose JSON, Azure DevOps, GitHub or Jira. Each failure round stays in the journal. Successful ADO delivery adds a linked work item and a `workItem` object with ID, type and URL to both JSON and the repair request.
2. **Request a fix.** Optionally notify a repair worker. A tracker issue alone does not start a repair. A failed tracker request does not block the worker.
3. **Deploy and verify.** After deploying to the same target, trigger one retest manually or from CI. QA Buddy repeats the approved checks. Updating a work item does not signal readiness; a pass does not automatically close the ticket.

Enable **Retest until fixed** and choose 2–10 total rounds. After each failure with budget left, JCA QA Buddy waits. Use **Retest now** after deployment or **Stop loop** while waiting. A pass or exhausted limit ends the loop. No timer repeats a broken build.

To initiate a repair, configure `PACK_REPAIR_URL` and `PACK_REPAIR_TOKEN`, then check **Send failures to repair webhook**. JCA QA Buddy POSTs JSON with `campaign`, `round`, `target`, absolute `callback`, `runId`, counts, timing, `delivery` and `failures`. The headers include `Authorization: Bearer <repair token>` and `Idempotency-Key: <campaign>:<round>`. Return 2xx promptly; the external worker owns code changes, review and deployment. A failed handoff allows manual retesting. Outbound receipts appear in `receipts` keyed by round.

For a build-aware campaign, include the previous and new build, environment and any tracked commits in the [deployment receipt](docs/verification.md). The round-only example below is for campaigns without build metadata.

For automatic resumption, provision a separate `PACK_CALLBACK_TOKEN` in JCA QA Buddy and CI. Use the URL shown on the waiting campaign or received in the handoff. POST the **failed** round after the fix is deployed:

```sh
curl --fail-with-body -X POST "http://127.0.0.1:4174/api/campaigns/$CAMPAIGN_ID/ready" \
  -H "Authorization: Bearer $PACK_CALLBACK_TOKEN" \
  -H 'Content-Type: application/json' -d '{"round":1}'
```

A 200 claims a run; inspect `GET /api/campaigns/:id` for results. Missing/invalid token returns 401; stale, duplicate or busy requests return 409. Retry only a busy runner while the same round remains waiting. API restart preserves waiting campaigns and marks interrupted tests/reporting as errors. Verify any pending tracker delivery before reusing a plan.

Run a single local API per database. The dashboard and manual controls assume a trusted local user. For remote CI set `PACK_CALLBACK_BASE_URL` to the HTTPS origin of a restricted reverse proxy forwarding **only** POST `/api/campaigns/:uuid/ready` to the API with loopback Host and Authorization preserved. Keep the dashboard and other API paths private. Use trusted test environments: the browser restricts cross-origin requests and disables service workers and WebSockets, so apps relying on those may need a test proxy. Browser routing is not a network isolation boundary.

## Source release checks

Run `npm run release:check` on a clean commit with Git and Gitleaks 8.30.1 installed. It checks committed paths and configuration, scans a Git source archive and writes the checked ZIP under `artifacts/` only after a successful scan. Distribute that ZIP. Never distribute a working directory, a local database, saved browser state or a runner configuration. The private project blocks npm packaging. The Release safety workflow repeats the check on pull requests to main, main pushes and tags. Review the result before publishing. Separate manually uploaded assets need their own inspection.

## Verification

`npm test` starts just the demo when necessary. Keep the API running to collect results; export `PACK_API_URL` in the test shell if using another port. For the database integration test, set `PACK_TEST_DATABASE_URL` to a test database where the role can create temporary schemas, then run `npm run test:all`. Without that variable the integration test skips. `npm run test:studio` drives a running dashboard (`PACK_DASHBOARD_URL` override) and leaves a deliberately failed, stopped demo campaign.

## Scripts

| Script | What it does |
|---|---|
| `npm test` | Full Playwright suite |
| `npm run test:web` | Web UI + API tests only |
| `npm run test:smoke` | Tests tagged `@smoke` |
| `npm run test:headed` | Watch the browser |
| `npm run test:ui` | Playwright UI mode |
| `npm run dev` | Demo app + results API + dashboard |
| `npm run runner` | Separate loopback worker for a remote host or VM |
| `npm run key:capture` | Securely store the Savant API key (Keychain) |
| `npm run key:capture:file` | Store the Savant key in a 0600 file |
| `npm run ai:check` | Verify Savant endpoint/model/key setup (never prints the key) |
| `npm run ai:gateway` | Local Savant gateway on `:4176` |
| `npm run test:unit` | Runner, authentication, campaign and gateway tests |
| `npm run report` | Open the last Playwright HTML report |
| `npm run install:browsers` | Download Chromium |

## Demonstrating the triage loop

The demo app has a reproducible bug behind an env flag: the UI total omits tax.
The suite is green by default and red with the flag, which is useful for
exercising failure triage:

```bash
DEMO_BUG=1 npm test
```

The reporter still posts the failing run to the dashboard, where you can inspect
the failed attempts and the flake history.

## Architecture

```
apps/demo-app      Node HTTP app under test
apps/api           Results API: ingest (Playwright JSON or JCA QA Buddy payload),
                   runs, tests, attempts, artifacts, flake scores
apps/dashboard     Triage UI + API proxy (single browser origin)
apps/runner        Desktop and web sessions, remote agent, OCR and PNG matching
infra/macos        Swift Accessibility helper
infra/windows/agent .NET FlaUI helper
packages/reporter  Playwright reporter -> POST /api/runs
packages/testkit   Shared order API fixture
tests/web          Playwright UI + API specs
tests/windows      Windows desktop smoke check and setup
infra/windows      Runner bootstrap and VM snapshot reset
```

## Savant AI layer

Savant is an optional planner. The key is captured once and stored outside
the repo; tests and the dashboard never hold it.

```bash
npm run key:capture        # hidden prompt -> macOS Keychain
npm run ai:check           # shows endpoint/model/key presence, never the key
npm run ai:gateway         # http://127.0.0.1:4176/v1/chat/completions
```

- **Storage**: macOS Keychain (`savant-api-key` / `pack`) by default, or a
  `0600` file at `data/savant-api-key` with `npm run key:capture:file`.
- **No leakage**: the key is read from stdin (never argv), is not echoed, and is
  redacted from upstream error messages. `data/` and `.env` are gitignored.
- **Local-network enforcement**: the gateway only talks to loopback, RFC1918, or
  `.local` endpoints. Set `SAVANT_ALLOW_REMOTE=1` only for a private-network
  endpoint that isn't RFC1918.
- **Configuration**: `SAVANT_BASE_URL` (default `http://127.0.0.1:8000/v1`) and
  `SAVANT_MODEL` (default `savant-latest`); see `.env.example`.
- **Rotation**: re-run `npm run key:capture -- --force`, or delete the Keychain
  entry with `security delete-generic-password -a pack -s savant-api-key`.
- **CI**: inject `SAVANT_API_KEY` as an ephemeral secret; never commit it.

## Learning, decisions and team workflows

Open **Guide** or press **?** to search the illustrated guide for the current screen. [Learn an application and reuse the evidence](docs/learning.md) covers web, Windows, macOS and Electron inventories, approved navigation, Windows decision memory, business outcomes, shared knowledge and optional Confluence Cloud updates. The normal local installation runs without a model or enterprise settings. Multimodal models can read screenshots directly without Tesseract.

## Windows lane

Native Windows desktop testing cannot run on macOS. The runner must run in an
interactive, unlocked desktop session (not as a Windows service). See
[tests/windows/README.md](tests/windows/README.md) and
[infra/windows/bootstrap-runner.ps1](infra/windows/bootstrap-runner.ps1).


Artifact references are local file paths; keep the original files for inspection.
