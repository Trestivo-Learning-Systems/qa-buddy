import { createHash } from 'node:crypto';
import { requireValid } from './http.mjs';

export function confluenceConfig(env = process.env) {
  const {
    PACK_CONFLUENCE_SITE: site,
    PACK_CONFLUENCE_SPACE: space,
    PACK_CONFLUENCE_EMAIL: email,
    PACK_CONFLUENCE_TOKEN: token,
  } = env;
  if (!site || !space || !email || !token) return null;
  if (!/^https:\/\/[a-z0-9-]+\.atlassian\.net$/i.test(site) || !/^\d+$/.test(space)) return null;
  return { site, space, authorization: 'Basic ' + Buffer.from(email + ':' + token).toString('base64') };
}
const html = (value) =>
  String(value ?? '—')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\n', '<br />');
export function pageBody(data) {
  const table = ({ title, columns, rows }) =>
    '<h2>' +
    html(title) +
    '</h2>' +
    (rows.length
      ? '<table><tbody><tr>' +
        columns.map((c) => '<th>' + html(c) + '</th>').join('') +
        '</tr>' +
        rows.map((row) => '<tr>' + row.map((c) => '<td>' + html(c) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table>'
      : '<p>No evidence yet.</p>');
  return (
    '<p>Maintained by QA Buddy. Keep manual notes on a separate page.</p>' +
    '<p>Observed behavior records evidence. Approved business rules describe intent. Assertions define expected outcomes.</p>' +
    table({
      title: 'Knowledge measures',
      columns: ['Measure', 'Value', 'Basis'],
      rows: data.metrics.map((m) => [m.name, m.value === null ? '—' : m.value + '%', m.basis]),
    }) +
    data.sections.map(table).join('')
  );
}
export async function sendPage(config, link, data, send = fetch) {
  const value = pageBody(data);
  requireValid(
    Buffer.byteLength(value) < 2000000,
    'Handbook exceeds the 2 MB publishing limit. Download locally.',
  );
  const fingerprint = createHash('sha256').update(value).digest('hex');
  if (link?.fingerprint === fingerprint) return { page: link.page, version: link.version, fingerprint };
  const id = link?.page;
  const payload = {
    spaceId: config.space,
    title: 'QA Buddy · ' + data.target,
    status: 'current',
    body: { representation: 'storage', value },
  };
  if (id) {
    requireValid(/^\d+$/.test(id) && Number.isInteger(link.version), 'Invalid Confluence page link.');
    payload.id = id;
    payload.version = { number: link.version + 1, message: 'Update QA Buddy handbook' };
  }
  const response = await send(config.site + '/wiki/api/v2/pages' + (id ? '/' + id : ''), {
    method: id ? 'PUT' : 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: config.authorization,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  }).catch(() => null);
  requireValid(
    response?.ok,
    response?.status === 409
      ? 'Page version conflict. Check manual edits in Confluence.'
      : 'Confluence did not confirm publication. Check the page and connection.',
    502,
  );
  const page = await response.json();
  requireValid(
    /^\d+$/.test(page.id) && (!id || String(page.id) === id) && Number.isInteger(page.version?.number),
    'Invalid Confluence receipt.',
    502,
  );
  return { page: String(page.id), version: page.version.number, fingerprint };
}

export async function pageStatus(db, target) {
  const config = confluenceConfig();
  if (!config) return null;
  const {
    rows: [link],
  } = await db.query('SELECT * FROM handbook_pages WHERE target=$1', [target]);
  if (link && (link.site !== config.site || link.space !== config.space)) return { blocked: true };
  return {
    site: config.site,
    space: config.space,
    page: link?.page,
    version: link?.version,
    automatic: !!link?.auto_sync,
    error: link?.last_error,
    updated: link?.updated_at,
  };
}
export async function publish(db, target, report, automatic = false) {
  const config = confluenceConfig();
  requireValid(config, 'Configure Confluence first.');
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      'INSERT INTO handbook_pages(target,site,space) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',
      [target, config.site, config.space],
    );
    const {
      rows: [link],
    } = await client.query('SELECT * FROM handbook_pages WHERE target=$1 FOR UPDATE', [target]);
    requireValid(
      config.site === link.site && config.space === link.space,
      'Confluence destination changed. Check the stored link.',
    );
    if (!automatic || (link.auto_sync && link.page)) {
      const data = await report(target);
      const { page, version, fingerprint } = await sendPage(config, link, data);
      if (fingerprint !== link.fingerprint)
        await client.query(
          'UPDATE handbook_pages SET page=$2,version=$3,fingerprint=$4,updated_at=now(),last_error=NULL WHERE target=$1',
          [target, page, version, fingerprint],
        );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    await client.query(
      "UPDATE handbook_pages SET auto_sync=false,last_error='Sync paused. Check the page version and service account.' WHERE target=$1",
      [target],
    );
    throw err;
  } finally {
    client.release();
  }
}

export function startSync(db, report) {
  if (!confluenceConfig()) return;
  let busy = false;
  setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const { rows } = await db.query(
        'SELECT target FROM handbook_pages WHERE auto_sync AND page IS NOT NULL',
      );
      for (const { target } of rows)
        await publish(db, target, report, true).catch(() => console.warn('Confluence sync paused.'));
    } catch {
      console.warn('Confluence sync unavailable.');
    } finally {
      busy = false;
    }
  }, 60000).unref();
}
