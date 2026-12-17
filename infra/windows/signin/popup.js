const api = globalThis.browser || chrome;
const form = document.querySelector('form');
const message = document.querySelector('#status');
async function update(action) {
  try {
    const fields = action === 'arm' ? Object.fromEntries(new FormData(form)) : {};
    const result = await api.runtime.sendMessage({ action, ...fields });
    if (!result?.status) throw Error();
    message.textContent = result.status;
    const events = result.events?.length
      ? result.events
      : (action === 'arm' && result.status.startsWith('Armed')) || result.settings
        ? ['No picker script reported yet. Check site access and the sign-in page.']
        : [];
    document.querySelector('#events').replaceChildren(
      ...events.map((event) => {
        const item = document.createElement('li');
        item.textContent = event;
        return item;
      }),
    );
    if (action === 'status' && result.settings)
      for (const [name, value] of Object.entries(result.settings))
        form.elements.namedItem(name).value = value;
    if (action === 'cancel') form.reset();
  } catch {
    message.textContent = 'Unavailable. Check the extension and complete sign-in manually.';
  }
}
form.onsubmit = (event) => {
  event.preventDefault();
  update('arm');
};
document.querySelector('#cancel').onclick = () => update('cancel');
update('status');
