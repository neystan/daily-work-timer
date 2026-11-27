#requires -Version 5.1
<##
Read-only Windows process-tree sampler. It never starts or stops the target.
Private working set is Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate.
##>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateRange(1, 2147483647)]
    [int]$RootProcessId,

    [ValidateRange(0.1, 31536000)]
    [double]$DurationSeconds = 60,

    [ValidateRange(0.1, 3600)]
    [double]$IntervalSeconds = 1,

    [ValidateRange(0, 3600)]
    [double]$WarmupSeconds = 5,

    [string]$OutputDirectory
)

Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$invariant = [System.Globalization.CultureInfo]::InvariantCulture
$mib = 1MB
$requiredDurationSeconds = 8 * 60 * 60
$memoryLimitBytes = 30 * $mib
$cpuLimitPercent = 0.5

function Get-IdentityKey {
    param($CimProcess)
    return ('{0}:{1}' -f $CimProcess.ProcessId, $CimProcess.CreationDate.ToUniversalTime().Ticks)
}

function Get-NumberText {
    param($Value)
    if ($null -eq $Value) { return $null }
    return ([double]$Value).ToString('0.######', $invariant)
}

function Get-GroupSnapshot {
    $allProcesses = @(Get-CimInstance -ClassName Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate, ExecutablePath)
    $byId = @{}
    $children = @{}
    foreach ($item in $allProcesses) {
        if ($null -eq $item.CreationDate) { continue }
        $byId[[int]$item.ProcessId] = $item
        $parentId = [int]$item.ParentProcessId
        if (-not $children.ContainsKey($parentId)) { $children[$parentId] = New-Object System.Collections.ArrayList }
        [void]$children[$parentId].Add($item)
    }

    $rootState = 'Exited'
    if ($byId.ContainsKey($RootProcessId)) {
        $rootState = 'Reused'
        if ((Get-IdentityKey $byId[$RootProcessId]) -eq $rootIdentity) { $rootState = 'Running' }
    }

    # Keep previously observed descendants if their parent exits between polls.
    # Identity includes creation time, so a recycled PID cannot join this group.
    $queue = New-Object System.Collections.ArrayList
    $selected = @{}
    foreach ($item in $allProcesses) {
        if ($null -eq $item.CreationDate) { continue }
        $key = Get-IdentityKey $item
        if ($key -eq $rootIdentity -or $observedProcesses.ContainsKey($key)) {
            $selected[$key] = $true
            [void]$queue.Add($item)
        }
    }
    for ($queueIndex = 0; $queueIndex -lt $queue.Count; $queueIndex++) {
        $parent = $queue[$queueIndex]
        $parentId = [int]$parent.ProcessId
        if (-not $children.ContainsKey($parentId)) { continue }
        foreach ($child in $children[$parentId]) {
            if ($child.CreationDate -lt $parent.CreationDate) { continue }
            $key = Get-IdentityKey $child
            if (-not $selected.ContainsKey($key)) {
                $selected[$key] = $true
                [void]$queue.Add($child)
            }
        }
    }
    return [pscustomobject]@{ RootState = $rootState; Members = @($queue.ToArray()) }
}

