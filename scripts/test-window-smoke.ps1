#requires -Version 5.1
<# Isolated native window regression only, without mouse/keyboard input or a resource acceptance gate. #>
[CmdletBinding()]
param([string]$ProbeExecutable = 'F:\DevTools\cargo-targets\daily-work-timer\release\resource-probe.exe')
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
$sourcePath = [IO.Path]::GetFullPath($ProbeExecutable)
if (-not(Test-Path -LiteralPath $sourcePath -PathType Leaf) -or [IO.Path]::GetFileName($sourcePath) -ne 'resource-probe.exe') { throw 'Build resource-probe.exe before running this test.' }
$outputPath = Join-Path 'F:\DevTools\BusinessTests\DailyTimer' ('window-' + (Get-Date).ToString('yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8))
[void][IO.Directory]::CreateDirectory((Join-Path $outputPath 'bin'))
$probePath = Join-Path $outputPath 'bin\resource-probe.exe'
Copy-Item -LiteralPath $sourcePath -Destination $probePath
$dataPath = Join-Path $outputPath 'data'
$priorApps = @(Get-CimInstance Win32_Process -Filter "Name='daily-work-timer.exe' OR Name='native-desktop.exe'" -Property ProcessId,CreationDate,ExecutablePath)
$process = $null
$creationUtc = $null
$passed = $false
$failure = $null
try {
    $process = Start-Process -FilePath $probePath -ArgumentList @(('"' + $dataPath + '"'), '3') -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $outputPath 'stdout.log') -RedirectStandardError (Join-Path $outputPath 'stderr.log')
    $null = $process.Handle
    $creationUtc = $process.StartTime.ToUniversalTime()
    if (-not $process.WaitForExit(60000)) { throw 'Isolated window probe exceeded 60 seconds.' }
    if ($process.ExitCode -ne 0) { throw ('Isolated window probe exited with code {0}; inspect evidence.' -f $process.ExitCode) }
    $smoke = Get-Content -LiteralPath (Join-Path $dataPath 'native-smoke.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $finish = Get-Content -LiteralPath (Join-Path $dataPath 'probe-finished.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $passed = ($smoke.passed -eq $true -and $finish.passed -eq $true)
    if (-not $passed) { throw 'Window or timer continuity assertions did not pass.' }
    $smoke.checks | Write-Output
} catch {
    $failure = $_.Exception.Message
    Write-Host $failure
} finally {
    if ($null -ne $process -and -not $process.HasExited) {
        $current = Get-Process -Id $process.Id -ErrorAction Stop
        if ($current.Path -ne $probePath -or $current.StartTime.ToUniversalTime() -ne $creationUtc) { throw 'Child identity changed; refusing termination.' }
        $process.Kill()
        [void]$process.WaitForExit(10000)
    }
    $preservation = foreach ($prior in $priorApps) {
        $current = Get-CimInstance Win32_Process -Filter ('ProcessId={0}' -f $prior.ProcessId) -Property CreationDate,ExecutablePath
        [pscustomobject]@{ProcessId=$prior.ProcessId;SameProcessStillRunning=($null -ne $current -and $current.CreationDate -eq $prior.CreationDate -and $current.ExecutablePath -eq $prior.ExecutablePath)}
    }
    [pscustomobject]@{Passed=$passed;Error=$failure;ComputerUse=$false;SyntheticInput=$false;UserDataAccessed=$false;ResourcesMeasured=$false;EightHourAcceptance=$false;ProbeSha256=(Get-FileHash -LiteralPath $probePath -Algorithm SHA256).Hash;ExistingApplications=@($preservation)} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $outputPath 'runner-result.json') -Encoding UTF8
    Write-Host ('Evidence: {0}' -f $outputPath)
}
if ($passed) { exit 0 } else { exit 1 }
