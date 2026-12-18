# Learn an application and reuse the evidence

Start with the normal [local setup](../README.md). The bundled demo, Local planner, library, rule-based navigation and handbook run without an AI model, OCR, a team account or integrations. The API uses the existing PostgreSQL database.

## First journey

1. Choose **Workspace → Start demo**. Keep Local and draft the checks. In Review check the cart total, name the test and save it. Run with JSON output.
2. Choose **Test library** to open a specific revision. Replay the reviewed steps directly. Repeating a test does not require a learning session, model or Confluence account.
3. Choose **Knowledge** and select a test environment. Use **Jump to section** to find evidence, rules, decisions or the handbook. Download Markdown for reading or JSON for further analysis.
4. Open **Guide** or press **?** outside a text field. Search by task, setting or feature, select a topic, and tap an example to enlarge it. Escape returns to the current draft.

## Learn a screen or workflow

| Surface | Inspection | Navigation |
| --- | --- | --- |
| Local web sandbox | Browser accessibility labels, control states and route identity | Map screens follows eligible same-origin links. Desktop records paths. |
| Electron | Browser controls and window identity | Desktop records actions in the launched application. |
| Windows | FlaUI UIA3 by default, optional UIA2 for older clients, control types, IDs, enabled state and foreground window identity | Named controls, unique AutomationIds, guarded decisions and recorded transitions |
| macOS | Accessibility labels and roles | Named controls in a launched application. Duplicate labels require review. |

Use a disposable guest session and synthetic data. Choose **Inspect opening window** to launch, inventory and close an application without issuing input. Choose **Record a path** for a longer workflow. In Desktop select **Learn this path**, open a supervised session and inspect the controls. Actions issued here run immediately. Use **Finish & review** to complete the path. Windows offers a separate review before sharing. Leaving Desktop discards the unpublished map. A session expires after five idle minutes.

### Windows opening windows and review

