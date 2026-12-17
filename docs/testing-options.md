# Beta testing options

JCA QA Buddy starts each scenario in a fresh browser context. The options in **Test conditions** make that context explicit and produce evidence alongside the scenario results.

## Browser and environment

Choose Chromium, Firefox or WebKit for a web application. Install the selected engines on the runner with `npx playwright install chromium firefox webkit`. Electron, macOS and Windows targets retain their configured engine and window.

Choose one locale and time zone when a journey depends on formatting, dates or language. Use the application default for ordinary checks. Choose **Slow connection** to delay approved same-origin requests. Offline blocks approved requests, so use it after a page has loaded or in an explicitly offline-capable scenario.

## Additional evidence

- **Basic accessibility checks** find a missing document language or title, image alternative text, unlabeled editable fields, unnamed buttons and untitled frames. They complement manual keyboard and assistive-technology review.
- **Visual fingerprint** records a SHA-256 digest and byte size of the current rendered image. Use guest checks on the local web runner. Open the image inside Round reports and inspect it before approving it as a baseline. A changed image shows the changed-pixel count and its bounding area for review. Approval never rewrites the recorded release decision. Visual capture is disabled for signed-in identities. An approved baseline is local to the target, scenario lane, browser, locale, time zone and network condition. It can be reused by later campaigns with those same conditions.
- **Navigation timing** records browser navigation and DOM-content-loaded timing. It is diagnostic evidence, not a performance service-level agreement.
- **Read-only API assertions** permit steps in the form `api GET /health | status 200` and `api GET /order/QA-42 | json /paid = true`. JSON paths use RFC 6901-style pointers and compare JSON values exactly. Requests must stay on the selected application origin. They do not permit writes, headers or credentials in the plan.

## File inputs and safe data

Use `upload Evidence = sample.pdf` only for an input labeled **Evidence** and a synthetic file stored under `data/fixtures/`. QA Buddy rejects folders, large files and paths outside that folder. Keep fixtures out of the source release if they contain business data.

Use disposable accounts, unique test records and a documented reset mechanism for any journey that changes data. A fresh browser context does not reset server-side state. Signed-in sessions retain the existing screenshot restrictions.
