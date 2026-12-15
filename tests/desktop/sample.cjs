// A disposable Electron target. Run with a separately installed Electron runtime.
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const profile = fs.mkdtempSync(path.join(app.getPath('temp'), 'qa-buddy-fixture-'));
app.setPath('userData', profile);
app.on('quit', () => fs.rmSync(profile, { recursive: true, force: true, maxRetries: 2 }));
app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 640, height: 450, show: process.argv.includes('--show') });
  const html = `<!doctype html><body style="font:32px Arial;background:white">
  <h1>Flight log</h1><button style="font:28px Arial" onclick="document.querySelector('p').textContent='Saved'">Save</button><p>Ready</p></body>`;
  await window.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
});
