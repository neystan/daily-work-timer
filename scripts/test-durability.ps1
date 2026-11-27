#requires -Version 5.1
<# Real process termination and independent-file transfer; never accesses the ordinary data directory. #>
[CmdletBinding()]
param(
  [string]$ProbeExecutable = 'F:\DevTools\cargo-targets\daily-work-timer\release\durability-probe.exe',
  [string]$OutputDirectory,
  [double[]]$KillOffsetsSeconds = @(12.15, 13.05, 14.65)
)
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$sourcePath = [IO.Path]::GetFullPath($ProbeExecutable)
if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf) -or [IO.Path]::GetFileName($sourcePath) -ne 'durability-probe.exe') { throw 'Build the internal durability-probe.exe first.' }
if ($KillOffsetsSeconds.Count -lt 2 -or @($KillOffsetsSeconds | Where-Object { $_ -lt 10 -or $_ -gt 20 }).Count -gt 0) { throw 'Use at least two offsets between 10 and 20 seconds.' }
$testRoot = [IO.Path]::GetFullPath('F:\DevTools\BusinessTests\DailyTimer')
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
  $OutputDirectory = Join-Path $testRoot ('durability-{0}-{1}' -f (Get-Date).ToString('yyyyMMdd-HHmmss'), [guid]::NewGuid().ToString('N').Substring(0,8))
}
$outputPath = [IO.Path]::GetFullPath($OutputDirectory)
if (-not $outputPath.StartsWith($testRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Output must be a new child of the dedicated F: test directory.' }
if (Test-Path -LiteralPath $outputPath) { throw 'Output directory must not already exist.' }
[void][IO.Directory]::CreateDirectory((Join-Path $outputPath 'bin'))
$probePath = Join-Path $outputPath 'bin\durability-probe.exe'
Copy-Item -LiteralPath $sourcePath -Destination $probePath
$existingApps = @(Get-CimInstance Win32_Process -Filter "Name='daily-work-timer.exe' OR Name='native-desktop.exe' OR Name='每日工作计时器.exe'" -Property ProcessId,CreationDate,ExecutablePath)
$cases = @()
$children = @()
$passed = $false
$failure = $null
$migration = $null

function Read-Json([string]$Path) {
  for ($attempt = 0; $attempt -lt 10; $attempt++) {
    try { return (Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json) }
    catch { if ($attempt -eq 9) { throw }; Start-Sleep -Milliseconds 20 }
  }
}
function Start-Probe([string]$Mode, [string]$Directory, [string]$LogName) {
  $process = Start-Process -FilePath $probePath -ArgumentList @($Mode, ('"' + $Directory + '"')) -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $outputPath ($LogName + '.stdout.log')) -RedirectStandardError (Join-Path $outputPath ($LogName + '.stderr.log'))
  # Retain the native handle before a short-lived recovery process can exit.
  $null = $process.Handle
  $owned = [pscustomobject]@{ Process=$process; CreatedUtc=$process.StartTime.ToUniversalTime(); Path=$probePath }
  $script:children += $owned
  return $owned
}
function Stop-Owned($Owned) {
  $Owned.Process.Refresh()
  if ($Owned.Process.HasExited) { return }
  $current = Get-Process -Id $Owned.Process.Id -ErrorAction Stop
  if ($current.Path -ne $Owned.Path -or $current.StartTime.ToUniversalTime() -ne $Owned.CreatedUtc) { throw 'Child identity changed; refusing termination.' }
  $Owned.Process.Kill()
  if (-not $Owned.Process.WaitForExit(10000)) { throw 'Owned test child did not terminate.' }
}
function Wait-Owned($Owned, [int]$Seconds) {
  if (-not $Owned.Process.WaitForExit($Seconds * 1000)) { throw 'Test helper exceeded its bounded wait.' }
  if ($Owned.Process.ExitCode -ne 0) { throw ('Test helper exited {0}; inspect its log.' -f $Owned.Process.ExitCode) }
}

try {
  $index = 0
  foreach ($offset in $KillOffsetsSeconds) {
    $index++
    $casePath = Join-Path $outputPath ('crash-{0}' -f $index)
    $seed = Start-Probe 'seed-crash' $casePath ('crash-{0}-seed' -f $index)
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    $readyPath = Join-Path $casePath 'ready.json'
    $heartbeatPath = Join-Path $casePath 'heartbeat.json'
    while (-not (Test-Path -LiteralPath $readyPath)) {
      if ($seed.Process.HasExited -or $deadline.Elapsed.TotalSeconds -gt 25) { throw 'Crash seed did not become ready.' }
      Start-Sleep -Milliseconds 50
    }
    $ready = Read-Json $readyPath
    if ([int]$ready.pid -ne $seed.Process.Id) { throw 'Ready marker does not belong to the owned child.' }
    do {
      $heartbeat = Read-Json $heartbeatPath
      if ($seed.Process.HasExited -or $deadline.Elapsed.TotalSeconds -gt 40) { throw 'Crash seed stopped before the intended termination.' }
      if ([double]$heartbeat.elapsedSeconds -lt $offset) { Start-Sleep -Milliseconds 20 }
    } while ([double]$heartbeat.elapsedSeconds -lt $offset)
    $killBeforeUtcMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    Stop-Owned $seed
    $killAfterUtcMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $heartbeat = Read-Json $heartbeatPath
    Start-Sleep -Milliseconds 1250
    $recover = Start-Probe 'recover-crash' $casePath ('crash-{0}-recover' -f $index)
    Wait-Owned $recover 30
    $result = Read-Json (Join-Path $casePath 'recover-result.json')
    $sampleAgeSeconds = [Math]::Max([double]0, ($killAfterUtcMs - [double]$heartbeat.utcMs) / 1000.0)
    $lowerLoss = [Math]::Max([double]0, [double]$heartbeat.timerElapsedLowerBoundMs / 1000.0 - [double]$result.durationSeconds)
    $upperLoss = [double]$heartbeat.elapsedSeconds + $sampleAgeSeconds - [double]$result.durationSeconds
    $casePassed = ($result.passed -eq $true -and $result.paused -eq $true -and $result.noOfflineTime -eq $true -and $result.taskId -eq $ready.taskId -and $result.recordId -eq $ready.recordId -and [double]$result.durationSeconds -ge 8 -and $upperLoss -ge -0.15 -and $upperLoss -le 5 -and $sampleAgeSeconds -le 0.5)
    $case = [pscustomobject]@{ Passed=$casePassed; RequestedKillSeconds=$offset; LastLiveSeconds=$heartbeat.elapsedSeconds; RecoveredSeconds=$result.durationSeconds; LostSecondsLowerBound=$lowerLoss; LostSecondsUpperBound=$upperLoss; HeartbeatAgeAtKillSeconds=$sampleAgeSeconds; KillBeforeUtcMs=$killBeforeUtcMs; KillAfterUtcMs=$killAfterUtcMs; ChildPid=$seed.Process.Id; ChildCreatedUtc=$seed.CreatedUtc; Paused=$result.paused; NoOfflineTime=$result.noOfflineTime; TaskId=$result.taskId; RecordId=$result.recordId }
    $cases += $case
    $case | ConvertTo-Json -Compress | Write-Output
    if (-not $casePassed) { throw 'Crash recovery assertion failed; evidence retained.' }
  }
  $migrationPath = Join-Path $outputPath 'transfer'
  $transfer = Start-Probe 'migration' $migrationPath 'transfer'
  Wait-Owned $transfer 45
  $migration = Read-Json (Join-Path $migrationPath 'migration-result.json')
  if ($migration.passed -ne $true) { throw 'Complex data transfer assertion failed.' }
  $passed = $true
} catch {
  $failure = $_.Exception.Message
  Write-Host $failure
} finally {
  foreach ($child in $children) { Stop-Owned $child }
  $preservation = foreach ($prior in $existingApps) {
    $current = Get-CimInstance Win32_Process -Filter ('ProcessId={0}' -f $prior.ProcessId) -Property CreationDate,ExecutablePath
    [pscustomobject]@{ProcessId=$prior.ProcessId;SameProcessStillRunning=($null -ne $current -and $current.CreationDate -eq $prior.CreationDate -and $current.ExecutablePath -eq $prior.ExecutablePath)}
  }
  [pscustomobject]@{Passed=$passed;Error=$failure;ComputerUse=$false;SyntheticInput=$false;UserDataAccessed=$false;ProbeSha256=(Get-FileHash -LiteralPath $probePath -Algorithm SHA256).Hash;CrashCases=$cases;Transfer=$migration;ExistingApplications=@($preservation)} | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath (Join-Path $outputPath 'runner-result.json') -Encoding UTF8
  Write-Host ('Evidence: {0}' -f $outputPath)
}
if ($passed) { exit 0 } else { exit 1 }
