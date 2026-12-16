export function mountMaintenance(root, { api }) {
  root.innerHTML = `<article class="card">
    <h2>Backup, recovery and updates</h2>
    <p id="maintenanceScope"></p>
    <label><input type="checkbox" id="includePrivateConfig" /> Encrypt the backup and include configuration and runner pairings</label>
    <label id="backupPassphraseLabel" hidden>Recovery passphrase
      <input id="backupPassphrase" type="password" autocomplete="new-password" />
      <small>Use at least 16 characters. Keep this passphrase separately for recovery on another computer.</small>
    </label>
    <label id="backupEvidenceLabel" hidden><input type="checkbox" id="includeEvidence" /> Include screenshots and visual baselines (encrypted; up to 24 MiB)</label>
    <div class="actions">
      <button type="button" id="maintenanceBackup">Download backup</button>
      <button type="button" class="light" id="maintenanceDiagnostic">Download redacted diagnostic</button>
    </div>
    <details>
      <summary>Restore a backup</summary>
      <p>Restore replaces the test library, configuration records and history. Save a current backup first and stop active campaigns. Only use a file you trust.</p>
      <label>Backup JSON<input id="maintenanceFile" type="file" accept="application/json,.json" /></label>
      <div id="unlockBackup" hidden>
        <label>Recovery passphrase<input id="restorePassphrase" type="password" autocomplete="off" /></label>
        <button class="light" id="checkBackup">Check backup</button>
      </div>
      <p id="restorePreview" role="status"></p>
      <div id="restoreOptions" hidden>
        <label id="configOption"><input type="checkbox" id="restorePrivateConfig" /> Recover configuration into a new private folder</label>
        <label id="evidenceOption"><input type="checkbox" id="restoreEvidence" /> Restore missing screenshots and visual baselines</label>
        <label>Type <code id="confirmationText"></code> to confirm
          <input id="restoreToken" autocomplete="off" spellcheck="false" />
        </label>
        <button type="button" id="maintenanceRestore" disabled>Restore database records</button>
      </div>
    </details>
    <details><summary>Update status</summary><p id="updateInfo"></p><p id="updateGuidance"></p>
      <label>QA Buddy source ZIP<input id="releaseFile" type="file" accept=".zip,application/zip" /></label>
      <label>Expected SHA-256 from your release provider<input id="releaseHash" maxlength="64" autocomplete="off" /></label>
      <button class="light" id="verifyRelease">Check release file</button>
      <p id="releaseInfo" role="status"></p>
    </details>
    <details><summary>Diagnostic preview</summary><pre id="diagnostic"></pre></details>
    <p id="maintenanceStatus" role="status"></p>
  </article>`;
  const $ = (selector) => root.querySelector(selector);
  const show = (value) => ($('#maintenanceStatus').textContent = value);
  const download = (name, value) => {
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(value)], { type: 'application/json' }));
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  };
  async function refresh() {
    const info = await api('maintenance');
    $('#maintenanceScope').textContent = info.backupScope;
    $('#updateInfo').textContent = [
      info.update.current,
      info.update.revision && 'build ' + info.update.revision,
      info.update.dirty ? 'local changes present' : '',
    ]
      .filter(Boolean)
      .join(' · ');
    $('#diagnostic').textContent = JSON.stringify(info.diagnostic, null, 2);
    $('#updateGuidance').textContent = info.update.updatePolicy;
  }
  const busy = (button, task) => {
    button.onclick = async () => {
      button.disabled = true;
      try {
        await task();
      } catch (error) {
        show(error.message);
      } finally {
        button.disabled = false;
      }
    };
  };
  busy($('#verifyRelease'), async () => {
    const output = $('#releaseInfo');
    const file = $('#releaseFile').files[0];
    const expected = $('#releaseHash').value.trim().toLowerCase();
    if (!file || file.size > 64 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(expected)) {
      output.textContent = 'Select a source ZIP up to 64 MiB and enter its expected SHA-256.';
      return;
    }
    output.textContent = 'Checking release locally…';
    try {
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer())),
        (b) => b.toString(16).padStart(2, '0'),
      ).join('');
      if (digest !== expected) throw Error('Checksum mismatch. Do not install this file.');
      const version = await releaseVersion(file);
      output.textContent =
        'Checksum matches. Selected version ' +
        version +
        '. Compare it with the installed version above before updating.';
    } catch (error) {
      output.textContent = error.message;
    }
  });
  $('#releaseFile').onchange = $('#releaseHash').oninput = () => ($('#releaseInfo').textContent = '');
  $('#includePrivateConfig').onchange = () => {
    $('#backupPassphraseLabel').hidden = !$('#includePrivateConfig').checked;
    $('#backupEvidenceLabel').hidden = !$('#includePrivateConfig').checked;
    if (!$('#includePrivateConfig').checked) $('#includeEvidence').checked = false;
    $('#backupPassphrase').value = '';
  };
  busy($('#maintenanceBackup'), async () => {
    show('Preparing backup…');
    const includePrivateConfig = $('#includePrivateConfig').checked;
    const backup = await api('maintenance/backup', {
      includePrivateConfig,
      includeEvidence: $('#includeEvidence').checked,
      recoveryPassphrase: $('#backupPassphrase').value,
    });
    download(
      'qa-buddy-' +
        (includePrivateConfig ? 'recovery' : 'backup') +
        '-' +
        new Date().toISOString().slice(0, 10) +
        '.json',
      backup,
    );
    $('#backupPassphrase').value = '';
    $('#includeEvidence').checked = false;
    show('Backup downloaded. Store it separately from source releases.');
  });
  busy($('#maintenanceDiagnostic'), async () => {
    download('qa-buddy-diagnostic.json', await api('maintenance/diagnostic'));
    show('Diagnostic downloaded. Review it before sharing.');
  });
  let snapshot,
    check,
    revision = 0;
  function resetPreview() {
    revision++;
    check = null;
    $('#restoreToken').value = '';
    $('#restorePreview').textContent = '';
    $('#restoreOptions').hidden = true;
    $('#maintenanceRestore').disabled = true;
    show('');
  }
  function confirmText() {
    if (!check) return;
    $('#confirmationText').textContent =
      'RESTORE ' +
      check.token +
      ($('#restorePrivateConfig').checked ? ' CONFIG' : '') +
      ($('#restoreEvidence').checked ? ' EVIDENCE' : '');
    $('#restoreToken').value = '';
    $('#maintenanceRestore').disabled = true;
  }
  async function inspect() {
    resetPreview();
    const current = revision;
    try {
      const info = await api('maintenance/restore-check', {
        snapshot,
        recoveryPassphrase: $('#restorePassphrase').value,
      });
      if (current !== revision) return;
      check = info;
      $('#restorePreview').textContent =
        check.total +
        ' records from ' +
        new Date(check.createdAt).toLocaleString() +
        ' · ' +
        check.tables.test_library +
        ' library entries · ' +
        check.tables.campaigns +
        ' campaigns · ' +
        check.tables.runs +
        ' runs' +
        (check.evidenceFiles ? ' · ' + check.evidenceFiles + ' evidence files' : '');
      $('#evidenceOption').hidden = !check.evidenceFiles;
      if (!check.evidenceFiles) $('#restoreEvidence').checked = false;
      $('#restoreOptions').hidden = false;
      confirmText();
    } catch (error) {
      if (current === revision) $('#restorePreview').textContent = error.message;
    }
  }
  $('#maintenanceFile').onchange = async (event) => {
    const file = event.target.files[0];
    resetPreview();
    const current = revision;
    snapshot = null;
    $('#restorePassphrase').value = '';
    $('#restorePrivateConfig').checked = false;
    $('#restoreEvidence').checked = false;
    $('#unlockBackup').hidden = true;
    if (!file) return;
    if (file.size > 45 * 1024 * 1024) return show('Choose a QA Buddy backup up to 45 MiB.');
    try {
      const value = JSON.parse(await file.text());
      if (current !== revision) return;
      snapshot = value;
      const encrypted = snapshot?.format === 'qa-buddy-recovery-1';
      $('#unlockBackup').hidden = !encrypted;
      $('#configOption').hidden = !encrypted;
      $('#evidenceOption').hidden = !encrypted;
      if (encrypted) $('#restorePassphrase').focus();
      else await inspect();
    } catch {
      if (current === revision) show('Choose a valid QA Buddy backup JSON file.');
    }
  };
  $('#restorePassphrase').oninput = resetPreview;
  busy($('#checkBackup'), inspect);
  $('#restorePrivateConfig').onchange = confirmText;
  $('#restoreEvidence').onchange = confirmText;
  $('#restoreToken').oninput = () => {
    $('#maintenanceRestore').disabled =
      !check || $('#restoreToken').value !== $('#confirmationText').textContent;
  };
  $('#maintenanceRestore').onclick = async () => {
    if (!check || $('#restoreToken').value !== $('#confirmationText').textContent) return;
    const input = {
      snapshot,
      confirmation: $('#restoreToken').value,
      restorePrivateConfig: $('#restorePrivateConfig').checked,
      restoreEvidence: $('#restoreEvidence').checked,
      recoveryPassphrase: $('#restorePassphrase').value,
    };
    resetPreview();
    $('#maintenanceFile').disabled = true;
    $('#unlockBackup').hidden = true;
    $('#restorePassphrase').value = '';
    snapshot = null;
    show('Restoring records…');
    try {
      const result = await api('maintenance/restore', input);
      show(
        'Restored ' +
          result.restored +
          ' records. ' +
          (result.recoveredConfig ? 'Review the recovered files in ' + result.recoveredConfig + '. ' : '') +
          (result.restoredEvidence
            ? result.restoredEvidence +
              ' new evidence files were restored; existing identical files were reused. '
            : '') +
          'Restart QA Buddy to reload sites and profiles.',
      );
      await refresh();
    } catch (error) {
      show(error.message);
    } finally {
      $('#maintenanceFile').value = '';
      $('#maintenanceFile').disabled = false;
    }
  };
  refresh().catch((error) => show(error.message));
}

// Read only the checked source manifest in this tab. Nothing is extracted to the installation.
async function releaseVersion(file) {
  await import('./zip.min.js');
  const { ZipReader, BlobReader } = globalThis.zip;
  const reader = new ZipReader(new BlobReader(file), { useWebWorkers: false });
  const invalid = Error('Choose a checked QA Buddy source archive.');
  try {
    let count = 0,
      version;
    for await (const entry of reader.getEntriesGenerator()) {
      if (++count > 10000) throw invalid;
      if (entry.filename !== 'qa-buddy/package.json') continue;
      if (version || entry.encrypted || entry.uncompressedSize > 65536) throw invalid;
      let budget = 65536;
      const parts = [];
      await entry.getData(
        new WritableStream({
          write(chunk) {
            budget -= chunk.byteLength;
            if (budget < 0) throw invalid;
            parts.push(chunk);
          },
        }),
        { checkSignature: true },
      );
      const manifest = JSON.parse(await new Blob(parts).text());
      if (manifest.name !== 'jca-qa-buddy' || !/^[\w.+-]{1,64}$/.test(manifest.version || '')) throw invalid;
      version = manifest.version;
    }
    if (!version) throw invalid;
    return version;
  } finally {
    await reader.close();
  }
}
