<img src="wave/icon.svg" alt="RD Wave logo" width="96" height="96">

# RD Wave

A film and series app for Windows, Android and LG TVs that plays what you find through your own
[Real-Debrid](https://real-debrid.com) account. Browse the Cinemeta catalogue, pick a film or episode, and
RD Wave asks your Stremio add-ons (such as Torrentio, which you add yourself) for sources, sends the one you
pick to Real-Debrid, and plays it in its own player. RD Wave ships no sources of its own.

**New in 4.1:** when the connection drops, or a source can't be reached, the player says so and carries on by itself once it's back, from the same place.

![The player waiting for the connection to come back](docs/images/4.1/carries-on.jpg)

**New in 4.0:** **Play best** starts the best version that can play right away, sources can be sorted and filtered, and My list, watched ticks and new-episode badges work without a Stremio account.

![Play best and the source filters, on a PC and a phone](docs/images/4.0/play-best.jpg)

The player gets speed, a sleep timer and sound timing, and on Android a small window that keeps playing when you press Home.

![The player's More menu, and the small window on Android](docs/images/4.0/player.jpg)

**New in 3.50:** RD Wave is tested on Google TV, and the Android app now installs on TVs and boxes that run 32-bit Android. On a TV, text boxes wait for **OK** before the keyboard comes up and stay in view while you type, and the whole menu fits the screen.

![RD Wave on Google TV](docs/images/3.50/android-tv.jpg)

**New in 3.49:** with no sources added yet, **Add Torrentio** on the Sources page adds Torrentio in one press, and the app's icon is now its logo at the top of the app too.

![Add Torrentio on the Sources page](docs/images/3.49/sources.jpg)

**New in 3.48:** Settings → Updates goes all the way back, to the first RD Player, and there's a
[setup guide](docs/SETUP.md) for each version, with a section on [setting up Torrentio](docs/SETUP.md#setting-up-torrentio).

![Every update in Settings → Updates, back to RD Player 1.0](docs/images/3.48/history.jpg)

![RD Wave on LG TVs: browse, search and play from Real-Debrid with the remote](docs/images/3.47/lg-tv.jpg)

**New in 3.47:** RD Wave has an app for [LG TVs](#on-an-lg-tv), and Settings has an **Updates** tab that shows
what's new in each update, with pictures, and installs it.

![Updates in Settings: what's new with pictures, Install, and past updates](docs/images/3.47/updates.jpg)

**New in 3.46:** Play on TV sends what you play to a smart TV on your Wi-Fi (Samsung, LG, Sony and most others), with pause, skip and stop from your PC or phone.

## Download

**[Setup guide](docs/SETUP.md)**: step by step for [Windows](docs/SETUP.md#windows),
[Android](docs/SETUP.md#android-phones-and-tablets), [Android TV](docs/SETUP.md#android-tv-and-google-tv) and
[LG TVs](docs/SETUP.md#lg-tvs), the [first start](docs/SETUP.md#first-start-every-version), and
**[setting up Torrentio](docs/SETUP.md#setting-up-torrentio)** (with or without Real-Debrid).

Get the newest version from [Releases](https://github.com/X2NON/rd-wave/releases/latest):

- **Windows**: `RDWave-Setup.exe`. Installs for your Windows account (no admin) with everything it needs.
- **Android**: `RDWave.apk`. Android asks you to allow installing apps from your browser or file manager the first time.
- **LG TV**: `RDWave-LG.ipk`. See [On an LG TV](#on-an-lg-tv).

After that, RD Wave updates itself: **Settings → Updates** shows what's new, with pictures, and **Install**
downloads the new version from this repository's releases, checks it against the SHA-256 the release lists,
and installs it. It also tells you once when a new version is out, and lists the past updates.

## On an LG TV

RD Wave runs on LG smart TVs from 2020 on (webOS 5 and later). It streams straight from Real-Debrid, with
subtitles, carry on where you left off and next episode, all with the remote. Downloads, Play on TV and Watch
together stay on the PC and phone. It hasn't been tried on a real LG TV yet.

LG lets you install your own apps through its free Developer Mode:

1. Make a free account at [webOS TV Developer](https://webostv.developer.lge.com) and sign in to it on the TV.
2. On the TV, install **Developer Mode** from the LG Content Store, open it, sign in, turn **Dev Mode Status**
   on and let the TV restart. Then turn **Key Server** on.
3. On your computer (same Wi-Fi), install [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop),
   add the TV with the passphrase Developer Mode shows, and install `RDWave-LG.ipk` from the
   [Releases](https://github.com/X2NON/rd-wave/releases/latest).
4. Open RD Wave from the TV's apps and sign in to Real-Debrid with the code it shows, on your phone or computer.

Developer Mode stays on for a set time (shown in the Developer Mode app) and LG removes the app when it runs
out, so open Developer Mode now and then and press **Extend**; webOS Dev Manager can do that for you. To update,
install the new `RDWave-LG.ipk` the same way; your sign-ins stay. Settings → Updates on the TV says when there
is one.

Some files use a sound format the TV can't play (DTS, TrueHD); if a film is silent, pick another version of it.

## What it does

- **Player** (libVLC): subtitles and audio remembered by language, online subtitles from OpenSubtitles,
  subtitle delay (G / H), subtitle style (colour, size, outline, shadow, box), crop and aspect ratio
  remembered per film or show, Skip Intro, Next episode, speed from 0.5× to 2× with the voices
  kept, a sleep timer, sound timing, and on Android a small window over other apps.
- **Finding things**: Play best, sources sorted and filtered, browsing by genre, and Continue watching, My list,
  watched ticks and new episodes kept on the device, with or without Stremio.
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
