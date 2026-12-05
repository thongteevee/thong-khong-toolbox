param(
    [Parameter(Mandatory = $true)]
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version,
    [string]$OutputDirectory,
    [string]$InnoCompiler,
    [string]$PlaywrightCoreDirectory,
    [string]$RoundtableDirectory
)

$ErrorActionPreference = 'Stop'
if ($env:TOOLBOX_GOOGLE_CLIENT_ID -or $env:TOOLBOX_GOOGLE_CLIENT_SECRET) {
    throw 'Clear both Toolbox Google client environment variables before making public packages.'
}
if (-not $InnoCompiler) {
    $command = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($command) {
        $InnoCompiler = $command.Source
    } else {
        $InnoCompiler = @(
            "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
            "$env:ProgramFiles\Inno Setup 7\ISCC.exe"
            "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
            "$env:LOCALAPPDATA\Programs\Inno Setup 7\ISCC.exe"
        ) | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    }
}
if (-not $InnoCompiler -or -not (Test-Path -LiteralPath $InnoCompiler -PathType Leaf)) {
    throw 'Install Inno Setup or pass the path to ISCC.exe with -InnoCompiler.'
}
if (-not $OutputDirectory) { $OutputDirectory = Join-Path $PSScriptRoot "dist\v$Version" }
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
$metadataBefore = @(Get-ChildItem -LiteralPath $output -Directory -Filter 'build-metadata-*' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty FullName)
$portable = & (Join-Path $PSScriptRoot 'Build.ps1') -OutputDirectory $output -Version $Version -PlaywrightCoreDirectory $PlaywrightCoreDirectory -RoundtableDirectory $RoundtableDirectory

# Roundtable's own installer, from the same staged files the Toolbox bundles. Its folder name is the bundle hash the
# Toolbox uses (app-<first 6 bytes of SHA-256 of Roundtable.App.zip>), so both install the same copy.
$metadata = @(Get-ChildItem -LiteralPath $output -Directory -Filter 'build-metadata-*' | Where-Object { $metadataBefore -notcontains $_.FullName })
if ($metadata.Count -ne 1) { throw 'Could not find the build metadata of this run.' }
$roundtableZip = Join-Path $metadata[0].FullName 'Roundtable.App.zip'
$roundtableStage = Join-Path $metadata[0].FullName 'roundtable'
if (-not (Test-Path -LiteralPath $roundtableZip) -or -not (Test-Path -LiteralPath (Join-Path $roundtableStage 'desktop\Roundtable.exe'))) {
    throw 'The Roundtable desktop app was not bundled (install the .NET 8 SDK), so RoundtableSetup.exe cannot be built.'
}
$roundtableFolder = 'app-' + (Get-FileHash -LiteralPath $roundtableZip -Algorithm SHA256).Hash.Substring(0, 12).ToLowerInvariant()
& $InnoCompiler "/DRoundtableVersion=$Version" "/DRoundtableFolder=$roundtableFolder" "/DRoundtableStage=$roundtableStage" "/O$output" (Join-Path $PSScriptRoot 'installer\Roundtable.iss') | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Roundtable installer build failed with code $LASTEXITCODE." }
$roundtableInstaller = Get-Item -LiteralPath (Join-Path $output 'RoundtableSetup.exe')

# The Toolbox installer carries RoundtableSetup.exe and runs it, so installing the Toolbox installs Roundtable too.
$script = Join-Path $PSScriptRoot 'installer\Toolbox.iss'
& $InnoCompiler "/DToolboxVersion=$Version" "/DToolboxExe=$($portable.FullName)" "/DRoundtableSetup=$($roundtableInstaller.FullName)" "/O$output" $script | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Installer build failed with code $LASTEXITCODE." }

$installer = Get-Item -LiteralPath (Join-Path $output 'ThongKhongToolboxSetup.exe')
$checksums = Join-Path $output 'SHA256SUMS.txt'
@($portable, $installer, $roundtableInstaller) | ForEach-Object {
    $hash = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    "$hash  $($_.Name)"
} | Set-Content -LiteralPath $checksums -Encoding ascii
Get-Item -LiteralPath $portable.FullName, $installer.FullName, $roundtableInstaller.FullName, $checksums
