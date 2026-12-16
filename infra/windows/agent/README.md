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
{"op":"enter","name":"Search"}
{"op":"screenshot","path":"C:\\build\\artifacts\\desktop-evidence\\after-search.png"}
{"op":"close"}
```

Use `"backend":"uia2"` in the local Windows app catalog entry or launch message for a legacy client. The default is `uia3`. Republish the helper and restart the runner when upgrading.

`snapshot` reads the launched process’s foreground window, including same-process dialogs, and returns `text`, backend, window identity, truncation state and up to 200 visible controls with name, role, controlType, automationId, enabled and selector. Password controls are omitted. Ambiguous names need unique IDs. Activation uses Invoke, SelectionItem, Toggle or ExpandCollapse. Unsupported controls need review. Roles are
`button`, `input`, or `text`. `point` clicks relative to the launched window and
is bounded by its current rectangle. The agent has no global keyboard or mouse
event recording capability. Input, point clicks and screenshots require the
launched application to be the active foreground process. `fill` uses UIA's
value pattern only and refuses password controls; it never simulates arbitrary
typing.

The agent rejects unknown commands, non-absolute executable paths, paths outside
`QA_BUDDY_DESKTOP_ALLOWLIST`, duplicate names, and screenshot paths outside
`QA_BUDDY_DESKTOP_ARTIFACTS`.
