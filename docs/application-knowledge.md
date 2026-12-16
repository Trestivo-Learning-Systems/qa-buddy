# Application knowledge

Open **Knowledge** and select an application. The dashboard builds a handbook from the latest library revisions, campaign plans, new execution evidence, discovery scans and human decisions. It runs locally without an AI provider. The API creates its PostgreSQL event table on startup. Include that database in backups. Existing scripts are included in the inventory. Historical actions are not reconstructed as new observations.

## Learn a decision

Write a choice between two to six exact, visible button or link names in a local web or Electron campaign. Separate names with a spaced slash.

```text
choose Pickup / Delivery | see Order summary
```

When the runner reaches this step, open the campaign journal and select an option. Choose the one-time exception for a special case. To teach a default, check the box and document why the option should normally apply. The runner stores the default only after the whole scenario passes. A later exception does not replace it. Use **Ask again** in Delivery to override it once or deliberately choose a replacement. Revoke an active default under **Knowledge → Decision memory**.

Defaults are keyed to the application, script and library revision when present, profile selection, role and lane, environment, test conditions, data policy, scenario position, preceding decisions, page and control fingerprints. A change can require a fresh decision. Reuse requires stable unique IDs on eligible, non-form controls. Dialogs, sensitive labels, MFA profiles and supervised execution do not teach automatic choices. Decisions are not sign-in approvals. Select **Supervised** for human approval at every step. A timeout or abort stops the run.

Enable **Human decisions and learning → Pause at ambiguous clicks** in Delivery to check local web and Electron clicks for multiple visible matches, an open dialog or a sensitive action name. These prompts are single-use. Match numbers follow visible document order. Abort if you cannot identify the appropriate item. These checks are heuristics. Document important choices explicitly. The optional detector does not interpret arbitrary business logic, native system prompts or every possible dialog.

## Visual navigation

Choose **Map screens** only in a disposable test environment. QA Buddy opens a fresh unsigned Chromium context, checks rendered pixels and link hit targets, clicks eligible same-origin anchors, then verifies each destination. It explores up to 20 screens, up to 80 controls per screen, with a one-minute traversal budget checked between screens. It keeps a screenshot digest and control labels, not the scan image or input values.

Discovery blocks submissions, redirects, WebSockets, cross-origin requests and common state-changing routes. It allows same-origin GET and HEAD documents and static resources. GET endpoints can still have side effects. Do not scan production. Off-screen links, ambiguous links, dialogs, authentication, query-driven routes and JavaScript-only navigation can need explicit tests. A listed link is not evidence that traversal worked. Use the map and discovery boundaries to review omissions. Native apps, remote runners and authenticated workflows can contribute campaign evidence but are outside guest discovery.

For an eligible path with unique link labels, choose **Create a test from a mapped route**. Supply the intended visible text yourself. QA Buddy copies the observed navigation and your assertion into Review. Verify the steps, then save to the library or run. The scan never makes a discovered heading the approved outcome.

## Review the handbook

- **Observed behavior** records the actual step statuses, decision selections and evidence from the runner. A failed check does not establish the opposite of its assertion.
- **Approved business rules** require an explicit approval for the selected workflow. Enter the intended policy even if current software behaves differently. Retire superseded rules. A default, an approved script or a passing test cannot create a business rule.
- **Expected test outcomes** are the script assertions. Correct the test in a new revision when a requirement changes.

The role matrix shows observed interface checks. Hidden text is not proof of server-side access denial. Functional notes, diagrams and training steps are generated from the recorded workflows. Review them with the business owner. The configuration inventory lists observed runner dependencies, not a full infrastructure audit.

Download the Markdown handbook or JSON evidence locally. Use synthetic data. Control labels, decision notes, names, URLs, IDs, claims and expected text may be sensitive. Keep credentials and personal information out of these fields. Retired rules and revoked defaults remain in the database history.

## Track progress

Save a checkpoint before and after a learning cycle to compare cumulative metrics for the selected application. The dashboard displays the latest 20 checkpoints. Empty denominators show a dash. A workflow lane is an exact scenario and role/coverage combination. Measurements start when event collection is installed.

| Measure | Numerator | Denominator |
| --- | --- | --- |
| Application discovery coverage | Screens reached | Eligible routes discovered in the latest scan |
| Workflow knowledge coverage | Lanes with execution evidence | Known workflow lanes |
| Autonomous completion rate | Passing rounds without sign-in or step intervention | Started rounds |
| Human intervention rate | Rounds requiring sign-in or a step decision | Started rounds |
| Repeated intervention rate | Step prompts after the first in the same scope | Step prompts |
| Knowledge confidence | Lanes with two latest passes in separate rounds and matching selections | Observed lanes |
| Documentation coverage | Observed lanes with an active approved rule | Known workflow lanes |
| Defect detection effectiveness | Confirmed defects linked to a failing observation | Confirmed detections plus recorded escapes |

Discovery coverage is relative to visible eligible routes, not the entire application. Confidence measures repeatability, not correctness. Rates can change while a round is active. Enter confirmed defects and escaped defects by a consistent unique reference. Reclassifying a reference updates its contribution. A failed check alone never counts as a confirmed defect.

## Integration check

Use a disposable database and include `http://127.0.0.1:4578/` in the API's `PACK_TARGETS`. Run `node scripts/intelligence-check.mjs` against the dashboard. It starts its own temporary application and records intentional passes, exceptions and failures.
