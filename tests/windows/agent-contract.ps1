param(
  [Parameter(Mandatory = $true)][string]$AgentPath
)

$ErrorActionPreference = 'Stop'
$resolved = (Resolve-Path $AgentPath).Path

$process = New-Object System.Diagnostics.Process
$process.StartInfo.FileName = $resolved
$process.StartInfo.UseShellExecute = $false
$process.StartInfo.RedirectStandardInput = $true
$process.StartInfo.RedirectStandardOutput = $true
$process.StartInfo.CreateNoWindow = $true
[void]$process.Start()
try {
  $process.StandardInput.WriteLine('{"op":"not-a-command"}')
  $process.StandardInput.Flush()
  $response = $process.StandardOutput.ReadLine() | ConvertFrom-Json
  if ($response.ok -ne $false -or $response.error -notmatch 'Unsupported op') {
    throw 'Agent did not return the expected JSON error response.'
  }
  Write-Host 'Desktop agent pipe contract passed.'
} finally {
  if (-not $process.HasExited) { $process.Kill() }
  $process.Dispose()
}
