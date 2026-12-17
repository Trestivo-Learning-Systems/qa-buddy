# QA capability backlog

Reviewed 17 December 2026. The first implementation prioritizes manual QA teams working with business applications. These items remain open.

| Deferred item | Why it remains open | Revisit when |
| --- | --- | --- |
| Native iOS and Android testing | Explicitly deferred by the product owner. Browser viewport checks do not exercise native applications. | The owner opts in and identifies target devices, OS versions and a pilot app. |
| Dedicated load generation | Browser navigation timing cannot establish capacity. Meaningful load tests need a workload, controlled environment and service limits. | A pilot supplies a representative traffic profile and agreed thresholds. Consider importing established load-tool results first. |
| Automatic writes to customer databases and API mutation testing | The order rehearsal demonstrates isolation. Production-like data needs application-specific ownership, retry and cleanup rules. | A sandbox owner approves a scoped adapter, credentials and recovery procedure. |
| Automatically approving repairs or dropping tests based on predicted impact | A changed label or keyword match cannot establish business intent. | A labeled history can measure missed regressions and incorrect substitutions. Keep human approval for changed assertions. |
| Unattended bulk execution and full source-to-run synchronization | The manifest records proposed plans. Edits, prerequisites and target identities can change before execution. | Stable source IDs and version mapping are agreed for a pilot tracker. Preserve explicit approval. |
| Full accessibility audit and perceptual visual matching | Current checks are heuristics and pixel bounds. They cannot certify compliance or distinguish intended rendering changes. | Agree on assistive technology coverage, dynamic regions and acceptable differences with pilot teams. |
| Enterprise throughput and commercial claims | Local tests demonstrate workflows only. No customer scale, savings or adoption data has been collected. | Benchmark concurrent runners and evaluate 20 cases each with three teams. Track setup effort, maintenance, missed failures and hands-on retest time. |
