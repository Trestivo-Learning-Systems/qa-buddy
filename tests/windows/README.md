# Windows lane

Native Windows desktop testing cannot run on macOS. This lane is scoped for a
Windows 11 VM or physical runner (see the design: interactive session required,
snapshot reset between jobs).

## Agent contract

A small .NET agent wraps FlaUI (MIT) and exposes it over HTTP:

```http
POST /session            { "appPath": "C:\\Program Files\\Contoso\\app.exe" }
POST /session/{id}/find  { "by": "AutomationId", "value": "SaveButton" }
POST /session/{id}/click
POST /session/{id}/type  { "text": "hello" }
GET  /session/{id}/screenshot
DELETE /session/{id}
```

The TypeScript fixture will live in `packages/testkit` and talk to this agent,
so Windows tests sit beside web tests:

```ts
test('saves a file', async ({ winApp }) => {
  await winApp.launch('notepad.exe');
  await winApp.window('Untitled - Notepad').type('hello');
});
```

## Runner prerequisites

1. Windows 11 Pro VM (x64 preferred), autologon enabled, screen unlocked.
2. GitHub Actions runner started interactively at logon - not as a service
   (services run in Session 0 and cannot see the desktop).
3. FlaUI agent installed, .NET 8 runtime, Developer Mode enabled.
4. VM snapshot reset before each job; no secrets on fork PRs.
