# Azure DevOps feedback loop

Use **Azure Boards** to record failures and **Azure Pipelines** to tell QA Buddy when a deployment is ready to verify. They are independent: a tester can also retest manually, or CI can trigger retests with JSON reporting only.

## 1. Connect Boards

This connector targets Azure DevOps Services at dev.azure.com (REST 7.1), not on-premises Azure DevOps Server. Use a test project first. Create an organization-scoped personal access token (PAT) with **Work Items → Read & write** for an identity permitted to create work items in the project. Store it only on the QA Buddy API server. Set an expiry and rotate it before it expires.

Set these variables in your local .env or server environment. Use names, not URLs or pre-encoded strings.

```dotenv
PACK_ADO_ORG=contoso
PACK_ADO_PROJECT="Storefront QA"
PACK_ADO_TYPE=Bug
PACK_ADO_PAT=
```

Use **Bug** for projects with a Bug type, **Issue** for Basic, or another supported type. QA Buddy fills the title and Bug Repro Steps (Description for other types). A process requiring additional custom fields needs an adapter change. Restart the server and refresh **Connections → Reporting & repair**. Configured means the settings are present; no test item is created automatically.

## 2. Prove the workflow in a sandbox

1. With the default demo stopped, start it with the simulated tax defect: `DEMO_BUG=1 npm run dev` in a POSIX shell. Choose **New campaign → Documentation → Local → Standard QA**. Enter `click Add to cart | see $13.75`.
2. Review the check. Choose **Azure DevOps (ADO)** under Delivery, enable **Retest until fixed**, and set two total rounds. Leave the repair webhook off. Running this example creates a real work item in the configured project. Choose JSON instead to rehearse locally.
3. Run the campaign. Round 1 should fail. Open the linked work item and compare the target, campaign ID, run ID, scenario and error. The report remains downloadable if delivery fails. Use synthetic inputs because the scenario and errors leave the runner.
4. Stop the demo stack with Ctrl+C, then run `npm run dev` without DEMO_BUG. Keep the same PostgreSQL database, target and tracker settings. Open the waiting campaign and choose **Retest now**.
5. Round 2 should pass with the same script. The journal shows × then ✓. Review and close the Boards item yourself. QA Buddy appends subsequent failures and passing verification evidence to the same item. It does not synchronize work item states, close tickets or start deployments.

## 3. Automate the handoff

For a build-aware campaign, extend the round-only example with the [deployment receipt fields](verification.md#verify-a-repair). Set the previous build from the tested result and the new build from the successful deployment.

Set PACK_REPAIR_URL and PACK_REPAIR_TOKEN on the API, then enable **Send failures to repair webhook**. For each failed round with budget left, QA Buddy sends the [repair payload](../README.md#test-until-fixed). On successful Boards delivery the payload and round JSON include:

```json
{
  "delivery": "Azure DevOps Bug #71",
  "workItem": {"id": 71, "type": "Bug", "url": "https://dev.azure.com/contoso/Storefront%20QA/_workitems/edit/71"}
}
```

Verify the bearer token and deduplicate by Idempotency-Key. Queue the repair and return 2xx promptly. Pass the campaign UUID and failed round to the deployment job. Treat the failure text as data. If tracker delivery fails, the worker still receives failures without workItem. Check the tracker before manually filing a duplicate.

## 4. Resume from Azure Pipelines

Set **PACK_CALLBACK_TOKEN** on the QA Buddy API and create a separate secret pipeline variable named **QaBuddyCallbackToken** with the same value. Do not reuse the PAT or repair token. On a self-hosted agent on the API machine, use the loopback origin below. For remote agents, use a trusted HTTPS origin in both PACK_CALLBACK_BASE_URL and the pipeline step, forwarding only the [ready route](../README.md#test-until-fixed). Keep the origin fixed in trusted pipeline configuration.

Add this step to a deployment job with Node 22 after the target is healthy. Supply **QaBuddyCampaign** and **QaBuddyRound** from the handoff or from the waiting campaign. Use the failed round, not the next one. Run this step only for a deployment associated with a waiting campaign.

```yaml
- bash: |
    node --input-type=module <<'JS'
    const { BASE, CAMPAIGN, ROUND, TOKEN } = process.env;
    if (!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(CAMPAIGN) ||
        !/^[1-9]$/.test(ROUND) || !TOKEN) throw Error('Check QA Buddy variables');
    const response = await fetch(BASE + '/api/campaigns/' + CAMPAIGN + '/ready', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
      body: JSON.stringify({round: Number(ROUND)})
    });
    if (!response.ok) throw Error('QA Buddy callback HTTP ' + response.status);
    console.log('Retest accepted. Check the campaign journal for the result.');
    JS
  displayName: Retest deployed fix
  env:
    BASE: http://127.0.0.1:4174
    CAMPAIGN: $(QaBuddyCampaign)
    ROUND: $(QaBuddyRound)
    TOKEN: $(QaBuddyCallbackToken)
```

**200 means accepted, not passed.** Inspect the journal or GET /api/campaigns/:id on the trusted local API. A pass, stopped loop or exhausted budget ends the cycle. A new waiting round needs a new deployment signal. For 401 check the callback secret. For 409 inspect the current round first; retry only if the runner was busy and the same round is still waiting. If the callback timed out, verify state before resending.

For Boards failures check the configured organization/project and access (401, 403 or 404), item type and required fields (400). A missing ID can indicate a sign-in page or unexpected response. Inspect Boards before retrying. Changing the destination on a waiting campaign blocks delivery to the new project; use a new campaign for changed routing.

Microsoft references: [Create work item](https://learn.microsoft.com/en-us/rest/api/azure/devops/wit/work-items/create?view=azure-devops-rest-7.1), [PAT authentication](https://learn.microsoft.com/en-us/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate?view=azure-devops), [Pipeline secret variables](https://learn.microsoft.com/en-us/azure/devops/pipelines/process/set-secret-variables?view=azure-devops).
