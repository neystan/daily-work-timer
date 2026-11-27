#requires -Version 5.1

# 将相对路径固定在项目目录，避免运行位置改变探针和测试输出的位置。
function Get-TimerAbsolutePath([string]$Path, [string]$ProjectDirectory) {
    if ([string]::IsNullOrWhiteSpace($Path)) { throw 'A nonempty filesystem path is required.' }
    if ($Path -match '^[A-Za-z]:(?![\\/])' -or $Path -match '^[\\/](?![\\/])') {
        throw 'Use a fully qualified path or a path relative to the project directory.'
    }
    if (-not [IO.Path]::IsPathRooted($Path)) { $Path = Join-Path $ProjectDirectory $Path }
    $fullPath = [IO.Path]::GetFullPath($Path)
    if ($fullPath -eq [IO.Path]::GetPathRoot($fullPath)) { return $fullPath }
    return $fullPath.TrimEnd([char[]]'\/')
}

# 按目录边界比较路径，防止相似前缀被当成指定根目录的子目录。
function Test-TimerPathWithin([string]$Path, [string]$Root) {
    return $Path.Equals($Root, [StringComparison]::OrdinalIgnoreCase) -or $Path.StartsWith($Root.TrimEnd([char[]]'\/') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)
}

# 拒绝正式数据目录和危险根目录，并拒绝通过目录链接绕过这些边界。
function Assert-TimerTestPath([string]$Path, [string]$ProjectDirectory) {
    $protectedRoots = @($ProjectDirectory, [IO.Path]::GetPathRoot($Path))
    foreach ($folder in @('UserProfile', 'ApplicationData', 'LocalApplicationData')) {
        $knownPath = [Environment]::GetFolderPath($folder)
        if (-not [string]::IsNullOrWhiteSpace($knownPath)) { $protectedRoots += Get-TimerAbsolutePath $knownPath $ProjectDirectory }
    }
    foreach ($protectedRoot in $protectedRoots) {
        if ($Path.Equals($protectedRoot, [StringComparison]::OrdinalIgnoreCase)) { throw 'A test directory cannot be a filesystem, project, or user-data root.' }
    }
    foreach ($folder in @('ApplicationData', 'LocalApplicationData', 'Windows', 'ProgramFiles', 'ProgramFilesX86')) {
        $knownPath = [Environment]::GetFolderPath($folder)
        if ([string]::IsNullOrWhiteSpace($knownPath)) { continue }
        if ($folder -eq 'ApplicationData' -or $folder -eq 'LocalApplicationData') { $knownPath = Join-Path $knownPath 'com.dailyworktimer.desktop' }
        $protectedPath = Get-TimerAbsolutePath $knownPath $ProjectDirectory
        if (Test-TimerPathWithin $Path $protectedPath) { throw 'The test directory must stay outside application data and system directories.' }
    }
    $ancestor = $Path
    while (-not [string]::IsNullOrWhiteSpace($ancestor)) {
        if (Test-Path -LiteralPath $ancestor) {
            $item = Get-Item -LiteralPath $ancestor -Force
            if (-not $item.PSIsContainer) { throw 'The test directory and its existing parents must be directories.' }
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { throw 'The test directory must not pass through a directory link or junction.' }
        }
        $ancestor = Split-Path -Parent $ancestor
    }
}

# 优先采用显式探针；其余情况遵循 Cargo 的输出目录及可选编译目标设置。
function Resolve-TimerProbeExecutable([string]$ProbeExecutable, [string]$ExecutableName, [string]$ProjectDirectory) {
    if ([string]::IsNullOrWhiteSpace($ProbeExecutable)) {
        $targetDirectory = $env:CARGO_TARGET_DIR
        if ([string]::IsNullOrWhiteSpace($targetDirectory)) {
            $targetDirectory = 'src-tauri/target'
        } elseif (-not [IO.Path]::IsPathRooted($targetDirectory) -or $targetDirectory -match '^[A-Za-z]:(?![\\/])' -or $targetDirectory -match '^[\\/](?![\\/])') {
            throw 'Use an absolute CARGO_TARGET_DIR or pass -ProbeExecutable; Cargo and Tauri can resolve relative target directories from different working directories.'
        }
        $targetDirectory = Get-TimerAbsolutePath $targetDirectory $ProjectDirectory
        if (-not [string]::IsNullOrWhiteSpace($env:CARGO_BUILD_TARGET)) {
            $buildTarget = $env:CARGO_BUILD_TARGET
            if ($buildTarget.EndsWith('.json', [StringComparison]::OrdinalIgnoreCase)) { $buildTarget = [IO.Path]::GetFileNameWithoutExtension($buildTarget) }
            if ([string]::IsNullOrWhiteSpace($buildTarget) -or $buildTarget -eq '.' -or $buildTarget -eq '..' -or $buildTarget.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0) { throw 'CARGO_BUILD_TARGET must be one target triple or a target JSON path; alternatively set ProbeExecutable.' }
            $targetDirectory = Join-Path $targetDirectory $buildTarget
        }
        $ProbeExecutable = Join-Path (Join-Path $targetDirectory 'release') $ExecutableName
    }
    $probePath = Get-TimerAbsolutePath $ProbeExecutable $ProjectDirectory
    if ([IO.Path]::GetFileName($probePath) -ne $ExecutableName -or -not (Test-Path -LiteralPath $probePath -PathType Leaf)) {
        throw ('Build the dedicated {0} first or pass -ProbeExecutable. Expected: {1}' -f $ExecutableName, $probePath)
    }
    return $probePath
}

# 统一测试根目录的参数、环境变量和系统临时目录优先级。
function Resolve-TimerTestRoot([string]$TestRoot, [string]$ProjectDirectory) {
    if ([string]::IsNullOrWhiteSpace($TestRoot)) { $TestRoot = $env:DAILY_TIMER_TEST_ROOT }
    if ([string]::IsNullOrWhiteSpace($TestRoot)) { $TestRoot = Join-Path ([IO.Path]::GetTempPath()) 'DailyWorkTimerTests' }
    $rootPath = Get-TimerAbsolutePath $TestRoot $ProjectDirectory
    Assert-TimerTestPath $rootPath $ProjectDirectory
    return $rootPath
}

# 只选择全新目录；业务探针要求自行创建目录，因此这里不预先创建或清理文件。
function Resolve-TimerTestOutputDirectory([string]$OutputDirectory, [string]$TestRoot, [string]$ProjectDirectory, [string]$RunPrefix, [switch]$RequireTestRootChild) {
    $rootPath = Resolve-TimerTestRoot $TestRoot $ProjectDirectory
    if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
        $OutputDirectory = Join-Path $rootPath ('{0}-{1}-{2}' -f $RunPrefix, (Get-Date).ToString('yyyyMMdd-HHmmss'), [guid]::NewGuid().ToString('N'))
    }
    $outputPath = Get-TimerAbsolutePath $OutputDirectory $ProjectDirectory
    Assert-TimerTestPath $outputPath $ProjectDirectory
    if ($RequireTestRootChild -and ($outputPath.Equals($rootPath, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-TimerPathWithin $outputPath $rootPath))) {
        throw 'OutputDirectory must be a new child of TestRoot (or DAILY_TIMER_TEST_ROOT).'
    }
    if (Test-Path -LiteralPath $outputPath) { throw 'The disposable output directory must not already exist. No files were changed.' }
    return $outputPath
}
