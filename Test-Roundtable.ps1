# Runs the C# launcher checks, then every Node suite in tests\Roundtable.
# BrowserChecks.js and PodcastChecks.js need Playwright: pass -PlaywrightModule <path to node_modules\playwright> or set ROUNDTABLE_PLAYWRIGHT.
param(
    [string]$RoundtableDirectory = (Join-Path $PSScriptRoot 'src\Features\Roundtable\App'),
    [string]$PlaywrightModule = $env:ROUNDTABLE_PLAYWRIGHT,
    [switch]$SkipJs
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$output = Join-Path $PSScriptRoot ('dist\RoundtableTests\' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $output | Out-Null
$stage = Join-Path $output 'bundle-source'
New-Item -ItemType Directory -Path $stage | Out-Null
foreach ($item in (@(Get-ChildItem -LiteralPath $RoundtableDirectory -Filter '*.js' -File | ForEach-Object { $_.Name }) + @('package.json', 'README.md', 'public'))) {
    Copy-Item -LiteralPath (Join-Path $RoundtableDirectory $item) -Destination $stage -Recurse
}
$bundle = Join-Path $output 'Roundtable.App.zip'
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $bundle, [System.IO.Compression.CompressionLevel]::Optimal, $false)
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$references = @('System.dll', 'System.Core.dll', 'System.Drawing.dll', 'System.Windows.Forms.dll', 'System.Web.dll', 'System.Web.Extensions.dll', 'System.Net.Http.dll',
    'System.Security.dll', 'System.IO.Compression.dll', 'System.Xaml.dll', 'System.Xml.dll', 'WPF\WindowsBase.dll', 'WPF\PresentationCore.dll',
    'WPF\PresentationFramework.dll', 'WPF\UIAutomationTypes.dll') | ForEach-Object { '/reference:' + (Join-Path $framework $_) }
$sources = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'src') -Filter '*.cs' -Recurse -File | Select-Object -ExpandProperty FullName)
$sources += Join-Path $PSScriptRoot 'tests\Roundtable\LaunchChecks.cs'
$executable = Join-Path $output 'RoundtableTests.exe'
& (Join-Path $framework 'csc.exe') /nologo /target:exe /main:Toolbox.Tests.LaunchChecks /define:TOOLBOX_TEST_FIXTURES /codepage:65001 "/out:$executable" "/resource:$bundle,Roundtable.App.zip" $references $sources
if ($LASTEXITCODE -ne 0) { throw 'Roundtable tests did not compile.' }
& $executable
if ($LASTEXITCODE -ne 0) { throw 'Roundtable tests failed.' }
Write-Output ('Preserved isolated test files: ' + $output)

if ($SkipJs) { return }
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) { throw 'Node.js is needed for the Roundtable JS suites. Install it or pass -SkipJs.' }
$failed = @()
foreach ($suite in Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'tests\Roundtable') -Filter '*.js' -File | Sort-Object Name) {
    $suiteArgs = @($suite.FullName)
    if (@('BrowserChecks.js', 'PodcastChecks.js') -contains $suite.Name) {
        if (-not $PlaywrightModule) { Write-Output ('SKIP ' + $suite.Name + ' (no -PlaywrightModule)'); continue }
        $suiteArgs += $PlaywrightModule
    }
    $started = Get-Date
    # Node writes warnings to stderr; keep them in the log instead of stopping the run.
    $ErrorActionPreference = 'Continue'
    $log = & $node.Source @suiteArgs 2>&1 | Out-String
    $code = $LASTEXITCODE
    $ErrorActionPreference = 'Stop'
    $seconds = [Math]::Round(((Get-Date) - $started).TotalSeconds, 1)
    if ($code -eq 0) { Write-Output ('PASS ' + $suite.Name + ' (' + $seconds + 's)') }
    else { $failed += $suite.Name; Write-Output ('FAIL ' + $suite.Name + ' (' + $seconds + 's)'); Write-Output $log.Trim() }
}
if ($failed.Count) { throw ('Roundtable JS suites failed: ' + ($failed -join ', ')) }
Write-Output 'All Roundtable JS suites passed.'
