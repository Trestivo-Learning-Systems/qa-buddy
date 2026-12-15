# Local system learning

System learning is optional in the self-hosted beta. It reads the requirements you supply or explores up to three approved pages through the configured target. It stores a local, versioned draft under the runner's private data directory.

Review the proposed scenario changes before approval. The draft lists the supplied requirements and the checks that appear to cover each one. Requirements with no matching check remain visible as uncovered. Approval records the source and plan digests for the campaign. It does not change an existing campaign, alter a requirement, or make a learned expectation authoritative. Editing an approved plan invalidates its approval. Relearn after a meaningful application change.

Use test or staging systems and synthetic values. Source material, scenario names and diagnostics can contain business data. Do not paste credentials, production records or customer data. The learning journal is local runner data and should be included in local backup and retention decisions.

When a plan changes application state, prepare a disposable fixture or reset the test tenant outside QA Buddy. A new browser context alone does not reset server data. The beta warns about likely state-changing actions, but cannot safely infer how a third-party application should clean up records.
