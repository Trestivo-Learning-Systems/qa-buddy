import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';

// Only reviewed build inputs may enter the portable publish directory.
export async function copyWindowsAgentSources(dir) {
  for (const name of [
    'Program.cs',
    'OwnedDesktop.cs',
    'GracefulClose.cs',
    'ProtectedLaunch.cs',
    'FormsState.cs',
    'IdentityCheck.cs',
    'DateReceipt.cs',
    'QABuddy.DesktopAgent.csproj',
  ])
    await copyFile(join('infra/windows/agent', name), join(dir, name));
}
