# Pair a remote runner

A local owner or team manager can register a remote application under **Connections → Remote runners**. Pairing uses a one-time code and an authenticated tunnel. The portable runner creates the connection without a manual catalog entry or a shared dashboard password.

## Connect a desktop

1. On the QA Buddy host, open **Connections → Downloads**. [Verify and extract the package](components.md) on the dedicated test desktop. Keep it signed in and unlocked.
2. If [managed SSH](#managed-ssh-tunnel-optional) is configured, select that option and skip the manual tunnel command. Otherwise, on the **API host**, start an authenticated tunnel to the runner's loopback port 4180. For example, with SSH access already configured, replace the user and host in the command below. Leave the tunnel open.

   ```sh
   ssh -N -L 127.0.0.1:4181:127.0.0.1:4180 qa@windows-vm
   ```

3. In **Connections → Remote runners**, enter the fields below and choose **Generate pairing code**. The code is valid once for ten minutes. Generating another code for the same ID replaces the previous pending code.

   | Field | Windows example | Mac example |
   | --- | --- | --- |
   | Runner label | Windows QA | Mac QA |
   | Application ID | `windows-qa` | `macos-qa` |
   | Application type | Windows app | macOS app |
   | API-host tunnel endpoint | `http://127.0.0.1:4181` | `http://127.0.0.1:4181` |

   The examples use the same local port for one connection at a time. For simultaneous tunnels use a separate API-host port for each and update its endpoint.

4. On the **test desktop**, open **Start Runner.cmd** or **Start Runner.command**. Use the matching application ID and the absolute path to the approved EXE or app bundle. Choose pairing if prompted and enter the code. Leave the runner open.
5. Back in QA Buddy, choose **Verify and connect** before the code expires. Check that the runner appears, select **Verify** and resolve any permission or dependency warnings before testing.

## Managed SSH tunnel (optional)

To let QA Buddy open the tunnel, list approved SSH aliases in the API host’s private `.env` and restart QA Buddy. For example, a host with two aliases would use the following setting.

```sh
PACK_RUNNER_SSH_HOSTS=windows-qa,macos-qa
```

Each alias must already work with that host's existing SSH configuration and keys. In **Remote runners**, choose **Managed SSH tunnel**, select one of those aliases, and enter the runner's loopback port (normally `4180`). QA Buddy starts a loopback-only forward with batch mode, strict host-key verification, and bounded reconnect attempts. It never accepts an SSH command, host name, key path, SSH option, or remote address from the browser.

Set up the host alias, key access and known-host entry outside QA Buddy. If SSH is unavailable, host-key verification fails, or the runner is down, pairing fails without exposing SSH output or credentials. Disconnecting the runner, a failed pairing, or API shutdown closes its managed tunnel. Manual loopback-tunnel pairing remains available and needs no SSH configuration.

## Reconnect, troubleshoot or disconnect

- **Next session**. Reopen the runner with the same user, app ID and path. A managed tunnel reconnects with its saved alias and port after API restart. A manual tunnel must be reopened by its operator. Select **Verify** before starting a campaign.
- **Cannot connect**. Check that the runner process is open, the tunnel terminates on API-host loopback, and the port and application ID match. For an expired code, generate a fresh one and restart pairing on the desktop.
- **Permission warning**. Check the [platform requirements](components.md) on the test desktop, then select **Verify** again. The Workspace readiness check covers the local machine.
- **End a session**. Finish the test, stop the runner with Ctrl+C and close the tunnel. The registration remains available for later use.
- **Remove a registration**. Finish active sessions and select **Disconnect**. This removes the API's registration and secret. A saved credential remains on the runner. Stop the runner and decline reuse when pairing again to create a new token.

## Storage and source runners

The API encrypts the endpoint, label, kind and runner token in `data/paired-runners.enc` using `PACK_AUTH_STATE_KEY`. Keep the key stable. If the store cannot be read, QA Buddy refuses pairing changes. [Back up the matching configuration and pairing file together](maintenance.md#choose-a-backup). Windows protects its saved token with the Windows user's DPAPI. macOS stores it in a private file under the user's Library/Application Support/QA Buddy directory.

For a [source runner](desktop.md#remote-runner-or-dedicated-vm), configure the application's catalog on the runner, set a private random `PACK_RUNNER_TOKEN` and supply the temporary `PACK_RUNNER_PAIR_CODE` for pairing. Existing manually configured endpoints continue to use their own token environment variables.

Paired runners can supply public test-profile IDs, labels, methods, optional second-factor categories and template names. The API validates the metadata before registration. Passwords, token names, certificate references, login URLs, verification text and browser state stay on the runner.
