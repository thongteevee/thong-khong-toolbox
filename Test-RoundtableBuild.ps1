# Verify the Roundtable source in this checkout, then package that same source in a local Toolbox preview.
param([string]$PlaywrightModule = $env:ROUNDTABLE_PLAYWRIGHT)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'Test-Roundtable.ps1') -PlaywrightModule $PlaywrightModule

$buildArgs = @{}
if ($PlaywrightModule) {
    $core = if ((Split-Path -Leaf $PlaywrightModule) -eq 'playwright-core') {
        $PlaywrightModule
    } else {
        Join-Path (Split-Path -Parent $PlaywrightModule) 'playwright-core'
    }
    if (Test-Path -LiteralPath (Join-Path $core 'package.json')) { $buildArgs.PlaywrightCoreDirectory = $core }
}

# Preview binaries use Toolbox's normal user-configured OAuth flow.
$previousId = $env:TOOLBOX_GOOGLE_CLIENT_ID
$previousSecret = $env:TOOLBOX_GOOGLE_CLIENT_SECRET
try {
    $env:TOOLBOX_GOOGLE_CLIENT_ID = ''
    $env:TOOLBOX_GOOGLE_CLIENT_SECRET = ''
    $preview = & (Join-Path $PSScriptRoot 'Build.ps1') @buildArgs
    Write-Output ('Roundtable preview: ' + $preview.FullName)
} finally {
    $env:TOOLBOX_GOOGLE_CLIENT_ID = $previousId
    $env:TOOLBOX_GOOGLE_CLIENT_SECRET = $previousSecret
}
