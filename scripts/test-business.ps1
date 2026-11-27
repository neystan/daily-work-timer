#requires -Version 5.1
<# Disposable real-Tauri IPC verification. No Computer Use, synthetic input, or user database. #>
[CmdletBinding()]
param(
  [string]$ProbeExecutable = 'F:\DevTools\cargo-targets\daily-work-timer\release\business-probe.exe',
  [string]$OutputDirectory
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$probePath = [System.IO.Path]::GetFullPath($ProbeExecutable)
if (-not(Test-Path -LiteralPath $probePath -PathType Leaf) -or [System.IO.Path]::GetFileName($probePath) -ne 'business-probe.exe') { throw 'Build the dedicated business-probe.exe first.' }
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
  $runName = '{0}-{1}' -f (Get-Date).ToString('yyyyMMdd-HHmmss'), ([guid]::NewGuid().ToString('N').Substring(0,8))
  $OutputDirectory = Join-Path 'F:\DevTools\BusinessTests\DailyTimer' $runName
}
$outputPath = [System.IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $outputPath) { throw 'The disposable output directory must not already exist.' }
[void][System.IO.Directory]::CreateDirectory((Split-Path -Parent $outputPath))
$existingApps = @(Get-CimInstance Win32_Process -Filter "Name='daily-work-timer.exe' OR Name='native-desktop.exe' OR Name='每日工作计时器.exe'" -Property ProcessId,CreationDate,ExecutablePath)
$process = $null
$creationUtc = $null
$passed = $false
try {
  $process = Start-Process -FilePath $probePath -ArgumentList ('"' + $outputPath + '"') -WindowStyle Hidden -PassThru
  $null = $process.Handle
  $creationUtc = $process.StartTime.ToUniversalTime()
  Write-Host ('Isolated business probe PID {0}; output {1}' -f $process.Id,$outputPath)
  if (-not $process.WaitForExit(90000)) { throw 'The native business probe did not finish within 90 seconds.' }
  $report = Get-Content -LiteralPath (Join-Path $outputPath 'business-result.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  $passed = ($process.ExitCode -eq 0 -and $report.passed -eq $true -and $report.recovery.passed -eq $true -and $report.recovery.wasRunning -eq $true -and $report.recovery.restoredPaused -eq $true)
  $report | ConvertTo-Json -Depth 8 | Write-Output
} finally {
  if ($null -ne $process) {
    $process.Refresh()
    if (-not $process.HasExited) {
      $owned = Get-Process -Id $process.Id -ErrorAction SilentlyContinue
      if ($null -ne $owned -and $owned.Path -eq $probePath -and $owned.StartTime.ToUniversalTime() -eq $creationUtc) { $process.Kill(); [void]$process.WaitForExit(10000) }
    }
  }
  if (Test-Path -LiteralPath $outputPath) {
    $preservation = foreach ($prior in $existingApps) {
      $current = Get-CimInstance Win32_Process -Filter ('ProcessId={0}' -f $prior.ProcessId) -Property CreationDate,ExecutablePath
      [pscustomobject]@{ProcessId=$prior.ProcessId;SameProcessStillRunning=($null -ne $current -and $current.CreationDate -eq $prior.CreationDate -and $current.ExecutablePath -eq $prior.ExecutablePath)}
    }
    [pscustomobject]@{Passed=$passed;ComputerUse=$false;SyntheticInput=$false;UserDataAccessed=$false;ProbeSha256=(Get-FileHash -LiteralPath $probePath -Algorithm SHA256).Hash;ExistingApplications=@($preservation)} | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $outputPath 'runner-result.json') -Encoding UTF8
  }
}
if ($passed) { exit 0 } else { exit 1 }
