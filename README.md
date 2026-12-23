# RD Wave

A film and series app for Windows and Android that plays what you find through your own
[Real-Debrid](https://real-debrid.com) account. Browse the Cinemeta catalogue, pick a film or episode, and
RD Wave asks your Stremio add-ons (such as Torrentio, which you add yourself) for sources, sends the one you
pick to Real-Debrid, and plays it in its own player. RD Wave ships no sources of its own.

![Play on TV: send films, episodes and downloads from RD Wave to the smart TV on your Wi-Fi](docs/images/3.46/play-on-tv.jpg)

**New in 3.46:** Play on TV sends what you play to a smart TV on your Wi-Fi (Samsung, LG, Sony and most others), with pause, skip and stop from your PC or phone.

## Download

Get the newest version from [Releases](https://github.com/X2NON/rd-wave/releases/latest):

- **Windows**: `RDWave-Setup.exe`. Installs for your Windows account (no admin) with everything it needs.
- **Android**: `RDWave.apk`. Android asks you to allow installing apps from your browser or file manager the first time.

After that, RD Wave updates itself: **Settings → About → Update** downloads the new version from this
repository's releases, checks it against the SHA-256 the release lists, and installs it. It also tells you
once when a new version is out.

## What it does

- **Player** (libVLC): subtitles and audio remembered by language, online subtitles from OpenSubtitles,
  subtitle delay (G / H), subtitle style (colour, size, outline, shadow, box), crop and aspect ratio
  remembered per film or show, Skip Intro, Next episode, and pitch-correct speed.
- **Downloads** on the PC go over many connections (aria2) and play while they arrive. Streams play straight
  from Real-Debrid.
- **Stremio**: sign in to see your library and Continue Watching, with progress saved back.
- **Watch together**: rooms with voice chat (push to talk or an open mic, your pick of microphone and speakers, with who's talking shown over the video), chat, drawing on the picture, games, a pop quiz, and music from YouTube Music or YouTube that everyone hears at the same time (a shared queue anyone can add to, playlists, albums and radio). Voice still works on networks where two devices can't connect directly.
- **Waves that move with the music**: while room music plays, the light ribbons behind the app ripple on the beat and sparkle with the treble.
- **Pop quiz**: the host's own Gemini key (free) or Claude API key writes questions about the part of the
  film everyone has watched, from its subtitles and a few pictures. Keys stay on the device and go only to
  Google or Anthropic.
- **Report a problem** (Settings): describe what went wrong and RD Wave adds the device, settings and its recent
  log with keys, tokens, links, addresses, e-mails and your user name taken out. You read and can change all of
  it, then open it as an issue here or save / share the file to send it privately.

## Building

Windows, with the C# compiler that ships with .NET Framework 4.8:

```powershell
.\build.ps1          # dist\RDWave.exe
.\build-setup.ps1    # dist\RDWave-Setup.exe: the app, WebView2, aria2 and the 32-bit VLC from this PC
```

The PC player needs 32-bit VLC 3.0 in `C:\Program Files (x86)\VideoLAN\VLC` and aria2 (`winget install aria2.aria2`).

Android (no Gradle: aapt2, javac, d8, apksigner from the Android SDK):

```powershell
.\build-android.ps1 -VersionCode 61 -VersionName 1.55
```

libVLC for Android 3.7.8 (`org.videolan.android:libvlc-all:3.7.8`, LGPL) is in `android\vendor\libvlc-3.7.8`; the first
build unpacks it. The APK is signed with a key
kept outside the project (`%USERPROFILE%\.android\rdwave.keystore`, made on the first build). Updates only install
over an APK signed with the same key, so keep a copy of it.

`wave\vendor\anthropic-sdk.js` is the official Claude API SDK for JavaScript (`@anthropic-ai/sdk`, Apache-2.0,
see `anthropic-sdk.LICENSE`), bundled with esbuild so the page needs no build step.

## Releasing

A release's notes carry a hidden line the apps read to update themselves:

```
<!-- wave-update {"pc":{"version":"3.46","asset":"RDWave-Setup.exe","sha256":"…","size":…},"android":{"version":"1.55","code":61,"asset":"RDWave.apk","sha256":"…","size":…}} -->
```

Attach `RDWave-Setup.exe` and `RDWave.apk` to the release under exactly those names.

## Testing

`test\mock-rd.js` is a stand-in Real-Debrid API (Node). Test builds (`build-android.ps1 -Test`, or the PC app
with `RDPLAYER_DATA_DIR` set) talk to stand-in servers on 127.0.0.1 instead of the real services.
