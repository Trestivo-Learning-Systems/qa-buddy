<#
.SYNOPSIS
  Resets the Windows test VM to its clean snapshot before a job.

.DESCRIPTION
  Uses Hyper-V checkpoints when the runner is the Hyper-V host, or PowerShell
  Direct for a guest VM. Adjust $VmName/$SnapshotName to your environment.
#>
param(
  [string]$VmName = $env:PACK_VM_NAME ?? 'pack-win11',
  [string]$SnapshotName = $env:PACK_VM_SNAPSHOT ?? 'clean-runner'
)

$ErrorActionPreference = 'Stop'

if (-not (Get-Command Get-VM -ErrorAction SilentlyContinue)) {
  Write-Host "Hyper-V cmdlets not available; assuming the runner already runs inside the VM. Skipping reset."
  exit 0
}

Write-Host "Restoring $VmName to checkpoint '$SnapshotName'"
Stop-VM -Name $VmName -Force -TurnOff -ErrorAction SilentlyContinue
Restore-VMSnapshot -VMName $VmName -Name $SnapshotName -Confirm:$false
Start-VM -Name $VmName
Write-Host 'Waiting for the VM to come back...'
Wait-VM -Name $VmName -For IPAddress -Timeout 300
Write-Host 'VM is ready.'
