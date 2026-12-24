# Builds dist\RDWave.apk straight from the Android SDK tools (no Gradle):
# aapt2 (resources + the RD Wave interface as assets) -> javac -> d8 -> zipalign -> apksigner.
# The built-in player is libVLC for Android (VideoLAN), unpacked from its .aar under android\vendor;
# its ARM libraries go into the app: 64-bit for phones, and 32-bit for the many TVs and TV boxes (Chromecast with
# Google TV, most Sony / TCL / Hisense) that run 32-bit Android even on 64-bit chips. Test builds add x86 and x86_64
# for emulators.
# -Test points the app at the mock Real-Debrid server (via adb reverse) and makes it debuggable.
# -NoSounds leaves out wave\sound (the owner's own files, not published); the app keeps playing the ones it saved.
# -To writes the APK somewhere else (a path under this folder), so an experimental build doesn't replace dist\RDWave.apk.
param([switch]$Test, [int]$VersionCode = 2, [string]$VersionName = '1.1', [switch]$NoSounds, [string]$To = '')
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\Sdk' }
$bt = Get-ChildItem (Join-Path $sdk 'build-tools') -Directory | Sort-Object { [version]($_.Name -replace '[^0-9.]', '') } | Select-Object -Last 1 -ExpandProperty FullName
$platform = Get-ChildItem (Join-Path $sdk 'platforms') -Directory | Where-Object { Test-Path (Join-Path $_.FullName 'android.jar') } | Sort-Object { [int]($_.Name -replace '\D', '') } | Select-Object -Last 1 -ExpandProperty FullName
$jar = Join-Path $platform 'android.jar'
$jdk = @('C:\Program Files\Java\jdk-17\bin', 'C:\Program Files\Android\Android Studio\jbr\bin') | Where-Object { Test-Path (Join-Path $_ 'javac.exe') } | Select-Object -First 1
$env:JAVA_HOME = Split-Path $jdk
$env:PATH = "$jdk;$env:PATH"
$src = Join-Path $root 'android'
$vlc = Join-Path $src 'vendor\libvlc-3.7.8\x'
$out = Join-Path $src 'build'
if (-not (Test-Path "$vlc\classes.jar")) {
    # first build from a fresh checkout: unpack the .aar kept in the repository (it's a zip)
    $aar = Join-Path $src 'vendor\libvlc-3.7.8\libvlc-all-3.7.8.aar'
    if (-not (Test-Path $aar)) { throw "libVLC for Android is missing: $aar" }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::ExtractToDirectory($aar, $vlc)
}
Remove-Item -Recurse -Force $out -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$out\assets\wave", "$out\classes", "$out\dex", "$out\gen" | Out-Null
"tools: $(Split-Path $bt -Leaf) / $(Split-Path $platform -Leaf) / $jdk"

# 1. the interface and libVLC's spatial-audio data, as assets
Copy-Item (Join-Path $root 'wave\*') "$out\assets\wave\" -Recurse
if ($NoSounds) { Remove-Item -Recurse -Force "$out\assets\wave\sound" -ErrorAction SilentlyContinue }
$cfg = if ($Test) { "window.WAVE_CONFIG = { rdBase: 'http://127.0.0.1:18765', stremioApi: 'http://127.0.0.1:18765/stremio/api/', stremioLink: 'http://127.0.0.1:18765/stremio-link/api/v2/', cinemeta: 'http://127.0.0.1:18765/cinemeta', subtitles: 'http://127.0.0.1:18791', geminiBase: 'http://127.0.0.1:18790', claudeBase: 'http://127.0.0.1:18792', updateApi: 'http://127.0.0.1:18792/repos/X2NON/rd-wave/releases/latest', updatePicBase: 'http://127.0.0.1:18792/pics', version: '$VersionName test' };" } else { "window.WAVE_CONFIG = { version: '$VersionName' };" }
# the app's service keys (report sending, song search) from keys.local.json: never committed; test builds use none
$keysFile = Join-Path $root 'keys.local.json'
if (-not $Test -and (Test-Path $keysFile)) {
    $keys = Get-Content $keysFile -Raw | ConvertFrom-Json
    foreach ($p in $keys.PSObject.Properties) { $cfg += " window.WAVE_CONFIG.$($p.Name) = $(ConvertTo-Json ([string]$p.Value));" }
    "service keys: $(($keys.PSObject.Properties | ForEach-Object { $_.Name }) -join ', ')"
}
Set-Content -Path "$out\assets\wave\config.js" -Value $cfg -Encoding ascii
Copy-Item "$vlc\assets\hrtfs" "$out\assets\hrtfs" -Recurse

# 2. resources (ours and libVLC's) and the manifest; R classes for both packages
& "$bt\aapt2.exe" compile --dir "$src\res" -o "$out\res.zip"
if ($LASTEXITCODE) { throw 'aapt2 compile failed' }
& "$bt\aapt2.exe" compile --dir "$vlc\res" -o "$out\vlcres.zip"
if ($LASTEXITCODE) { throw 'aapt2 compile (libVLC) failed' }
$link = @('link', '-o', "$out\base.apk", '-I', $jar, '--manifest', "$src\AndroidManifest.xml", '-R', "$out\res.zip", '-R', "$out\vlcres.zip",
  '-A', "$out\assets", '--extra-packages', 'org.videolan', '--java', "$out\gen",
  '--min-sdk-version', '26', '--target-sdk-version', '34', '--version-code', "$VersionCode", '--version-name', $VersionName, '--auto-add-overlay')
