/**
 * JCA QA Buddy reporter - posts each finished run to the local results API.
 * Registered in playwright.config.ts as ['./packages/reporter/index.mjs'].
 */
export default class QABuddyReporter {
  constructor(options = {}) {
    this.apiUrl = options.apiUrl ?? process.env.PACK_API_URL ?? 'http://127.0.0.1:4174';
    this.project = options.project ?? process.env.PACK_PROJECT ?? 'demo';
    this.metadata = Object.fromEntries(
      ['environment', 'build', 'commit', 'planId', 'planVersion']
        .map((key) => [
          key,
          options[key] ??
            process.env[`PACK_${key.replace(/[A-Z]/g, (letter) => `_${letter}`).toUpperCase()}`],
        ])
        .filter(([, value]) => value),
    );
    this.startedAt = new Date().toISOString();
    this.tests = new Map();
  }

  onTestEnd(test, result) {
    const id = test.id;
    if (!this.tests.has(id)) {
      this.tests.set(id, {
        caseId: test.annotations?.find((a) => a.type === 'caseId')?.description,
        title: test.title,
        titlePath: test.titlePath(),
        file: test.location.file,
        line: test.location.line,
        project: test.parent?.project?.()?.name ?? '',
        expectedStatus: test.expectedStatus,
        attempts: [],
      });
    }
    const entry = this.tests.get(id);
    entry.attempts.push({
      status: result.status,
      durationMs: result.duration ?? 0,
      errorMessage: result.error?.message,
    });
    entry.status = result.status;
    if (!result.error) delete entry.error;
    else {
      entry.error = { message: result.error.message, stack: result.error.stack };
    }
    for (const a of result.attachments ?? []) {
      entry.artifacts ??= [];
      entry.artifacts.push({ name: a.name, path: a.path, contentType: a.contentType });
    }
  }

  async onEnd(result) {
    if (process.env.PACK_SKIP_UPLOAD === '1' || process.argv.includes('--list')) {
      console.log('[jca-qa-buddy] upload deferred for this worker.');
      return;
    }
    const tests = [...this.tests.values()];
    const durationMs =
      result?.duration ?? tests.reduce((sum, t) => sum + t.attempts.reduce((s, a) => s + a.durationMs, 0), 0);

    const payload = {
      project: this.project,
      startedAt: this.startedAt,
      durationMs,
      metadata: this.metadata,
      tests,
    };

    try {
      const headers = { 'content-type': 'application/json' };
      if (process.env.PACK_REPORTER_USER && process.env.PACK_REPORTER_TOKEN) {
        const url = new URL(this.apiUrl);
        if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname))
          throw Error('Use HTTPS or loopback for team reporting.');
        headers.authorization =
          'Basic ' +
          Buffer.from(process.env.PACK_REPORTER_USER + ':' + process.env.PACK_REPORTER_TOKEN).toString(
            'base64',
          );
      }
      const res = await fetch(`${this.apiUrl}/api/runs`, {
        method: 'POST',
        headers,
        redirect: 'error',
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        console.error(`[jca-qa-buddy] API returned ${res.status}`);
      } else {
        const saved = await res.json();
        console.log(
          `[jca-qa-buddy] saved ${saved.runId} (${saved.passed} passed, ${saved.failed} failed, ${saved.flaky} flaky)`,
        );
      }
    } catch {
      // Never fail the test run because the local dashboard is down.
      console.log(
        `[jca-qa-buddy] results API not running at ${this.apiUrl} - skipping upload (start it with: npm run dev)`,
      );
    }
  }
}
