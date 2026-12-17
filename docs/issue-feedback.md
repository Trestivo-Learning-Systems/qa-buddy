# Clarifying the next step

**Desktop is the default.** Start a disposable guest learning session, approve vision sharing, then choose Explore with AI or Run supervised task. QA Buddy pauses for guidance when the model cannot identify a verified next step or gives conflicting evidence. Stay on Desktop and respond within five minutes.

- **Send hint to AI** asks the configured models to plan again using the suggestion, current screen and existing task. Use short directions such as “Look under Operations for the expense workspace.” Keep credentials and customer information out of hints.
- **Recheck screen** discards the current proposal and asks for a fresh assessment. A changed screen invalidates an outstanding choice.
- **Click selected control** in exploration uses a currently eligible navigation control. For supervised tasks, **Review proposed click** presents the exact action for separate approval. You can revise a proposal by sending a hint instead of approving it.
- **Stop here** ends the route without accepting the suggestion. Existing sandbox, identity, step limits, observed exceptions and outcome checks still apply.

## Optional issue threads

Managers can expand **Ask in Slack or Microsoft Teams** while answering a question, on a failed campaign or after a supervised task issue. Check the displayed channel ID and write a sanitized message. Only the text you submit, a short issue reference, and a request to reply are sent. The app does not attach images, task data, logs or credentials. Sending is explicit even if model routing is set to Offline.

Choose **Check replies** to fetch the thread. No public callback or inbound port is required. The sending manager can copy a short reply into the hint field, review it and submit it separately. A reply never authorizes an action. Replies are displayed as text. Open the channel for long replies or threads beyond the first page. The server keeps thread IDs in memory for up to 24 hours or until restart. Pending questions expire with the five-minute recording window. Closing Desktop ends the live session. The original channel thread remains available in the chat service.

## Server configuration

Set variables in the local API environment and restart the API. For Central, the default project inherits these settings and only server administrators with manager access can use them. Other projects do not inherit credentials. The dashboard does not need a Slack or Microsoft account. Provider access tokens must be provisioned and renewed separately. Use an approved test channel first.

| Service | Variables and access |
| --- | --- |
| Slack | Set `PACK_SLACK_CHANNEL` to a channel ID and `PACK_SLACK_TOKEN` to a token with [chat:write](https://docs.slack.dev/reference/methods/chat.postMessage/). Invite the app to the channel. If a different token is needed for [thread replies](https://docs.slack.dev/reference/methods/conversations.replies/), set `PACK_SLACK_READ_TOKEN` with `channels:history` for public channels or `groups:history` for private channels. |
| Microsoft Teams | Set `PACK_TEAMS_TEAM` to the team GUID, `PACK_TEAMS_CHANNEL` to the decoded channel ID and `PACK_TEAMS_TOKEN` to a delegated work or school Microsoft Graph access token with [ChannelMessage.Send](https://learn.microsoft.com/en-us/graph/api/channel-post-messages?view=graph-rest-1.0) and [ChannelMessage.Read.All](https://learn.microsoft.com/en-us/graph/api/chatmessage-list-replies?view=graph-rest-1.0). Messages use the delegated identity. |

A missing configuration leaves the dashboard available. After a delivery error, check the service before resending to avoid duplicates. Rate limits, expired tokens and channel access failures do not change the pending task.