if ($Test) { $link += '--debug-mode' }
& "$bt\aapt2.exe" @link
if ($LASTEXITCODE) { throw 'aapt2 link failed' }

# 3. Java -> classes -> dex (with libVLC's classes)
$java = @(Get-ChildItem "$src\src", "$out\gen" -Recurse -Filter *.java | ForEach-Object FullName)
# Java 8 language level against the JDK's Java 8 API (for lambdas), with Android and libVLC on the class path
$javacArgs = @('--release', '8', '-classpath', "$jar;$vlc\classes.jar", '-nowarn', '-encoding', 'UTF-8', '-d', "$out\classes") + $java
$ErrorActionPreference = 'Continue'   # javac prints notes (deprecated APIs) on stderr
$javacOut = & "$jdk\javac.exe" @javacArgs 2>&1
$javacCode = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
$javacOut | Where-Object { "$_" -notmatch '^Note:' } | ForEach-Object { "javac: $_" }
if ($javacCode) { throw 'javac failed' }
# one jar rather than every .class file: their paths together outgrow the Windows command line
& "$jdk\jar.exe" cf "$out\app-classes.jar" -C "$out\classes" .
if ($LASTEXITCODE) { throw 'jar failed' }
$classes = @("$out\app-classes.jar")
$d8 = @('--min-api', '26', '--lib', $jar, '--output', "$out\dex") + $classes + @("$vlc\classes.jar")
if (-not $Test) { $d8 += '--release' }
$ErrorActionPreference = 'Continue'   # d8 warns on stderr about AndroidX annotations libVLC mentions but doesn't need at run time
$d8out = & "$bt\d8.bat" @d8 2>&1
$d8code = $LASTEXITCODE
$ErrorActionPreference = 'Stop'
$d8out | Where-Object { "$_" -notmatch 'Warning|androidx|kotlin|is missing|^\s*$|Missing class|required for|^\s+at ' } | ForEach-Object { "d8: $_" }
if ($d8code) { throw 'd8 failed' }

# 4. add classes.dex and the native libraries, keeping every entry aapt2 wrote exactly as it was
$py = @'
import sys, zipfile
src, dex, dst = sys.argv[1:4]
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, 'w') as zout:
    for item in zin.infolist():
        zout.writestr(item, zin.read(item.filename), compress_type=item.compress_type)
    zout.write(dex, 'classes.dex', compress_type=zipfile.ZIP_DEFLATED)
    for so in sys.argv[4:]:
        parts = so.replace('\\', '/').split('/')
        zout.write(so, 'lib/' + parts[-2] + '/' + parts[-1], compress_type=zipfile.ZIP_DEFLATED)
'@
Set-Content -Path "$out\merge.py" -Value $py -Encoding ascii
$abis = @('arm64-v8a', 'armeabi-v7a') + $(if ($Test) { @('x86', 'x86_64') } else { @() })
$libs = @(foreach ($abi in $abis) { Get-ChildItem "$vlc\jni\$abi" -Filter *.so | ForEach-Object FullName })
python -I "$out\merge.py" "$out\base.apk" "$out\dex\classes.dex" "$out\unaligned.apk" @libs
if ($LASTEXITCODE) { throw 'merge failed' }
& "$bt\zipalign.exe" -p -f 4 "$out\unaligned.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'zipalign failed' }

# 5. sign with a key kept outside the project, so updates install over earlier versions
$ks = Join-Path $env:USERPROFILE '.android\rdwave.keystore'
if (-not (Test-Path $ks)) {
  $ErrorActionPreference = 'Continue'   # keytool reports progress on stderr
  & "$jdk\keytool.exe" -genkeypair -keystore $ks -alias rdwave -storepass rdwave-local -keypass rdwave-local -keyalg RSA -keysize 2048 -validity 20000 -dname 'CN=RD Wave, O=Personal' 2>&1 | Out-Null
  $ErrorActionPreference = 'Stop'
  if (-not (Test-Path $ks)) { throw 'keytool failed' }
  "created signing key: $ks"
}
New-Item -ItemType Directory -Force (Join-Path $root 'dist') | Out-Null
$apk = Join-Path $root ($(if ($To) { $To } elseif ($Test) { 'dist\RDWave-test.apk' } else { 'dist\RDWave.apk' }))
New-Item -ItemType Directory -Force (Split-Path $apk) | Out-Null
& "$bt\apksigner.bat" sign --ks $ks --ks-key-alias rdwave --ks-pass pass:rdwave-local --key-pass pass:rdwave-local --out $apk "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'apksigner failed' }
& "$bt\apksigner.bat" verify $apk
if ($LASTEXITCODE) { throw 'signature check failed' }
"built: $apk ($([math]::Round((Get-Item $apk).Length / 1MB, 1)) MB)"
