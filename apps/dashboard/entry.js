const root = document.querySelector('#accountBody');
const message = document.querySelector('#accountError');
const signOut = document.querySelector('#signOut');

function error(text) {
  message.hidden = !text;
  message.textContent = text;
}
async function request(path = '', data) {
  const response = await fetch(
    '/api/account' + path,
    data
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        }
      : {},
  );
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Sign-in failed.');
  return result;
}
async function unlock(team) {
  document.querySelector('#account').remove();
  document.documentElement.classList.remove('locked');
  signOut.hidden = team;
  signOut.onclick = async () => {
    try {
      await request('/logout', {});
      location.reload();
    } catch {
      signOut.textContent = 'Retry sign out';
    }
  };
  await import('./studio.js');
}
function recover() {
  error('');
  document.title = 'Reset password · QA Buddy';
  root.innerHTML = `
    <b>LOCAL WORKSPACE</b>
    <h1 id="accountHeading">Reset your password</h1>
    <p>On the computer running QA Buddy, open <strong>Recover QA Buddy</strong> in the installation folder.
      On Linux run <code>npm run recover:owner</code>. Type <strong>RECOVER</strong> there to get a private code.
      It expires in ten minutes.</p>
    <form>
      <label>Recovery code<input name="code" type="password" autocomplete="one-time-code" maxlength="64" required /></label>
      <label>New password<input name="password" type="password" autocomplete="new-password" maxlength="512" required /></label>
      <small>Use a different password of at least 15 characters.</small>
      <label>Confirm new password<input name="repeat" type="password" autocomplete="new-password" maxlength="512" required /></label>
      <button type="submit">Reset password and sign out all sessions</button>
      <button type="button" class="light">Back to sign in</button>
    </form>`;
  const form = root.querySelector('form');
  form.elements.code.focus();
  form.querySelector('[type=button]').onclick = () => render();
  form.onsubmit = async (event) => {
    event.preventDefault();
    const { code, password, repeat } = Object.fromEntries(new FormData(form));
    if (password !== repeat) return error('The passwords don’t match. Enter the same password twice.');
    error('');
    for (const button of form.querySelectorAll('button')) button.disabled = true;
    try {
      await request('/recover', { code, password });
      form.reset();
      render();
      root
        .querySelector('h1')
        .insertAdjacentHTML(
          'afterend',
          '<p role="status">Password changed. All sessions were signed out. Use your existing username and new password.</p>',
        );
    } catch (err) {
      error(err.message);
      for (const button of form.querySelectorAll('button')) button.disabled = false;
    }
  };
}
const screens = {
  login: { title: 'Sign in', submit: 'Sign in', path: '/login' },
  starter: {
    title: 'Set up QA Buddy',
    help: 'Use the starter credentials in the launcher window or first-run guide. You’ll replace both before checking this computer.',
    submit: 'Sign in',
    path: '/login',
  },
  activate: {
    title: 'Choose your own sign-in',
    help: 'Replace both starter credentials to unlock the workspace. Use 3–64 characters for your username and at least 15 for your password.',
    submit: 'Save and check this computer',
    path: '/activate',
  },
  change: {
    title: 'Change username and password',
    help: 'Your library, history and settings stay in place. Choose a username of 3–64 characters and a different password of at least 15 characters. Other sessions and recovery codes will expire.',
    submit: 'Save and sign in',
    path: '/change',
  },
};
function render(mode = 'login') {
  error('');
  const { title, help, submit, path } = screens[mode];
  const activate = mode === 'activate';
  const changing = mode === 'change';
  const firstRun = activate || mode === 'starter';
  const choosing = activate || changing;
  const section = changing ? 'section-new ' : '';
  document.title = title + ' · QA Buddy';
  root.innerHTML = `
    <b>${firstRun ? (activate ? 'SETUP · 2 OF 3' : 'SETUP · 1 OF 3') : 'LOCAL WORKSPACE'}</b>
    <h1 id="accountHeading">${title}</h1>
    ${help ? `<p>${help}</p>` : ''}
    <form>
      ${
        changing
          ? `
        <label>Current username<input name="currentUsername" autocomplete="section-current username" maxlength="64" required /></label>
        <label>Current password<input type="password" name="currentPassword" autocomplete="section-current current-password" maxlength="512" required /></label>`
          : ''
      }
      <label>${choosing ? 'New username' : 'Username'}<input name="username" autocomplete="${section}username" maxlength="64" required /></label>
      <label>${choosing ? 'New password' : 'Password'}<input type="password" name="password" autocomplete="${section}${choosing ? 'new-password' : 'current-password'}" maxlength="512" required /></label>
      ${choosing ? `<label>Confirm new password<input type="password" name="repeat" autocomplete="${section}new-password" maxlength="512" required /></label>` : ''}
      <button type="submit">${submit}</button>
    </form>
    ${
      !firstRun
        ? `
      <button type="button" class="light" id="changeOwner">${changing ? 'Back to sign in' : 'Change username and password'}</button>
      ${changing ? '' : '<button type="button" class="light" id="recoverOwner">Forgot your password?</button>'}`
        : ''
    }`;
  const form = root.querySelector('form');
  if (!firstRun) {
    root.querySelector('#changeOwner').onclick = () => render(changing ? 'login' : 'change');
    if (!changing) root.querySelector('#recoverOwner').onclick = recover;
  }
  (form.elements.currentUsername || form.elements.username).focus();
  form.onsubmit = async (event) => {
    event.preventDefault();
    error('');
    const { repeat, ...data } = Object.fromEntries(new FormData(form));
    if (choosing && data.password !== repeat)
      return error('The passwords don’t match. Enter the same password twice.');
    const buttons = root.querySelectorAll('button');
    for (const button of buttons) button.disabled = true;
    try {
      const result = await request(path, data);
      form.reset();
      if (result.changeRequired) render('activate');
      else await unlock(false);
    } catch (err) {
      error(err.message);
      for (const button of buttons) button.disabled = false;
      if (activate && !(await request().catch(() => ({}))).changeRequired) location.reload();
    }
  };
}
try {
  const account = await request();
  if (account.mode === 'central') {
    const { startTeam } = await import('./central.js');
    await startTeam(account, { root, request, error, unlock });
  } else if (account.mode === 'team' || account.signedIn) await unlock(account.mode === 'team');
  else render(account.changeRequired ? 'activate' : account.firstRun ? 'starter' : 'login');
} catch {
  root.innerHTML =
    '<h1 id="accountHeading">QA Buddy is unavailable</h1><p>Check that the launcher is running and PostgreSQL is available, then try again.</p><button>Retry connection</button>';
  root.querySelector('button').onclick = () => location.reload();
}
