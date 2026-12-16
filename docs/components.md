# Component downloads

Open **Connections → Downloads** on the QA Buddy host. Download the package for the machine that will run the test application. The portable runners include their own runtime and native agent. The remote desktop needs no development SDK.

| Download | Start on the test machine | Before starting |
| --- | --- | --- |
| **Download Windows runner** · Windows x64 | **Start Runner.cmd** | Use a standard account on a dedicated, unlocked desktop. Keep the approved EXE in its own application folder. Start with UIA3, or try UIA2 for a legacy client. |
| **Download macOS runner** · Apple silicon | **Start Runner.command** | Quit the test app. Grant Accessibility to the process launching the runner and Screen Recording for screenshots. Use the full path to the approved `.app`. |

## Check the archive

Transfer the ZIP privately. On the destination, open its download folder and run the command for that system.

**Windows PowerShell**

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\qa-buddy-windows-x64.zip
```

**macOS Terminal**

```sh
shasum -a 256 qa-buddy-macos-arm64.zip
```

Compare the full hash with the SHA-256 displayed in **Downloads** on the trusted host. If it differs, stop and obtain a verified copy. Extract the whole ZIP into a private directory. Follow [Pair a remote runner](pairing.md) before launching. Keep the runner open throughout testing. On a team server use outbound HTTPS, or keep the existing tunnel open if you chose that mode. Each archive includes **Open Dashboard** for visiting the server separately. For a [self-signed lab certificate](central.md#self-signed-lab-certificate), use the temporary exception on each client and compare the fingerprint.

**Browsers and OCR** shows local component status. Managers can install Chromium there. To add Firefox and WebKit, run `npm run install:matrix` on the browser runner. OCR assertions require Tesseract on that runner's PATH. Desktop packages omit browsers and Tesseract. See [source runner setup](desktop.md#remote-runner-or-dedicated-vm) for web and Electron targets.

## Prepare downloads on the API host

If a package is unavailable, check that both the ZIP and its matching `.zip.sha256` file are in `artifacts/downloads/` on the API host. These generated files are outside Git. The API verifies the archive before download.

Use a trusted build machine with project dependencies installed via `npm ci`. Run the commands below in the project folder for each required platform. If building elsewhere, copy both files to the API host. Reopen **Downloads** and compare the displayed checksum.

| Target | Build prerequisites | Build | Check |
| --- | --- | --- | --- |
| Windows x64 | .NET 10 SDK and access to NuGet and nodejs.org | `npm run package:windows` | `npm run test:windows-package` |
| macOS arm64 | Apple silicon Mac with the Swift toolchain | `npm run package:macos` | `npm run test:macos-package` |

A cross-platform [Windows package check](../tests/windows/README.md#prepare-a-download-on-the-api-host) validates the archive and runner modules. Native UI Automation still needs an interactive Windows desktop. To exercise a disposable native fixture on a test Mac with Accessibility permission, run `npm run test:macos-package -- --desktop`.