A blocking WinForms dialog can outlast a button call. QA Buddy checks for an owned foreground dialog and never automatically resends an uncertain click. If Desktop pauses after a window change, focus the approved app and choose **Refresh controls**. Review the completed steps against the actual window. Interrupted recordings lose their map and preview, so start a fresh guest recording to publish a complete path. For a client that opens an external identity provider, see [Windows MSAL sign-in](authentication.md#windows-msal-sign-in).

Use the complete updated runner with the matching dashboard and API. The approved executable must start a new instance on the unlocked interactive desktop. Keep it in front. Discovery waits for stable, enabled content and can start with a blocking dialog. If several windows qualify, focus the intended window on the runner and choose its active number in QA Buddy. Titles and screenshots are omitted from this prompt. **Stop discovery** cancels the opening and reports cleanup. If cleanup is unverified, check the disposable desktop before retrying. Never close an unrelated window.

**Inspect opening window** issues no test action. A successful inspection closes the client and opens a five-minute preview. Check IDs, action labels, partial coverage and any change from the previous inventory. Choose **Share reviewed map** or **Discard**. A manager can remove a published observation from current coverage under **Windows inventories → Revoke inventory**. The audit history remains. Decision defaults are a separate control under **Decision memory**.

The Windows fingerprint covers machine, application path and version, backend, window class, control structure and stable IDs. Changing text, window position or a caption on a stable ID should not require relearning. A changed identity requires review. A failed step invalidates that recording's map. Repeated screens, partial views and actions with no verified destination cannot establish a new route. Use an independent assertion for the business result. An embedded browser, custom grid or toolbar can expose only part of the application. Test the underlying web workflow as its own approved target if needed.

The shared map merges equivalent control snapshots for the application. It stores action labels, IDs, structural metadata and transitions. It excludes raw screen images, text-field values and OCR output. Labels and IDs can themselves contain sensitive information. Normal test scripts and failure evidence have separate storage. A guest session means no QA Buddy profile was selected. Use a clean OS account because some clients sign in automatically.

The map measures recorded actions divided by discovered eligible actions. Unseen windows are outside that denominator. Local browser crawls measure reached routes separately. **Create a test from a mapped route** offers complete named-click paths. Add the intended outcome yourself. Steps involving typed data, image clicks or uncertain transitions need manual review.

### Decisions and live corrections

Write `choose Pickup / Delivery | see Ready` in a supported campaign. Local web, Electron and Windows agents support explicit choices. In Delivery enable **Human decisions and learning** to pause on ambiguous web clicks or missing Windows controls. Use **Ask AI** during a pause. Local mode recognizes a single listed label in guidance such as “Use Pickup for this store”. A configured language model can interpret more general guidance. Review the proposed choice, edit the reason and approve or abort. A suggestion alone has no authority to click.

A one-time exception does not change future runs. An eligible default requires a reason and a passing scenario. The scope includes the application, plan, role, lane, environment, step, preceding decisions and control identity. Windows reuse also requires unique stable automation IDs, an unchanged screen and eligible actions. Supervised steps always require approval. Choose **Ask again** to override a default or **Knowledge → Decision memory** to revoke it.

### Direct image interpretation

Set `PACK_VISION_MODEL` on the API server to a multimodal model name. The default is the OpenAI-compatible chat endpoint on loopback port 11434. Override `PACK_VISION_PORT` for another local port or set `PACK_VISION_URL` to an approved HTTPS chat completions URL. If needed set `PACK_VISION_KEY` privately. The endpoint must accept image data URLs and return a chat response. Restart the API after configuration.

**No Tesseract installation is needed for multimodal models.** The API sends PNG images directly. Optional `PACK_VISION_OCR=1` adds Tesseract text from the API host when available. Explicit `ocr Text` assertions still require Tesseract on the target runner. Named PNG template checks use neither OCR nor a model.

In Desktop, check the displayed destination and screenshot before selecting **Share this preview and interpret**. The model receives the current image, your question, structural controls, action labels and any supplemental OCR. A suggestion can be copied to the step editor. Recording it is a separate action.

### Explore a goal

In **Desktop**, choose a disposable guest target, check **Learn this path** and open the session. Expand **Explore a goal or navigate a reviewed path**. Verify the model destination and approve sharing for this route. The model receives the goal, images, control labels, action history, optional OCR and any task field names and destination. Images can show entered values. Use synthetic data only. In central mode, only Default Project inherits vision settings unless the administrator explicitly sets `PACK_VISION_SHARED=1` to share the same endpoint and credentials with additional projects and restarts the server.

- **Explore with AI** takes a goal such as “Find the scheduling calendar” with no predefined labels. It can take five navigation clicks, including Back to try a different path. It reads the resulting screen after the last click. The runner rechecks unique enabled controls before acting. Incomplete screens, ambiguous controls and unverified destinations require review. Visible shortcut hints are suggestions. Verify a documented shortcut before recording it.
- **Navigate approved labels only** restricts navigation to up to five exact labels supplied by QA. Without vision, only a single eligible action can advance. Stop after the current decision to prevent another AI discovery step. Check the destination and add an independent assertion.

### Run a supervised workflow

Describe the entire task and open **Perform a task with synthetic test data**. Confirm that the application uses a disposable environment with live downstream connections disabled. Provide each required field on its own line as `Field = value`. QA Buddy fills exact matches, including supported web dropdowns, and asks before each click or differently named field mapping. It never generates substitute test values. The runner checks that the screen still matches before applying an approval. The session allows up to 22 actions and two outcome checks.

On Windows, a custom control, grid or document can limit accessibility in one region of a window. If that is the only coverage issue, the supervised task can propose enabled fields and buttons outside those regions and outside application toolbars, menus and status bars. Each target needs a unique automation ID. Review every proposed action, including exact field matches. A truncated inventory, a depth limit, a foreign process subtree or an older runner without target metadata still blocks this exception. Check saved results independently, especially when a result grid is inaccessible.

Update the Windows agent, runner and API together for supervised tasks. The agent compares values locally and returns a random confirmation ID only while the field matches. Exact text is required except for a complete date entered in ISO (yyyy-MM-dd) or Windows short date format with a four-digit year. For those inputs the agent also accepts the same Gregorian date in a supported local display format, including a midnight time. A different day, a non-midnight time or an unrecognized format pauses the task for review. Inspect the field locally and retry without including values in a hint. Confirmation of an edit does not prove a record was saved.

After the first Windows task fill, the planner receives remaining field keys, verified keys and eligible controls without a new screenshot or OCR. It cannot repeat a verified fill. Use synthetic data throughout. Recorded scripts still contain the supplied values and optional video may show them.

| Goal | Example test fields | Destination | Expected visible result |
| --- | --- | --- | --- |
| Create a test patient, enter a test prescription and check the queue | `Patient = QA Example`<br>`Reference = QA-RX-1701` | Dispensing queue | QA-RX-1701 awaiting dispensing |
| Schedule a refrigerated truck | `Vehicle type = Refrigerated`<br>`Booking ID = QA-1701` | Dispatch schedule | QA-1701 scheduled |
| Check rejection of an unknown subscription | `Subscription = QA-MISSING-42` | Subscription lookup | Subscription not found |

Use labels and text from your application. Include a fresh record identifier and status together so an unrelated record cannot satisfy the check. For the third example select **I expect the application to reject this request**. Both visible checks must pass. A UI assertion cannot establish that a downstream service received a transaction. Add a configured outcome in Review for that check.

An unexpected missing record, unavailable resource or validation message stops the task. The report lists the affected step, quoted message and suggested interpretation. Review the evidence before treating an exception as a defect. A failed assertion, an incomplete task and a possible application failure are reported separately. Download the JSON report before starting another route or closing Desktop. **Finish & review** opens the recorded steps. Review the test and reset or replace test data before replay. The report does not open tracker issues.

## Verify transactions and downstream integrations

Set `PACK_OUTCOMES_FILE` to a private JSON file on the API host. Configure the database URL and optional API bearer token through environment variables. Keep both out of scripts and source control.

```json
[
  {
    "target": "app:billing",
    "name": "order-paid",
    "type": "postgres",
    "connectionEnv": "PACK_OUTCOME_BILLING",
    "query": "SELECT status = 'paid' AS ok FROM qa.order_status WHERE test_reference = $1"
  },
  {
    "target": "app:billing",
    "name": "shipment-ready",
    "type": "api",
    "url": "https://sandbox.example.org/qa/shipment",
    "tokenEnv": "PACK_OUTCOME_SHIPPING",
    "field": "ready",
    "equals": true
  }
]
```

Only trusted administrators should author adapter definitions. Use a read-only account with access to dedicated test views and safe functions. The PostgreSQL adapter binds the reference as a parameter in a read-only transaction and requires exactly one row with boolean `ok=true`. The API adapter sends GET with a `reference` query parameter, refuses redirects and compares a top-level JSON field using strict equality. Use a test endpoint that performs no writes. Neither check stores returned records in the report.

Choose **Review → Verify a business outcome** or write the checks directly.

```
see Submitted | outcome order-paid QA-42 | outcome shipment-ready QA-42
```

Use a fresh reference tied to the transaction. Managed fixtures can use `{{caseId}}`. A check reads the current state once. For eventually consistent systems, point the adapter at a readiness service or retest after processing. Connection failures and mismatched outcomes fail the check.

## Shared knowledge and optional management

For project-specific libraries, groups, Microsoft sign-in and an HTTPS endpoint, follow the [central server guide](central.md). The following file-based option shares one workspace.

Use the [team server](central.md) for project-scoped libraries and [outbound HTTPS](pairing.md) for remote runners. A single local API can also use a loopback tunnel. Back up the database and artifact directories. Earlier file-based learning journals are read when no shared record exists and imported on the next write. Concurrent journal revisions are checked before saving. Refresh if another engineer saved first.

Under **Knowledge → Contribute to shared knowledge**, attach a note to the app or a workflow. The handbook separates observed behavior, approved business rules, expected test outcomes and unverified team notes. Local names are self-reported.

Independent campaigns on separate runner endpoints run in parallel by default in [central mode](central.md). Standalone mode runs campaigns one at a time by default. Set `PACK_PARALLEL_RUNNERS=1` to enable parallel execution or `PACK_PARALLEL_RUNNERS=0` to disable it. Applications on the same endpoint share one slot. All local applications share one slot. Configure each physical desktop once. **Connections → Runner activity** shows active campaigns. Each campaign owns its decision tokens. A busy slot returns a conflict. Interactive recording and profile setup remain single-user operations.

For optional team permissions point `PACK_TEAM_FILE` at a private JSON file and supply distinct random secrets of at least 24 characters through the named environment variables.

```json
[
  {"name":"lead","role":"manager","tokenEnv":"PACK_MEMBER_LEAD"},
  {"name":"tester","role":"tester","tokenEnv":"PACK_MEMBER_TESTER"},
  {"name":"reviewer","role":"viewer","tokenEnv":"PACK_MEMBER_REVIEWER"}
]
```

The browser uses HTTP Basic authentication. Only use encrypted tunnels or local loopback. Access applies across the whole installation. Viewers can read reports, knowledge and evidence. Testers can contribute notes, record, run JSON campaigns and make one-time decisions. Managers control persistent approvals, authentication settings, protected retests, exceptions and publication. They also manage [setup checks](setup-wizard.md#check-this-computer), [runner pairing](pairing.md) and [backup and restore](maintenance.md). Team notes use the authenticated name. The Playwright reporter accepts `PACK_REPORTER_USER` and `PACK_REPORTER_TOKEN` for team installations. Without a team file, [activate the local owner](setup-wizard.md) and use that account for the dashboard and reporter.

### Continuous regression review

**Knowledge → Quality signals** combines approved requirements, campaign commit references, confirmed defects and supplied change or customer reports. Matching uses shared terms in workflow names and test steps. The five highest priorities appear first. Review the full regression traceability section for candidate workflows and evidence. A passing candidate alone does not establish coverage.

CI or an issue tracker integration can submit a JSON body to `POST /api/intelligence` over the private API connection, with tester credentials when team permissions are enabled. Use `source` equal to `change`, `requirement` or `defect`. Use a stable reference to update a signal. Include affected paths or feature terms without source code, personal information or credentials.

```json
{"target":"app:billing","action":"signal","source":"change","reference":"build-42","note":"src/Orders/RefundStatus.cs"}
```

## Optional Confluence Cloud publishing

Configure the following on the API host and restart. Leave these unset for local downloads only.

| Setting | Value |
| --- | --- |
| PACK_CONFLUENCE_SITE | Site origin such as `https://example.atlassian.net` |
| PACK_CONFLUENCE_SPACE | Numeric space ID |
| PACK_CONFLUENCE_EMAIL | Service account email |
| PACK_CONFLUENCE_TOKEN | Service account API token with access to create and update pages in that space |

Review the downloaded handbook and destination permissions first. Under **Knowledge → Confluence Cloud** approve sharing and publish a dedicated page. The API retains the returned page ID and version. Subsequent publishes use the [Confluence Cloud v2 page API](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) and skip unchanged content.

Automatic updates are a separate opt-in for each published application. While enabled, the API checks for changes every minute. New notes, observations, test labels and approved rules can be published automatically. Pause updates before collecting confidential data. Keep manual notes on another page. An update conflict or request failure pauses sync. Check the site, space, permissions and page version before retrying. If the first request times out, verify whether the page exists before another attempt. A changed destination requires administrative review of the saved link.
