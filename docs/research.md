# Project research and workflow revisions

## Try a supervised dispatch test

1. Configure the [vision model and guest application](learning.md#explore-a-goal). In Administration open **AI & knowledge sources** for the project and application. Standalone managers use **Knowledge → Project research and workflow changes**.
2. Choose Offline with a loopback model. Add a manual titled “Dispatch scheduling” containing “Error E402 means no requested equipment type is available.” Save the settings.
3. In Desktop turn on **Learn this path** and open a fresh disposable guest session. Under **Explore a goal**, choose **Perform a task with synthetic test data**. Name the workflow “Reserve refrigerated vehicle”. Describe the goal, enter synthetic fields, specify the destination and give a unique reference to check there. Enable project saving and confirm the sharing and sandbox prompts.
4. Review proposed clicks and field mappings. If the application shows E402, check the quoted error, availability finding and manual reference. An unavailable vehicle can be an expected business constraint. Investigate the test setup before filing a defect.
5. With available equipment, run the complete workflow from a fresh session. After verification, find revision 1 in the project library. Select the saved workflow on another run, enter fresh values and update the expected reference.
6. If controls change, QA Buddy compares the previous path with live controls and can propose different steps. In **Knowledge → Project research and workflow changes**, inspect the changed steps, screen structure, findings, sources and proposed script. A project manager can approve a new revision or reject it. Approval checks that the original revision is still current.

A failed or partial run cannot replace the saved test. The report distinguishes structural changes from script changes. New expected text can also cause a script difference. Fill values are omitted from the step comparison. Review the full candidate, which includes synthetic data. A qualifying successful campaign replay that recovered a renamed control can also propose a label update. Ordinary scripted campaigns do not call research services.

## Choose sources

The initial AI plan can use project manuals, approved knowledge, maps, rules, contributions, library paths and prior successful runs for the same application. Matching uses shared words. Import reviewed text or extract it from a supported office file or PDF in the browser. Check extraction before saving. Each application allows 20 documents of up to 120,000 characters each, subject to the server request limit.

- **Offline** requires a loopback vision endpoint for goal exploration and supervised tasks. Search stays within the project.
- **Enterprise** allows internal search. Configure a dedicated read-only account for each service. [Confluence Cloud search](https://developer.atlassian.com/cloud/confluence/rest/v1/api-group-search/) uses PACK_RESEARCH_CONFLUENCE_SITE, PACK_RESEARCH_CONFLUENCE_EMAIL, PACK_RESEARCH_CONFLUENCE_TOKEN and PACK_RESEARCH_SPACE_KEY. [Microsoft Graph search](https://learn.microsoft.com/en-us/graph/api/search-query?view=graph-rest-1.0) uses PACK_SHAREPOINT_SITE and PACK_GRAPH_SEARCH_TOKEN. Supply a current bearer token and PACK_GRAPH_REGION where required. Token renewal is external.
- **Connected** also permits a vendor hostname through [Brave Search](https://api-dashboard.search.brave.com/documentation/services/web-search) with PACK_BRAVE_SEARCH_KEY. General web search requires a separate opt-in.

Set credentials on the server and restart it. See [.env.example](../.env.example). Additional central projects receive shared credentials only with PACK_RESEARCH_SHARED=1. PACK_VISION_SHARED=1 separately shares model configuration. Only share accounts if every participating project may access the same material. Configure each application independently.

## What leaves the project

Automatic research can retry planning once on an unfamiliar screen, missing control or error. The server chooses from up to 30 administrator-written phrases. Search services receive the approved phrase and configured scope. Leave phrases empty to prevent external searches. Use only generic public-safe terms. Each obstacle can query one to three providers in order of Confluence, SharePoint, vendor, then general web. Earlier providers can exhaust the limit. Each request times out after six seconds. Results are reused within the task and optionally cached for 15 minutes in project worker memory.

The configured vision model separately receives screenshots, optional OCR, task context, control labels and relevant excerpts, including internal content. Choose an endpoint authorized for all of that data. The research mode applies to goal exploration and supervised tasks. It does not reconfigure other vision tools. Source references list material supplied to the model. Verify its interpretation against the live application.

Use synthetic data only. Project backups can contain manuals, saved scripts, expected results and reports. Download the task report before leaving, especially if you stop early or project saving is off.

## Route difficult screens to additional models

One model is enough. Set PACK_VISION_MODEL for the primary model. PACK_VISION_ROUTES optionally adds reviewers in priority order. You can also supply the entire list in PACK_VISION_ROUTES. The limit is five models including the primary. Here is a local model with one optional hosted reviewer.

```dotenv
PACK_VISION_MODEL=ministral-3:8b
PACK_VISION_URL=http://127.0.0.1:11434/v1/chat/completions
PACK_VISION_ROUTES='[{"model":"gpt-6.3-astra","url":"https://api.openai.com/v1/responses","effort":"low","keyEnv":"PACK_VISION_KEY_REVIEW","on":["uncertain","exception","changed","unavailable"]}]'
```

Supply PACK_VISION_KEY_REVIEW through the API server environment. Use a separate PACK_VISION_KEY_* variable for each credential. Keep keys out of the routes JSON. The server supports Chat Completions and [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create/). The example uses [Astra with low reasoning effort](https://developers.openai.com/api/docs/models/gpt-6.3-astra). Restart the API server after changes.

Open **AI & knowledge sources → Model routing** to inspect the order and enable or disable additional models for the application. Offline mode excludes hosted routes from goal exploration and supervised task planning. When the primary is local the default is Offline. Choose Enterprise or Connected only if approved to share screenshots, OCR and project excerpts with the listed endpoints. The Desktop consent prompt lists possible destinations. Changing configuration affects new tasks. Direct preview questions and approved-label navigation use the primary model only.

Each decision starts with the first eligible model. A useful answer ends the chain unless a configured review trigger applies.

| Trigger | When QA Buddy asks for another opinion |
| --- | --- |
| uncertain | The answer requests research or lacks a usable action or destination. |
| exception | The model quotes an application error. Reviewers can clarify the same error. They cannot turn it into a click. |
| changed | The expected control from the saved path is missing. |
| unavailable | The previous call failed, timed out or returned unusable output. |

Each eligible reviewer normally runs once per planning pass. Omit on to accept all four triggers. A new research pass with additional evidence can run the chain again. Loopback Ollama chat on port 11434 with high, xhigh or max effort allows 120 seconds to first output, 45 seconds between nonempty output chunks and 300 seconds total. It requests at most 6,000 tokens. Other deep local calls have a 120-second timeout. Metrics include the time of the last nonempty delta, longest gap between deltas and delta count. A delta is a chunk, not necessarily a token. Other loopback Ollama Chat Completions calls on port 11434 allow 90 seconds for cold starts. Remaining calls have a 45-second timeout. On the local Ollama route, QA Buddy streams the response and waits for a complete answer before acting. The firstToken measurement includes all time before the first content or reasoning token. The afterFirstToken measurement covers the remainder of the stream. Provider load, queue, prompt and generation durations appear only when reported. Missing timings are unknown. A timed-out review preserves guidance and clears any proposed action. Route notices report the model, requested effort when set, trigger, elapsed time and HTTP status when available. They distinguish timeout, transport, rejected parameters, HTTP errors, incomplete output, malformed JSON and invalid response format without recording payloads or credentials. If a reviewer fails, QA Buddy keeps the previous guidance while trying any remaining eligible reviewers. Each additional hosted call may incur cost. The runner still checks the current screen and requests the same user approvals.

### Local Windows menu recovery

When a two-model local route starts with an uncertain answer and the reviewer both selects a control and claims arrival, or explicitly reaches the output limit, QA Buddy can ask the primary model one narrower question. It offers only distinct, verified search, find or browse entries in an already opened menu. The model returns a number or zero to stop. The runner still rechecks the live controls, focus and current window before acting.

This fallback cannot choose an editor launcher, send a raw key or declare arrival. It skips review-only screens, supervised tasks, changed routes, approved shortcut prompts and research retries. A disconnected stream, timeout or malformed choice never triggers another attempt. Look for **local search review** in the route notices.

## Record a session on the runner

1. On each recording runner, install FFmpeg with the libvpx-vp9 encoder. Set PACK_VIDEO_FFMPEG to its executable path if needed. Portable archives include the recording code and require a separate FFmpeg installation. Windows also needs QA_BUDDY_DESKTOP_ARTIFACTS for temporary images. On macOS allow Screen Recording for the native runner.
2. Choose **Session video** before opening a supervised Desktop session or launching a campaign. Video is off by default. Use guest sessions with synthetic data only. Signed-in profiles are blocked.
3. Choose **Keep all recordings**, **Delete on success** or **Keep only matching errors**. Matching uses a case-insensitive literal such as `E402`. Use a distinctive message, since any matching substring counts. QA Buddy checks failure details and task findings. A failed scripted check can also match the visible screen text. A passing test is deleted even if its screen contains the phrase.
4. Finish the session to see the local file path in Review. Campaign round reports show each scenario's result. Open the file on the machine that ran the test. The default folder is **QA Buddy/Videos** under the runner account's home directory. Set PACK_VIDEO_DIR on that machine to choose a private directory.

The runner samples the application window or browser viewport at about four frames per second and after actions. Video is silent WebM. Sampling can pause during native discovery, focus changes or slow actions. The limit is 14,400 frames per file. The service reports missed frames and encoder failures. Video files stay on the runner. The server receives the recording status and path. Existing screenshot, model-sharing and reporting settings apply independently.

Retention is evaluated at normal session close for each scenario. Delete on success keeps incomplete sessions. A manual session needs a passing final assertion or verified task and no earlier recorded error to count as successful. Matching requires a failure with the selected text. Abrupt shutdowns or disconnections can leave files behind. Restrict folder access and periodically review storage. Deletion removes the file from the filesystem and does not erase backups.
