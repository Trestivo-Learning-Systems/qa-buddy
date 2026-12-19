# Testing signed-in applications

For access to QA Buddy itself, see [first-run sign-in](setup-wizard.md#claim-the-local-workspace) or [team accounts](learning.md#shared-knowledge-and-optional-management). Use the steps below for sign-in inside the application under test.

QA Buddy runs a scenario as one or more test identities. A profile belongs to one approved application. Select no profiles for guest testing. Use a dedicated test tenant with synthetic data and an unlocked, trusted runner.

## Try it in five minutes

1. [Start the local stack](../README.md#start-locally). Open [Connections](http://127.0.0.1:4175/#connections) and find **Coffee staff · sign-in demo**. Verify the Manager and Reader profiles. These synthetic accounts need no external service or encryption key.
2. Start a new campaign. Name it **Staff permissions**, select Web in Chromium and the Coffee staff demo. Select **Manager** and **Reader** under Test identities. Leave Manual reader unchecked.
3. Choose Local, Documentation and both coverage modes. Paste the three lines below. Draft the checks, review the identities and steps, choose JSON and run.

```text
see Staff workspace
as manager: available Manage team
as reader: absent Manage team
```

Expect **eight passes**. Each identity runs the shared check and its own check in both lanes. Inspect the run to see results by profile ID. Download JSON to review the approved script, identities and round totals. The demo tests visible controls. It does not establish that the application's server enforces permissions.

To try manual sign-in, configure the state key below. Verify **Manual reader** and enter `reader` and `coffee` in the demo window. The window closes once **Reader account** is visible. Use just this identity with `see Staff workspace`. To practice recovery, forget its session before running. Verify sign-in again, then choose **Resume round**.

## Add an online web application

In [Connections](http://127.0.0.1:4175/#connections), open **Applications → Add an online web application**. Use an application you are authorized to test, preferably a sandbox.

1. Enter a stable ID such as `orders-stage`, a display name and the full HTTPS start URL. Omit embedded credentials, query strings and fragments.
2. If authentication uses another provider, enter its exact trusted HTTPS origins, one per line. For example, enter `https://login.example.test` without a path. These extra origins apply during interactive sign-in. Replay remains restricted to the application origin.
3. Save the application. The interactive profile editor selects the new site. Enter a role ID, label and an exact, non-sensitive text marker that remains visible after sign-in. Check **This identity requires a second factor** if applicable.
4. Use **Complete 2FA** or **Verify sign-in** in Connections before exploration or recording. For a saved plan or documentation-based campaign, you can complete sign-in from the campaign itself.

The API stores the site and profile in PostgreSQL. No restart is needed when adding them through Connections. The application is online but the browser runs on the local runner. The dashboard remains private. For a remote browser, configure the site in the private runner catalog instead.

## When a campaign needs 2FA

Every round with a known two-factor identity pauses for a person, including saved-plan replays and deployment-triggered retests. **Unattended** is disabled. Choose Visible runner or Supervised. The server enforces the pause even if an older client requests unattended execution.

1. Open the campaign marked **2FA required**. Select **Open runner and verify 2FA** for each listed identity. The browser opens on the machine running the test.
2. Follow the website's instructions in that browser or on your trusted device. The dashboard can identify a verification code, push approval, security key or passkey. When unsure, it asks you to follow the provider prompt. Do not enter codes in QA Buddy or include them in scripts, reports or chat.
3. After the runner verifies the identity and checks that the saved session reopens successfully, choose **Resume round**. Each verification lasts ten minutes for that campaign and round. Expired identities must be verified again. Replay starts from the first step, so use repeatable test data.

A pause does not file a defect, request a repair, or consume another round. A deployment callback cannot complete human verification. Closing the browser or timing out leaves the round blocked. The dashboard reports pending actions in the campaign and workspace. There are no out-of-band notifications.

QA Buddy remembers recognized prompts by application and profile, including across restarts. Recognition relies on visible browser cues and common English prompts. Embedded, localized, device-only or custom challenges may need manual marking. In Connections, use **Mark 2FA required** to declare it, or **Mark as no 2FA** to correct a false detection. Forgetting a saved session keeps the 2FA requirement. A requirement enforced by the catalog must be changed there.

**Try the local simulation.** Select Coffee staff and only **Operator · simulated approval**. Use Documentation with `see Operator account` and JSON delivery. Start the campaign, open the runner, choose **Approve demo sign-in** in the simulated provider window, then resume. No message is sent to a real device. Reuse the plan to see the warning again.

**Catalog configuration.** On an interactive or password profile, set `"mfa": true` and optionally `"challenge": "push"` (also `code`, `key` or `unknown`). Mirror the requirement on remote catalog entries. Password profiles with 2FA fill the initial form during human verification, then reuse the encrypted session for scenario execution. Supply the state key on the runner. Providers that require a fresh challenge for every browser context may prevent replay.

**Local API.** Read `mfaPending` and `error` on the blocked campaign. POST `{"round":1,"profile":"reviewer"}` to `/api/campaigns/:id/verify` to open a sign-in window. Use the actual pending profile ID and round. The call remains open during sign-in. Read `authChallenge` from `GET /api/studio` for the active local prompt category. A remote worker can report a newly detected category at completion. Once the pending list is empty, POST the current round to `/api/campaigns/:id/resume`. Keep these endpoints private.

## Apps that sign out when a new tab opens

Some single-page applications keep their login in browser `sessionStorage`. If verification succeeds in the visible window but the newly opened test returns to sign-in, check the app's storage requirements. For an approved test application, set `PACK_AUTH_SESSION_ORIGINS=https://app.example.test` in the runner’s private environment, restart the runner, forget the old session and verify again. Separate multiple exact HTTPS origins with commas. HTTP is accepted only for loopback tests. Omit paths and wildcards.

This option is off by default. It includes the application tab’s session entries in the same encrypted file as the rest of the browser state. They may include private application data. Use an isolated test identity and keep identity-provider domains out of this list. Capture is limited to 100 entries and 64 KiB total. Larger sets are skipped. Replay is scoped to the target application. Each fresh test session starts from saved state, so use **Forget session** to discard it when finished. Remove the setting and restart to disable capture and replay. Required human verification still applies.

## Create an interactive profile

1. On the runner, generate a private key once with `openssl rand -hex 32` or `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Set `PACK_AUTH_STATE_KEY` to that value in the runner's secret store or private, access-restricted `.env`. Do not commit it. Changing the key makes old sessions unreadable.
2. Register your application through Connections as above, or use `data/apps.json` on the API host. Append to the existing array if present. Use HTTPS except for local loopback tests. Restart the API and refresh.

```json
[
  {"id":"orders-qa","label":"Orders · QA","kind":"web","path":"https://qa.example.test/orders"}
]
```

3. In **Connections → Applications → Create an interactive profile**, select the application. Enter a stable ID such as `reviewer`, a descriptive label and an exact, non-sensitive text marker such as `Reviewer account`. Choose text unique to the correct identity and visible on every tested screen. A generic heading like Home cannot confirm who signed in.
4. Choose **Verify sign-in**. Complete the normal sign-in and MFA in the runner's browser within three minutes. Never paste a password or a one-time code into a plan. If the login leaves the application origin, list the trusted login origins when registering the site or use the private catalog below.
5. Select the identity in New campaign or Desktop. Choose Local for discovery. Review generated assertions for sensitive or changing text before saving a campaign.

Dashboard-created profiles are limited to local, cataloged web targets. PostgreSQL stores the profile ID, label, signed-in marker and a binding to the configured application ID and URL. Use a new application ID for a different environment. Keep profile IDs stable and distinct from file-configured IDs. **Forget session** removes the runner's encrypted copy. It leaves the profile definition and does not revoke the provider's session.

## Configure other methods on the runner

Add a `profiles` array to an application entry. Include only the methods that application supports. Set referenced variables in the runner process or inject them from your secret manager. Values must never appear in the catalog. Names start with `PACK_AUTH_`. Reserve `PACK_AUTH_STATE_KEY` for encryption and `PACK_AUTH_DEMO_*` for the built-in fixture. Restart after changes.

```json
{
  "id": "orders-qa",
  "kind": "web",
  "path": "https://qa.example.test/",
  "profiles": [
    {
      "id": "reviewer-sso", "label": "Reviewer via SSO", "method": "interactive",
      "allowedLoginOrigins": ["https://login.example.test"],
      "verifyText": "Reviewer account", "expiredText": "Session expired"
    },
    {
      "id": "manager", "label": "QA manager", "method": "password",
      "usernameEnv": "PACK_AUTH_MANAGER_USER", "passwordEnv": "PACK_AUTH_MANAGER_PASSWORD",
      "usernameLabel": "Email", "passwordLabel": "Password", "submitLabel": "Sign in",
      "verifyText": "Manager account"
    },
    {
      "id": "service", "method": "bearer",
      "tokenEnv": "PACK_AUTH_ORDERS_TOKEN", "verifyText": "Service workspace"
    },
    {
      "id": "client", "method": "certificate",
      "certEnv": "PACK_AUTH_CERT", "keyEnv": "PACK_AUTH_KEY",
      "passphraseEnv": "PACK_AUTH_PASSPHRASE", "verifyText": "Client account"
    }
  ]
}
```

| Method | How to use it |
| --- | --- |
| Interactive | Complete the provider's normal flow in the headed browser. For Entra ID, Google, SAML or OIDC include the exact trusted login and asset origins needed during capture. The original tab must return to the application. Replay uses the target origin only. Test the specific provider before relying on unattended replay. |
| Password | Use a same-origin, single-page form with exact accessible field and button labels. Without 2FA a fresh login runs for every scenario and lane. For multi-step sign-in use interactive. |
| Bearer | Supply the raw token without the Bearer prefix. The runner adds the header to same-origin web requests and blocks redirects. Use a direct URL to a rendered application. This is not an API assertion runner. |
| Certificate | Supply base64-encoded PEM certificate and private key in separate variables. Omit passphraseEnv for an unencrypted key. The certificate is scoped to the target origin. |
| Existing | For Electron, Windows and macOS only. Prepare an isolated test account that the app signs in on launch or use the Windows browser wait below. QA Buddy checks the visible marker. It does not type native passwords, change OS accounts or provision Windows integrated authentication. |

For a [desktop application](desktop.md), add an entry such as `"profiles":[{"id":"clerk","method":"existing","verifyText":"Clerk account"}]`. Use separate OS accounts or VMs when applications share a login cache. Leaving a native profile unselected means no identity check, and the app may still be signed in.

For a [remote runner](desktop.md), put the full profile on that runner. [Paired runners](pairing.md#storage-and-source-runners) share validated public metadata during registration. For manually configured runners, mirror only public metadata in the API catalog entry, for example `"profiles":[{"id":"manager","label":"QA manager","method":"password"}]`. IDs and methods must agree. Complete interactive sign-in on the runner desktop. Keep the remote worker token separate from application credentials.

## Windows MSAL sign-in

[MSAL can open the Windows default browser](https://learn.microsoft.com/en-us/entra/msal/dotnet/acquiring-tokens/using-web-browsers) outside the native app. The runner waits for the app it launched to return. The ZIP includes a small [open-source extension](../infra/windows/signin) for the account picker. Its only content script runs on Microsoft v2 authorization pages. The runner can also wait while you complete the entire flow by hand.

1. Update the dashboard, API and portable runner together. Download and verify the Windows ZIP in **Connections → Downloads** and extract the entire folder. Use a dedicated unlocked Windows test desktop with a separate default browser profile. Sign in once with a test account so it appears in the account picker. Close unrelated sign-in tabs.
2. Open **Start Runner.cmd**, answer **Y** to the browser sign-in prompt and supply an exact, non-secret account label displayed in the native app only after successful authentication. Pair the runner. If an existing registration lacks `windows-sso`, disconnect and pair again to update its profile list. Supply the same label each time you restart.
3. To enable one-time selection, load the extension into the profile Windows actually opens. For [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/getting-started/extension-sideloading) or Chrome, open `edge://extensions` or `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select `signin\chromium`. For [Firefox 140 or later](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/), open `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `signin\firefox\manifest.json`. Allow site access for the Microsoft sign-in host your app uses and reload after restarting Firefox. When upgrading, load the extension from the new folder and verify version 1.2.2 or later. Follow your browser policy. If sideloading is unavailable, continue manually.
4. Open **QA Buddy Windows sign-in** from the browser toolbar. Enter the authority from the table below, Entra application client ID and cached test email. Choose **Arm next sign-in** before starting **Verify sign-in**, a Desktop session or a campaign with `windows-sso`. Each can launch a new instance. If the app needs a click to begin sign-in, do that on the runner during the wait.
5. Keep the account picker in front. Complete passwords, MFA and consent yourself. If the picker layout is unfamiliar, select the account by hand. Return focus to the launched native app. Check the runner's verification message. Choose **Disarm** to clear browser settings, especially after a silent sign-in. Remove the extension after testing.

### Choosing the sign-in authority

Use the part of the [External ID authorization endpoint](https://learn.microsoft.com/en-us/entra/external-id/customers/migrate-from-cognito-to-external-id) before `/oauth2/`. You can find the endpoint in **Entra admin center → App registrations → Endpoints**. Keep the query string and any fragment out of the extension. Replace the example tenant name and ID with your own.

| Address in the browser | Enter in **Tenant or CIAM authority** |
| --- | --- |
| `https://login.microsoftonline.com/organizations/oauth2/…` | `organizations` or the actual tenant segment (GUID, domain, `common` or `consumers`) |
| `https://contoso.ciamlogin.com/contoso.onmicrosoft.com/oauth2/…` | `contoso.ciamlogin.com` or `https://contoso.ciamlogin.com/contoso.onmicrosoft.com` |
| `https://contoso.ciamlogin.com/<tenant-id>/oauth2/…` | `https://contoso.ciamlogin.com/<tenant-id>` with the exact directory GUID |

Check the authority displayed after arming. A host alone defaults to its matching `onmicrosoft.com` path. The bare `ciamlogin.com` domain, a different tenant, custom host or a redirect to another identity provider cannot use that approval. If a flow displays an email form instead of a cached account picker, complete it manually.

**What the extension can do.** It can select one unambiguous cached account on the next matching foreground authorization page within three minutes. It checks the tenant, client ID, any login hint, authorization code flow, S256 PKCE and an HTTP loopback callback on localhost or 127.0.0.1 with a nonprivileged port and root path. It watches the page for up to 30 seconds, including delayed account lists. If the account button and “Use another account” option are in separate wrappers, the extension can recognize them under one visible “Pick an account”, “Choose an account” or “Select an account” heading. It never activates the alternate option. It cannot identify the originating Windows process. Use one test at a time. It stores settings in browser session storage and does not send them to the dashboard. It cannot operate an embedded web view, the Windows broker or an arbitrary login page.

**If the picker stays open**, reopen the extension before disarming and read **Local diagnostics**. No startup message means the extension has yet to report a matching page. Check the browser profile, site permission and extension version. Request rejection identifies the failed check. Focus messages distinguish an inactive tab from a page that lost focus. Keep the sign-in tab in front. The picker reports a missing container, nested controls, unmatched labels or an obscured button separately. Use manual selection for a tile with a second action. Challenges and duplicate matches stop the script on that page. After a selection, only the Windows runner can confirm the signed-in identity. The last 12 status messages stay in browser session storage and clear on Disarm or rearming. These messages exclude addresses, account names, request URLs and page contents. Share only the diagnostics, never the settings or address bar.

**What proves sign-in.** The runner checks for one eligible foreground window in the launched process and the same native label twice. All Windows `existing` profiles require an exact, case-sensitive UI Automation name on a visible text label, button, menu item, hyperlink or status bar. Replace any partial `verifyText` previously used. Checks include eligible labels beyond the 200 displayed controls. A title, editable value or pixel-only label cannot establish identity. Keep the label visible through each protected step. If sign-in times out, check focus, the exact label and accessibility coverage with UIA3 or UIA2. A browser success page alone cannot pass verification.

**After sign-in**, a second enabled window requires [supervised selection](desktop.md#switching-windows-during-a-recording). A window without its own identity label can use a fresh reading of a twice-verified original window only under these conditions.

- For a modeless form, the original must be the direct Windows owner. These two windows must be the only eligible pair.
- For a modal, the dialog must be the sole eligible foreground window. Its ownership chain may include one intermediate form. Every owner must remain visible, disabled, and on the original process and UI thread.
- The runner checks window identity and ownership around each read. Missing, conflicting, duplicated or expired evidence stops the step. A shared title or process alone cannot prove ownership.

### Windows owner diagnostics

If a protected step stops, inspect the application before retrying. A dialog appearing after a timeout can mean the original submission took effect. Share the reason code, omitting labels, URLs and window contents.

| Runner code | What to check |
| --- | --- |
| `ownerAbsent` | Windows returned no owner for a required link. For an independent modeless form, expose the current signed-in test identity as its own visible accessible label. If the form genuinely belongs to the verified window, establish that owner explicitly when showing it. |
| `ownerDifferent` | A required link points to a different window. Verify the intended owner in the target application. Picking the same title again cannot establish the link. |
| `intermediateOwnerAbsent` | The dialog has an intermediate owner, but that form has no owner of its own. Check how the application creates the intermediate form. |
| `intermediateOwnerDifferent` | The intermediate form points to a window other than the verified original. Check which form the application assigned as its owner. |
| `rootHidden` or `rootMinimized` | The original window is hidden or minimized. Restore it before taking a fresh snapshot. If the application hides it by design, it must provide a verifiable destination or keep the required owner visible. |
| `intermediateHidden` or `intermediateMinimized` | A form between the foreground dialog and the original window is hidden or minimized. Check for a form created solely to open a dialog. Use the actual visible owner when that reflects the application’s design. |
| `ownerMissing` | The ownership check reached the original window, but the expected identity label is missing there. Check the active account and the label exposed through UI Automation. |

If a shortcut or submit stops, check the destination status alongside the ownership code. `observed` means the expected control appeared, but the step still failed verification. `notObserved` means the completed checks did not find the requested result. `unknown` means observation was unsafe or inconclusive. A missing status on older agents or an interrupted command also means the outcome is unknown. None of these permits another submission or a downstream action.

On current runners, a missing or different link from the intermediate form takes precedence over its visibility. For either link failure the runner skips the destination read and reports `unknown`. Earlier runners could report `intermediateHidden` or `intermediateMinimized` for these same failures.

When only an intermediate form is hidden or minimized, the runner can check the requested result once in a sole foreground dialog with a verified link back to the original window. It checks process, UI thread, window identities and the owner chain around that read. It returns only the status. An `unknown` result here means the initial link was present but the runner could not make a conclusive observation, for example because the window changed or multiple controls matched. A later snapshot cannot establish what was visible during the submission. The dialog stays blocked.

For WinForms developers, compare [Form.Show(owner)](https://learn.microsoft.com/en-us/dotnet/api/system.windows.forms.form.show?view=windowsdesktop-10.0) and [Form.ShowDialog(owner)](https://learn.microsoft.com/en-us/dotnet/api/system.windows.forms.form.showdialog?view=windowsdesktop-10.0). The runner checks the actual [Windows owner relationship](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-getwindow) and verifies the identity separately. A modeless form’s own label must reflect the current authenticated user. Never hard-code a test identity. A hidden intermediate remains ineligible even when the results panel is visible.

**Timing.** The portable runner also accepts `QA_BUDDY_WINDOWS_SIGNED_IN_MARKER` instead of prompting. Its default wait is 150000 ms. For a source runner, configure an `existing` profile with `verifyText` and set `QA_BUDDY_WINDOWS_HANDOFF_MS` to 1000–180000 on the runner to enable the wait. Remote Windows profiled opens allow 240 seconds including launch and cleanup. Leave the profile unselected for guest discovery.

## Plans, reporting and recovery

- Select up to eight identities. Unprefixed lines apply to all. Use `as reader: edge: absent Manage team` for an adversarial-only check for one profile. Each selected identity must have an applicable scenario. Guest checks use a separate campaign.
- Exploration uses the first selected identity and the Local planner. Recording uses one identity. Documentation planning can use external models, so send only approved, sanitized requirements. Authenticated discovery still shows application text and control names in the local UI.
- The runner checks the signed-in marker before and after actions. If verification fails, the campaign pauses at **Sign-in required**. Check that the role marker remains visible, the credentials are current and required origins are configured. A deliberately tested logout also removes the marker and pauses the campaign.
- A blocked round produces no defect ticket or repair request. Previous rounds remain available. For a 2FA pause, verify from the campaign. For other sign-in failures, verify in Connections and resume from the campaign detail. The **whole round replays** without incrementing the round number. Use repeatable scenarios and reset test data if earlier actions changed it. A deployment callback cannot resume an authentication pause.
- Ordinary failed assertions with a valid identity still use [the configured feedback loop](../README.md#test-until-fixed). The runner authenticates again on each deployment retest. Supervised approval gates test steps. Automatic profile sign-in happens before those prompts.
- Local automation can POST JSON to `/api/auth/verify` or `/api/auth/forget` with `{"target":"app:orders-qa","profile":"reviewer-sso"}`. Resume with `POST /api/campaigns/:id/resume` and the current `{"round":1}` when status is `auth_required`. Keep these routes private.

## Data boundaries

- Interactive state uses AES-256-GCM under `data/auth-state/` on the runner. Replay checks application ID, profile ID and origin. State includes applicable cookies, local storage and IndexedDB. Tab storage requires the opt-in below. Hardware-bound sessions and sign-ins requiring a new MFA challenge on every launch may not replay. Protect runner access, keys and backups. [Playwright's authentication guide](https://playwright.dev/docs/auth) explains the sensitivity of saved browser state.
- Authenticated recordings omit preview images and authenticated failures omit screenshots. OCR and template checks still inspect the app locally. PostgreSQL records explicit verify and forget attempts in `auth_events` with target, profile ID, time and outcome.
- Labels, profile IDs, input steps and assertions may appear in history, JSON, issue trackers and repair messages. Use synthetic data. There is no general-purpose redactor for arbitrary content. Do not put credentials in names, documentation, markers or steps.
- Use only trusted application origins and an isolated runner. Browser routing is not network isolation. Applications requiring unrestricted third-party requests, service workers or WebSockets may need a dedicated test environment. Anyone with access to the local dashboard can use its configured identities.

### Reviewed Windows exit checks

For a disposable signed-in window, keep the identity marker separate from other visible controls. On the Windows runner, add an optional `exitControls` array to the local `existing` profile. List each visible label, button and supported group box by exact AutomationId, UI Automation role and accessible name. For example,

```json
"exitControls": [
  { "id": "Heading", "role": "Text", "name": "Catalog" },
  { "id": "BrowseAction", "role": "Button", "name": "Browse" }
]
```

Use the `Group` role only for a named native Windows group box with a matching visible caption. Review each child separately. Generic panels, custom containers and tabbed workspaces remain unsupported. Move these workflows to manual review. Never approve a warning or omit a field to get a passing result.

Review up to 64 unique controls using synthetic, static names. Omit the array for a window containing only the marker. Never include prompts, warnings or sensitive data. Missing or additional controls, editable content, changed names and unexpected dialogs block verification. The runner never clicks these controls.

For native labels and buttons, the visible caption must match the reviewed accessible name, including on the identity marker. The runner checks captions at launch and again before close. Only the temporary “Signing in” label may transition to the marker. A conflicting warning blocks close even if the accessible name stays the same.

Approve each synthetic row only after confirming the mapped window, equivalent test identity and absence of unsaved work. Use **Stop exit check** during an active launch to cancel pending work. A close already sent cannot be recalled. Inspect any remaining session before retrying.
