#requires -Version 5.1
<# Runs the isolated, release-mode application probe without desktop input automation. #>
[CmdletBinding()]
param(
    [string]$ProbeExecutable = 'F:\DevTools\cargo-targets\daily-work-timer\release\resource-probe.exe',
    [ValidateRange(1, 28800)][double]$DurationSeconds = 60,
    [ValidateRange(0, 3600)][double]$WarmupSeconds = 10,
    [string]$OutputDirectory,
    [switch]$Minimal
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$probePath = [System.IO.Path]::GetFullPath($ProbeExecutable)
if (-not (Test-Path -LiteralPath $probePath -PathType Leaf)) {
    throw 'Build the release resource-probe binary first; see docs/development/programmatic-testing.md.'
}
if ([System.IO.Path]::GetFileName($probePath) -ne 'resource-probe.exe') {
    throw 'This runner only starts the dedicated resource-probe.exe test binary.'
}
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $runName = '{0}-{1}' -f (Get-Date).ToString('yyyyMMdd-HHmmss'), ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $OutputDirectory = Join-Path 'F:\DevTools\ResourceTests\DailyTimer' $runName
}
$outputPath = [System.IO.Path]::GetFullPath($OutputDirectory)
if ((Test-Path -LiteralPath $outputPath) -and @(Get-ChildItem -LiteralPath $outputPath -Force).Count -gt 0) {
    throw 'Refusing to reuse a nonempty test directory. No files were changed.'
}
[void][System.IO.Directory]::CreateDirectory($outputPath)
$smokePath = Join-Path $outputPath 'native-smoke.json'
$readyPath = Join-Path $outputPath 'probe-ready.json'
$finishPath = Join-Path $outputPath 'probe-finished.json'
$samplingPath = Join-Path $outputPath 'resources'
$resultPath = Join-Path $outputPath 'test-result.json'
$existingApps = @(Get-CimInstance Win32_Process -Filter "Name='daily-work-timer.exe'" -Property ProcessId, CreationDate, ExecutablePath)
$observeSeconds = [int64][Math]::Ceiling($DurationSeconds + $WarmupSeconds + 20)
$probeProcess = $null
$probeCreationUtc = $null
$result = [ordered]@{
    SchemaVersion = 1
    StartedUtc = [DateTime]::UtcNow.ToString('o')
    ComputerUse = $false
    MouseOrKeyboardInjection = $false
    ProbeExecutable = $probePath
    ProbeSha256 = (Get-FileHash -LiteralPath $probePath -Algorithm SHA256).Hash
    OutputDirectory = $outputPath
    DurationSeconds = $DurationSeconds
    WarmupSeconds = $WarmupSeconds
    MinimalDiagnostic = $Minimal.IsPresent
    FunctionalAcceptanceEligible = (-not $Minimal.IsPresent)
    Status = 'Starting'
    NativeSmokePassed = $false
    TimerContinuityPassed = $false
    ResourceDataComplete = $false
    ResourceThresholdsPassed = $null
    EightHourAcceptance = $false
    Error = $null
}
$runnerExit = 1

function Read-TestJson([string]$Path) {
    if (Test-Path -LiteralPath $Path) {
        return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    }
    return $null
}

