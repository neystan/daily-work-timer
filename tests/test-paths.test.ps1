#requires -Version 5.1
<# Fast path-only assertions: creates empty fixture binaries but never starts a probe. #>
Set-StrictMode -Version 2.0
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'scripts/test-paths.ps1')

$originalEnvironment = @{}
foreach ($name in @('CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET', 'DAILY_TIMER_TEST_ROOT')) { $originalEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$fixturePath = Join-Path ([IO.Path]::GetTempPath()) ('DailyWorkTimerPathTests-' + [guid]::NewGuid().ToString('N'))
$projectPath = Join-Path $fixturePath 'project'
$assertionCount = 0

# 对比路径解析结果，失败时显示本次断言的含义。
function Assert-PathEqual([string]$Actual, [string]$Expected, [string]$Message) {
    if (-not $Actual.Equals($Expected, [StringComparison]::OrdinalIgnoreCase)) { throw ('{0}: expected {1}; got {2}' -f $Message, $Expected, $Actual) }
    $script:assertionCount++
}

# 确认危险路径或不支持的配置在任何探针启动前被拒绝。
function Assert-PathRejected([scriptblock]$Action, [string]$Message) {
    $rejected = $false
    try { $null = & $Action } catch { $rejected = $true }
    if (-not $rejected) { throw ('Expected rejection: {0}' -f $Message) }
    $script:assertionCount++
}

# 只创建空占位文件，验证路径选择时不依赖真实编译产物。
function New-ProbeFixture([string]$Path) {
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $Path))
    [IO.File]::WriteAllText($Path, '')
    return $Path
}

