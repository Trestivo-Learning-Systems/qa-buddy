<#
.SYNOPSIS
  Bootstraps a Windows runner for the JCA QA Buddy E2E platform.

.DESCRIPTION
  Installs the toolchain, downloads the GitHub Actions runner, and registers it
  for the local repository. The runner MUST be started interactively at logon
  (not as a Windows service): UI automation needs the logged-in desktop.

  Run from an elevated PowerShell prompt on the Windows VM/host:
    .\bootstrap-runner.ps1 -RepoUrl http://git.internal/pack/AutomatedTestingTool -RunnerToken $env:RUNNER_TOKEN
#>
param(
  [Parameter(Mandatory = $true)][string]$RepoUrl,
  [Parameter(Mandatory = $true)][string]$RunnerToken,
  [string]$RunnerVersion = '2.333.1',
  [string]$RunnerDir = 'C:\actions-runner',
  [switch]$EnableDeveloperMode,
  [switch]$InstallDesktopTooling
)

$ErrorActionPreference = 'Stop'

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'Run this script from an elevated PowerShell prompt.'
}

Write-Host '[1/6] Configuring Windows for UI automation'
powercfg /change standby-timeout-ac 0
powercfg /change monitor-timeout-ac 0
# Keep the desktop awake and unlocked for UIA-based tests.
Set-ItemProperty -Path 'HKLM:\SYSTEM\CurrentControlSet\Control\Power' -Name 'HibernateEnabled' -Value 0 -ErrorAction SilentlyContinue

if ($EnableDeveloperMode) {
  Write-Host '      enabling Developer Mode (required by WinAppDriver)'
  New-Item -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' -Force | Out-Null
  Set-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock' -Name 'AllowDevelopmentWithoutDevLicense' -Value 1
}

Write-Host '[2/6] Installing Chocolatey packages'
if (-not (Get-Command choco -ErrorAction SilentlyContinue)) {
  Set-ExecutionPolicy Bypass -Scope Process -Force
  [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.ServicePointManager]::SecurityProtocol -bor 3072
  Invoke-Expression ((New-Object System.Net.WebClient).DownloadString('https://community.chocolatey.org/install.ps1'))
}
choco install -y --no-progress nodejs-lts git microsoft-edge dotnet-8-sdk 7zip

Write-Host '[3/6] Verifying toolchain'
node --version
npm --version
dotnet --version

Write-Host '[4/6] Downloading the Actions runner'
New-Item -ItemType Directory -Path $RunnerDir -Force | Out-Null
$zip = Join-Path $env:TEMP "actions-runner-win-x64-$RunnerVersion.zip"
if (-not (Test-Path $zip)) {
  Invoke-WebRequest -Uri "https://github.com/actions/runner/releases/download/v$RunnerVersion/actions-runner-win-x64-$RunnerVersion.zip" -OutFile $zip
}
if (-not (Test-Path (Join-Path $RunnerDir 'config.cmd'))) {
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $RunnerDir)
}

Write-Host '[5/6] Registering the runner'
Push-Location $RunnerDir
try {
  ./config.cmd --url $RepoUrl --token $RunnerToken --labels 'windows,x64,desktop' --unattended --replace
} finally {
  Pop-Location
}

if ($InstallDesktopTooling) {
  Write-Host '[6/6] Installing desktop automation tooling'
  $repoRoot = Resolve-Path "$PSScriptRoot\..\.."
  dotnet publish "$PSScriptRoot\agent\QABuddy.DesktopAgent.csproj" -c Release -r win-x64 --self-contained false -o "$repoRoot\artifacts\windows-agent"
  if ($LASTEXITCODE -ne 0) { throw 'Windows desktop agent build failed.' }
  Write-Host 'Configure the approved app and scratch directories per tests/windows/README.md.'
}

Write-Host ''
Write-Host 'Registration done. Start the runner INTERACTIVELY at logon, not as a service:'
Write-Host "  $RunnerDir\run.cmd"
Write-Host 'For auto-start, register a Scheduled Task triggered "At log on" that runs run.cmd in the user session.'
Write-Host 'Then take a VM snapshot and configure the job to reset to it before each run.'
