# Pair a remote runner

In **Connections → Remote runners**, the local owner or standalone manager can pair a desktop over a tunnel. On the team server a server administrator can also pair over outbound HTTPS. Pairing uses one application ID, one approved application and a one-time code valid for ten minutes.

## Outbound HTTPS on a team server

1. On the team server, choose the project and open **Connections → Remote runners**. Select **Outbound HTTPS from runner**, give it a label and choose the application ID and type. Choose **Generate pairing code**. The form shows the team HTTPS address.
2. On a dedicated unlocked test desktop, extract the latest [verified package](components.md). Open **Start Runner.cmd** or **Start Runner.command**. Enter the same ID, approved app path and team HTTPS address. Use normal certificate verification unless you are [testing a self-signed server](central.md#self-signed-lab-certificate). Choose pairing and enter the code at the hidden prompt.
3. Wait for the runner to report that it has started, then choose **Verify and connect**. The desktop opens the outgoing HTTPS connection and polls the team server for work. It needs no inbound listener or tunnel. Leave it open while testing. After a server restart, the client retries as projects come online.
4. Reuse the saved connection on later starts with the same desktop user, app ID, path and server. Test certificate approval is requested each time. In **Administration → Runners**, an administrator can assign the runner to another project. Disconnect it separately in every project that should lose access.

For a source runner, set `PACK_RUNNER_SERVER` to the team HTTPS origin, configure exactly one local application, and generate a private `PACK_RUNNER_TOKEN` with `openssl rand -hex 32`. Provide the pairing code in `PACK_RUNNER_PAIR_CODE` on the first start only. Keep the token private and stable. For testing only, set `PACK_RUNNER_TEST_FINGERPRINT` in the client process to the full colon-separated SHA-256 fingerprint confirmed by the administrator. Run `npm run runner` in the desktop session. Remove that temporary setting after the test.

## Connect a desktop over a tunnel

Leave the team address blank on the desktop to use this mode.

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
- **Cannot connect**. Check that the runner is open and the application ID matches. For HTTPS check the team URL and certificate. For a tunnel check its API-host loopback port. For an expired code, generate a fresh one and restart pairing on the desktop.
- **Permission warning**. Check the [platform requirements](components.md) on the test desktop, then select **Verify** again. The Workspace readiness check covers the local machine.
- **End a session**. Finish the test, stop the runner with Ctrl+C and close any tunnel. The registration remains available for later use.
- **Remove a registration**. Finish active sessions and select **Disconnect**. This removes the API's registration and secret. A saved credential remains on the runner. Stop the runner and decline reuse when pairing again to create a new token.

## Storage and source runners

The API encrypts the endpoint, label, kind and runner token in `data/paired-runners.enc` using `PACK_AUTH_STATE_KEY`. Keep the key stable. If the store cannot be read, QA Buddy refuses pairing changes. [Back up the matching configuration and pairing file together](maintenance.md#choose-a-backup). Windows protects its saved token with the Windows user's DPAPI. macOS stores it in a private file under the user's Library/Application Support/QA Buddy directory.

For a [source runner](desktop.md#remote-runner-or-dedicated-vm), configure the application's catalog on the runner, set a private random `PACK_RUNNER_TOKEN` and supply the temporary `PACK_RUNNER_PAIR_CODE` for pairing. Existing manually configured endpoints continue to use their own token environment variables.

Paired runners can supply public test-profile IDs, labels, methods, optional second-factor categories and template names. The API validates the metadata before registration. Passwords, token names, certificate references, login URLs, verification text and browser state stay on the runner.
