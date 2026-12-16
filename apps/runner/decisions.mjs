import { createHash } from 'node:crypto';

const sensitive =
  /delete|remove|destroy|approve|authoriz|confirm|pay|purchase|order|transfer|send|publish|submit|sign.?in|log.?in|password|passcode|token|verification|verify|2fa|mfa|security|permission|admin|grant|revoke|refund|charge|cancel|reset|discard|accept|agree|consent|save|create|disable|enable|unsubscribe/i;
const digest = (data) => createHash('sha256').update(JSON.stringify(data)).digest('hex');

async function inspect(handle) {
  return handle.evaluate((el) => {
    const attr = el.hasAttribute('data-testid') ? 'data-testid' : 'id';
    const id = el.getAttribute(attr);
    const unique =
      id &&
      el.getRootNode() === document &&
      document.querySelectorAll('[' + attr + '="' + CSS.escape(id) + '"]').length === 1;
    const href = el.getAttribute('href');
    const link = href && new URL(href, document.baseURI);
    return {
      page: location.href,
      tag: el.localName,
      type: el.type,
      role: el.getAttribute('role'),
      key: unique ? [attr, id] : null,
      href: link?.href,
      name: el.name,
      form: el.form?.action,
      plain:
        !el.form &&
        !el.closest('dialog,[role=dialog],[role=alertdialog]') &&
        (el.matches('button[type=button]') ||
          (el.matches('a[href]') &&
            !el.hasAttribute('download') &&
            link?.origin === location.origin &&
            !link.search &&
            !link.username &&
            !link.password)),
    };
  });
}

// Only click a reviewed label. Bind the choice to the same live element even while waiting.
export async function decisionFor(page, step, mobile) {
  const explicit = step.startsWith('choose ');
  const labels = explicit ? step.slice(7).split(' / ') : [step.slice(6)];
  const controls = (name) =>
    page.getByRole('button', { name, exact: true }).or(page.getByRole('link', { name, exact: true }));
  const options = [];
  const modal = await page
    .locator('dialog[open]:visible,[role=dialog]:visible,[role=alertdialog]:visible')
    .count();
  for (const label of labels) {
    const locator = controls(label);
    if (explicit || sensitive.test(label)) await locator.first().waitFor({ state: 'visible' });
    const handles = await locator.filter({ visible: true }).elementHandles();
    if (!explicit && !modal && handles.length <= 1 && !sensitive.test(label)) return null;
    if (!handles.length || handles.length > 8 || (explicit && handles.length !== 1))
      throw Error('Decision requires unique visible choices. Review the workflow.');
    for (const [i, handle] of handles.entries()) {
      const shape = await inspect(handle);
      const display =
        handles.length === 1
          ? label
          : label + ' · match ' + (i + 1) + (shape.key ? ' · ' + shape.key[1].slice(0, 60) : '');
      options.push({ label, display, shape, handle });
    }
  }
  const signature = digest(options.map((o) => [o.label, o.shape]));
  const reusable =
    explicit &&
    !modal &&
    options.every(
      ({ label, shape }) =>
        shape.key && shape.plain && !sensitive.test([label, ...shape.key, shape.href, shape.name].join(' ')),
    );
  return {
    signature,
    reusable,
    choices: options.map((o) => o.display),
    reason: explicit
      ? 'Documented workflow choice'
      : modal
        ? 'Dialog needs review'
        : options.length > 1
          ? 'Multiple matching controls'
          : 'Sensitive action',
    async perform(index) {
      if (
        (await page
          .locator('dialog[open]:visible,[role=dialog]:visible,[role=alertdialog]:visible')
          .count()) !== modal
      )
        throw Error('A dialog changed while waiting. Review the step again.');
      const selected = options[index];
      const { handle, label, shape } = selected;
      const matches = await controls(label).filter({ visible: true }).elementHandles();
      if (
        matches.length !== options.filter((option) => option.label === label).length ||
        !(await handle.evaluate(
          (el, current) => el.isConnected && el === current,
          matches[options.filter((option) => option.label === label).indexOf(selected)],
        )) ||
        digest(await inspect(handle)) !== digest(shape) ||
        !(await handle.isEnabled())
      )
        throw Error('The choice changed while waiting. Review the workflow again.');
      if (mobile) {
        await handle.focus();
        await handle.press('Enter');
      } else await handle.click();
    },
  };
}
