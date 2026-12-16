# QA Buddy operator quick reference

[Open the local workspace](http://127.0.0.1:4175) or use your team's HTTPS address. Press **?** or open **Guide** to search the manual without leaving a draft. On a team server, only server administrators can change network settings, pair runners or perform maintenance.

| I want to… | Where to go | Reference |
| --- | --- | --- |
| Host a team server | Run `npm run setup:central` after claiming the local owner | [Central HTTPS setup](central.md) |
| Choose the addresses the server listens on | **Administration → Network → Save for next restart** | [Server addresses](central.md#select-server-addresses) |
| Connect to a self-signed test server | **Open Dashboard** or **Start Runner** in the portable package | [Confirm the certificate fingerprint](central.md#self-signed-lab-certificate) |
| Pair a desktop without an inbound port | **Connections → Remote runners → Outbound HTTPS from runner** | [Outbound pairing](pairing.md#outbound-https-on-a-team-server) |
| Give someone access to a project | **Administration → Users → Groups → Access** | [Project permissions](central.md#create-a-project-and-invite-the-team) |
| Schedule a test or reuse it in a different project | **Run queue** or **Shared tests** | [Team testing](central.md#run-tests-and-share-revisions) |
| Set up another computer | Workspace installer or portable runner | [Installation and Windows test checklist](installers.md) |
| Recover an owner password | **Recover QA Buddy** on the host, then **Forgot your password?** | [One-time reset](setup-wizard.md#recover-a-forgotten-owner-password) |
| Change the local owner login | **Sign in → Change username and password** | [Update the sign-in](setup-wizard.md#change-the-local-sign-in) |
| Update and roll back | **Maintenance → Update status**, then **infra/update → Stage Update** | [Safe updates](updates.md) |
| Start or stop QA Buddy | **Start QA Buddy** or **Stop QA Buddy** in the project folder | [Launchers and prerequisites](setup-wizard.md#start-and-stop) |
| Sign in for the first time | **Set up QA Buddy → Choose your own sign-in** | [Starter credentials and required changes](setup-wizard.md#claim-the-local-workspace) |
| Check dependencies, storage and services | **Workspace → Show details → Check again** | [Readiness and troubleshooting](setup-wizard.md#check-this-computer) |
| Import existing test cases | **Workspace → Migrate QA cases** | [Formats, limits and review](../README.md#migrate-manual-qa-cases) |
| Reuse an approved test | **Test library → Open test** | [Revisions and reusable steps](../README.md#test-library) |
| Register a site and test login | **Connections → Applications** | [Profiles and two-factor authentication](authentication.md) |
| Get a desktop runner | **Connections → Downloads** | [Packages and checksums](components.md) |
| Connect or retire a remote machine | **Connections → Remote runners** | [Pair, verify and disconnect](pairing.md) |
| Protect or recover a library | **Connections → Maintenance** | [Backup options and restore drill](maintenance.md) |
| Check a release or collect diagnostics | **Connections → Maintenance** | [Update status and diagnostics](maintenance.md#check-an-update-or-collect-diagnostics) |
| Inspect results and export evidence | **Reports** | [Quality reports](reporting.md) and [release decisions](verification.md) |

## Try a manual case

1. Save [coffee-cart.csv](examples/coffee-cart.csv) as a CSV file. If viewing it on GitHub, download the raw file. It contains one case for the included coffee shop.
2. Open **Workspace → Migrate QA cases → Add documents** and select the file. Check that case `CART-01` is **Ready** and its proposal reads `click Add to cart | see $13.75`.
3. Select the case and choose **Add to campaign**. Choose the coffee shop and Local planner, then **Draft checks**. Review the steps and **Save to library** as `Coffee cart`.
4. Choose JSON delivery and run the campaign. Open **Inspect run** in the journal and check the cart total. **Ready** indicates valid syntax. A passing run confirms what happened in the browser.

Use **Save progress** before leaving a partially reviewed migration queue. Reopen its JSON with **Add documents**. Keep this file separate from campaign reports and database backups.

## Further reading

[Install or upgrade](beta.md) · [Desktop setup](desktop.md) · [Team roles](learning.md#shared-knowledge-and-optional-management) · [Test conditions](testing-options.md) · [Run QA Buddy against itself](setup-wizard.md#repeatable-checks)
