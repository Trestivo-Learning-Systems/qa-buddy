# Self-hosted beta · 0.2.0-beta.5

[Report an issue and track a build](support.md) from the dashboard. Screenshots are optional. Updates remain manual.

QA Buddy defaults to one local owner and one active campaign at a time. [Team roles and parallel runners](learning.md#shared-knowledge-and-optional-management) are optional. Keep standalone services on loopback. Follow the [team server guide](central.md) for an HTTPS dashboard with separate project libraries and permissions. Use separate [test identities](authentication.md) for the applications you test.

## Changes to check when upgrading

- Existing libraries and history open in **Default Project** when you enable central mode. Review [account and role mapping](central.md#existing-identities) before inviting users.
- To use [outbound HTTPS](pairing.md#outbound-https-on-a-team-server), refresh the portable packages on the server and desktop. Existing SSH connections continue to work.
- Browser steps using `click` or `available` stop if two visible buttons or links have the same accessible name. Review affected scripts and give the intended control a unique name.
- OpenAI planning and advice use a shared completion limit of 1,500 tokens, including reasoning. Adjust `OPENAI_MAX_COMPLETION_TOKENS` if plans are cut short. Leave `OPENAI_REASONING_EFFORT` unset unless the configured model supports the chosen value.

## Install or upgrade

**New installation**. Follow the [first-run guide](setup-wizard.md) to start the launcher, replace the initial username and password, and run the local readiness checks. For a source development environment, see [manual startup](../README.md#manual-development-start). Use `npm run install:matrix` if you need Firefox and WebKit too.

**Upgrade an existing installation**

1. Finish campaigns, [check the release file and create a backup](maintenance.md). Preserve PostgreSQL, private configuration, data and evidence separately. Stop the old application before changing files.
2. [Stage the verified update](updates.md) in a separate folder. Preserve the existing database connection, volume, credentials and `PACK_AUTH_STATE_KEY`. Source releases exclude private settings, workspace data and [generated runner downloads](components.md#prepare-downloads-on-the-api-host).
3. Use the [start launcher](setup-wizard.md#start-and-stop). Sign in as usual or [change your username and password](setup-wizard.md#change-the-local-sign-in). If upgrading from a version without a local owner, [claim the workspace](setup-wizard.md#claim-the-local-workspace) once. Existing team accounts stay in effect. Check readiness and verify a saved test and run before resuming automation.
4. To roll back, stop the beta and restore the earlier application with its matching backup. Check saved campaigns again.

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

**Beta checks** uses a disposable hosted Linux runner with PostgreSQL. It exercises browser tests and dashboard workflows. The manual self-hosted workflow retains its separate interactive Windows job. Web shards each write a manifest and a report. The merge runner must have a local results API at port 4174. Set the repository secrets `PACK_REPORTER_USER` and `PACK_REPORTER_TOKEN` for a permitted reporter before dispatching the workflow. Missing, duplicated or inconsistent shard evidence, runner errors and mismatched receipts fail the merge. A rerun needs the full shard set from one attempt. Keep pipeline artifacts private and synthetic.

For local development use an isolated database and API. The Studio and beta smoke tests create demo history. Set `QA_BUDDY_TEST_USER` and `QA_BUDDY_TEST_PASSWORD` for its disposable local account. Set `PACK_DASHBOARD_URL` to that dashboard and `QA_BUDDY_DISPOSABLE=1` before `npm run test:beta`. Set `PACK_TEST_DATABASE_URL` for the PostgreSQL integration tests. `QA_BUDDY_TEST_BROWSERS=1` exercises all three browser launchers. `QA_BUDDY_BROWSERS=chromium,firefox,webkit` runs the bundled storefront matrix.

## Beta limits

Evidence is stored locally. With a single owner, approvals share one identity. Tracker updates are scoped to each campaign. Issue closure and deployment remain external. Visual comparison is pixel-based and expects stable guest screens. Accessibility checks are limited heuristics. The testing modes cover functional behavior and ordinary edge cases. Validate integrations with your own sandbox before using them for a release decision.

## Windows and UFT preview in beta.8

Update the dashboard, API and Windows runner together. For a supervised click with an uncertain result, select **Choose window** and identify the owned result window. QA Buddy checks the destination and expected reference without clicking again. A visible match does not prove persistence. Verify independently, stop the read-only session and start fresh.

In the migration center, expand **Import a UFT Windows test folder**. Select the synthetic CSV in [the sample](../tests/fixtures/uft), then select a folder containing one or more tests with Action0. Review the action order and source lines and export the plan. A ready scenario still requires a compatible Windows target and campaign approval.

- The entry point is Action0/Script.mts. Each selected project gets a separate action map. An action may use a literal project-relative folder name or an alias declared in the action folder’s ActionInfo or ActionInfo.xml file. Only Name, ActionName and LogicalName attributes on the ActionInfo or Action root count. Conflicting names block those aliases. QA Buddy reads the [Actions] section of .usr files next to each project’s Action0 folder. It resolves relative paths ending in Script.mts within that project. The preview and saved plans identify each mapping source and descriptor line. Missing, unsafe or conflicting targets block affected calls. If metadata is absent, enter one reviewed mapping per line before selecting the folder, such as `AuditPanel = Suite/Orchid/Action1` when choosing Suite. The preview clears these mappings after each selection, including failed imports. Place common actions in a top-level Shared folder outside the individual projects. A call such as `RunAction "Suite/Shared/Action2", oneIteration` or an explicit reviewed alias can reference it. Folder order never supplies a binding. Ambiguous, missing and cyclic references identify the source path and line. Each CSV row supplies a separate scenario. A single input can bind to Parameter("Input").
- A qualified name such as `Inspect [Library]` stays local when its .usr target is unique. Without a .usr mapping, a unique reviewed project-local alias also works. If a numbered action folder (such as Action3) has another distinct .usr name, qualified or plain, supply a reviewed mapping to an action under the selected folder’s top-level Shared directory. Neither the qualifier nor matching metadata approves a shared target. Explicit folder paths still resolve within the visible project and Shared folders, even when the folder name ends in brackets. For multiple inputs, verify the action’s declaration and enter the names in order, for example `Inspect [Library] = Suite/Shared/Panel | Item, Caption`. The first synthetic argument supplies `Parameter("Item")` and the second supplies `Parameter("Caption")`. All aliases for the same action share one input order. Invalid, duplicate or conflicting input names block only workflows calling that action. Use DataTable columns or forwarded parameters. Literal arguments and unsupported expressions block import of that workflow.
- Window calls can use up to eight literal levels in nested With blocks, dotted relative calls or qualified paths. A mapped root ID must match the pinned window before every operation, including outer clicks and fills. Single-window workflows without a root mapping retain the existing pin behavior. For a nested path, map every window (including the pinned root) and the control using literal AutomationId descriptions or the loaded XML export. Use the same root throughout the workflow, including called actions. Flat XML exports supply independent IDs. In hierarchical exports, each mapped object must belong to the full requested window path. Duplicate logical names are ambiguous even if only one object has an ID. For example, `@scope:desk/ledger/amount` requires the pinned window ID desk, a unique accessible child window ID ledger and a unique control ID amount inside it. A missing, ambiguous or inaccessible match stops execution. Scoped paths work only with click, fill, supported Windows Forms state operations and exact checkpoints on an updated Windows runner and agent. Transition targets and results cannot use scoped paths.
- Supported Windows operations include Click, edit Set and CheckProperty on name or acc_name for Win32 and Windows Forms controls. The target must expose the same unique AutomationId and UI Automation name. An exact-name assertion compares the full name on that control. Changing the sample expectation to QA-12 should fail against QA-123. The review distinguishes a missing final checkpoint from one that is unreachable because an earlier dependency failed.
- With a verified AutomationId, SwfComboBox.Select accepts an exact case-sensitive synthetic label and SwfCheckBox.Set accepts synthetic ON or OFF. Bind through DataTable or a reviewed action parameter. SwfRadioButton.Set takes no argument and selects the radio. Use standard non-editable WinForms dropdowns with at most 512 items. The provider must expose the complete list and current selection. Missing or duplicate matches (including native case-insensitive aliases), unsupported patterns and indeterminate checks block execution. Clearing a checked box requires a native two-state checkbox style. The agent refuses to clear owner-drawn or three-state styles, including standard WinForms controls whose style cannot establish the next state. Keep a separate final exact checkpoint.
- Windows Forms also supports SwfButton text and SwfTab selection. The agent reads the complete native button caption or the native header of the single selected tab. Button checks require system-rendered text push buttons (`FlatStyle.System`). Owner-drawn buttons (including the default `FlatStyle.Standard`) and icon or bitmap button styles are unsupported. The native selection and item count must agree with UI Automation. Use UIA3 for planned exact tab checks. UIA2 providers can omit required tab item properties. Remote tab plans require a runner that reports UIA3 and passes its readiness checks. Planning and migration check the authenticated status of paired and manually configured runners before accepting tab checks, including before manifest export. Reconnecting the tunnel alone does not restore readiness. Runners without backend information keep these checks in review. Live checks refuse unavailable evidence and identify the property. Set `"backend":"uia3"`, restart the runner and reconnect before retrying. QA Buddy never switches backends automatically. Tab checks require Windows to identify the target architecture through IsWow64Process2. A 32-bit agent cannot verify a 64-bit target. Accessible aliases cannot supply the caption, and owner-drawn tab headers are unsupported. Both checks are case-sensitive and require a unique, visible, enabled control. Missing selection state or an unverifiable native control fails the check.
- For these two properties, use a synthetic DataTable column or a reviewed action parameter. To replace a withheld literal, enter the exact source location and column (for example `Action1/Script.mts:4 = Caption`) in the optional bindings field before choosing the folder again. Bindings apply only to that import. Review every exported row.
- Use an explicit AutomationId or a referenced XML export with literal AutomationId properties. For a shared repository named Shared.tsr, put the export alongside it as Shared.tsr.xml. The sample illustrates the supported XML subset.
- Use synthetic identifiers, paths and data only. Generated steps and manifests contain the approved CSV values. Sign in separately using a verified test profile. No script, function library or embedded credential is executed. The importer blocks unsupported statements. It cannot infer hidden dependencies from binary test metadata, decode binary repositories or workbooks, or reconstruct arbitrary VBScript, custom checkpoints or iteration ranges.
