# Builds RD Wave for LG TVs (webOS): dist\RDWave-LG.ipk. Install it on a TV in Developer Mode (see README).
# -Test points the app at the mock Real-Debrid server (test\mock-rd.js) on 127.0.0.1:18765 and builds dist\webos-test.
param([switch]$Test, [string]$Version = '1.0.0')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$out = Join-Path $root $(if ($Test) { 'dist\webos-test' } else { 'dist\webos' })
New-Item -ItemType Directory -Force $out | Out-Null
$cfg = if ($Test) { "window.WAVE_CONFIG = { rdBase: 'http://127.0.0.1:18765', stremioApi: 'http://127.0.0.1:18765/stremio/api/', stremioLink: 'http://127.0.0.1:18765/stremio-link/api/v2/', cinemeta: 'http://127.0.0.1:18765/cinemeta', subtitles: 'http://127.0.0.1:18791', geminiBase: 'http://127.0.0.1:18790', claudeBase: 'http://127.0.0.1:18792', updateApi: 'http://127.0.0.1:18792/repos/X2NON/rd-wave/releases/latest', updatePicBase: 'http://127.0.0.1:18792/pics', version: '$Version test' };" } else { (Get-Content (Join-Path $root 'wave\config.js') -Raw) + "`nwindow.WAVE_CONFIG.version = '$Version';" }
# the app's service keys from keys.local.json (never committed: see .gitignore)
$keysFile = Join-Path $root 'keys.local.json'
if (-not $Test -and (Test-Path $keysFile)) {
  $keys = Get-Content $keysFile -Raw | ConvertFrom-Json
  foreach ($p in $keys.PSObject.Properties) { $cfg += "`nwindow.WAVE_CONFIG.$($p.Name) = window.WAVE_CONFIG.$($p.Name) || $(ConvertTo-Json ([string]$p.Value));" }
}
$cfgFile = Join-Path $out 'config.build.js'
[IO.File]::WriteAllText($cfgFile, $cfg, (New-Object Text.UTF8Encoding $false))
$args2 = @((Join-Path $root 'webos\pack.py'), $Version, $cfgFile, $out)
if ($Test) { $args2 += '--test' }
& python @args2
if ($LASTEXITCODE -ne 0) { throw 'packing failed' }
if (-not $Test) { Copy-Item (Join-Path $out 'RDWave-LG.ipk') (Join-Path $root 'dist\RDWave-LG.ipk') -Force; "built: $(Join-Path $root 'dist\RDWave-LG.ipk')" }