function Read-ResourceSample {
    $group = Get-GroupSnapshot
    $performanceById = @{}
    foreach ($counter in @(Get-CimInstance -ClassName Win32_PerfFormattedData_PerfProc_Process -Property IDProcess, WorkingSetPrivate, WorkingSet, PrivateBytes)) {
        if ([int]$counter.IDProcess -gt 0) { $performanceById[[int]$counter.IDProcess] = $counter }
    }

    $cpuByIdentity = @{}
    $processRows = New-Object System.Collections.ArrayList
    $notes = New-Object System.Collections.ArrayList
    [double]$privateWorkingSet = 0
    [double]$workingSet = 0
    [double]$privateBytes = 0
    $memoryComplete = ($group.Members.Count -gt 0)
    foreach ($item in $group.Members) {
        $processId = [int]$item.ProcessId
        $key = Get-IdentityKey $item
        $creationUtc = $item.CreationDate.ToUniversalTime()
        $observedUtc = [DateTime]::UtcNow.ToString('o')
        if (-not $observedProcesses.ContainsKey($key)) {
            $role = 'Descendant'
            if ($key -eq $rootIdentity) { $role = 'Root' }
            $observedProcesses[$key] = [pscustomobject][ordered]@{
                Identity = $key; ProcessId = $processId; ParentProcessId = [int]$item.ParentProcessId
                Name = $item.Name; ExecutablePath = $item.ExecutablePath; Role = $role
                CreationUtc = $creationUtc.ToString('o'); FirstObservedUtc = $observedUtc
                LastObservedUtc = $observedUtc; ObservationCount = 0
            }
        }
        $observedProcesses[$key].LastObservedUtc = $observedUtc
        $observedProcesses[$key].ObservationCount++

        $processPrivateWorkingSet = $null
        $processWorkingSet = $null
        $processPrivateBytes = $null
        if ($performanceById.ContainsKey($processId)) {
            $counter = $performanceById[$processId]
            $processPrivateWorkingSet = [double]$counter.WorkingSetPrivate
            $processWorkingSet = [double]$counter.WorkingSet
            $processPrivateBytes = [double]$counter.PrivateBytes
            $privateWorkingSet += $processPrivateWorkingSet
            $workingSet += $processWorkingSet
            $privateBytes += $processPrivateBytes
        } else {
            $memoryComplete = $false
            [void]$notes.Add(('MemoryCounterMissing:{0}' -f $key))
        }

        $cpuSeconds = $null
        $nativeProcess = $null
        try {
            $nativeProcess = [System.Diagnostics.Process]::GetProcessById($processId)
            if ([Math]::Abs(($nativeProcess.StartTime.ToUniversalTime() - $creationUtc).TotalMilliseconds) -ge 1) {
                throw 'PID identity changed during collection.'
            }
            $cpuSeconds = $nativeProcess.TotalProcessorTime.TotalSeconds
            $cpuByIdentity[$key] = [pscustomobject]@{ Seconds = $cpuSeconds; CreationUtc = $creationUtc }
        } catch {
            [void]$notes.Add(('CpuReadUnavailable:{0}' -f $key))
        } finally {
            if ($null -ne $nativeProcess) { $nativeProcess.Dispose() }
        }
        [void]$processRows.Add([pscustomobject][ordered]@{
            Identity = $key; ProcessId = $processId; ParentProcessId = [int]$item.ParentProcessId
            Name = $item.Name; WorkingSetPrivateBytes = $processPrivateWorkingSet
            WorkingSetBytes = $processWorkingSet; PrivateBytes = $processPrivateBytes
            TotalProcessorSeconds = $cpuSeconds
        })
    }
    return [pscustomobject]@{
        TimestampUtc = [DateTime]::UtcNow; RootState = $group.RootState
        ProcessRows = @($processRows.ToArray()); CpuByIdentity = $cpuByIdentity
        MemoryComplete = $memoryComplete; WorkingSetPrivateBytes = $privateWorkingSet
        WorkingSetBytes = $workingSet; PrivateBytes = $privateBytes; Notes = $notes
    }
}

function Write-Sample {
    param($Sample, [double]$ElapsedSeconds, [double]$IntervalElapsedSeconds, $CpuPercent, [bool]$CpuComplete, [bool]$IsBaseline)
    $privateTotal = $null
    $privateTotalMiB = $null
    $workingTotal = $null
    $privateBytesTotal = $null
    if ($Sample.MemoryComplete) {
        $privateTotal = $Sample.WorkingSetPrivateBytes
        $privateTotalMiB = $privateTotal / $mib
        $workingTotal = $Sample.WorkingSetBytes
        $privateBytesTotal = $Sample.PrivateBytes
    }
    [pscustomobject][ordered]@{
        TimestampUtc = $Sample.TimestampUtc.ToString('o'); ElapsedSeconds = Get-NumberText $ElapsedSeconds
        IntervalSeconds = Get-NumberText $IntervalElapsedSeconds; IsBaseline = $IsBaseline
        RootState = $Sample.RootState; ProcessCount = $Sample.ProcessRows.Count
        ProcessIdentities = (($Sample.ProcessRows | ForEach-Object { $_.Identity }) -join ';')
        MemoryComplete = $Sample.MemoryComplete; CpuComplete = $CpuComplete
        WorkingSetPrivateBytes = Get-NumberText $privateTotal; WorkingSetPrivateMiB = Get-NumberText $privateTotalMiB
        WorkingSetBytes = Get-NumberText $workingTotal; PrivateBytes = Get-NumberText $privateBytesTotal
        AvailableWorkingSetPrivateBytes = Get-NumberText $Sample.WorkingSetPrivateBytes
        CpuPercentMachine = Get-NumberText $CpuPercent; Notes = ($Sample.Notes -join ';')
    } | Export-Csv -LiteralPath $samplesPath -NoTypeInformation -Append -Encoding UTF8
    foreach ($row in $Sample.ProcessRows) {
        [pscustomobject][ordered]@{
            TimestampUtc = $Sample.TimestampUtc.ToString('o'); ElapsedSeconds = Get-NumberText $ElapsedSeconds
            Identity = $row.Identity; ProcessId = $row.ProcessId; ParentProcessId = $row.ParentProcessId
            Name = $row.Name; WorkingSetPrivateBytes = Get-NumberText $row.WorkingSetPrivateBytes
            WorkingSetBytes = Get-NumberText $row.WorkingSetBytes; PrivateBytes = Get-NumberText $row.PrivateBytes
            TotalProcessorSeconds = Get-NumberText $row.TotalProcessorSeconds
        } | Export-Csv -LiteralPath $processSamplesPath -NoTypeInformation -Append -Encoding UTF8
    }
}

