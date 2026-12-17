QA Buddy | Windows x64 desktop runner

Use a dedicated, signed-in, unlocked Windows test desktop. Extract the entire
ZIP into a new private, local folder. Run Start Runner.cmd as a standard user.
The package includes Node.js and the self-contained .NET UI Automation agent.
No GitHub Actions registration, SDK or database is needed. Browser sign-in
uses the default browser on this Windows desktop.

Opening a Windows application

Update the dashboard, API and whole runner package together. Use a disposable
client with synthetic data. Keep its sign-in dialog or application in front.
In Knowledge choose Inspect opening window. If asked, focus the intended
window on this machine and select its active number in the dashboard.
Stop discovery ends the launch attempt. Check the cleanup result before retrying.
The helper closes the instance it launched, including any unsaved changes in
that instance. It will not follow a launcher into another process. A toolbar
or shell alone does not verify the contents of an embedded application.

Custom WinForms navigation

In Desktop open Inspect a Windows control. Enter the exact accessible name
or @id:AutomationId to inspect a single control, including controls past the
first 200. Review the UI Automation patterns before choosing an action.
A control without an activation pattern may have a documented function key.
Use only the actual shortcut and identifiers for your disposable application.

  shortcut F8 -> @id:OrdersPanel
  activate-fill @id:SearchInput = QA123
  submit @id:SearchButton -> @id:ResultsPanel
  see Results loaded

Shortcut and submit require a newly visible result in the approved window
or a verified modal. Two matching scans confirm success. A slow
scan started within five seconds can finish and get a confirmation pass.
Activate-fill respects the Windows uppercase-only style. Ordinary fill
remains available. Never repeat an uncertain submission without inspecting.

If a command opens a second enabled window, go to Desktop and choose
Choose window. Focus the intended window on the Windows desktop, refresh
the list and select its in-front number within 60 seconds. A changed set
requires a new selection. The runner checks ownership and focus again.
If the label is missing on a second form, the original must be its direct
owner and these two must be the only eligible windows. A sole modal may
have one intermediate owner. All modal owners must be visible and disabled.
The helper checks process, thread, ownership and the original identity
again. Share only the failure category, never account labels or URLs.
Window choices are supervised and do not become automatic replay steps.

If ownerAbsent or ownerDifferent appears, check whether the modeless form
has an explicit Windows owner. An independent form must expose its own
current identity label. An ownerMissing result means the original label
was absent. rootHidden and rootMinimized identify the original window.
intermediateOwnerAbsent means the intervening form has no Windows owner.
intermediateOwnerDifferent means it points to a different window. Both
prevent a destination read, even when the intervening form is hidden.
intermediateHidden and intermediateMinimized mean the link was present
when checked. A status of "unknown" then means no conclusive observation
was possible. A later snapshot cannot confirm what happened at submission.
A form created but never shown is ineligible. Use a visible, verified owner.
Inspect the existing result before considering any retry.

A failed shortcut or submit may include a destination status. "observed"
means the requested control appeared but verification failed. "notObserved"
means it was absent during the completed checks. "unknown" means the checks
were inconclusive. Treat a missing status as unknown. No status on a failed
step permits further input or proves the application did not save data.

Optional Microsoft sign-in in the Windows default browser

1. Use a dedicated Windows account and browser profile with a cached test
   account. In Start Runner.cmd answer Y to the sign-in question. Enter an
   exact, non-secret native label unique to this signed-in identity, such as
   QA clerk 32. Keep it visible throughout the test. Pair with the server.
   If an existing connection lacks windows-sso, disconnect and pair again.
2. Optional account selection in the profile Windows opens for HTTP links
   - Edge or Chrome: open edge://extensions or chrome://extensions, enable
     Developer mode and choose Load unpacked. Select signin\chromium.
   - Firefox 140+: in about:debugging#/runtime/this-firefox choose Load
     Temporary Add-on and select signin\firefox\manifest.json. Allow site
     access for the Microsoft sign-in host used by your app. Reload after
     a browser restart. When upgrading, reload the extension from the new
     folder and check that its version is 1.2.2 or later.
   Use the files from this verified ZIP. Follow browser policy. If add-ons
   are blocked, complete the entire sign-in by hand.
3. Before each launch open QA Buddy Windows sign-in in the browser toolbar.
   Enter the Entra client ID, exact cached test email and the authority.
   - Workforce users enter the tenant GUID, domain, common, organizations
     or consumers for login.microsoftonline.com.
   - External ID users enter the tenant host such as contoso.ciamlogin.com
     for the contoso.onmicrosoft.com path. If the path contains a tenant
     ID, enter https://contoso.ciamlogin.com/<tenant-id> with the actual ID.
     Use only the part before /oauth2/. Omit sign-in queries and fragments.
     The bare ciamlogin.com domain cannot identify the approved tenant.
   Choose Arm next sign-in. Keep other sign-in tabs closed. The next matching
   request in this browser profile can use the approval once within 3 minutes.
   The extension cannot check which Windows process opened the tab.
4. Choose windows-sso for Verify sign-in, Desktop or a campaign. Start sign-in
   in the native client if asked. Keep the browser in front for selection.
   Complete passwords, MFA, consent and unrecognized pages yourself. Return
   to the launched native app. Disarm to clear the browser settings, including
   after silent sign-in. Verification and each test can launch separate apps.

If selection stalls, reopen the extension and read Local diagnostics before
disarming. The history shows whether the script started, the request matched,
the tab was inactive or the page lost focus. It also distinguishes a missing
container, an unmatched label, nested controls and a challenge.
Keep the picker in front for up to 30 seconds. Share only the diagnostic
messages. Do not share screenshots of account details or sign-in URLs.

Only a recognized Microsoft v2 code request with PKCE and a local desktop
callback can select one matching account. No browser action proves sign-in.
QA Buddy checks the native label twice in the same foreground window,
including visible UI Automation labels beyond the 200 displayed controls.
It cannot follow a new process or verify a label drawn only as pixels.
If Desktop pauses, focus the approved window and choose Refresh controls.
Inspect any uncertain button result before trying again.

For unattended runner setup provide QA_BUDDY_WINDOWS_SIGNED_IN_MARKER before
launch. QA_BUDDY_WINDOWS_HANDOFF_MS sets the wait in milliseconds (default
150000, range 1000-180000). Repeat the label on restart. To disable the wait,
clear both settings, restart, answer N and use a guest session. Update the
registration when changing available profiles.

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

Optional guest session video

Install FFmpeg with the libvpx-vp9 encoder on the runner. Set PACK_VIDEO_FFMPEG
to its full executable path if it is outside PATH. PACK_VIDEO_DIR overrides
the default QA Buddy/Videos directory under the runner account home. Use a
private folder and synthetic data. The dashboard reports the local file path.
