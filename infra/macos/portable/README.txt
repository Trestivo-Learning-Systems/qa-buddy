QA Buddy | macOS Apple silicon desktop runner

Use a dedicated, signed-in, unlocked Mac. Compare the ZIP's SHA-256 with
Connections > Downloads on the trusted QA Buddy host before extracting.
In the folder containing the ZIP, run

  shasum -a 256 qa-buddy-macos-arm64.zip

Extract the whole ZIP into a private folder. It includes Node.js, the runner
and a native Accessibility helper. Native app checks need no SDK or database.
Quit the approved test application before opening a session.

Team server over outbound HTTPS

1. In the project, a server administrator opens Connections > Remote runners.
   Select Outbound HTTPS from runner, enter the application ID and type, and
   generate a one-time pairing code. Use the displayed team HTTPS address.
2. Open Start Runner.command. Enter the same ID, path to the approved test app
   and team address. Follow the certificate instructions below, then paste
   the pairing code. Keep the runner open. No inbound desktop port is needed.
3. Return to QA Buddy and select Verify and connect within ten minutes. Use
   Verify to review desktop permissions. On restart, enter the team address
   again and reuse the saved connection for this app and server.

Open Dashboard.command opens the team website separately. Both programs check
server certificates by default. For a self-signed lab server only, choose the
temporary exception and compare the full SHA-256 fingerprint with the one
provided by the server administrator. Decline if it differs. The dashboard
exception uses a temporary Chrome or Edge profile. Close it after testing.
Trust settings on the machine stay unchanged.

Existing loopback or SSH connection

Leave the team HTTPS address blank when starting the runner in this mode.

1. On the API host, open an authenticated tunnel to the Mac. For an existing
   SSH connection, replace the user and host in this example.

   ssh -N -L 127.0.0.1:4181:127.0.0.1:4180 qa@mac-vm

   Keep the tunnel open. The runner listens on loopback only.
2. In QA Buddy, choose Connections > Remote runners. Enter a label, the ID
   macos-qa, type macOS app and endpoint http://127.0.0.1:4181. Choose
   Generate pairing code.
3. On the Mac, double-click Start Runner.command. Enter the matching app ID
   and the full path to the approved .app bundle. Choose pairing (P) and
   paste the code at the hidden prompt. Keep this console open.
4. In QA Buddy, choose Verify and connect within ten minutes. Select Verify.
   On the Mac, open System Settings > Privacy & Security > Accessibility and
   allow the terminal that started the runner. Screen Recording is needed
   for screenshots and image checks. Verify again after changing permissions.
5. In Desktop, choose macOS app and the registered target. Use synthetic data.

Ctrl+C stops the runner. On the next start, reuse the saved connection for
the same user, app ID and path. To rotate the token, finish active sessions,
disconnect in QA Buddy, generate a new code and decline reuse on the Mac.

For an existing manual API catalog entry, choose manual (m) at the pairing
prompt and enter its matching private runner token. Keep tokens out of the
catalog and test scripts.

To check the extracted package from Terminal without starting a session, run

  ./node/bin/node launcher.mjs --check

Optional guest session video

Install FFmpeg with the libvpx-vp9 encoder on the runner. Set PACK_VIDEO_FFMPEG
to its full executable path if it is outside PATH. PACK_VIDEO_DIR overrides
the default QA Buddy/Videos directory under the runner account home. Use a
private folder and synthetic data. The dashboard reports the local file path.
