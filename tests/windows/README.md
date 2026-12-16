# Windows desktop lane

QA Buddy can test a native Windows application through the local
`QABuddy.DesktopAgent`. The agent uses FlaUI with UI Automation 3 or 2 and only interacts
with the application process it launches. This is a runner component, not a
cloud service and not an HTTP listener.

## Portable download

For a native Windows target, open **Connections → Downloads → Download Windows runner**. The ZIP is a portable x64 package. It includes a private Node.js runtime, a single-file .NET 10 FlaUI agent, runner modules, licenses, README.txt and Start Runner.cmd. Standard UI Automation needs no additional software on the VM. Optional OCR needs Tesseract on PATH. Browser and Electron workflows use the separate source-based runner.

1. Verify the ZIP with `Get-FileHash .\qa-buddy-windows-x64.zip` against the trusted build checksum. Extract it into a new private folder on the interactive Windows desktop. The local build is unsigned. The checksum detects changes to the archive but does not authenticate the publisher.
2. Follow [one-time pairing](../../docs/pairing.md). For a team server choose **Outbound HTTPS**, enter its address in the runner and pair with the one-time code. For a local connection open an authenticated tunnel on the API host. Under **Connections → Remote runners**, select **Windows app**, enter the app ID and tunnel endpoint and generate a code. On the Windows desktop, open **Start Runner.cmd**, supply the same app ID, full test EXE path, UI Automation backend and pairing code. Choose **Verify and connect** within ten minutes. Use a standard account and a dedicated product directory because the EXE’s parent folder becomes the allowlist. [Manual token and catalog configuration](../../docs/desktop.md#remote-runner-or-dedicated-vm) is also available.
3. Keep the console open. Use Ctrl+C to stop it. Tunnel mode listens on Windows loopback port 4180. Outbound HTTPS uses no inbound port. The helper uses local pipes. No firewall change or Windows service is needed. Run `.\node.exe launcher.mjs --check` in PowerShell to check the helper without launching an application.
4. To update, stop the old console and extract the new verified ZIP into another folder. Keep the old folder until the new connection works.

### Prepare a download on the API host

From the repository root, install dependencies with `npm ci` and use a .NET 10 SDK. Run `npm run package:windows` on a trusted build machine with access to NuGet and nodejs.org. The script verifies the pinned Node.js ZIP, cross-publishes the helper, and packages only the listed runner files. Run `npm run test:windows-package` to check the ZIP and start the isolated runner with synthetic configuration. On non-Windows hosts this uses the host Node.js and does not run the Windows executables.

Keep `artifacts/downloads/qa-buddy-windows-x64.zip` and the adjacent `.zip.sha256` file together on the API host. Copy both if building elsewhere. These generated files are outside Git. Rebuild after runner or dependency changes. Connections checks the archive each time it opens and the API verifies it again before downloading. Existing team sign-in applies. Never put credentials, screenshots or runner configuration into the ZIP. Transfer it through a trusted channel to the Windows machine. Local mode keeps the dashboard on loopback. Team deployments can select the HTTPS listen addresses.

## What runs where

| Component | Location |
| --- | --- |
| QA Buddy API, dashboard and PostgreSQL | Any supported host |
| Desktop agent and native application | Unlocked Windows interactive session |
| Agent JSON input/output | Runner process pipes only |
| Screenshots | Configured local artifact directory |

Run desktop automation on a dedicated Windows 11 VM or physical runner. A
Windows service runs in Session 0 and cannot reliably see the interactive
desktop. For CI only, start the GitHub Actions runner at user logon, keep the screen
unlocked, reset the VM snapshot between jobs, and never run desktop workflows
for untrusted pull requests.

## Build the agent

```powershell
dotnet publish .\infra\windows\agent\QABuddy.DesktopAgent.csproj `
  -c Release -r win-x64 --self-contained false -o .\artifacts\windows-agent
```

Before starting it, allowlist the specific product installation folder and an
artifact directory. Do not set the application allowlist to `C:`, `Windows`,
or `Program Files`.

```powershell
$env:QA_BUDDY_DESKTOP_ALLOWLIST = 'C:\Program Files\Contoso'
$env:QA_BUDDY_DESKTOP_ARTIFACTS = "$PWD\artifacts\desktop-evidence"
.\artifacts\windows-agent\QABuddy.DesktopAgent.exe
```

See [the full protocol](../../infra/windows/agent/README.md). A campaign runner
starts this executable as a child process, submits JSON lines and collects the
resulting snapshots, screenshots and errors into the normal QA Buddy report.

## Minimal contract check

After publishing the agent, run the pipe-only check. It does not launch an app
or touch the desktop.

```powershell
.\tests\windows\agent-contract.ps1 -AgentPath .\artifacts\windows-agent\QABuddy.DesktopAgent.exe
```

## Interactive legacy client check

On a dedicated interactive test desktop run the disposable WinForms fixture against both backends.

```powershell
.\tests\windows\learning.ps1 -AgentPath .\artifacts\windows-agent\QABuddy.DesktopAgent.exe
.\tests\windows\discovery.ps1 -AgentPath .\artifacts\windows-agent\QABuddy.DesktopAgent.exe
```

The test publishes its own client and restricts the agent process to that directory. It checks password exclusion, duplicate labels, disabled buttons, a synthetic text field and activation by AutomationId. It also runs in the manually dispatched Windows lane. Review [the learning guide](../../docs/learning.md) for shared maps, direct image interpretation and decision memory.

The second script uses the fixture built by the first. Run both against the source build and the extracted portable agent. It keeps same-title WinForms and WPF decoys open, compares two modal-first and two ordinary WPF launches per backend, checks delayed controls, missing IDs, ambiguous windows, Cancel, early close and helper crash cleanup. The portable and source builds share the same pipe contract.

### Paired retest

On the interactive Windows machine use Node 22, the source checkout with dependencies installed, the two fixture commands above and a disposable PostgreSQL test database. Set `PACK_TEST_DATABASE_URL` privately. The test uses a temporary schema and a loopback pairing.

```powershell
$env:QA_BUDDY_TEST_WINDOWS_AGENT = (Resolve-Path .\artifacts\windows-agent\QABuddy.DesktopAgent.exe).Path
$env:QA_BUDDY_TEST_WINDOWS_FIXTURE = (Resolve-Path .\artifacts\windows-fixture\Fixture.exe).Path
node --test apps/api/windows-inspection.test.mjs
```

Confirm the test ran without a skip. Repeat with the extracted portable agent. On Unix the paired checks run the same services against a synthetic pipe peer. They exercise damaged responses, stop, selection, approval, drift, revocation and retry. They cannot verify Windows UI Automation.

For the real client start with an empty project, synthetic data and no credentials entered. Compare two direct inspections and two **Knowledge → Inspect opening window** attempts per backend on the same package. Repeat with a WPF control application, another instance and an unrelated same-title window. Verify that only the expected marker appears, counters stay unchanged, the disposable process closes and a second attempt succeeds. Confirm that Stop works during launch. Switch focus, lock the desktop, disconnect RDP, replace a window and try a launcher handoff in separate trials. Verify that input and capture stop until a fresh authorized view is available. In Desktop record a harmless open and Cancel. Review before sharing, relaunch with a changed caption, remove a stable ID and revoke the learned choice.

Record the package hash, backend, mode, operation and sequence, expected and observed window role, elapsed time, candidate count, action count, cleanup, map status and retry. Keep raw protocol, screenshots, titles, user data and credentials out of the report.
