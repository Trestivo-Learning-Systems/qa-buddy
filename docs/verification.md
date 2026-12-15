# Beta release verification

JCA QA Buddy is self-hosted beta software. A campaign can record a build, commit and environment, then evaluate whether the planned test evidence is complete. It does not deploy software or replace a human release decision.

## Start a release-aware campaign

Set a short build identifier and environment when creating a campaign. A commit is optional. QA Buddy stores a generated plan ID and plan version with the approved scenarios. Select **Both** only when the plan has applicable standard and adversarial scenarios for every selected identity.

The release decision appears on each round.

| Result | Meaning |
| --- | --- |
| Ready | The verified build completed every planned lane and identity within the configured gates. |
| Blocked | Failed checks exceed the allowed-failure gate. |
| Incomplete | A required lane is absent, a check was skipped, authentication needs an operator, timing exceeds its gate, or build identity is missing. |
| Exception | An identified person recorded a current-round exception. The underlying blocked or incomplete result remains visible. |

The default gate allows zero failures, requires build and environment values, and has no duration limit. A duration gate accepts milliseconds from 1 second through 24 hours. Exceptions carry a reason, approver, timestamp and optional expiry. They apply to one round only.

## Verify a repair

After a failed build is repaired, retain the campaign plan. The deployment callback must carry the current round, the tested build as `previousBuild`, a new `build`, the same `environment`, and, when a commit was recorded, `previousCommit` plus a new `commit`.

```json
{
  "round": 1,
  "previousBuild": "2026.12.15.100",
  "build": "2026.12.15.101",
  "environment": "staging",
  "previousCommit": "a1b2c3d",
  "commit": "d4e5f6a"
}
```

The callback bearer token still protects the endpoint. A stale, mismatched, duplicate or reused deployment receipt is rejected. Existing campaigns without release metadata remain supported and show unverified legacy evidence.

## Tracker delivery

The first failing round can create one Azure Boards work item, GitHub issue or Jira issue. Later failed rounds append evidence to that item. A passing verification appends its result as well. Check the tracker after a delivery error before retrying. Delivery is best-effort beta behavior and a failed tracker update never changes the recorded test result.

## What to preserve

Use dedicated test tenants and synthetic data. Record enough build and environment detail to locate the deployed code. Do not treat an all-green history from another build as release evidence. Use the dashboard’s run detail and downloaded JSON or HTML briefing as supporting evidence.