try {
    [void][IO.Directory]::CreateDirectory($projectPath)
    foreach ($name in $originalEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
    $defaultProbe = New-ProbeFixture (Join-Path $projectPath 'src-tauri/target/release/business-probe.exe')
    Assert-PathEqual (Resolve-TimerProbeExecutable '' 'business-probe.exe' $projectPath) $defaultProbe 'Default Cargo target directory'

    $env:CARGO_TARGET_DIR = 'relative-target'
    Assert-PathRejected { Resolve-TimerProbeExecutable '' 'business-probe.exe' $projectPath } 'Relative CARGO_TARGET_DIR is ambiguous between Cargo and Tauri'
    $env:CARGO_TARGET_DIR = Join-Path $fixturePath 'external-target'
    $absoluteProbe = New-ProbeFixture (Join-Path $env:CARGO_TARGET_DIR 'release/business-probe.exe')
    Assert-PathEqual (Resolve-TimerProbeExecutable '' 'business-probe.exe' $projectPath) $absoluteProbe 'Absolute CARGO_TARGET_DIR'

    $env:CARGO_BUILD_TARGET = 'x86_64-pc-windows-msvc'
    $targetProbe = New-ProbeFixture (Join-Path $env:CARGO_TARGET_DIR 'x86_64-pc-windows-msvc/release/business-probe.exe')
    Assert-PathEqual (Resolve-TimerProbeExecutable '' 'business-probe.exe' $projectPath) $targetProbe 'Cargo target triple subdirectory'
    $env:CARGO_BUILD_TARGET = Join-Path $fixturePath 'custom-windows.json'
    $jsonProbe = New-ProbeFixture (Join-Path $env:CARGO_TARGET_DIR 'custom-windows/release/business-probe.exe')
    Assert-PathEqual (Resolve-TimerProbeExecutable '' 'business-probe.exe' $projectPath) $jsonProbe 'Custom JSON target uses its filename stem'
    Assert-PathEqual (Resolve-TimerProbeExecutable 'src-tauri/target/release/business-probe.exe' 'business-probe.exe' $projectPath) $defaultProbe 'Explicit probe overrides Cargo environment'
    Assert-PathRejected { Resolve-TimerProbeExecutable $defaultProbe 'resource-probe.exe' $projectPath } 'Unexpected binary name'
    Assert-PathRejected { Resolve-TimerProbeExecutable 'missing/business-probe.exe' 'business-probe.exe' $projectPath } 'Missing probe'
    $env:CARGO_BUILD_TARGET = '../invalid'
    Assert-PathRejected { Resolve-TimerProbeExecutable '' 'business-probe.exe' $projectPath } 'Invalid Cargo target'

    $defaultRoot = Join-Path ([IO.Path]::GetTempPath()) 'DailyWorkTimerTests'
    Assert-PathEqual (Resolve-TimerTestRoot '' $projectPath) $defaultRoot 'System temporary test root'
    $env:DAILY_TIMER_TEST_ROOT = 'environment-tests'
    $environmentRoot = Join-Path $projectPath 'environment-tests'
    Assert-PathEqual (Resolve-TimerTestRoot '' $projectPath) $environmentRoot 'Environment test root uses the project directory'
    $explicitRoot = Join-Path $fixturePath 'selected-tests'
    Assert-PathEqual (Resolve-TimerTestRoot $explicitRoot $projectPath) $explicitRoot 'Explicit root overrides environment'
    $firstOutput = Resolve-TimerTestOutputDirectory '' $explicitRoot $projectPath 'window'
    $secondOutput = Resolve-TimerTestOutputDirectory '' $explicitRoot $projectPath 'window'
    if ($firstOutput -eq $secondOutput -or -not (Test-TimerPathWithin $firstOutput $explicitRoot) -or (Test-Path -LiteralPath $firstOutput)) { throw 'Automatic outputs must be unique, new children of the selected root.' }
    $assertionCount++
    $externalOutput = Join-Path $fixturePath 'outside-selected-root/new-run'
    Assert-PathEqual (Resolve-TimerTestOutputDirectory $externalOutput $explicitRoot $projectPath 'business') $externalOutput 'Explicit output can be outside the default test root'
    $durabilityOutput = Join-Path $explicitRoot 'durability-run'
    Assert-PathEqual (Resolve-TimerTestOutputDirectory $durabilityOutput $explicitRoot $projectPath 'durability' -RequireTestRootChild) $durabilityOutput 'Durability output stays in the configured root'
    Assert-PathRejected { Resolve-TimerTestOutputDirectory $externalOutput $explicitRoot $projectPath 'durability' -RequireTestRootChild } 'Durability outside selected root'
    Assert-PathRejected { Resolve-TimerTestOutputDirectory ($explicitRoot + '-sibling/run') $explicitRoot $projectPath 'durability' -RequireTestRootChild } 'Sibling prefix does not satisfy the child constraint'
    Assert-PathRejected { Resolve-TimerTestOutputDirectory $explicitRoot $explicitRoot $projectPath 'durability' -RequireTestRootChild } 'Durability root itself is not a child'
    Assert-PathRejected { Resolve-TimerTestOutputDirectory $projectPath $explicitRoot $projectPath 'business' } 'Project root'
    Assert-PathRejected { Resolve-TimerTestRoot $projectPath $projectPath } 'Project root as test root'
    Assert-PathRejected { Resolve-TimerTestRoot ([IO.Path]::GetPathRoot($fixturePath)) $projectPath } 'Volume root'
    Assert-PathRejected { Get-TimerAbsolutePath 'C:relative-run' $projectPath } 'Drive-relative output'
    $officialDataPath = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'com.dailyworktimer.desktop/do-not-create'
    Assert-PathRejected { Resolve-TimerTestOutputDirectory $officialDataPath $explicitRoot $projectPath 'business' } 'Ordinary application data'
    $emptyOutput = Join-Path $fixturePath 'already-empty'
    [void][IO.Directory]::CreateDirectory($emptyOutput)
    Assert-PathRejected { Resolve-TimerTestOutputDirectory $emptyOutput $explicitRoot $projectPath 'resources' } 'Existing empty output'
    [IO.File]::WriteAllText((Join-Path $emptyOutput 'keep.txt'), 'unchanged')
    Assert-PathRejected { Resolve-TimerTestOutputDirectory $emptyOutput $explicitRoot $projectPath 'resources' } 'Existing nonempty output'
    if ([IO.File]::ReadAllText((Join-Path $emptyOutput 'keep.txt')) -ne 'unchanged') { throw 'Existing output was modified.' }
    $assertionCount++
    Write-Output ('Path-only assertions passed: {0}; no probes were started.' -f $assertionCount)
} finally {
    foreach ($name in $originalEnvironment.Keys) { [Environment]::SetEnvironmentVariable($name, $originalEnvironment[$name], 'Process') }
    $resolvedFixture = [IO.Path]::GetFullPath($fixturePath)
    $resolvedTemp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([char[]]'\/')
    if (-not $resolvedFixture.StartsWith($resolvedTemp + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase) -or [IO.Path]::GetFileName($resolvedFixture) -notmatch '^DailyWorkTimerPathTests-[a-f0-9]{32}$') { throw 'Fixture cleanup target failed its temporary-directory boundary check.' }
    if (Test-Path -LiteralPath $resolvedFixture) { Remove-Item -LiteralPath $resolvedFixture -Recurse -Force }
}
