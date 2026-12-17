# JCA QA Buddy

[First check, bulk plans, failure review and CI](docs/qa-workflows.md) · [Capability backlog](docs/qa-backlog.md)

**Self-hosted beta · 0.2.0-beta.3** · [Operator quick reference](docs/README.md) · [Install or upgrade](docs/beta.md) · [Learn a system](docs/knowledge.md) · [Test conditions](docs/testing-options.md) · [Release decisions](docs/verification.md)

Test web, Electron, macOS and Windows workflows with the same campaign journal. [Set up desktop applications, guided recording, OCR and remote runners](docs/desktop.md).

**[Watch the QA Buddy demos](https://jamescloudadvisory.com/qa-buddy/)** on James Cloud Advisory. Each video includes English captions.

[Capabilities](https://jamescloudadvisory.com/qa-buddy/#capabilities) · [First checkout test](https://jamescloudadvisory.com/qa-buddy/#checkout) · [How QA Buddy learns your app](https://jamescloudadvisory.com/qa-buddy/#learning) · [From failure to ticket](https://jamescloudadvisory.com/qa-buddy/#integrations) · [Verify a fix](https://jamescloudadvisory.com/qa-buddy/#verification)

Use [goal discovery and supervised workflows](docs/learning.md#explore-a-goal) to find a feature from screenshots, enter synthetic data and report business exceptions or failed checks. Configure [project research and workflow revisions](docs/research.md) to consult manuals, enable optional searches and review changed steps. [Route difficult screens to additional models](docs/research.md#route-difficult-screens-to-additional-models) or [record guest sessions locally](docs/research.md#record-a-session-on-the-runner).

By [James Cloud Advisory](https://www.jamescloudadvisory.com/), a DBA of [Trestivo Learning Systems LLC](https://www.trestivo.com/) · [GitHub repository](https://github.com/Trestivo-Learning-Systems/qa-buddy)

Did the fix work? QA Buddy keeps the browser checks you approved and runs them again when a new build is ready. Start with written requirements or let the local planner inspect a page. Review the steps before they run, then follow the results in your **Campaign journal**.

![JCA QA Buddy campaign journal showing example checkout, receipt and keyboard checks](docs/journal.png)

Read the circles from left to right. Each one represents a round. In this example, **Checkout totals** failed (×) and then passed (✓). **Receipt after refresh** is waiting for a fix. Open either campaign to inspect the individual steps or download its JSON report.

[Start locally](#start-locally) · [Host a team server](docs/central.md) · [Configure a campaign](#configure-a-campaign) · [Verify a fix](#test-until-fixed) · [Development plan](PLAN.md)

**[MIT License](LICENSE) · © 2026 Trestivo Learning Systems LLC d/b/a James Cloud Advisory.** Commercial use, modification, redistribution and resale are permitted free of charge. Include the copyright and permission notices in all copies or substantial portions of the software.

Existing installations can keep their PostgreSQL database and Docker volume. Configure the current database password in `PACK_DB_PASSWORD` or supply `DATABASE_URL` before upgrading. The sample storefront retains its Pack Coffee Co. name so saved test plans continue to work.

## Self-hosted workflow

Use [central mode](docs/central.md) to serve multiple projects from one HTTPS dashboard. The existing workspace becomes **Default Project**. Choose **Administration** to assign users, groups and runners. Use **Run queue** to schedule library revisions and **Shared tests** to share an approved copy across projects.

### Connect a team in beta.3

1. Claim the local owner, back up the installation and stop QA Buddy. Leave PostgreSQL running. On the server, run `npm run setup:central` and choose one HTTPS URL, one or more local addresses and a certificate.
2. Restart QA Buddy. In [Administration → Network](docs/central.md#select-server-addresses), review the active addresses and certificate fingerprint. Address changes apply on the next restart. Give everyone the same team URL.
3. On a test desktop, extract the latest package from **Connections → Downloads**. **Open Dashboard** signs in to the team site. **Start Runner** pairs an application using [outbound HTTPS](docs/pairing.md#outbound-https-on-a-team-server). The desktop needs no incoming port.

For a lab, setup can generate a [30-day self-signed certificate](docs/central.md#self-signed-lab-certificate). Both clients check certificates by default. Compare the full fingerprint with the administrator before accepting a temporary exception on either client.

### Run locally

Use an isolated test tenant and keep the standalone dashboard on loopback. Start with local JSON. Opt into [replay controls and managed test data](docs/beta.md#repeat-tests-with-disposable-data) before repeating workflows that create records. Configure [scheduled private briefings](docs/beta.md#scheduled-local-briefs) on the runner if needed.

## Migrate manual QA cases

Open **Workspace → Migrate QA cases** to start a new batch. To extend an existing setup, open **Documentation → QA migration center**. Try the [sample coffee shop CSV](docs/examples/coffee-cart.csv) with this [walkthrough](docs/README.md#try-a-manual-case), or copy the example in **How to format cases**.

- Import up to 20 files at once and 1,000 cases per queue. Use UTF-8 TXT, Markdown, CSV or TSV (1 MB each), or DOCX, XLSX or searchable PDF (10 MB each). Split PDFs over 100 pages. Use OCR first for scans. Convert legacy DOC and XLS files to the newer formats.
- For CSV, TSV, Word tables and visible Excel worksheets, include **Steps** and **Expected Result** headers. Optional **ID**, **Title** and **Preconditions** help reviewers. Other columns are ignored. Use one case per row. Separate steps with line breaks or `|` and quote multiline CSV cells. Use literal cell values since formulas are never evaluated. Check Excel values that rely on display formatting.
- In Word paragraphs, text, Markdown or single-column PDFs, put each label on its own line as below. Keep each PDF case on one page. Unlabeled text is interpreted line by line. Check line breaks and reading order.

```text
ID: CART-01
Title: Add coffee
Steps: Click Add to cart
Expected Result: $13.75
```

This produces `click Add to cart | see $13.75`. **Ready** means the scenario passes syntax checks. **Review** flags prerequisites, ambiguous text, missing expectations and unsupported steps. Inspect the source and edit the proposed scenario before confirming. Confirm prerequisites separately in your environment. Identical scenarios are marked **Duplicate**. Cases with the same final check and different actions remain separate.

Choose **Select next batch** to select ready cases matching the current filter, or check individual cases. Choose **Add to campaign**. Each plan can contain 16 scenarios and 12,000 characters including existing requirements. **Added** means the cases were copied to setup. Run results appear separately in the campaign journal. Choose the target, use Local, select **Draft checks**, review and **Save to library** with a distinct batch name. Choose delivery and run when ready. Return to the queue for the next batch.

Parsing happens in the browser. The queue is lost on reload unless you **Save progress** and reopen the downloaded JSON through **Add documents**. The file includes the original case fields and your edits. Use synthetic data and keep exports private. Only the selected scenarios enter requirements. Drafting sends requirements to the local API and to the selected model if you choose a non-Local planner. Review drafts autosave in your browser.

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

[Install on another computer](docs/installers.md) · [Recover a forgotten password](docs/setup-wizard.md#recover-a-forgotten-owner-password) · [Stage an update](docs/updates.md)

With Node.js 22.13+ installed and Docker Desktop running, double-click **Start QA Buddy.command** on macOS or **Start QA Buddy.cmd** on Windows. On Linux use `npm run start:local`. Keep the start window open. After tests finish, use the matching **Stop QA Buddy** launcher or `npm run stop:local`. See [First-run setup](docs/setup-wizard.md) for external PostgreSQL and troubleshooting.

**First local sign-in** uses username `admin` and password `QA-Buddy-Setup!`. Keep the dashboard on loopback. Replace both credentials immediately to unlock the workspace. A new password needs at least 15 characters. Installations that predate local sign-in require this step once after upgrading. Team installations keep their configured accounts.

**Existing local owners** can sign in as usual after upgrading or choose [Change username and password](docs/setup-wizard.md#change-the-local-sign-in) on the sign-in screen. Your saved tests, history and runner pairings stay in place.

In **Workspace**, choose **Show details** to review the [six readiness checks](docs/setup-wizard.md#check-this-computer). Fix any missing items and choose **Check again**, then **Open guided campaign**. Open **Connections** for [downloads](docs/components.md), [remote runners](docs/pairing.md) and [backup and recovery](docs/maintenance.md).

On your first visit, **Getting started** walks you through a checkout test with no API keys. Choose **Start demo** to open the campaign builder, or **Skip introduction** to dismiss it in this browser. To bring it back, open **Guide → Getting started → Show getting started in Workspace**.

Open **Guide** from any screen to search the built-in manual without leaving your draft. Try “Jira”, “edge:” or “callback”. The dashboard serves the guide after sign-in.

### Manual development start

If you used the launcher, you can skip these commands. For a manual start, use Node 22.13+ and Docker Compose. To use an existing dedicated PostgreSQL database with schema creation privileges, set `DATABASE_URL` and substitute `npm run setup:local` for `npm run db:up`. The API creates its tables at startup.

```sh
npm ci
npm run install:browsers
npm run db:up      # PostgreSQL 17, loopback port 55475, named volume
npm run dev        # demo :4173, API :4174, dashboard :4175
```

On a new Compose installation, `db:up` first runs `npm run setup:local`. It generates independent random values for `PACK_DB_PASSWORD` and `PACK_AUTH_STATE_KEY` in the private local `.env` file. Existing values are preserved. For an external database, set `DATABASE_URL` and run `npm run setup:local` to prepare the local state key. Keep encrypted backups of your configuration. The example settings contain no usable credentials.

**Existing Compose volumes** retain the original database password. To retire the previous shared development password, use `docker exec -it <postgres-container> psql -U pack -d pack` and enter `\password pack` at the prompt. Store the same new password in your private `.env`, then restart Compose and the API. Never change the state key unless you are ready to verify all saved browser sessions again.

Open [Workspace](http://127.0.0.1:4175). Choose **New campaign → Explore page → Draft checks**. Inspect the suggested storefront checks, choose **Delivery → JSON**, then run. Each round links to per-check results. Download the campaign JSON or reuse its approved plan. Run history also includes standalone Playwright reports.

### Only when migrating legacy SQLite history

For a legacy SQLite database, stop the old API, start PostgreSQL and run `npm run db:import -- data/pack.db` **once before the first new run**. This reads SQLite without changing it, rounds fractional milliseconds, and imports runs, tests, attempts and artifact references in one transaction. It refuses a nonempty runs table. PostgreSQL is the only runtime store. `docker compose stop` keeps the volume.

## Test signed-in applications

Use **Connections → Applications → Add an online web application** to register an HTTPS test site and trusted login origins. [Two-factor authentication](docs/authentication.md#when-a-campaign-needs-2fa) pauses saved plans and deployment retests for human verification. Try the Coffee staff Operator simulation to practice without a real device.

Open **Connections → Applications → Authentication profiles**. Try the built-in Coffee staff demo with Manager and Reader, or create an interactive sign-in for an approved local web app. Select the identities in New campaign and assign role-specific checks with `as reader: absent Manage team`. A lost login pauses the round before tracker delivery. Verify sign-in and resume the same round from the beginning.

[Configure profiles, SSO, MFA, bearer tokens, client certificates and desktop identities](docs/authentication.md). Use synthetic test accounts. Keep credentials out of plans and only expose the dashboard to a trusted local operator.

## Configure a campaign

Copy `.env.example` to `.env` if needed. Restart `npm run dev` and reload **Connections** after changes. Server settings control the available choices; configured means settings are present, not that credentials have been tested. The local planner, demo and JSON need no service credentials.

1. **Learn.** Add comma-separated sandbox entry URLs to `PACK_TARGETS`. Explore reads the initial page's accessibility tree, headings and controls without clicking. Local proposes text, control and fragment-link checks; the demo includes curated cart expectations. Paste text or append UTF-8 TXT, Markdown, CSV or TSV in Documentation (1 MB per file, 16,000 characters combined). For bulk import and Office or PDF files, use the [QA migration center](#migrate-manual-qa-cases). Local turns each bullet or line into a visible-text assertion unless it already contains steps. For narrative requirements choose a model. It receives the requirements or accessibility snapshot when drafting.
2. **Review.** Edit the draft before running. One line starts one clean browser context. Use `|` between steps, unique visible buttons or links with exact accessible names, exact input labels and visible text fragments. End with `see`, `absent` or `available` (visible and enabled). Maximum 16 lines, 24 steps per line, 250 characters per step, 12,000 total. Use synthetic values: steps persist in reports.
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
| OpenAI | Set `OPENAI_MODEL` and `OPENAI_API_KEY`. The planner and advisor share `OPENAI_MAX_COMPLETION_TOKENS` (default 1500, including reasoning). Set `OPENAI_REASONING_EFFORT` only for a [supported model and value](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create/). |
| Claude, Gemini | Set both `*_MODEL` and `*_API_KEY` using `ANTHROPIC` or `GEMINI` |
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

For standalone use, run one local API per database schema. The [central server](docs/central.md) manages project APIs itself. For remote CI set `PACK_CALLBACK_BASE_URL` to the HTTPS origin of a restricted reverse proxy forwarding **only** POST `/api/campaigns/:uuid/ready` to the API with loopback Host and Authorization preserved. Keep the dashboard and other API paths private. Use trusted test environments: the browser restricts cross-origin requests and disables service workers and WebSockets, so apps relying on those may need a test proxy. Browser routing is not a network isolation boundary.

## Source release checks

Run `npm run release:check` on a clean commit with Git and Gitleaks 8.30.1 installed. It checks committed paths and configuration, scans a Git source archive and writes the checked ZIP under `artifacts/` only after a successful scan. Distribute that ZIP. Never distribute a working directory, a local database, saved browser state or a runner configuration. The private project blocks npm packaging. The Release safety workflow repeats the check on pull requests to main, main pushes and tags. Review the result before publishing. Separate manually uploaded assets need their own inspection.

## Verification

`npm test` starts just the demo when necessary. Keep the API running to collect results. Set `PACK_REPORTER_USER` and `PACK_REPORTER_TOKEN` in the test process to the activated local username and password or a permitted team account and token. Set `PACK_API_URL` if using a different port. For the database integration test, set `PACK_TEST_DATABASE_URL` to a test database where the role can create temporary schemas, then run `npm run test:all`. Without that variable the integration test skips. `npm run test:studio` drives a running dashboard (`PACK_DASHBOARD_URL` override) and leaves a deliberately failed, stopped demo campaign.

Use `npm run test:self -- --regression` to test disposable installations with automatic sign-in and cleanup. To run Studio, beta or migration checks individually against a separate disposable dashboard, supply `QA_BUDDY_TEST_USER` and `QA_BUDDY_TEST_PASSWORD` for its local account.

## Scripts

| Script | What it does |
|---|---|
| `npm test` | Full Playwright suite |
| `npm run test:web` | Web UI + API tests only |
| `npm run test:smoke` | Tests tagged `@smoke` |
| `npm run test:headed` | Watch the browser |
| `npm run test:ui` | Playwright UI mode |
| `npm run start:local` / `npm run stop:local` | Start or stop a launcher-managed installation |
| `npm run setup:guided` / `npm run setup:check` | Prepare local dependencies or inspect prerequisites |
| `npm run setup:central` | Choose [server interfaces and HTTPS certificates](docs/central.md#select-server-addresses) with an existing owner |
| `npm run start:central` | Run a configured team server in the foreground |
| `npm run test:central` | Verify project isolation, HTTPS sign-in, scheduling and a paired runner |
| `npm run recover:owner` | Issue a short-lived local owner recovery code on the host |
| `npm run update:stage` | Verify a source ZIP and prepare a new folder beside the current installation |
| `npm run package:installer` | Build a [per-user workspace installer](docs/installers.md#build-and-sign-installers) |
| `npm run test:self` | Test QA Buddy with a second instance and a paired web runner |
| `npm run dev` | Demo app + results API + dashboard |
| `npm run runner` | Run a worker using outbound team HTTPS or a loopback tunnel |
| `npm run client` | Open the team dashboard with optional session-only trust for a self-signed test certificate |
| `npm run key:capture` | Securely store the Savant API key (Keychain) |
| `npm run key:capture:file` | Store the Savant key in a 0600 file |
| `npm run ai:check` | Verify Savant endpoint/model/key setup (never prints the key) |
| `npm run ai:gateway` | Local Savant gateway on `:4176` |
| `QA_BUDDY_DISPOSABLE=1 npm run test:migration` | Import, review, save and run four cases against a running disposable dashboard |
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

For Windows clients that start with a dialog, use **Knowledge → Inspect opening window** on a disposable desktop. Keep the approved window in front. Review the control IDs, coverage gaps and changes before sharing. Upgrade the API, dashboard and complete runner ZIP together. See [Windows verification](tests/windows/README.md#interactive-legacy-client-check).

For custom WinForms menus and placeholder fields, [inspect UI Automation patterns and verify the resulting panel](docs/desktop.md#windows-controls-and-verified-transitions). Use **Desktop → Choose window** when a new window opens mid-session. Check [Windows owner diagnostics](docs/authentication.md#windows-owner-diagnostics) if an identity check refuses the new form. Windows sign-in 1.2.2 recognizes account buttons in separate wrappers under a picker heading and provides separate **Local diagnostics** for account labels, picker containers, nested controls and focus.

## Desktop downloads

For a remote Windows application, use **Connections → Downloads → Download Windows runner**. The portable x64 ZIP includes Node.js, the runner and a self-contained FlaUI agent. Check [the SHA-256](docs/components.md#check-the-archive), extract it on an unlocked Windows test desktop and open README.txt. No SDK, GitHub Actions registration or administrator installation is required on the test desktop. Follow [the pairing steps](docs/pairing.md) to generate a code and verify over outbound HTTPS or a tunnel. For a [self-signed test server](docs/central.md#self-signed-lab-certificate), **Open Dashboard** and **Start Runner** each offer a temporary exception after fingerprint confirmation. Windows uses **Start Runner.cmd** and Apple silicon Macs use **Start Runner.command**.

If a Windows app opens Microsoft sign-in in the default browser, choose **Wait for Microsoft browser sign-in** in **Start Runner.cmd** and pair the `windows-sso` profile. The ZIP includes an optional Edge, Chrome and Firefox extension for one cached test-account selection. It supports Microsoft Entra workforce accounts and tenant-specific External ID authorities such as `contoso.ciamlogin.com`. [Set up MSAL sign-in and verify the returned native window](docs/authentication.md#windows-msal-sign-in). Passwords, consent and MFA remain manual.

For Apple silicon, build on a Mac with the Swift toolchain using `npm run package:macos`, then run `npm run test:macos-package`. For Windows, run `npm run package:windows` with the .NET 10 SDK and project dependencies installed. Run `npm run test:windows-package` to check the resulting archive. See [Windows packaging and verification](tests/windows/README.md) and [remote connections](docs/desktop.md#remote-runner-or-dedicated-vm).


Artifact references are local file paths; keep the original files for inspection.
