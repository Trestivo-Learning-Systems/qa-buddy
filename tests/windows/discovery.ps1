param([Parameter(Mandatory=$true)][string]$AgentPath)
$ErrorActionPreference = 'Stop'
$agentExe = (Resolve-Path $AgentPath).Path
$folder = Join-Path $PSScriptRoot '../../artifacts/windows-fixture'
$fixture = (Resolve-Path (Join-Path $folder 'Fixture.exe')).Path
dotnet publish (Join-Path $PSScriptRoot 'WpfFixture/WpfFixture.csproj') -c Release -r win-x64 --self-contained false -o "$folder/wpf"
if ($LASTEXITCODE -ne 0) { throw 'WPF fixture publish failed.' }
$shell = (Resolve-Path "$folder/wpf/WpfFixture.exe").Path
$scratch = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$null = New-Item -ItemType Directory $scratch

function Invoke-Probe($request, $expected = $true) {
  $request.requestId = ++$script:serial
  $agent.StandardInput.WriteLine(($request | ConvertTo-Json -Compress))
  $agent.StandardInput.Flush()
  $read = $agent.StandardOutput.ReadLineAsync()
  if (-not $read.Wait(28000)) { throw 'Probe timed out.' }
  $result = $read.Result | ConvertFrom-Json
  if ($result.op -ne $request.op -or $result.requestId -ne $request.requestId -or $result.ok -ne $expected) {
    throw "Unexpected $($request.op) response. $($result.error)"
  }
  return $result
}

function Start-Sample($exe, $mode, $marker) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $exe
  $info.UseShellExecute = $false
  $info.EnvironmentVariables['QA_BUDDY_FIXTURE_MODE'] = $mode
  $info.EnvironmentVariables['QA_BUDDY_FIXTURE_ACTIONS'] = $marker
  return [Diagnostics.Process]::Start($info)
}

$decoy = Start-Sample $fixture 'decoy' "$scratch/decoy"
$other = Start-Sample $shell 'decoy' "$scratch/other"
try {
  if (-not $decoy.WaitForInputIdle(5000) -or -not $other.WaitForInputIdle(5000)) { throw 'Decoy startup failed.' }
  foreach ($backend in @('uia2','uia3')) {
    foreach ($mode in @('modal','wpf','slow','ambiguous','crash','modal','wpf')) {
      $agent = New-Object System.Diagnostics.Process
      $agent.StartInfo.FileName = $agentExe
      $agent.StartInfo.UseShellExecute = $false
      $agent.StartInfo.RedirectStandardInput = $true
      $agent.StartInfo.RedirectStandardOutput = $true
      $agent.StartInfo.CreateNoWindow = $true
      $agent.StartInfo.EnvironmentVariables['QA_BUDDY_DESKTOP_ALLOWLIST'] = (Resolve-Path $folder).Path
      $agent.StartInfo.EnvironmentVariables['QA_BUDDY_FIXTURE_MODE'] = $mode
      $agent.StartInfo.EnvironmentVariables['QA_BUDDY_FIXTURE_PID'] = "$scratch/client"
      $agent.StartInfo.EnvironmentVariables['QA_BUDDY_FIXTURE_ACTIONS'] = "$scratch/actions"
      $exe = if ($mode -eq 'wpf') { $shell } else { $fixture }
      $script:serial = 0
      $client = $null
      [void]$agent.Start()
      try {
        $view = Invoke-Probe @{ op='launch'; backend=$backend; path=$exe; poll=($mode -in @('slow','ambiguous')) }
        if ($mode -ne 'wpf') {
          for ($i=0; $i -lt 80 -and !(Test-Path "$scratch/client"); $i++) { Start-Sleep -Milliseconds 50 }
          $client = [Diagnostics.Process]::GetProcessById([int](Get-Content "$scratch/client"))
          if ($client.Id -eq $decoy.Id) { throw 'Wrong process.' }
          Remove-Item "$scratch/client"
        }
        if ($mode -eq 'crash') {
          $agent.Kill()
        } else {
          if ($mode -eq 'ambiguous') {
            Start-Sleep -Milliseconds 800
            $probe = Invoke-Probe @{op='discover'}
            if ($probe.choices.Count -ne 2 -or $probe.controls) { throw 'Ambiguous discovery did not pause.' }
            $active = $probe.choices | Where-Object active
            if (!$active) { throw 'Focus did not reach the fixture.' }
            $probe = Invoke-Probe @{op='discover';choice=$active.number}
            for ($i=0; $i -lt 25 -and $probe.pending; $i++) {
              Start-Sleep -Milliseconds 100
              $probe = Invoke-Probe @{op='discover'}
            }
            if ($probe.pending) { throw 'Approved choice did not resolve.' }
          }
          if ($mode -in @('modal','wpf')) {
            $expected = if ($mode -eq 'modal') { '@id:Cancel' } else { '@id:Reload' }
            $snapshot = Invoke-Probe @{op='snapshot'}
            foreach ($state in @($view,$snapshot)) {
              if ($state.controls.selector -notcontains $expected -or $state.text -match 'Splash|decoy|Secret field|Ready') {
                throw "Unexpected opening inventory in $backend $mode"
              }
            }
            if (Test-Path "$scratch/actions") { throw 'Input occurred during inspection.' }
            $null = Invoke-Probe @{op='click';name='@id:missing'} $false
            $null = Invoke-Probe @{op='snapshot'}
            if ($mode -eq 'modal') {
              $null = Invoke-Probe @{op='click';name='Open'} $false
              $null = Invoke-Probe @{op='click';name='@id:Cancel'}
              Start-Sleep -Milliseconds 500
              $parent = Invoke-Probe @{op='snapshot'}
              if ($parent.controls.selector -notcontains '@id:Details') { throw 'Parent missing after Cancel.' }
              Remove-Item "$scratch/actions" -ErrorAction SilentlyContinue
            }
          }
          $closed = Invoke-Probe @{op='close'}
          if ($closed.cleanup -ne 'closed') { throw 'Cleanup unverified.' }
        }
        if ($client -and !$client.WaitForExit(5000)) { throw 'Disposable process survived.' }
        if ($other.HasExited -or $decoy.HasExited -or (Test-Path "$scratch/decoy") -or (Test-Path "$scratch/other")) {
          throw 'A pre-existing window was affected.'
        }
        Write-Host "$backend direct $mode passed. Pre-existing windows unchanged."
      } finally {
        if (!$agent.HasExited) {
          $agent.StandardInput.Close()
          if (!$agent.WaitForExit(5000)) { $agent.Kill() }
        }
        $agent.Dispose()
        if ($client) { $client.Dispose() }
      }
    }
  }
} finally {
  foreach ($process in @($decoy,$other)) {
    if (!$process.HasExited) { $process.Kill() }
    $process.Dispose()
  }
  Remove-Item -Recurse -Force $scratch
}
