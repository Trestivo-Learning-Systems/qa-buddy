# Review a release in JCA QA Buddy

## Start with the decision

1. Open [Reports](http://127.0.0.1:4175/#reports). Choose the application and project you intend to ship. Select a period and **Refresh report**. A project is the campaign name or the suite's reported project. Standalone reports have no application mapping.
2. Read **Campaign queue** before judging the pass rate. It shows current work across dates for the selected project and application. An operator may need to finish 2FA, a repair may need verification, or a campaign may have exhausted its attempts.
3. Compare the scored counts and the rate with the preceding period. Select a daily bar for its UTC date and counts. Check **Results by role** for missing identities or browser projects. Verify that critical journeys actually ran.
4. Inspect **What changed** and **Frequent failures**. Open the run and follow **Inspect baseline** for the earlier evidence. A recovered check can still appear in historical failure counts. Check the latest campaign round before assigning work.
5. Expand a check for its diagnostic, attempt history and available evidence. New campaign runs also record the ordered steps, elapsed time and where execution stopped. Later steps marked **not run** were never attempted. Supervised approval time is outside step timing. Older records and standalone imports may lack step or attempt detail.
6. For an unresolved defect, open the campaign. Review the delivery receipt before creating another issue. Jira, GitHub and Azure DevOps failure descriptions include the round totals, scenario, step outcomes and timing. After deployment, follow the [retest workflow](../README.md#test-until-fixed). A fresh round verifies the same plan.

For example, if 18 checks pass, two fail and five are skipped, the pass rate is 90%. A skipped payment journey still needs a decision. If both failures pass after deployment, the historical total still includes the two failures. Use the new round to show the recovery.

## How to interpret the numbers

| Measure | Definition |
| --- | --- |
| Pass rate | Total passed divided by passed plus failed across all matching runs. Timeouts and interruptions count as failures. A dash indicates no scored checks. Empty and all-skipped runs are incomplete. A declared expected failure counts as meeting the expectation. An unexpected pass needs investigation. |
| Period comparison | Rolling 7, 30 or 90 days against the immediately preceding equal interval, with the same filters. Differences use percentage points. Changes in test mix can move the rate. All history has no previous window. |
| Flaky pass | A failed attempt followed by a final pass in the same check execution. The ranking counts affected runs divided by runs with a scored observation of that check. A successful later repair round is separate. |
| Run time | Sum of recorded run durations. Parallel runs can overlap. Check durations include attempts where available. The slowest-check ranking excludes skips. |
| First attempt | Checks which passed on their first recorded attempt divided by checks with first-attempt detail. This exposes recovery through retries. It is unavailable for imported records without attempts. |
| What changed | Each scored check compared with its preceding observation in the window. A pass followed by failure is new, two failures are persistent and a failure followed by a pass is fixed. A skip breaks the comparison. This is a history of changes. |
| Run baseline | The previous available round in the same campaign, or the most recent earlier standalone run from the same project and input format sharing a file and test key. Run detail can look outside the period. Renaming a check or lane can break continuity. |

Use unique scenario names within a file and lane. The overview groups duplicate observations in one run and gives failures priority. Older artifacts and attempts without a check ID can be ambiguous. Results by role describe observed executions only. QA Buddy does not infer untested requirements, a build revision or production readiness from pass rate.

## Share the evidence

- **HTML** opens offline. Use **Print / save PDF** on the briefing for a portable document. Browser printing from the dashboard reflects the visible view.
- **CSV** lists up to the latest 100 matching runs from Reports or every check from a single run. Formula-like values receive a leading apostrophe.
- **JSON** contains the overview or individual run data. Use the campaign journal's JSON for the approved plan and full repair history.
- **JUnit XML** exports the selected run with test cases, failures, skips, durations and retry counts. Import it as a test result in your build system.

Run downloads include every check regardless of the on-screen search. Reports retain up to 5,000 matching runs in this self-hosted beta. Treat reports as sensitive. Review titles, input values, target URLs, file names, diagnostic messages and tracker references before distributing them. Use synthetic test data. Screenshots remain separate.

## Evidence identity

The reporter accepts optional `metadata` with `environment`, `build`, `commit`, `planId` and `planVersion`. QA Buddy records those values with the run and shows build provenance in run detail. Reposting identical normalized evidence is safe and returns the existing run. Reusing a run ID for changed evidence is rejected. This protects local history from an accidental overwrite.

Each check may provide a stable `caseId`. It remains the comparison identity when a title changes. Without one, QA Buddy derives an identity from the planned title path and lane. A normal failure is an unexpected failure. A Playwright expected failure is reported separately as an expected failure. A pass where failure was expected and a timeout or interruption are unexpected outcomes. Expected outcome handling helps interpretation. It does not replace a release decision.

## Pin a baseline and follow repairs

Open a run and select **Pin as baseline**. In a later round of that campaign or a comparable standalone run, choose **Compare with pinned run**. Return to the automatic comparison at any time. The browser saves the baseline reference and last report filters locally. A baseline must be earlier and comparable. The API accepts an optional URL-encoded `baseline` run ID.

**Repair follow-up** measures campaigns with a failed round in the selected period. It counts repeated failures and campaigns that passed a subsequent retest. Mean time runs from the first selected failure start through the end of the passing retest. It includes time waiting for a deployment or operator. This is campaign history, not an issue tracker SLA.

**All runs CSV** follows the API cursor through every page. Standard overview downloads use the returned page. Use `limit` from 1 to 5,000 and supply the returned `page.nextCursor` as `cursor` with the same filters until it is null. Each page is read separately. Avoid changing data while preparing an audit export.

## Local API and limits

Fetch [the last 30 days](http://127.0.0.1:4174/api/reports?days=30) with `GET /api/reports`. Use `days=7`, `30`, `90` or `all` and optional URL-encoded `project` and `target` values. Use `GET /api/runs/<run-id>` for detail. Keep the local API private.

Summary totals cover the full selection. The response includes up to 90 active UTC dates, 40 roles or lanes, 40 current campaigns, 30 changes, 20 entries per ranking and 100 runs. The dashboard previews eight changes, eight frequent failures, eight slow checks, ten retry entries and twelve runs. Narrow the selection to investigate a specific project.