if ($env:OS -ne 'Windows_NT') { throw 'This sampler requires Windows and its CIM performance counters.' }
$root = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId={0}' -f $RootProcessId) -Property ProcessId, ParentProcessId, Name, CreationDate, ExecutablePath
if ($null -eq $root) { throw ('Root process {0} does not exist. No measurement was started.' -f $RootProcessId) }
$rootIdentity = Get-IdentityKey $root
$computer = Get-CimInstance -ClassName Win32_ComputerSystem -Property NumberOfLogicalProcessors, TotalPhysicalMemory
$operatingSystem = Get-CimInstance -ClassName Win32_OperatingSystem -Property Caption, Version, BuildNumber, OSArchitecture
$logicalProcessorCount = [int]$computer.NumberOfLogicalProcessors
if ($logicalProcessorCount -lt 1) { throw 'Cannot determine the machine logical processor count for CPU normalization.' }

if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $projectDirectory = Split-Path -Parent $PSScriptRoot
    $OutputDirectory = Join-Path $projectDirectory ('artifacts\performance\{0}-{1}' -f [DateTime]::Now.ToString('yyyyMMdd-HHmmss-fff'), $RootProcessId)
}
$outputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
[void][System.IO.Directory]::CreateDirectory($outputPath)
$samplesPath = Join-Path $outputPath 'samples.csv'
$processSamplesPath = Join-Path $outputPath 'process-samples.csv'
$summaryPath = Join-Path $outputPath 'summary.json'
foreach ($filePath in @($samplesPath, $processSamplesPath, $summaryPath)) {
    if (Test-Path -LiteralPath $filePath) { throw ('Refusing to overwrite an existing measurement: {0}. Choose a new OutputDirectory.' -f $filePath) }
}

$observedProcesses = @{}
$sampleCount = 0
$memorySampleCount = 0
[double]$privateWorkingSetSum = 0
[double]$privateWorkingSetPeak = 0
[double]$workingSetSum = 0
[double]$workingSetPeak = 0
[double]$privateBytesSum = 0
[double]$privateBytesPeak = 0
$cpuIntervalCount = 0
$cpuIncompleteIntervalCount = 0
[double]$cpuValidDuration = 0
[double]$cpuWeightedSum = 0
[double]$cpuPeak = 0
[double]$elapsed = 0
$startedUtc = $null
$finishedUtc = $null
$completionReason = 'InterruptedOrFailed'
$failureMessage = $null
$clock = New-Object System.Diagnostics.Stopwatch

