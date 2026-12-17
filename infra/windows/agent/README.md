# QA Buddy Windows desktop agent

This runner is a local, opt-in bridge to Windows UI Automation. It reads one JSON
command from standard input and emits one camel-case JSON response on standard output. It
does not expose an HTTP port, collect global keyboard events, inspect applications
it did not launch, or retain credentials.

## Build and start on an interactive Windows desktop

Install the .NET 8 SDK, then build from the repository root:

```powershell
dotnet publish .\infra\windows\agent\QABuddy.DesktopAgent.csproj -c Release -r win-x64 --self-contained false -o .\artifacts\windows-agent
$env:QA_BUDDY_DESKTOP_ALLOWLIST = 'C:\Program Files\Contoso'
$env:QA_BUDDY_DESKTOP_ARTIFACTS = "$PWD\artifacts\desktop-evidence"
.\artifacts\windows-agent\QABuddy.DesktopAgent.exe
```

The default published executable is `QABuddy.DesktopAgent.exe`. There is no
default screenshot directory: set `QA_BUDDY_DESKTOP_ARTIFACTS` to an explicit,
dedicated directory before issuing `screenshot`.

Run this in an unlocked, interactive user session. A Windows service runs in
Session 0 and cannot reliably access application UI. Do not allowlist `C:\` or
system directories. Use a dedicated VM and test account.

## Protocol

Every request has an `op`; fields are camel-case JSON. Control names must match
the visible UI Automation name exactly or use a unique `@id:AutomationId` selector. Call `snapshot` before interacting.

```json
{"op":"launch","path":"C:\\Program Files\\Contoso\\Contoso.exe"}
{"op":"snapshot"}
{"op":"click","name":"Sign in"}
{"op":"fill","name":"Search","value":"sample record"}
{"op":"screenshot","path":"C:\\build\\artifacts\\desktop-evidence\\after-search.png"}
{"op":"close"}
```

Use `"backend":"uia2"` in the local Windows app catalog entry or launch message for a legacy client. The default is `uia3`. Republish the helper and restart the runner when upgrading.

The runner tags every command with an increasing `requestId`. The helper echoes that number and `op`. Direct untagged commands remain available for diagnostics. Use one UTF-8 JSON object per line. A damaged or mismatched reply invalidates the entire session. Child output is drained separately. Only the protocol writer can send managed responses to stdout.

A direct launch waits up to 12 seconds for a stable usable window. The runner provides an outer 25-second call timeout for stuck providers. For interruptible discovery send `poll: true` on launch, then repeat `discover` until `pending` is false. If the reply offers numbered windows, focus one of them on the guest and send its active number in `choice`. Choices expire after 60 seconds from launch. A changed or foreign window cannot be selected by title. Send `close` to stop. The agent retains a handle to its disposable process and assigns it to a kill-on-close job. Descendants are excluded. An unverified cleanup result requires a desktop check.

`snapshot` establishes a fresh view of an eligible foreground window. `inspect` checks the pinned view without changing the selected handle. Responses include backend, elapsed time, candidate count, cleanup status, structural identity, session-local window token and up to 200 visible controls. Password controls and foreign subtrees are excluded. Prefer unique AutomationIds. Partial coverage marks inaccessible or custom areas. Do not infer embedded application state from the host shell.

For incomplete inventories, pinned inspections report coverage reasons and may return up to 512 enabled navigation candidates. The agent checks selector uniqueness across the full visible inventory and excludes grid and document subtrees from these candidates. A custom control needs an enabled Invoke pattern, unique AutomationId and an unambiguous name when present. The API requires operator review before invoking custom controls or icons identified by their navigation ID. The agent reads the selected element again before activation. Counts in navigationExcluded identify omitted controls without logging screen content. Foreign subtrees and depth limits block automatic exploration. The API filters unsafe actions and checks a second pinned inspection after model advice. The native `navigate` command rescans and requires the same window, inventory and candidate fingerprint before activating the exact selector. Update the API, runner and agent together. Older agents without this fingerprint leave incomplete windows in review mode.

`identity` checks a runner-local exact label against visible controls before the 200-control display limit. It returns match and coverage flags plus window metadata. Initial sign-in requires a single eligible foreground window. The agent validates its cookie again after enumeration. A pinned check must match the previous view. Browser handoffs require two matching reads of the same window. See [Windows MSAL sign-in](../../../docs/authentication.md#windows-msal-sign-in).

Use `lookup` with an exact `name` or `@id:` selector for a read-only `detail` containing the control type, enabled flag and supported UIA pattern names. `contains` checks visible name substrings beyond the preview limit. Both revalidate the pinned view. Neither returns the expanded tree or edit values.

`exploreShortcut` checks the pinned focus, window and accelerator fingerprint supplied in `value` and any configured UIA binding in `marker`. It refuses conflicting bindings, multiple windows and owned dialogs before dispatch. See [approved shortcut maps](../../../docs/desktop.md#approved-navigation-shortcuts).

`shortcut` takes a function key in `name` and a required new selector in `expected`. It addresses the verified focused HWND with a key down and up. `submit` takes a single invokable button and the same expected-selector contract. Both reject unselected multiple windows and already visible results, then repeat observation only. Successful replies include `scans` and `scanMs`. A foreground modal can show the result when it has a disabled direct owner or one additional disabled intermediate form in the verified chain. `activate-fill` is an explicit WinForms edit click and value operation with ownership, focus and value checks. See [Windows controls and verified transitions](../../../docs/desktop.md#windows-controls-and-verified-transitions).

After launch, use `openSession(app, { execution: 'supervised', profile })` for an authenticated manual inspection. Omit `profile` for a guest. Call `await session.windows()` to list opaque numbers and active status only. Ask the operator to focus and select a window. Call `await session.selectWindow(number)` within 60 seconds, then `await session.snapshot(true)`. A list invalidates the old selection. Each number is single-use. Window membership, process cookies, foreground state and any required identity are rechecked. No input is replayed. Read [modal owner requirements](../../../docs/authentication.md#windows-msal-sign-in) before testing a protected workflow.

For an unconfirmed transition, read `destinationStatus` on the error. An `observed` result still fails verification. The other values are `notObserved` and `unknown`. The runner propagates only the category with the fixed identity failure. If the only blocker is a hidden or minimized intermediate, a single read-only check can compare the expected control in the sole foreground dialog. The same owner path must be verified before and after. This check cannot establish a pin, return control contents or send input. A result confirmed twice before a failed post-action identity check also reports `observed`.

For an enabled WinForms button with a verified child handle, the helper bounds the button message to 800 ms. After a message timeout, a verified submit can continue read-only confirmation of the expected result. The runner never resends the input. An uncertain result invalidates the pin. Inspect the new view before any further input. On a focus mismatch the caller can refresh after returning to the approved app.

The native identity reply includes `identityReason`. Successful reads report `matched`, `ownerMatched` or `chainMatched`. Failed reads distinguish `missing`, `ambiguous`, `expired`, `ownerMissing`, `ownerAmbiguous`, `ownerExpired`, `ownerSet`, `ownerLink`, `ownerChanged`, `ownerState`, `ownerHidden`, `ownerThread` and `ownerProcess`. Earlier runners returned `ownerLink` and `ownerHidden`. Current runners resolve the link to `ownerAbsent` or `ownerDifferent`, and visibility to `rootHidden`, `rootMinimized`, `intermediateHidden` or `intermediateMinimized`. For a modal with an intermediate owner, `intermediateOwnerAbsent` and `intermediateOwnerDifferent` identify a missing or different link back to the verified original. Either takes precedence over intermediate visibility and prevents a destination read. The runner exposes the code as `identityReason` on authentication and owner-check errors, including a submit whose outcome remains unconfirmed. See [Windows owner diagnostics](../../../docs/authentication.md#windows-owner-diagnostics). A supervised modeless child may use a fresh reading of its twice-verified direct owner. A foreground modal can have one disabled intermediate form. A matching process or title alone never establishes the link.

For other supported controls, `click` uses Invoke, SelectionItem, Toggle or ExpandCollapse. `fill` requires a non-password Value pattern. `point` requires one enabled accessible button in the window at the given coordinates. `screenshot` uses window rendering without a desktop fallback. Global mouse clicks and simulated Return are unsupported. Restore foreground focus on the active, unlocked desktop and request a fresh snapshot after any mismatch.

The agent rejects unknown commands, non-absolute executable paths, paths outside
`QA_BUDDY_DESKTOP_ALLOWLIST`, duplicate names, and screenshot paths outside
`QA_BUDDY_DESKTOP_ARTIFACTS`.