try {
    $probeArguments = @(('"' + $outputPath + '"'), $observeSeconds.ToString([System.Globalization.CultureInfo]::InvariantCulture))
    if ($Minimal.IsPresent) { $probeArguments += '--minimal' }
    $probeProcess = Start-Process -FilePath $probePath -ArgumentList $probeArguments -WorkingDirectory $projectDirectory -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $outputPath 'native.stdout.log') -RedirectStandardError (Join-Path $outputPath 'native.stderr.log')
    $probeCreationUtc = $probeProcess.StartTime.ToUniversalTime()
    $result.RootProcessId = $probeProcess.Id
    Write-Host ('Isolated native probe PID {0}; output: {1}' -f $probeProcess.Id, $outputPath)
    $startupClock = [System.Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath $readyPath)) {
        $probeProcess.Refresh()
        $smoke = Read-TestJson $smokePath
        if ($null -ne $smoke -and $smoke.passed -ne $true) { throw 'Native window regression failed; see native-smoke.json.' }
        if ($probeProcess.HasExited) { throw ('Probe exited before readiness with code {0}.' -f $probeProcess.ExitCode) }
        if ($startupClock.Elapsed.TotalSeconds -gt 120) { throw 'Native probe readiness timed out.' }
        Start-Sleep -Milliseconds 200
    }
    $ready = Read-TestJson $readyPath
    $smoke = Read-TestJson $smokePath
    if ($null -eq $smoke -or $smoke.passed -ne $true) { throw 'Missing successful native regression report.' }
    if ($Minimal.IsPresent -and $ready.minimalDiagnostic -ne $true) { throw 'The probe did not enter the requested minimal diagnostic mode.' }
    if ($ready.rootProcessId -ne $probeProcess.Id -or $ready.windowMode -ne 'timer' -or $ready.windowCount -ne 1 -or $ready.visible -ne $true -or $ready.minimized -ne $false -or $ready.focused -ne $false -or $ready.frontend.isRunning -ne $true -or $ready.frontend.timerUi -ne $true -or $ready.frontend.visible -ne $true) {
        throw 'Probe is not in the required visible, running, unfocused, single-WebView timer scenario.'
    }
    $result.NativeSmokePassed = $true
    $result.Status = 'Sampling'
    Write-Host 'Native window regression passed; sampling the complete probe process tree.'
    & (Join-Path $PSScriptRoot 'measure-resources.ps1') -RootProcessId $probeProcess.Id -DurationSeconds $DurationSeconds -WarmupSeconds $WarmupSeconds -IntervalSeconds 1 -OutputDirectory $samplingPath
    $summary = Read-TestJson (Join-Path $samplingPath 'summary.json')
    if ($null -eq $summary) { throw 'Resource summary is missing.' }
    $result.ResourceDataComplete = $summary.Results.DataComplete
    $result.ResourceThresholdsPassed = $summary.Thresholds.ObservedThresholdsPassed
    $result.PrivateWorkingSetAverageMiB = $summary.Results.WorkingSetPrivate.AverageBytes / 1MB
    $result.PrivateWorkingSetPeakMiB = $summary.Results.WorkingSetPrivate.PeakBytes / 1MB
    $result.CpuAveragePercentMachine = $summary.Results.Cpu.AveragePercentMachine
    $result.ObservedProcessCount = $summary.Scope.ObservedProcesses.Count

    $finishWait = [System.Diagnostics.Stopwatch]::StartNew()
    while (-not (Test-Path -LiteralPath $finishPath)) {
        $probeProcess.Refresh()
        if ($probeProcess.HasExited) { throw 'Probe exited without its final timer-continuity report.' }
        if ($finishWait.Elapsed.TotalSeconds -gt 60) { throw 'Final timer-continuity report timed out.' }
        Start-Sleep -Milliseconds 200
    }
    $finish = Read-TestJson $finishPath
    if ($finish.passed -ne $true) { throw 'Timer continuity failed; see probe-finished.json.' }
    $result.TimerContinuityPassed = $true
    if (-not $probeProcess.WaitForExit(15000)) { throw 'Probe did not exit after its final report.' }
    $result.ProbeExitCode = $probeProcess.ExitCode
    if ($probeProcess.ExitCode -ne 0) { throw ('Probe exited with code {0}.' -f $probeProcess.ExitCode) }
    if (-not $result.ResourceDataComplete) {
        $result.Status = 'IncompleteResourceData'
        $runnerExit = 3
    } elseif ($result.ResourceThresholdsPassed -eq $true) {
        $result.Status = 'ShortRunPassedLongRunPending'
        $runnerExit = 0
    } else {
        $result.Status = 'ResourceThresholdsNotMet'
        $runnerExit = 2
    }
} catch {
    $result.Status = 'TestFailed'
    $result.Error = $_.Exception.Message
    Write-Warning $result.Error
} finally {
    # Cleanup is restricted to the exact isolated process this runner created.
    if ($null -ne $probeProcess) {
        $probeProcess.Refresh()
        if (-not $probeProcess.HasExited) {
            $currentProbe = Get-Process -Id $probeProcess.Id -ErrorAction SilentlyContinue
            if ($null -ne $currentProbe -and $currentProbe.Path -eq $probePath -and $currentProbe.StartTime.ToUniversalTime() -eq $probeCreationUtc) {
                $probeProcess.Kill()
                [void]$probeProcess.WaitForExit(15000)
            }
        }
    }
    $preservation = foreach ($existingApp in $existingApps) {
        $currentApp = Get-CimInstance Win32_Process -Filter ('ProcessId={0}' -f $existingApp.ProcessId) -Property ProcessId, CreationDate, ExecutablePath
        [pscustomobject]@{
            ProcessId = [int]$existingApp.ProcessId
            SameProcessStillRunning = ($null -ne $currentApp -and $currentApp.CreationDate -eq $existingApp.CreationDate -and $currentApp.ExecutablePath -eq $existingApp.ExecutablePath)
        }
    }
    $result.ExistingApplicationProcesses = @($preservation)
    $result.FinishedUtc = [DateTime]::UtcNow.ToString('o')
    $result | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $resultPath -Encoding UTF8
    Write-Host ('Test status: {0}; {1}' -f $result.Status, $resultPath)
}
exit $runnerExit
