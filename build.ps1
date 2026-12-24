# Builds dist\RDWave.exe with the C# compiler that ships with Windows (.NET Framework 4.x).
# The RD Wave interface (wave\*) is embedded in the exe; its window is WebView2 (the Edge engine
# Windows 11 ships), whose two small .NET libraries and loader go next to the exe.
# -NoSounds leaves out wave\sound (the menu sounds and music are the owner's own files, not published): the app
# then plays whatever it saved to %LOCALAPPDATA%\RD Wave\sound from an earlier build that had them.
# -Out <folder> builds somewhere else than dist\ (an experimental build beside the released one).
param([switch]$NoSounds, [string]$Out = '')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$fw = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319'
$dist = if ($Out) { $Out } else { Join-Path $root 'dist' }
New-Item -ItemType Directory -Force $dist | Out-Null

# WebView2 SDK (Microsoft.Web.WebView2 from NuGet). x86, like the exe: the installed VLC is 32-bit.
$wv = Join-Path $env:USERPROFILE '.nuget\packages\microsoft.web.webview2\1.0.2792.45'
$wvCore = Join-Path $wv 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$wvWpf = Join-Path $wv 'lib\net462\Microsoft.Web.WebView2.Wpf.dll'
$wvLoader = Join-Path $wv 'runtimes\win-x86\native\WebView2Loader.dll'
foreach ($f in @($wvCore, $wvWpf, $wvLoader)) {
    if (-not (Test-Path $f)) { throw "Missing $f" }
    $sig = Get-AuthenticodeSignature $f
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') { throw "$f isn't signed by Microsoft ($($sig.Status))" }
}

$waveDir = Join-Path $root 'wave'
$waveFiles = Get-ChildItem $waveDir -File -Recurse | Where-Object { -not ($NoSounds -and $_.FullName.StartsWith((Join-Path $waveDir 'sound'))) -and $_.Name -ne 'config.js' } | ForEach-Object { "/resource:$($_.FullName),wave/$($_.FullName.Substring($waveDir.Length + 1).Replace('\', '/'))" }
# config.js: the repository's, plus the app's service keys from keys.local.json (never committed: see .gitignore)
$cfgFile = Join-Path $dist 'config.build.js'
New-Item -ItemType Directory -Force (Split-Path $cfgFile) | Out-Null
$cfgText = Get-Content (Join-Path $waveDir 'config.js') -Raw
$keysFile = Join-Path $root 'keys.local.json'
if (Test-Path $keysFile) {
    $keys = Get-Content $keysFile -Raw | ConvertFrom-Json
    foreach ($p in $keys.PSObject.Properties) { $cfgText += "`nwindow.WAVE_CONFIG.$($p.Name) = window.WAVE_CONFIG.$($p.Name) || $(ConvertTo-Json ([string]$p.Value));" }
    "service keys: $(($keys.PSObject.Properties | ForEach-Object { $_.Name }) -join ', ')"
}
[IO.File]::WriteAllText($cfgFile, $cfgText, (New-Object Text.UTF8Encoding $false))
$waveFiles += "/resource:$cfgFile,wave/config.js"

$cscArgs = @(
    '/nologo', '/target:winexe', '/platform:x86', '/optimize+', '/warn:4', '/codepage:65001', '/utf8output',
    "/out:$dist\RDWave.exe",
    "/win32icon:$root\wave.ico",
    "/resource:$root\wave.ico,wave.ico",
    "/lib:$fw\WPF",
    '/r:System.dll', '/r:System.Core.dll', '/r:System.Xaml.dll', '/r:System.Drawing.dll',
    '/r:PresentationCore.dll', '/r:PresentationFramework.dll', '/r:WindowsBase.dll',
    # Windows' media controls (MediaKeys.cs)
    '/r:C:\Windows\System32\WinMetadata\Windows.Media.winmd', '/r:C:\Windows\System32\WinMetadata\Windows.Foundation.winmd', '/r:C:\Windows\System32\WinMetadata\Windows.Storage.winmd',
    '/r:System.Runtime.dll', '/r:System.Runtime.InteropServices.WindowsRuntime.dll', '/r:System.Runtime.WindowsRuntime.dll',
    '/r:System.Net.Http.dll', '/r:System.Web.Extensions.dll', '/r:System.Security.dll', '/r:System.Windows.Forms.dll',
    "/r:$wvCore", "/r:$wvWpf"
) + $waveFiles + @("$root\src\*.cs")
& "$fw\csc.exe" @cscArgs
if ($LASTEXITCODE -ne 0) { throw "Build failed (csc exit code $LASTEXITCODE)" }
# 32-bit (VLC is): marked large-address-aware so 64-bit Windows gives it 4 GB of address space instead of 2 GB
$exeBytes = [IO.File]::ReadAllBytes("$dist\RDWave.exe")
$peAt = [BitConverter]::ToInt32($exeBytes, 0x3C)
$exeBytes[$peAt + 22] = $exeBytes[$peAt + 22] -bor 0x20
[IO.File]::WriteAllBytes("$dist\RDWave.exe", $exeBytes)
Copy-Item $wvCore, $wvWpf, $wvLoader $dist -Force
"built: $dist\RDWave.exe ($((Get-Item "$dist\RDWave.exe").Length) bytes, $($waveFiles.Count) RD Wave files embedded) + WebView2 libraries"
