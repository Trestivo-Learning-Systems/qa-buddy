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
| Pass rate | Total passed divided by passed plus failed across all matching runs. Timeouts and interruptions count as failures. A dash indicates no scored checks. Empty and all-skipped runs are incomplete. Results use actual outcomes, including tests with an expected failure. |
| Period comparison | Rolling 7, 30 or 90 days against the immediately preceding equal interval, with the same filters. Differences use percentage points. Changes in test mix can move the rate. All history has no previous window. |
| Flaky pass | A failed attempt followed by a final pass in the same check execution. The ranking counts affected runs divided by runs with a scored observation of that check. A successful later repair round is separate. |
| Run time | Sum of recorded run durations. Parallel runs can overlap. Check durations include attempts where available. The slowest-check ranking excludes skips. |
| What changed | Each scored check compared with its preceding observation in the window. A pass followed by failure is new, two failures are persistent and a failure followed by a pass is fixed. A skip breaks the comparison. This is a history of changes. |
| Run baseline | The previous available round in the same campaign, or the most recent earlier standalone run from the same project and input format sharing a file and test key. Run detail can look outside the period. Renaming a check or lane can break continuity. |

Use unique scenario names within a file and lane. The overview groups duplicate observations in one run and gives failures priority. Older artifacts and attempts without a check ID can be ambiguous. Results by role describe observed executions only. QA Buddy does not infer untested requirements, a build revision or production readiness from pass rate.

## Share the evidence

- **HTML** opens offline. Use **Print / save PDF** on the briefing for a portable document. Browser printing from the dashboard reflects the visible view.
- **CSV** lists up to the latest 100 matching runs from Reports or every check from a single run. Formula-like values receive a leading apostrophe.
- **JSON** contains the overview or individual run data. Use the campaign journal's JSON for the approved plan and full repair history.
- **JUnit XML** exports the selected run with test cases, failures, skips, durations and retry counts. Import it as a test result in your build system.

Run downloads include every check regardless of the on-screen search. Treat reports as sensitive. Review titles, input values, target URLs, file names, diagnostic messages and tracker references before distributing them. Use synthetic test data. Screenshots remain separate.

## Local API and limits

Fetch [the last 30 days](http://127.0.0.1:4174/api/reports?days=30) with `GET /api/reports`. Use `days=7`, `30`, `90` or `all` and optional URL-encoded `project` and `target` values. Use `GET /api/runs/<run-id>` for detail. Keep the local API private.

Summary totals cover the full selection. The response includes up to 90 active UTC dates, 40 roles or lanes, 40 current campaigns, 30 changes, 20 entries per ranking and 100 runs. The dashboard previews eight changes, eight frequent failures, eight slow checks, ten retry entries and twelve runs. Narrow the selection to investigate a specific project.
