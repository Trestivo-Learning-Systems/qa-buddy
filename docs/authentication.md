# Testing signed-in applications

QA Buddy runs a scenario as one or more test identities. A profile belongs to one approved application. Select no profiles for guest testing. Use a dedicated test tenant with synthetic data and an unlocked, trusted runner. This feature signs into the application under test. The QA Buddy dashboard itself remains a single-user, loopback service.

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

## Create an interactive profile

1. On the runner, generate a private key once with `openssl rand -hex 32` or `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. Set `PACK_AUTH_STATE_KEY` to that value in the runner's secret store or private, access-restricted `.env`. Do not commit it. Changing the key makes old sessions unreadable.
2. Register your application in `data/apps.json` on the API host. Append to the existing array if present. Use HTTPS except for local loopback tests. Restart the API and refresh.

```json
[
  {"id":"orders-qa","label":"Orders · QA","kind":"web","path":"https://qa.example.test/orders"}
]
```

3. In **Connections → Create an interactive profile**, select the application. Enter a stable ID such as `reviewer`, a descriptive label and an exact, non-sensitive text marker such as `Reviewer account`. Choose text unique to the correct identity and visible on every tested screen. A generic heading like Home cannot confirm who signed in.
4. Choose **Verify sign-in**. Complete the normal sign-in and MFA in the runner's browser within three minutes. Never paste a password or a one-time code into a plan. If the login leaves the application origin, use the private catalog configuration below instead.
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
| Password | Use a same-origin, single-page form with exact accessible field and button labels. A fresh login runs for every scenario and lane. Use interactive for multi-step sign-in or MFA. |
| Bearer | Supply the raw token without the Bearer prefix. The runner adds the header to same-origin web requests and blocks redirects. Use a direct URL to a rendered application. This is not an API assertion runner. |
| Certificate | Supply base64-encoded PEM certificate and private key in separate variables. Omit passphraseEnv for an unencrypted key. The certificate is scoped to the target origin. |
| Existing | For Electron, Windows and macOS only. Prepare an isolated test account that the app signs in automatically on launch. QA Buddy checks the visible marker. It does not type native passwords, change OS accounts or provision Windows integrated authentication. |

For a [desktop application](desktop.md), add an entry such as `"profiles":[{"id":"clerk","method":"existing","verifyText":"Clerk account"}]`. Use separate OS accounts or VMs when applications share a login cache. Leaving a native profile unselected means no identity check, and the app may still be signed in.

For a [remote runner](desktop.md), put the full profile on that runner. Mirror only the public metadata in the API catalog entry, for example `"profiles":[{"id":"manager","label":"QA manager","method":"password"}]`. IDs and methods must agree. Complete interactive sign-in on the runner desktop. Keep the remote worker token separate from application credentials.

## Plans, reporting and recovery

- Select up to eight identities. Unprefixed lines apply to all. Use `as reader: edge: absent Manage team` for an adversarial-only check for one profile. Each selected identity must have an applicable scenario. Guest checks use a separate campaign.
- Exploration uses the first selected identity and the Local planner. Recording uses one identity. Documentation planning can use external models, so send only approved, sanitized requirements. Authenticated discovery still shows application text and control names in the local UI.
- The runner checks the signed-in marker before and after actions. If verification fails, the campaign pauses at **Sign-in required**. Check that the role marker remains visible, the credentials are current and required origins are configured. A deliberately tested logout also removes the marker and pauses the campaign.
- A blocked round produces no defect ticket or repair request. Previous rounds remain available. Verify the affected identity in Connections and resume from the campaign detail. The **whole round replays** without incrementing the round number. Use repeatable scenarios and reset test data if earlier actions changed it. A deployment callback cannot resume an authentication pause.
- Ordinary failed assertions with a valid identity still use [the configured feedback loop](../README.md#test-until-fixed). The runner authenticates again on each deployment retest. Supervised approval gates test steps. Automatic profile sign-in happens before those prompts.
- Local automation can POST JSON to `/api/auth/verify` or `/api/auth/forget` with `{"target":"app:orders-qa","profile":"reviewer-sso"}`. Resume with `POST /api/campaigns/:id/resume` and the current `{"round":1}` when status is `auth_required`. Keep these routes private.

## Data boundaries

- Interactive state uses AES-256-GCM under `data/auth-state/` on the runner. Replay checks application ID, profile ID and origin. State includes applicable cookies, local storage and IndexedDB. Session storage, hardware-bound sessions and sign-ins requiring a new MFA challenge on every launch may not replay. Protect runner access, keys and backups. [Playwright's authentication guide](https://playwright.dev/docs/auth) explains the sensitivity of saved browser state.
- Authenticated recordings omit preview images and authenticated failures omit screenshots. OCR and template checks still inspect the app locally. PostgreSQL records explicit verify and forget attempts in `auth_events` with target, profile ID, time and outcome.
- Labels, profile IDs, input steps and assertions may appear in history, JSON, issue trackers and repair messages. Use synthetic data. There is no general-purpose redactor for arbitrary content. Do not put credentials in names, documentation, markers or steps.
- Use only trusted application origins and an isolated runner. Browser routing is not network isolation. Applications requiring unrestricted third-party requests, service workers or WebSockets may need a dedicated test environment. Anyone with access to the local dashboard can use its configured identities.