Write-Host ('Sampling root PID {0} ({1}); output: {2}' -f $RootProcessId, $root.Name, $outputPath)
try {
    if ($WarmupSeconds -gt 0) { Start-Sleep -Milliseconds ([int][Math]::Ceiling($WarmupSeconds * 1000)) }
    $previous = $null
    $previousElapsed = 0
    $nextSampleAt = 0
    do {
        if ($null -ne $previous) {
            $remaining = [Math]::Min($nextSampleAt, $DurationSeconds) - $clock.Elapsed.TotalSeconds
            if ($remaining -gt 0) { Start-Sleep -Milliseconds ([int][Math]::Ceiling($remaining * 1000)) }
        }
        $sample = Read-ResourceSample
        $isBaseline = ($null -eq $previous)
        $cpuComplete = $false
        $cpuPercent = $null
        $intervalElapsed = 0
        if ($isBaseline) {
            $startedUtc = $sample.TimestampUtc
            $clock.Start()
        } else {
            $elapsed = $clock.Elapsed.TotalSeconds
            $intervalElapsed = $elapsed - $previousElapsed
            $cpuComplete = ($sample.ProcessRows.Count -gt 0 -and $intervalElapsed -gt 0)
            [double]$cpuDelta = 0
            foreach ($key in $previous.CpuByIdentity.Keys) {
                if (-not $sample.CpuByIdentity.ContainsKey($key)) {
                    $cpuComplete = $false
                    [void]$sample.Notes.Add(('PreviousProcessCpuUnavailable:{0}' -f $key))
                }
            }
            foreach ($row in $sample.ProcessRows) {
                $key = $row.Identity
                if (-not $sample.CpuByIdentity.ContainsKey($key)) { $cpuComplete = $false; continue }
                $currentCpu = $sample.CpuByIdentity[$key]
                if ($previous.CpuByIdentity.ContainsKey($key)) {
                    $delta = $currentCpu.Seconds - $previous.CpuByIdentity[$key].Seconds
                    if ($delta -lt 0) { $cpuComplete = $false } else { $cpuDelta += $delta }
                } elseif ($currentCpu.CreationUtc -ge $previous.TimestampUtc) {
                    $cpuDelta += $currentCpu.Seconds
                } else {
                    $cpuComplete = $false
                    [void]$sample.Notes.Add(('CpuBaselineUnavailable:{0}' -f $key))
                }
            }
            if ($cpuComplete) {
                $cpuPercent = 100 * $cpuDelta / $intervalElapsed / $logicalProcessorCount
                $cpuIntervalCount++
                $cpuValidDuration += $intervalElapsed
                $cpuWeightedSum += $cpuPercent * $intervalElapsed
                $cpuPeak = [Math]::Max($cpuPeak, $cpuPercent)
            } else { $cpuIncompleteIntervalCount++ }
        }
        $sampleCount++
        if ($sample.MemoryComplete) {
            $memorySampleCount++
            $privateWorkingSetSum += $sample.WorkingSetPrivateBytes
            $privateWorkingSetPeak = [Math]::Max($privateWorkingSetPeak, $sample.WorkingSetPrivateBytes)
            $workingSetSum += $sample.WorkingSetBytes
            $workingSetPeak = [Math]::Max($workingSetPeak, $sample.WorkingSetBytes)
            $privateBytesSum += $sample.PrivateBytes
            $privateBytesPeak = [Math]::Max($privateBytesPeak, $sample.PrivateBytes)
        }
        Write-Sample $sample $elapsed $intervalElapsed $cpuPercent $cpuComplete $isBaseline
        $finishedUtc = $sample.TimestampUtc
        if ($sample.RootState -ne 'Running') {
            $completionReason = 'RootProcess' + $sample.RootState
            break
        }
        $previous = $sample
        $previousElapsed = $elapsed
        # Skip missed deadlines instead of producing a burst of catch-up samples.
        $nextSampleAt = ([Math]::Floor($clock.Elapsed.TotalSeconds / $IntervalSeconds) + 1) * $IntervalSeconds
    } while ($elapsed -lt $DurationSeconds)
    if ($completionReason -eq 'InterruptedOrFailed') { $completionReason = 'DurationReached' }
} catch {
    $completionReason = 'SamplingError'
    $failureMessage = $_.Exception.Message
    throw
} finally {
    $clock.Stop()
    $memoryAverage = $null
    $cpuAverage = $null
    $memoryPeak = $null
    $fullWorkingSetAverage = $null
    $privateBytesAverage = $null
    if ($memorySampleCount -gt 0) {
        $memoryAverage = $privateWorkingSetSum / $memorySampleCount
        $memoryPeak = $privateWorkingSetPeak
        $fullWorkingSetAverage = $workingSetSum / $memorySampleCount
        $privateBytesAverage = $privateBytesSum / $memorySampleCount
    }
    if ($cpuValidDuration -gt 0) { $cpuAverage = $cpuWeightedSum / $cpuValidDuration }
    $dataComplete = ($completionReason -eq 'DurationReached' -and $sampleCount -gt 1 -and $memorySampleCount -eq $sampleCount -and $cpuIncompleteIntervalCount -eq 0 -and $cpuIntervalCount -gt 0)
    $durationReached = ($completionReason -eq 'DurationReached' -and $elapsed -ge $DurationSeconds)
    $eightHoursObserved = ($elapsed -ge $requiredDurationSeconds)
    $startedText = $null
    $finishedText = $null
    if ($null -ne $startedUtc) { $startedText = $startedUtc.ToString('o') }
    if ($null -ne $finishedUtc) { $finishedText = $finishedUtc.ToString('o') }
    $observedThresholdsPassed = $null
    if ($dataComplete) { $observedThresholdsPassed = ($memoryPeak -le $memoryLimitBytes -and $cpuAverage -lt $cpuLimitPercent) }
    $summary = [ordered]@{
        SchemaVersion = 1
        MeasurementKind = $(if ($RootProcessId -eq $PID) { 'SelfSamplingSmoke' } else { 'ProcessTreeSamplingOnly' })
        StartedUtc = $startedText; FinishedUtc = $finishedText; CompletionReason = $completionReason; FailureMessage = $failureMessage
        Parameters = [ordered]@{ RootProcessId = $RootProcessId; DurationSeconds = $DurationSeconds; IntervalSeconds = $IntervalSeconds; WarmupSeconds = $WarmupSeconds }
        Environment = [ordered]@{
            ComputerName = $env:COMPUTERNAME; OperatingSystem = $operatingSystem.Caption
            Version = $operatingSystem.Version; BuildNumber = $operatingSystem.BuildNumber; Architecture = $operatingSystem.OSArchitecture
            LogicalProcessorCount = $logicalProcessorCount; PhysicalMemoryBytes = [double]$computer.TotalPhysicalMemory
            PowerShellVersion = $PSVersionTable.PSVersion.ToString(); SamplerProcessId = $PID
        }
        Scope = [ordered]@{
            RootIdentity = $rootIdentity
            Rule = 'Root plus recursively discovered descendants; previously observed descendants remain included while their PID and creation time match. No system-wide WebView2 matching.'
            ObservedProcesses = @($observedProcesses.Values | Sort-Object ProcessId, CreationUtc)
            PollingLimit = 'Processes born and exited entirely between snapshots cannot be discovered. CIM process and performance snapshots are not atomic.'
        }
        Results = [ordered]@{
            ActualDurationSeconds = $elapsed; SampleCount = $sampleCount; CompleteMemorySampleCount = $memorySampleCount
            ValidCpuIntervalCount = $cpuIntervalCount; IncompleteCpuIntervalCount = $cpuIncompleteIntervalCount
            ValidCpuDurationSeconds = $cpuValidDuration; DataComplete = $dataComplete
            WorkingSetPrivate = [ordered]@{ Source = 'Win32_PerfFormattedData_PerfProc_Process.WorkingSetPrivate'; AverageBytes = $memoryAverage; PeakBytes = $memoryPeak }
            WorkingSet = [ordered]@{ AverageBytes = $fullWorkingSetAverage; PeakBytes = $(if ($memorySampleCount -gt 0) { $workingSetPeak } else { $null }); SharedPagesCanBeCountedInMultipleProcesses = $true }
            PrivateBytes = [ordered]@{ AverageBytes = $privateBytesAverage; PeakBytes = $(if ($memorySampleCount -gt 0) { $privateBytesPeak } else { $null }); Meaning = 'Committed private virtual memory; not resident private working set.' }
            Cpu = [ordered]@{ AveragePercentMachine = $cpuAverage; PeakIntervalPercentMachine = $(if ($cpuIntervalCount -gt 0) { $cpuPeak } else { $null }); Formula = '100 * sum(process TotalProcessorTime deltas) / actual interval seconds / machine logical processor count; average weighted by valid interval duration.' }
        }
        Thresholds = [ordered]@{ WorkingSetPrivatePeakMaximumBytes = $memoryLimitBytes; CpuAveragePercentMachineExclusiveMaximum = $cpuLimitPercent; RequiredDurationSeconds = $requiredDurationSeconds; ObservedThresholdsPassed = $observedThresholdsPassed }
        Acceptance = [ordered]@{
            RequestedDurationReached = $durationReached; EightHoursObserved = $eightHoursObserved; LessThanEightHours = (-not $eightHoursObserved)
            ReleaseBuildAndFloatingWindowOnlyVerified = $false
            Status = 'NotAcceptedBySampler'
            Reason = 'Only resource observations are automated. A human must verify Tauri release, floating-window-only scenario, complete data, thresholds and an uninterrupted eight-hour run. Short runs and smoke checks are not application acceptance.'
        }
        Files = [ordered]@{ SamplesCsv = $samplesPath; ProcessSamplesCsv = $processSamplesPath; SummaryJson = $summaryPath }
    }
    $summary | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $summaryPath -Encoding UTF8
    Write-Host ('Measurement ended: {0}; {1} samples; {2}' -f $completionReason, $sampleCount, $summaryPath)
}
