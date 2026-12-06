$ErrorActionPreference = 'Stop'

$dotnet = Get-Command dotnet -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Source -First 1
if (-not $dotnet -and (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'))) {
    $dotnet = Join-Path $env:ProgramFiles 'dotnet\dotnet.exe'
}
if (-not $dotnet -or -not (Test-Path -LiteralPath $dotnet -PathType Leaf)) {
    throw 'dotnet SDK was not found. Install the .NET 8 SDK or add dotnet to PATH.'
}

$sdks = & $dotnet --list-sdks 2>$null
if ($LASTEXITCODE -ne 0 -or -not ($sdks -match '^(8|9|1\d)\.')) {
    throw 'A .NET 8 or newer SDK is required to build and test Roundtable.Desktop.'
}

$desktopProject = Join-Path $PSScriptRoot 'apps\Roundtable.Desktop\Roundtable.Desktop.csproj'
$desktopIcon = Join-Path $PSScriptRoot 'apps\Roundtable.Desktop\Assets\Roundtable.ico'
if (-not (Test-Path -LiteralPath $desktopIcon -PathType Leaf)) {
    [Console]::Error.WriteLine("Required icon not found at $desktopIcon. Supply apps\Roundtable.Desktop\Assets\Roundtable.ico before running tests.")
    exit 1
}

$tempBase = if ($env:TEMP) { $env:TEMP } else { [System.IO.Path]::GetTempPath() }
$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$guid = [Guid]::NewGuid().ToString('N')
$outputRoot = Join-Path $tempBase "RoundtableDesktopTest-$timestamp-$guid"
if (Test-Path -LiteralPath $outputRoot) {
    throw "Refusing to reuse existing output folder: $outputRoot"
}
New-Item -ItemType Directory -Path $outputRoot | Out-Null
Write-Host "Output root: $outputRoot"

$artifactsRoot = Join-Path $outputRoot 'artifacts'
$nugetPackages = Join-Path $outputRoot 'nuget\packages'
$nugetHttpCache = Join-Path $outputRoot 'nuget\http-cache'
$nugetScratch = Join-Path $outputRoot 'nuget\scratch'
$dotnetCliHome = Join-Path $outputRoot 'dotnet-cli-home'
New-Item -ItemType Directory -Path $nugetPackages -Force | Out-Null
New-Item -ItemType Directory -Path $nugetHttpCache -Force | Out-Null
New-Item -ItemType Directory -Path $nugetScratch -Force | Out-Null
New-Item -ItemType Directory -Path $dotnetCliHome -Force | Out-Null

$prevEnv = @{
    'NUGET_PACKAGES'                     = $env:NUGET_PACKAGES
    'NUGET_HTTP_CACHE_PATH'              = $env:NUGET_HTTP_CACHE_PATH
    'NUGET_SCRATCH'                      = $env:NUGET_SCRATCH
    'DOTNET_CLI_HOME'                    = $env:DOTNET_CLI_HOME
    'DOTNET_GENERATE_ASPNET_CERTIFICATE' = $env:DOTNET_GENERATE_ASPNET_CERTIFICATE
}
$exitCode = 0

try {
    $env:NUGET_PACKAGES = $nugetPackages
    $env:NUGET_HTTP_CACHE_PATH = $nugetHttpCache
    $env:NUGET_SCRATCH = $nugetScratch
    $env:DOTNET_CLI_HOME = $dotnetCliHome
    $env:DOTNET_GENERATE_ASPNET_CERTIFICATE = 'false'

    Write-Host "Building $desktopProject..."
    & $dotnet build $desktopProject -c Release --artifacts-path $artifactsRoot --nologo
    if ($LASTEXITCODE -ne 0) {
        $exitCode = $LASTEXITCODE
        Write-Host "Building Roundtable.Desktop failed with exit code $exitCode."
    }

    if ($exitCode -eq 0) {
        $testsProject = Join-Path $PSScriptRoot 'apps\Roundtable.Desktop.Tests\Roundtable.Desktop.Tests.csproj'
        Write-Host "Building $testsProject..."
        & $dotnet build $testsProject -c Release --artifacts-path $artifactsRoot --nologo
        if ($LASTEXITCODE -ne 0) {
            $exitCode = $LASTEXITCODE
            Write-Host "Building Roundtable.Desktop.Tests failed with exit code $exitCode."
        }
    }

    if ($exitCode -eq 0) {
        $artifactsBin = Join-Path $artifactsRoot 'bin'
        if (-not (Test-Path -LiteralPath $artifactsBin -PathType Container)) {
            throw "Build artifacts bin directory not found at $artifactsBin"
        }
        $foundDlls = @(Get-ChildItem -LiteralPath $artifactsBin -Recurse -Filter 'Roundtable.Desktop.Tests.dll' -File)
        if ($foundDlls.Count -ne 1) {
            throw "Expected exactly one Roundtable.Desktop.Tests.dll under $artifactsBin, found $($foundDlls.Count)."
        }
        $testsDll = $foundDlls[0].FullName

        Write-Host "Running $testsDll..."
        & $dotnet $testsDll
        if ($LASTEXITCODE -ne 0) {
            $exitCode = $LASTEXITCODE
            Write-Host "Roundtable.Desktop.Tests failed with exit code $exitCode."
        }
    }
} finally {
    foreach ($name in $prevEnv.Keys) {
        $prev = $prevEnv[$name]
        if ($null -eq $prev) {
            Remove-Item -Path "Env:$name" -ErrorAction SilentlyContinue
        } else {
            Set-Item -Path "Env:$name" -Value $prev
        }
    }
}

if ($exitCode -ne 0) {
    exit $exitCode
}

Write-Host "All Roundtable.Desktop builds and tests passed. Output kept at: $outputRoot"
exit 0
