# macOS desktop runner

This is a **local, interactive** runner for a macOS app. It uses the macOS
Accessibility API and accepts newline-delimited JSON on standard input. It is
not a daemon, remote-control service, screen scraper, or global input logger.
It launches a fresh app instance and controls only that instance. It rejects a
bundle that is already running, never attaches to an existing app, and ends
only its own launched process on `close` or when standard input closes.

## Build and permissions

On the Mac that runs the test:

```sh
cd infra/macos/agent
chmod +x build.sh
./build.sh
```

The person running the binary must explicitly grant the terminal or runner
application **Accessibility** permission in macOS Privacy & Security. Grant
**Screen Recording** only if screenshot evidence is required. The runner does
not attempt to change either permission, and it returns a clear error if macOS
blocks an operation. Keep the Mac signed in and unlocked while a visible GUI
test is active.

## Protocol

Start the compiled binary and send one object per line. It writes one compact
response per line. Names are exact visible accessibility labels returned by
`snapshot`; prefer those names over screen coordinates.

```sh
./qa-buddy-macos-agent <<'EOF'
{"op":"launch","path":"/Applications/TextEdit.app"}
{"op":"snapshot"}
{"op":"screenshot","path":"/tmp/textedit.png"}
{"op":"close"}
EOF
```

| Request | Purpose |
|---|---|
| `{"op":"launch","path":"/absolute/App.app"}` | Launches one existing app bundle. Replaces no other process. |
| `{"op":"snapshot"}` | Returns visible labels and controls (`button`, `input`, `text`) from that app's accessibility tree. It never returns an input or secure-field value. |
| `{"op":"click","name":"Save"}` | Presses an exactly named accessibility element. |
| `{"op":"fill","name":"Document","value":"hello"}` | Sets a named accessibility field. Avoid passwords and secrets. |
| `{"op":"enter","name":"Search"}` | Focuses an element and sends Return only to the launched app. |
| `{"op":"screenshot","path":"/absolute/evidence.png"}` | Saves the launched app's first visible window as PNG. |
| `{"op":"point","x":42,"y":80,"path":"/absolute/evidence.png"}` | Clicks a coordinate relative to a saved screenshot. The PNG path lets the runner account for Retina scale. Use only after manual review. |
| `{"op":"events"}` | Reports that recording is intentionally unsupported: no global event tap, keyboard capture, or password recording. |
| `{"op":"close"}` | Terminates only the PID launched by this runner. |

The future QA Buddy runner adapter should keep the binary local and exchange
only declared test actions and screenshots with the API. Never expose this
stdin protocol on a network port. QA Buddy's desktop adapter defaults to this
compiled binary at `infra/macos/agent/qa-buddy-macos-agent`.
