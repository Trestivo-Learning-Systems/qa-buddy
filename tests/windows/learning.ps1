param([Parameter(Mandatory=$true)][string]$AgentPath)
$ErrorActionPreference = 'Stop'
$fixture = Join-Path $PSScriptRoot '../../artifacts/windows-fixture'
dotnet publish (Join-Path $PSScriptRoot 'Fixture/Fixture.csproj') -c Release -r win-x64 --self-contained false -o $fixture
if ($LASTEXITCODE -ne 0) { throw 'Fixture publish failed.' }

function Invoke-FixtureCommand($command, $expect = $true) {
  $agent.StandardInput.WriteLine(($command | ConvertTo-Json -Compress))
  $agent.StandardInput.Flush()
  $read = $agent.StandardOutput.ReadLineAsync()
  if (-not $read.Wait(30000)) { throw 'Agent response timed out.' }
  $result = $read.Result | ConvertFrom-Json
  if ($null -eq $result -or $result.ok -ne $expect) { throw "Unexpected $($command.op) result. $($result.error)" }
  return $result
}
foreach ($backend in @('uia2','uia3')) {
  $agent = New-Object System.Diagnostics.Process
  $agent.StartInfo.FileName = (Resolve-Path $AgentPath).Path
  $agent.StartInfo.UseShellExecute = $false
  $agent.StartInfo.RedirectStandardInput = $true
  $agent.StartInfo.RedirectStandardOutput = $true
  $agent.StartInfo.CreateNoWindow = $true
  $agent.StartInfo.EnvironmentVariables['QA_BUDDY_DESKTOP_ALLOWLIST'] = (Resolve-Path $fixture).Path
  [void]$agent.Start()
  try {
    $null = Invoke-FixtureCommand @{op='launch';path=(Resolve-Path (Join-Path $fixture 'Fixture.exe')).Path;backend=$backend}
    $view = Invoke-FixtureCommand @{op='snapshot'}
    if ($view.backend -ne $backend -or $view.text -match 'Secret field') { throw 'Provider or password filtering failed.' }
    if (@($view.controls | Where-Object name -eq 'Open').Count -ne 2) { throw 'Duplicate controls were collapsed.' }
    $null = Invoke-FixtureCommand @{op='click';name='Open'} $false
    $null = Invoke-FixtureCommand @{op='click';name='Blocked'} $false
    $null = Invoke-FixtureCommand @{op='fill';name='Search';value='Example'}
    $null = Invoke-FixtureCommand @{op='click';name='@id:Primary'}
    for ($i=0; $i -lt 20; $i++) {
      $next = Invoke-FixtureCommand @{op='snapshot'}
      if ($next.text -match 'Matched Example') { break }
      Start-Sleep -Milliseconds 100
    }
    if ($next.text -notmatch 'Matched Example') { throw 'Expected transition missing.' }
    Write-Host "$backend WinForms checks passed."
  } finally {
    try { $null = Invoke-FixtureCommand @{op='close'} } finally {
      $agent.StandardInput.Close()
      if (-not $agent.WaitForExit(5000)) { $agent.Kill() }
      $agent.Dispose()
    }
  }
}
