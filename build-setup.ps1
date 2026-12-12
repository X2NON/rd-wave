# Builds dist\RDWave-Setup.exe: one file that installs RD Wave on another PC (run .\build.ps1 first).
# It carries the app and its WebView2 libraries, aria2c.exe, and the 32-bit VLC the built-in player loads
# (taken from this PC's VLC install), plus uninstall.exe (the same setup built without the payload).
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$fw = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$dist = Join-Path $root 'dist'
$obj = Join-Path $root 'setup\obj'
$stage = Join-Path $obj 'payload'

$version = [regex]::Match((Get-Content (Join-Path $root 'src\App.cs') -Raw), 'Version = "([^"]+)"').Groups[1].Value
if (-not $version) { throw "Couldn't read the version from src\App.cs" }

$aria = @((Join-Path $env:LOCALAPPDATA 'Programs\RD Wave\aria2c.exe'), (Join-Path $env:LOCALAPPDATA 'Programs\RD Player\aria2c.exe')) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $aria) { throw 'aria2c.exe not found (RD Wave install folder)' }
$vlc = Join-Path ${env:ProgramFiles(x86)} 'VideoLAN\VLC'
if (-not (Test-Path (Join-Path $vlc 'libvlc.dll'))) { throw "32-bit VLC not found in $vlc" }
foreach ($f in 'RDWave.exe', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Wpf.dll', 'WebView2Loader.dll') {
    if (-not (Test-Path (Join-Path $dist $f))) { throw "dist\$f is missing: run .\build.ps1 first" }
}

Remove-Item $obj -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force $stage | Out-Null
"namespace RDWaveSetup { static class Ver { public const string V = `"$version`"; } }" | Set-Content (Join-Path $obj 'Version.cs') -Encoding UTF8

function Build-Setup([string]$out, [string[]]$extra) {
    $cscArgs = @(
        '/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', '/warn:4', '/codepage:65001', '/utf8output',
        "/out:$out", "/win32icon:$root\wave.ico", "/resource:$root\wave.ico,wave.ico", "/lib:$fw\WPF",
        '/r:System.dll', '/r:System.Core.dll', '/r:System.Xaml.dll', '/r:System.IO.Compression.dll',
        '/r:PresentationCore.dll', '/r:PresentationFramework.dll', '/r:WindowsBase.dll'
    ) + $extra + @("$root\setup\Setup.cs", "$obj\Version.cs")
    & "$fw\csc.exe" @cscArgs
    if ($LASTEXITCODE -ne 0) { throw "Setup build failed (csc exit code $LASTEXITCODE)" }
}

# the payload
foreach ($f in 'RDWave.exe', 'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Wpf.dll', 'WebView2Loader.dll') { Copy-Item (Join-Path $dist $f) $stage }
Copy-Item (Join-Path $root 'wave.ico') $stage
Copy-Item $aria $stage
$v = New-Item -ItemType Directory -Force (Join-Path $stage 'vlc')
foreach ($f in 'vlc.exe', 'libvlc.dll', 'libvlccore.dll', 'vlc-cache-gen.exe', 'COPYING.txt', 'README.txt', 'AUTHORS.txt') {
    $p = Join-Path $vlc $f
    if (Test-Path $p) { Copy-Item $p $v }
}
foreach ($d in 'plugins', 'lua', 'hrtfs') { Copy-Item (Join-Path $vlc $d) $v -Recurse }
Build-Setup (Join-Path $stage 'uninstall.exe') @()

$zip = Join-Path $obj 'payload.zip'
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($stage, $zip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

$setup = Join-Path $dist 'RDWave-Setup.exe'
Build-Setup $setup @("/resource:$zip,payload.zip")
$files = (Get-ChildItem $stage -Recurse -File).Count
"built: $setup ($([math]::Round((Get-Item $setup).Length / 1MB, 1)) MB, version $version, $files files inside)"
