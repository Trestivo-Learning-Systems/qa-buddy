# From a manual case to a verified repair

## Start with a known result

In Workspace choose **Use the $13.75 cart check**. This selects the bundled web demo, Local planner and Standard QA. Draft checks, review the cart action and choose delivery. Keep JSON. Add the real build and environment when evaluating release readiness. A green functional result alone cannot establish which build ran.

For your own cases, use **Migrate QA cases → Plan all ready cases**. Download the source manifest before staging the first plan. It maps source files and IDs to proposed scenarios and plan numbers. Keep it private. The manifest contains approved or imported text and does not contain execution receipts. The planner considers the entire queue, including rows hidden by filters. It respects the 16-scenario and 12,000-character limits and counts existing requirements against the first draft.

Review each plan, then add it to setup and save it with a distinct name. Return through Workspace for a fresh draft. Remaining plans are recalculated from cases that have not been staged. Save progress before reloading. For a filtered subset, choose **Select next batch**. Neither action starts unattended testing.

## Review a failure

In Round reports open **Investigate failure**. Review the step number, action, duration, suggested investigation and previous failure count. The comparison uses the same target, plan text, mode, profiles, test options, fixture policy, environment and scenario title within the loaded journal. The last clean build requires a verified ready round without failures or skips. Managed fixture cleanup is recorded separately for each new round. These suggestions never edit an assertion or approve a repair.

## Review business risks

In application knowledge open **Quality signals**. Enter a requirement, change or defect reference and description. Compare suggested workflows with the intended business rule. Select the signal and workflow and choose **Confirm workflow link**. You can link a workflow with no matching keywords. **Revoke workflow link** removes the association from current coverage and preserves the history.

A current pass is a linked workflow with a successful latest observation in the past 30 days. A failure takes priority over older successes. The table counts known workflows by steps and lane, including role. It can include different builds and browser conditions. Use the campaign gate to verify the particular build. Keyword matches alone never prove coverage.

## Run the disposable order rehearsal

With project dependencies, Chromium and a disposable PostgreSQL database available, set PACK_TEST_DATABASE_URL in the shell, then run `npm run rehearse`. The database account needs permission to create a schema. The command does not read the installation's .env. It creates a random schema and a temporary working directory, starts an authenticated loopback fixture and outcome service, and runs two campaign rounds in Chromium. The sandbox stores synthetic records only in memory.

1. A read-only health check verifies HTTP status and a JSON field. The browser submits an order under a fresh reference. The screen says Submitted, but the shipping adapter returns false. The gate blocks.
2. The sample switches to the repaired behavior and submits a deployment receipt to the campaign handler. A second namespace isolates the retest. The screen and shipping record now agree. The script requires clean fixture receipts for both rounds and a ready decision for the replacement build.

The command prints elapsed time, removes its own schema and deletes temporary evidence on normal exit. The service in [order-sandbox.mjs](../scripts/order-sandbox.mjs) demonstrates idempotent setup and cleanup. It cannot reset a customer database. Build an application-specific service using the [managed fixture contract](beta.md#repeat-tests-with-disposable-data).

## Check a release from CI

Use a trusted team's viewer account or a trusted campaign JSON download. Supply the expected identifiers from the deployment job independently of the evidence. Do not source them from an untrusted pull request. For a team API set PACK_API_URL to the trusted HTTPS origin or a loopback HTTP address, QA_VIEWER to the viewer name, and QA_VIEWER_TOKEN through the pipeline secret store. For offline use, set QA_CAMPAIGN_FILE instead. A file is a snapshot, so ensure the job receives the correct artifact and protect it from edits.

```sh
export QA_CAMPAIGN="$CAMPAIGN_ID"
export QA_ROUND=2
export QA_BUILD="$BUILD_ID"
export QA_ENVIRONMENT=staging
export QA_COMMIT="$GIT_SHA"
export QA_JUNIT="$ARTIFACT_DIR/qa-release.xml"
node scripts/release-gate.mjs
```

QA_COMMIT is optional for campaigns without commit tracking. QA_JUNIT is optional and must name a new file. The live lookup waits up to two minutes while testing or reporting. Run this after the [deployment callback](azure-devops.md). The command emits a JSON summary and, if requested, one JUnit release check. Publish the existing run-level JUnit separately for individual checks.

Exit 0 requires a clean ready round, exact expected identifiers, complete coverage, no failures or skips and confirmed managed cleanup. Exit 1 means the evidence did not qualify, including exceptions or a nonzero failure count within an allowance. Exit 2 indicates a configuration, retrieval or output error. Fail the job on either nonzero exit. The command does not deploy software.
