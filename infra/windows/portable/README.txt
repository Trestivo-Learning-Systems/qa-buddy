QA Buddy | Windows x64 desktop runner

Use a dedicated, signed-in, unlocked Windows test desktop. Extract the entire
ZIP into a new private, local folder. Run Start Runner.cmd as a standard user.
The package includes Node.js and the self-contained .NET UI Automation agent.
No GitHub Actions registration, SDK, browser or database is needed.

Opening a Windows application

Update the dashboard, API and whole runner package together. Use a disposable
client with synthetic data. Keep its sign-in dialog or application in front.
In Knowledge choose Inspect opening window. If asked, focus the intended
window on this machine and select its active number in the dashboard.
Stop discovery ends the launch attempt. Check the cleanup result before retrying.
The helper closes the instance it launched, including any unsaved changes in
that instance. It will not follow a launcher into another process. A toolbar
or shell alone does not verify the contents of an embedded application.

Team server over outbound HTTPS

1. In the project, a server administrator opens Connections > Remote runners.
   Select Outbound HTTPS from runner, enter the application ID and type, and
   generate a one-time pairing code. Use the displayed team HTTPS address.
2. Open Start Runner.cmd. Enter the same ID, path to the approved test app
   and team address. Follow the certificate instructions below, then paste
   the pairing code. Keep the runner open. No inbound desktop port is needed.
3. Return to QA Buddy and select Verify and connect within ten minutes. Use
   Verify to review desktop permissions. On restart, enter the team address
   again and reuse the saved connection for this app and server.

Open Dashboard.cmd opens the team website separately. Both programs check
server certificates by default. For a self-signed lab server only, choose the
temporary exception and compare the full SHA-256 fingerprint with the one
provided by the server administrator. Decline if it differs. The dashboard
exception uses a temporary Chrome or Edge profile. Close it after testing.
Trust settings on the machine stay unchanged.

Existing loopback or SSH connection

Leave the team HTTPS address blank when starting the runner in this mode.

1. On the API host use an authenticated tunnel to the test desktop.
   Example for an existing SSH connection (replace user and host)
   ssh -N -L 127.0.0.1:4181:127.0.0.1:4180 qa@windows-vm
   The runner listens only on Windows loopback. Do not open a LAN port.
2. In Connections > Remote runners, enter a label, ID windows-qa, Windows app
   and http://127.0.0.1:4181 on the API host. Generate a one-time code.
3. Open Start Runner.cmd. Accept windows-qa or enter the same ID as in step 2.
   Enter the full path to the approved test app. Press Enter for UIA3 or use UIA2
   for legacy clients. Paste the code into the hidden prompt.
4. In QA Buddy verify and connect. The Windows user account protects the saved
   token with DPAPI. Reuse it on restart for the same ID and executable.
   Verify from Remote runners before starting a test.
5. In Desktop choose Windows app and the registered target. Use synthetic data.

Ctrl+C stops the runner. Restart it to switch apps. To rotate a connection,
disconnect it on the API, generate a new code and decline the reuse prompt.
For a manually configured API catalog, press Enter instead of entering a code
and paste the private matching token, or set PACK_RUNNER_TOKEN before launch.
PACK_RUNNER_PORT overrides 4180. Adjust the tunnel accordingly. Optional OCR
steps require Tesseract on PATH.
For a local preflight without starting a session run .\node.exe launcher.mjs --check
from PowerShell in this directory. For updates extract a new verified package.
