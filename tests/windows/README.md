# Windows desktop lane

QA Buddy can test a native Windows application through the local
`QABuddy.DesktopAgent`. The agent uses FlaUI with UI Automation 3 or 2 and only interacts
with the application process it launches. This is a runner component, not a
cloud service and not an HTTP listener.

## What runs where

| Component | Location |
| --- | --- |
| QA Buddy API, dashboard and PostgreSQL | Any supported host |
| Desktop agent and native application | Unlocked Windows interactive session |
| Agent JSON input/output | Runner process pipes only |
| Screenshots | Configured local artifact directory |

Run desktop automation on a dedicated Windows 11 VM or physical runner. A
Windows service runs in Session 0 and cannot reliably see the interactive
desktop. Start the GitHub Actions runner at user logon, keep the screen
unlocked, reset the VM snapshot between jobs, and never run desktop workflows
for untrusted pull requests.

## Build the agent

```powershell
dotnet publish .\infra\windows\agent\QABuddy.DesktopAgent.csproj `
  -c Release -r win-x64 --self-contained false -o .\artifacts\windows-agent
```

Before starting it, allowlist the specific product installation folder and an
artifact directory. Do not set the application allowlist to `C:\`, `Windows`,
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
