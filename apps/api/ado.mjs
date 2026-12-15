import { send, requireValid } from './http.mjs';

// Keep the PAT server-side and send it only to the Azure DevOps Services host.
export function boards(env) {
  const org = env.PACK_ADO_ORG?.trim();
  const project = env.PACK_ADO_PROJECT?.trim();
  const type = env.PACK_ADO_TYPE?.trim() || 'Bug';
  const pat = env.PACK_ADO_PAT?.trim();
  if (!pat || ![org, project, type].every((value) => value && !/[/\\?#\x00-\x1f]|^\.{1,2}$/.test(value))) {
    return null;
  }
  const base = 'https://dev.azure.com/' + [org, project].map(encodeURIComponent).join('/');
  return {
    destination: `${org}/${project} · ${type}`,
    async create(title, body) {
      const html = body
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', '<br>');
      const field = type.toLowerCase() === 'bug' ? 'Microsoft.VSTS.TCM.ReproSteps' : 'System.Description';
      const response = await send(
        `${base}/_apis/wit/workitems/$${encodeURIComponent(type)}?api-version=7.1`,
        [
          { op: 'add', path: '/fields/System.Title', value: title.replace(/[\r\n]/g, ' ') },
          { op: 'add', path: '/fields/' + field, value: html },
        ],
        {
          'content-type': 'application/json-patch+json',
          authorization: 'Basic ' + Buffer.from(':' + pat).toString('base64'),
        },
      );
      const created = await response.json().catch(() => null);
      requireValid(
        Number.isSafeInteger(created?.id) && created.id > 0,
        'No work item ID returned. Check Boards before filing manually.',
        502,
      );
      return { id: created.id, type, url: `${base}/_workitems/edit/${created.id}` };
    },
    async append(id, body) {
      requireValid(Number.isSafeInteger(id) && id > 0, 'Invalid existing work item.', 400);
      const html = body
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', '<br>');
      await send(
        `${base}/_apis/wit/workitems/${id}?api-version=7.1`,
        [{ op: 'add', path: '/fields/System.History', value: html }],
        {
          'content-type': 'application/json-patch+json',
          authorization: 'Basic ' + Buffer.from(':' + pat).toString('base64'),
        },
        'PATCH',
      );
      return { id, type, url: `${base}/_workitems/edit/${id}` };
    },
  };
}
