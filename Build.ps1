param(
    [string]$OutputDirectory,
    [ValidatePattern('^\d+\.\d+\.\d+$')]
    [string]$Version = '0.0.0',
    [string]$PlaywrightCoreDirectory,
    # AI Roundtable app folder to bundle (the "game" this launcher ships). Defaults to ..\Multi-AI-Ochestra when present.
    [string]$RoundtableDirectory
)

$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$sourceRoot = Join-Path $project 'src'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$compiler = Join-Path $framework 'csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) {
    $framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319'
    $compiler = Join-Path $framework 'csc.exe'
}
if (-not (Test-Path -LiteralPath $compiler)) { throw 'The Windows .NET Framework 4.x compiler is missing.' }
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path $project ('dist\builds\' + [Guid]::NewGuid().ToString('N'))
}
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputDirectory)
if (Test-Path -LiteralPath (Join-Path $output 'ThongKhongToolbox.exe')) { throw 'Refusing to overwrite an existing build. Choose a new output directory.' }
New-Item -ItemType Directory -Path $output -Force | Out-Null
$references = @('System.dll', 'System.Core.dll', 'System.Windows.Forms.dll', 'System.Web.dll', 'System.Web.Extensions.dll', 'System.Net.Http.dll',
    'System.Security.dll', 'System.IO.Compression.dll', 'System.Xaml.dll', 'System.Xml.dll', 'WPF\WindowsBase.dll', 'WPF\PresentationCore.dll',
    'WPF\PresentationFramework.dll', 'WPF\UIAutomationTypes.dll') | ForEach-Object {
    '/reference:' + (Join-Path $framework $_)
}
$sources = Get-ChildItem -LiteralPath $sourceRoot -Filter '*.cs' -File -Recurse | Sort-Object FullName | Select-Object -ExpandProperty FullName
$file = Join-Path $output 'ThongKhongToolbox.exe'
$manifest = Join-Path $sourceRoot 'Hub\app.manifest'
$layout = Join-Path $sourceRoot 'Hub\Toolbox.xaml'
$icon = Join-Path $project 'assets\toolbox.ico'
$clientId = $env:TOOLBOX_GOOGLE_CLIENT_ID
$clientSecret = $env:TOOLBOX_GOOGLE_CLIENT_SECRET
if ([string]::IsNullOrWhiteSpace($clientId) -ne [string]::IsNullOrWhiteSpace($clientSecret)) {
    throw 'Set both Toolbox Google client environment variables or leave both empty.'
}
$winOptLayout = Join-Path $sourceRoot 'Features\WinOpt\Views\WinOpt.xaml'
$resources = @("/resource:$layout,Toolbox.xaml", "/resource:$icon,Toolbox.ico", "/resource:$winOptLayout,WinOpt.xaml")
$mikuPicture = Join-Path $project 'assets\miku\original-miku.jpg'
$resources += "/resource:$mikuPicture,Miku.original-miku.jpg"
$oauthResource = $null
$metadata = Join-Path $output ('build-metadata-' + [Guid]::NewGuid().ToString('N'))
if (Test-Path -LiteralPath $metadata) { throw 'Refusing to reuse existing build metadata.' }
New-Item -ItemType Directory -Path $metadata | Out-Null
$versionSource = Join-Path $metadata 'Version.cs'
if (-not $RoundtableDirectory) {
    $sibling = Join-Path (Split-Path $project -Parent) 'Multi-AI-Ochestra'
    if (Test-Path -LiteralPath (Join-Path $sibling 'server.js')) { $RoundtableDirectory = $sibling }
    else { $RoundtableDirectory = Join-Path $sourceRoot 'Features\Roundtable\App' }
}
if ($RoundtableDirectory) {
    $roundtable = (Get-Item -LiteralPath $RoundtableDirectory).FullName
    if (-not (Test-Path -LiteralPath (Join-Path $roundtable 'server.js'))) { throw 'RoundtableDirectory must contain server.js.' }
    # Copy only the app files (never chats in data\ or tests) into this run's own metadata folder, then zip them.
    $roundtableStage = Join-Path $metadata 'roundtable'
    New-Item -ItemType Directory -Path $roundtableStage | Out-Null
    foreach ($item in @('server.js', 'adapters.js', 'automatic-memory.js', 'automatic-topic.js', 'usage-metrics.js', 'quota-reader.js', 'live-call.js', 'model-catalog.js', 'package.json', 'README.md', 'public')) {
        $source = Join-Path $roundtable $item
        if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination $roundtableStage -Recurse }
    }
    $roundtableBundle = Join-Path $metadata 'Roundtable.App.zip'
    Compress-Archive -Path (Join-Path $roundtableStage '*') -DestinationPath $roundtableBundle
    $resources += "/resource:$roundtableBundle,Roundtable.App.zip"
    Write-Host "Bundled AI Roundtable from $roundtable"
} else {
    Write-Warning 'AI Roundtable not bundled (pass -RoundtableDirectory). The Roundtable page will say it is not included.'
}
if ($PlaywrightCoreDirectory) {
    $playwright = Get-Item -LiteralPath $PlaywrightCoreDirectory
    if ($playwright.Name -ne 'playwright-core' -or -not (Test-Path -LiteralPath (Join-Path $playwright.FullName 'package.json'))) {
        throw 'Pass the installed playwright-core package directory.'
    }
    $workdayBundle = Join-Path $metadata 'Workday.Playwright.zip'
    Compress-Archive -LiteralPath $playwright.FullName -DestinationPath $workdayBundle
    $workdayEntry = Join-Path $sourceRoot 'Features\Sling\workday-entry.cjs'
    $resources += "/resource:$workdayBundle,Workday.Playwright.zip", "/resource:$workdayEntry,Workday.Entry.cjs"
}
try {
    Set-Content -LiteralPath $versionSource -Encoding ascii -Value @(
        "[assembly: System.Reflection.AssemblyVersionAttribute(`"$Version.0`")]"
        "[assembly: System.Reflection.AssemblyFileVersionAttribute(`"$Version.0`")]"
        "[assembly: System.Reflection.AssemblyInformationalVersionAttribute(`"$Version`")]"
    )
    if (-not [string]::IsNullOrWhiteSpace($clientId)) {
        $clientId = $clientId.Trim()
        $clientSecret = $clientSecret.Trim()
        if ($clientId -notmatch '^\S+\.apps\.googleusercontent\.com$' -or $clientSecret -match '\s') {
            throw 'Supply valid Google Desktop OAuth client credentials.'
        }
        $oauthResource = Join-Path $metadata 'GoogleOAuthClient.private.json'
        @{ ClientId = $clientId; ClientSecret = $clientSecret } | ConvertTo-Json -Compress | Set-Content -LiteralPath $oauthResource -Encoding utf8
        $resources += "/resource:$oauthResource,GoogleOAuthClient,private"
    }
    & $compiler /nologo /target:winexe /platform:anycpu /optimize+ /codepage:65001 "/win32manifest:$manifest" "/win32icon:$icon" "/out:$file" $resources $references $sources $versionSource
    if ($LASTEXITCODE -ne 0) { throw "Build failed with code $LASTEXITCODE" }
} finally {
    # Keep this run's version metadata. Never clean existing output or user temp folders.
    if ($null -ne $oauthResource) { Remove-Item -LiteralPath $oauthResource -ErrorAction SilentlyContinue }
}
Get-Item -LiteralPath $file
