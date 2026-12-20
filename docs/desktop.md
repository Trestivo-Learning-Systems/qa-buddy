# Desktop automation

See [Dashboard clarification and optional Slack and Teams threads](issue-feedback.md) for help with an uncertain next step.

Use **Desktop** to inspect and record a workflow. Use **New campaign** to plan from documentation or initial app discovery. Both feed the same PostgreSQL history, issue reporting and [deployment verification loop](../README.md#test-until-fixed).

## First run without a desktop install

Start the [local stack](../README.md#start-locally). Open **Desktop**, choose Web in Chromium and the demo storefront. Open a session. Select Add to cart, then enter `see $13.75` as the next step. Record it and finish the session. Verify that the review editor contains:

```text
click Add to cart | see $13.75
```

Choose delivery and run with JSON. The recording performed those actions **live**; the campaign starts a fresh session to replay them. Guided recording records only commands issued in QA Buddy, not arbitrary keyboard or mouse activity. End each scenario with an assertion. Sessions expire after five idle minutes.

For signed-in applications, [configure an authentication profile](authentication.md). Choose one test identity when recording. Signed-in previews and failure reports omit screenshots.

## Configure applications

Create `data/apps.json` on the machine running the API, or set PACK_APPS_FILE to a private JSON file. Restart the API and refresh the dashboard. Use only entries appropriate to the host. The browser chooses IDs, not executable paths. The runner must trust the catalog and have access to the files. Keep IDs unique and stable: reusing an ID for another application can redirect an existing plan.

```json
[
  {"id":"catalog","label":"Staging catalog","kind":"web","path":"http://127.0.0.1:3000/","templates":{"save":"/absolute/templates/save.png"}},
  {"id":"editor","label":"Editor QA","kind":"electron","path":"/absolute/path/to/electron","args":["/absolute/path/to/test-app.cjs"]},
  {"id":"notes","label":"Notes sandbox","kind":"macos","path":"/Applications/NotesSandbox.app"},
  {"id":"billing","label":"Billing sandbox","kind":"windows","path":"C:\\QA\\Billing\\Billing.exe"}
]
```

- **Web:** existing PACK_TARGETS URLs still work. Use a catalog entry for named templates or a remote runner. Web sessions use Chromium and restrict requests to the target origin.
- **Electron:** supply an absolute path to a Playwright-compatible Electron executable, not a .app directory. On macOS, use the binary inside Contents/MacOS. For a development runtime, pass the app entry point in args. For packaged apps omit args unless needed. QA Buddy operates on the first renderer window. Test with a disposable profile, not a running personal instance.
- **macOS:** install the Swift command-line tools, then run `sh infra/macos/agent/build.sh` on the Mac. Grant the runner Accessibility access and, for screenshots and visual checks, Screen Recording. Quit the target first. See [macOS permissions and protocol](../infra/macos/README.md).
- **Windows:** for a remote session use the [portable Windows x64 runner](../tests/windows/README.md#portable-download). For a local source build install the .NET 8 SDK on an interactive Windows desktop. Follow the [Windows build and allowlist instructions](../tests/windows/README.md). Publish to artifacts/windows-agent. Set QA_BUDDY_DESKTOP_ALLOWLIST to the test app's folder and QA_BUDDY_DESKTOP_ARTIFACTS to a writable scratch folder before starting QA Buddy. The runner launches the agent; do not leave a separate agent console open.

Override the native helper location with an absolute `agent` path on an app entry, or QA_BUDDY_MACOS_AGENT / QA_BUDDY_WINDOWS_AGENT. Native paths identify the application itself; args are for Electron only. Use a dedicated unlocked test account with synthetic data. Launching a new process does not reset user preferences, files or backend state. A VM snapshot reset is a separate operator or CI action.

### Try the Electron demo

With a separate Electron runtime installed, add this entry to the catalog array. Replace both paths with absolute paths on the runner. The second path points to the sample in this repository.

```json
{"id":"flight-log","kind":"electron","label":"Flight log (demo)","path":"/absolute/path/to/electron","args":["/absolute/path/to/qa-buddy/tests/desktop/sample.cjs","--show"]}
```

Restart the API and refresh **Desktop**. Choose **Electron** and **Flight log (demo)**. Open a session, select **Save**, then record `see Saved`. If Tesseract is installed, record `ocr Saved` too. Finish and review the steps, choose JSON delivery and approve each step during replay. The window should start at **Ready** and change to **Saved**. Each launch uses a fresh temporary profile.

### Verify the saved result

Guided recordings use the application label as the campaign name unless you entered a custom name. To rename the campaign, go back to setup before running it. For the Flight log demo with OCR, check that the approved plan reads:

```text
click Save | see Saved | ocr Saved
```

With both coverage modes selected, expect **2 passed, 0 failed** in the first round. Refresh the results page to confirm the saved report still appears. Choose **Download JSON** and check the target (`app:flight-log`), approved steps and results. If only the OCR step fails, check Tesseract and its English language data on the runner.

## Execution and coverage

| Mode | Behavior |
| --- | --- |
| Unattended | Runs without confirmations. Chromium is headless. Native apps and Electron still need a working desktop. |
| Visible | Opens Chromium with a window or launches the desktop app normally. No step prompts. |
| Supervised | Open the campaign detail and approve each planned step. Rejecting or leaving a prompt for five minutes stops the run. Approval gates actions, not app launch. Web supervision uses the dashboard and a headless browser. |

Standard uses normal clicks. Adversarial uses keyboard activation on browser and macOS targets. The current Windows agent uses supported UI Automation patterns in both lanes. Chromium and Electron also test narrow rendering and horizontal overflow; native apps keep their existing window size. Use `edge:` for negative cases. Use exact control names from the snapshot, and prefer unique labels. Native assertions inspect the accessibility snapshot; Windows available checks require a unique enabled control. Older agents may only report presence. Reload applies only to web and Electron.

## OCR, images and evidence

For [multimodal vision and application learning](learning.md), send images directly without installing OCR. For explicit `ocr` assertions, install Tesseract and English language data on the machine running the target, then verify `tesseract --version`. No OCR service is needed. Save a distinctive small PNG crop at the target's screenshot scale and register its absolute path in templates. Match the display scaling and theme. Template matching searches the current screenshot for a close pixel match, with no resizing. A repeated pattern can pick the wrong control; prefer accessibility names.

```text
ocr Order summary
image save
click-image save | ocr Saved
```

Windows learning omits automatic screenshots, and Windows failures omit shared PNGs. On an explicit visual check, the agent asks the pinned window to render itself. Some applications cannot supply that image. A Windows image click requires exactly one enabled accessible button under the match. No coordinate or keyboard fallback is sent. For other surfaces, screenshots cover the app window or browser viewport and failed steps attempt a PNG capture under data/evidence on the API host. The journal and run details link to the image. Trackers and webhooks receive failure text and references, not PNG bytes. Remove old images separately from database backups; screenshots can include sensitive content. Only use trusted local accounts and sandbox data.

## Windows controls and verified transitions

In **Desktop → Inspect a Windows control**, enter an exact visible name or `@id:AutomationId`. This read-only check reports the enabled state, control type and UI Automation patterns, even if the first 200 controls omit the target. It uses the pinned foreground window. Ambiguous names, password fields and controls in another process are unavailable. Seeing a label does not mean it can be invoked. For an ordinary button use `click`. For a custom label with no activation pattern, check the application's documented shortcut.

The following is a synthetic example. Replace all selectors and the key with those for the approved test app.

```text
shortcut F8 -> @id:OrdersPanel | activate-fill @id:SearchInput = QA123 | submit @id:SearchButton -> @id:ResultsPanel | see Results loaded
```

- `shortcut` accepts a single F1 through F12 key. It addresses the focused control in the approved foreground window. No modifier combinations, global keystrokes or inferred shortcuts are used. A protected subtree or unreadable launcher state prevents the runner from verifying the destination. If this happens before dispatch, the key stays unsent. If it happens afterward, inspect the result without repeating the key.
- `activate-fill` first clicks an unobscured, writable WinForms text edit and then checks that the value was retained. The native uppercase-only style converts the requested text to uppercase before the exact read-back check. Use it for placeholder behavior that ordinary `fill` cannot trigger. Use synthetic values only.
- `submit` invokes one enabled button. Both `submit` and `shortcut` require the target after `->` to be absent initially and then uniquely visible in the approved window or a verified modal with at most one intermediate owner on two consecutive checks. A scan started within five seconds can finish later and get a second pass. The runner accepts results within 15 seconds of dispatch and 22 seconds of starting the operation. Desktop reports scan count and traversal time. Use a panel ID or a new label, then finish with an independent assertion.
- An uncertain outcome stops the step. A [destination status](authentication.md#windows-owner-diagnostics) distinguishes an observed but unverified result from a missing or inconclusive result. Review the actual state before refreshing or restarting. No automatic retry is made. A fresh campaign could repeat earlier steps, so reset the fixture first.

### Switching windows during a recording

Explore records `shortcut owned F8 -> @id:OrdersPanel` when it verifies a second enabled window. Ordinary `shortcut` steps still pause for explicit selection if a second enabled window appears. Guest replay of the owned form requires that it is the sole addition, directly owned by the original window, and the foreground focus and unique destination remain stable across two scans. Other window changes require review. In **Desktop**, select **Choose window** to list only numbers and foreground status for the launched process. Bring the destination to the front on Windows. Refresh the list with **Choose window** and select its in-front number within 60 seconds. If windows open or close, or focus changes, refresh the choices. An authenticated session verifies the chosen window’s identity twice before showing controls. A form without a marker must meet the [owner checks](authentication.md#windows-msal-sign-in).

Inspect the result before continuing. Listing windows stops map learning and clears the old preview. A window choice is supervised and cannot be replayed automatically. An unconfirmed shortcut or submit is omitted from the recorded steps. Review the resulting plan before reuse.

## Remote runner or dedicated VM

**Portable runners.** In **Connections → Downloads**, choose Windows x64 or Apple silicon macOS. Verify the checksum, extract the whole folder and follow README.txt. Use [Remote runners](pairing.md) to register the application, generate a code and verify the connection. Windows defaults to UIA3. Choose UIA2 for a legacy client. Keep the test desktop unlocked. See [dialog discovery, Stop and review](learning.md#windows-opening-windows-and-review).

When a Windows client launches the system browser, use [Windows MSAL sign-in](authentication.md#windows-msal-sign-in). Update the dashboard, API and full Windows runner together. After a dialog closes, Desktop may ask you to focus the native window and **Refresh controls**. Check what changed before repeating any action.

For [outbound HTTPS](pairing.md#outbound-https-on-a-team-server), the runner initiates the connection to the central dashboard and requires no incoming desktop port. A source runner can also use this mode with one approved application.

**Source-based setup for a loopback tunnel and custom catalogs**

1. Install the project and runtime dependencies on the target machine. No PostgreSQL service is needed there. Set up an appropriate local catalog as above. For example, the VM might contain just the billing entry.
2. Generate a long random secret, e.g. `openssl rand -hex 32`. Set PACK_RUNNER_TOKEN on the runner and the same value in PACK_RUNNER_BILLING on the API. Never commit either value. Start `npm run runner` in the logged-in session. The service listens on 127.0.0.1:4180; override PACK_RUNNER_PORT if needed.
3. On the API host, forward a loopback port through an authenticated tunnel. For example: `ssh -N -L 127.0.0.1:4181:127.0.0.1:4180 qa@windows-vm`. The agent runs in the desktop session, not a service started by SSH.
4. Add this entry to the **API** catalog. Match the runner's id and kind. If the remote entry has templates, list their names here as an array, not paths.

```json
[
  {"id":"billing","label":"Billing QA","kind":"windows","runner":"Windows VM","endpoint":"http://127.0.0.1:4181","tokenEnv":"PACK_RUNNER_BILLING"}
]
```

5. Restart the API. Select the labelled VM target in the dashboard. Opening a session verifies the tunnel and credentials. The API sends only the target ID, mode and validated commands. The remote worker resolves paths locally. One session runs at a time; abandoned remote sessions expire after six minutes. Use distinct IDs and ports for other hosts.

**Troubleshooting:** For a missing target, check the catalog on both hosts and restart. For a rejected connection, check the token, port and tunnel. If controls are missing, inspect the live snapshot, check permissions and window focus, or use OCR. If an agent cannot launch, check the executable path, matching operating system and available desktop session. Retry only after confirming the previous session has ended.

## Verification

Run `npm run test:unit` with Chromium installed for synthetic browser and remote-runner checks. To include the disposable Electron example, set QA_BUDDY_TEST_ELECTRON to an installed Electron runtime executable and QA_BUDDY_TEST_OCR=1 for its Tesseract check. The sample uses a hidden window. Electron, Tesseract and the OS-specific helpers are not shipped as binaries in the repository.

### Approved navigation shortcuts

Explore with AI can offer a Windows function key for operator confirmation. Configure only documented, read-only navigation commands on the API host. Review the binding in the target application first. The configured shortcut list is empty by default.

```sh
PACK_WINDOWS_SHORTCUTS='{"app:sample":[{"key":"F8","label":"Orders","binding":"@id:OrdersTab","expected":"@id:OrdersPanel"}]}'
```

Use the exact target ID, a unique F1 through F12 key, a short purpose and a distinct destination selector. When UI Automation exposes an accelerator, set `binding` to its exact source selector. When it exposes none, omit `binding` and use an independently approved application map. A conflicting or disabled binding blocks the key. Restart the API after configuration and update both runner and agent.

For a search with no matching navigation control, Explore can also use the current approved knowledge plan for that target. A reviewed scenario must start with an explicit shortcut to a panel ID immediately followed by a fill or activate-fill on a distinct input ID matching the requested destination. Explore shows the version, line, panel and input. Conflicting mappings and keys used in edge or profile scenarios are excluded. Sending a text correction instead of selecting a proposed control removes that proposal from subsequent choices on the same screen. Toolbar descriptions and key hints alone cannot authorize a key. A conflicting tooltip or a disabled control advertising the same key blocks that shortcut, including on small windows without a toolbar.

Read-only browsing can finish on visible page evidence. For search and lookup goals, qualifiers, region codes and workflow numbers must agree in order with the requested destination. Explore holds intermediate menu clicks until a newly visible, enabled input verifies the requested search. For clicks and configured shortcuts, the input name or ID must identify a search, lookup, find or query field. On dense screens the Windows agent checks up to 256 additional edit names and IDs beyond the first 200 controls. The edit inventory must agree across both destination inspections. If the earlier edit list is incomplete, Explore cannot confirm a new field by click or configured key. Both panel and edit IDs must match the goal for a reviewed shortcut. A live binding must be unique, enabled and consistent with the reviewed action. If only a menu label or an unrelated field is visible, inspect the screen and clarify the destination.

In Desktop, verify that the hint and destination match the focused window. Select the shortcut and confirm **Send once**. The model cannot send a key. The runner rechecks the window, modal state, focus, binding and destination absence. It requires two matching destination scans and a stable screen before recording the step. Both final inspections recheck focus and uniqueness across the visible tree, including controls beyond the first 200. Configured shortcuts require a visible change. Knowledge shortcuts require an agent that verifies the input was absent before dispatch. A final scan must find the panel and unique enabled edit together. The edit’s accessible name must agree with its ID and the goal. A menu or a further focus change stops recording. Explore stops before entering data. A secondary window must be a verified foreground destination of the launched process. A modeless window must be the only addition and directly owned by the original window. Explore reports scan counts and timing, foreground ownership and focus changes without window titles or handles. Older agents that report only scan counts cannot confirm a shortcut. If a final inspection fails, Explore retains scan timing and reports the latest foreground and focus when available. An uncertain result ends learning and leaves the recording read-only. Use **Choose window** to check for the expected control, then **Finish & review**. Inspection cannot record a step or send the key again.

For custom navigation controls, inspect the route notices. Index omissions count items the Windows agent did not expose, including ambiguous IDs, disabled controls, data regions and missing Invoke patterns. Filter rejections count exposed controls that failed safety, label, uniqueness or history checks. Counts omit screen text. Verified custom controls require dashboard confirmation. Image coordinates alone cannot authorize a click.

### Opt-in discovery in a disposable Windows sandbox

The runner can recognize a narrow class of keyboard-driven custom menus. This is off by default. Set `QA_BUDDY_SANDBOX_MENUS` on the Windows runner to the full path of one approved disposable executable. Restart the runner. Use only with synthetic data, no live downstream connections and reviewed navigation semantics. This authorizes unmodified function keys for navigation in that executable. Leave it unset for supervised shortcuts.

The runner reads labeled child panes under a named menu. A group with a distinct ID and function-key label can expand, followed by a newly visible search, find or browse item. The model can select an indexed control only. It cannot supply a key, coordinates or a destination. The runner rechecks the menu stamp and foreground focus before each key. A search window must be the sole active direct child of the original window. A changed or ambiguous result stops exploration.

An additional opt-in, `QA_BUDDY_SANDBOX_BLANK_FORMS`, must equal the same executable path. Set it only after independently verifying that all eligible search-window Add… and New… buttons open unsaved editors with no writes. The labels alone cannot establish that behavior. Ask to open a blank form and stop before saving. Discovery requires a unique enabled ellipsis button in the owned search window. It ends when the editor replaces that window. Verify the fields before treating the result as a pass. This feature does not authorize submitting a form. Unset both variables and restart to disable.
