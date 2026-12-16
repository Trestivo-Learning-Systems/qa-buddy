# Windows desktop lane

QA Buddy can test a native Windows application through the local
`QABuddy.DesktopAgent`. The agent uses FlaUI with UI Automation 3 or 2 and only interacts
with the application process it launches. This is a runner component, not a
cloud service and not an HTTP listener.

## Portable download

For a native Windows target, open **Connections → Downloads → Download Windows runner**. The ZIP is a portable x64 package. It includes a private Node.js runtime, a single-file .NET 10 FlaUI agent, runner modules, licenses, README.txt and Start Runner.cmd. Standard UI Automation needs no additional software on the VM. Optional OCR needs Tesseract on PATH. Browser and Electron workflows use the separate source-based runner.

1. Verify the ZIP with `Get-FileHash .\qa-buddy-windows-x64.zip` against the trusted build checksum. Extract it into a new private folder on the interactive Windows desktop. The local build is unsigned. The checksum detects changes to the archive but does not authenticate the publisher.
2. Follow [one-time pairing](../../docs/pairing.md). Open an authenticated tunnel on the API host. Under **Connections → Remote runners**, select **Windows app**, enter the app ID and tunnel endpoint and generate a code. On the Windows desktop, open **Start Runner.cmd**, supply the same app ID, full test EXE path, UI Automation backend and pairing code. Choose **Verify and connect** within ten minutes. Use a standard account and a dedicated product directory because the EXE’s parent folder becomes the allowlist. [Manual token and catalog configuration](../../docs/desktop.md#remote-runner-or-dedicated-vm) is also available.
3. Keep the console open. Use Ctrl+C to stop it. The runner listens on Windows loopback port 4180. The helper uses local pipes. No firewall change or Windows service is needed. Run `.\node.exe launcher.mjs --check` in PowerShell to check the helper without launching an application.
4. To update, stop the old console and extract the new verified ZIP into another folder. Keep the old folder until the new connection works.

### Prepare a download on the API host

From the repository root, install dependencies with `npm ci` and use a .NET 10 SDK. Run `npm run package:windows` on a trusted build machine with access to NuGet and nodejs.org. The script verifies the pinned Node.js ZIP, cross-publishes the helper, and packages only the listed runner files. Run `npm run test:windows-package` to check the ZIP and start the isolated runner with synthetic configuration. On non-Windows hosts this uses the host Node.js and does not run the Windows executables.

Keep `artifacts/downloads/qa-buddy-windows-x64.zip` and the adjacent `.zip.sha256` file together on the API host. Copy both if building elsewhere. These generated files are outside Git. Rebuild after runner or dependency changes. Connections checks the archive each time it opens and the API verifies it again before downloading. Existing team sign-in applies. Never put credentials, screenshots or runner configuration into the ZIP. Transfer it through a trusted channel to the Windows machine. The dashboard stays on loopback.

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
```

The test publishes its own client and restricts the agent process to that directory. It checks password exclusion, duplicate labels, disabled buttons, a synthetic text field and activation by AutomationId. It also runs in the manually dispatched Windows lane. Review [the learning guide](../../docs/learning.md) for shared maps, direct image interpretation and decision memory.
