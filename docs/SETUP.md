# Setting up RD Wave

- [What you need](#what-you-need)
- [Windows](#windows)
- [Android phones and tablets](#android-phones-and-tablets)
- [Android TV and Google TV](#android-tv-and-google-tv)
- [LG TVs](#lg-tvs)
- [First start (every version)](#first-start-every-version)
- [Setting up Torrentio](#setting-up-torrentio)
- [Updating](#updating)
- [If something goes wrong](#if-something-goes-wrong)

Every download is on the [Releases page](https://github.com/X2NON/rd-wave/releases/latest).

## What you need

- **A source add-on** such as Torrentio. RD Wave comes with no sources of its own. It asks the Stremio add-ons
  you add for streams. See [Setting up Torrentio](#setting-up-torrentio).
- **A Real-Debrid account** (paid). You need it for the LG app and for downloads on the PC. On Windows and
  Android it's optional, because RD Wave can play Torrentio's torrents itself (see
  [Torrentio without Real-Debrid](#without-real-debrid-windows-and-android)). With Real-Debrid, streams start
  faster and don't share anything from your device.
- **Optional:**
  - a Stremio account, for your library and Continue Watching;
  - a free Gemini key or a Claude API key, for the pop quiz in Watch together rooms.

## Windows

Windows 10 or 11.

1. Download **`RDWave-Setup.exe`** from the [latest release](https://github.com/X2NON/rd-wave/releases/latest).
2. Run it. It installs for your Windows account only, so it doesn't ask for an admin password. It includes the
   video player and the downloader, so you don't need VLC.
3. The file isn't signed, so Windows may say **"Windows protected your PC"**. Click **More info → Run anyway**.
4. RD Wave opens by itself when the install finishes. Later, open it from the **RD Wave** shortcut on your
   Desktop or in the Start menu.
5. Carry on with [First start](#first-start-every-version).

To remove it, go to **Settings → Apps → RD Wave → Uninstall** in Windows. Your downloads stay in your
Downloads folder.

Gmail and some chat apps block `.exe` files. To get the setup file to another computer, use a USB stick or a
cloud drive.

## Android phones and tablets

Android 8 or later.

1. On the phone, open the [latest release](https://github.com/X2NON/rd-wave/releases/latest) and download
   **`RDWave.apk`**.
2. Open the downloaded file. The first time, Android asks you to allow your browser (or file manager) to
   **install unknown apps**. Turn that on, go back, and tap **Install**.
3. If Google Play Protect warns about an unknown app, tap **More details → Install anyway**. It warns because
   the app isn't from the Play Store.
4. Open **RD Wave** from your apps and carry on with [First start](#first-start-every-version).

Downloads made on the phone go to **Movies › RD Wave**.

## Android TV and Google TV

The Android app also runs on Android TV and Google TV boxes and TVs. It shows on the TV's home screen and works
with the remote. Many TVs and boxes run 32-bit Android even on newer chips; RD Wave installs on those from
Android 1.59 (RD Wave 3.50). If an older `RDWave.apk` said "App not installed" on your TV, get the latest one.

1. On the TV, install a file manager or downloader app from the Play Store.
2. In that app, open the [latest release](https://github.com/X2NON/rd-wave/releases/latest) page and download
   **`RDWave.apk`**. You can also copy the file across on a USB stick.
3. Open the file. When the TV asks, allow that app to **install unknown apps**, then install.
4. Open **RD Wave** from the TV's apps.

Use the remote to get around:

- arrows to move, **OK** to choose, **Back** to go back;
- to type (a search, a link, a sign-in), move to the box and press **OK** for the keyboard. **Back** closes the
  keyboard, and the arrows move on from the box;
- in the player, **OK** brings up the controls, then pauses; left and right skip 10 seconds.

## LG TVs

LG smart TVs from 2020 on (webOS 5 and later). On the TV, RD Wave streams from Real-Debrid with subtitles,
Continue watching and Next episode. Downloads, Play on TV and Watch together stay on the PC and phone. It hasn't
been tried on a real LG TV yet.

LG lets you install your own apps with its free Developer Mode:

1. Make a free account at [webOS TV Developer](https://webostv.developer.lge.com) and sign in to it on the TV.
2. On the TV:
   - install **Developer Mode** from the LG Content Store, open it and sign in;
   - turn **Dev Mode Status** on and let the TV restart;
   - open Developer Mode again and turn **Key Server** on.
3. On a computer on the same Wi-Fi:
   - install [webOS Dev Manager](https://github.com/webosbrew/dev-manager-desktop);
   - add the TV, using the passphrase that Developer Mode shows;
   - install **`RDWave-LG.ipk`** from the [latest release](https://github.com/X2NON/rd-wave/releases/latest).
4. Open **RD Wave** from the TV's apps and carry on with [First start](#first-start-every-version). Sign in to
   Real-Debrid with the code the TV shows, on your phone or computer.

Developer Mode only stays on for a set time, shown in the Developer Mode app, and LG removes the app when it runs
out. Open Developer Mode now and then and press **Extend**; webOS Dev Manager can do this for you.

Some files use a sound format the TV can't play (DTS or TrueHD). If a film has no sound, pick another version of
it.

## First start (every version)

1. **The intro** plays once. Any key or click skips it, and Settings can turn it off.
2. **Connect Real-Debrid.** Open the **Real-Debrid** (RD) tab, or **Settings → Connect Real-Debrid**.
   - On a phone or computer where you're signed in to Real-Debrid, go to **real-debrid.com/device** and enter
     the code RD Wave shows.
   - RD Wave carries on by itself within a few seconds. If the code runs out, a new one appears.
   - You can paste an API token from real-debrid.com/apitoken instead.
   - On Windows and Android you can skip this step and use [Torrentio without
     Real-Debrid](#without-real-debrid-windows-and-android).
3. **Add a source.** On the **Sources** page, **Add Torrentio** adds plain Torrentio in one press. See
   [Setting up Torrentio](#setting-up-torrentio) for the other ways.
4. **Optional: Stremio.** Go to **Settings → Stremio**, then use **Sign in with a code** or **Email and
   password**. This brings in your library and Continue Watching, and what you watch is saved back to Stremio.
   **Use my Stremio add-ons** copies the add-ons you already have in Stremio into RD Wave's sources.
5. **Optional: pop quiz key.** Under **Settings → Pop quiz**, choose Gemini (free key from
   aistudio.google.com) or Claude (API key from console.anthropic.com) and paste the key. Only a room's host
   needs one. The key stays on the device.
6. **Watch something.** Use Search, Movies or Series, open a title, pick a source and press **Play**. On the PC
   you can also **Download** it, and it plays while it downloads.

## Setting up Torrentio

Torrentio is a free Stremio add-on that finds torrents for films and episodes. RD Wave doesn't add it or any
other source by itself. You add it, with one button on the Sources page or with a link. You can set it up two
ways. Both work, so pick one.

### Plain Torrentio (simplest)

1. In RD Wave, open **Sources**. On a phone, it's under **Settings → Sources**.
2. If you haven't added any sources yet, press **Add Torrentio**. That's all: it adds plain Torrentio for you.
   The button shows only while the list is empty.
3. If you already have other sources, paste this into the box and press **Add** instead:

   ```
   https://torrentio.strem.fun/manifest.json
   ```

4. Open any film. Torrentio's results appear in its source list, with quality, size and seeders. When you press
   Play, RD Wave adds the torrent to your Real-Debrid and plays the file once Real-Debrid has it. Torrents
   Real-Debrid already has start straight away.

### Torrentio set up with Real-Debrid (shows what's ready to play)

Set up this way, Torrentio checks your Real-Debrid itself. Results Real-Debrid already has come first and start
instantly.

1. In a browser, open [torrentio.strem.fun/configure](https://torrentio.strem.fun/configure).
2. Choose what you want, for example:
   - providers;
   - sorting, such as by quality then size;
   - qualities to leave out, such as CAM or 480p;
   - languages to prefer.
3. In the debrid section, choose **RealDebrid** as the debrid provider and paste your API token from
   [real-debrid.com/apitoken](https://real-debrid.com/apitoken).
4. Copy the add-on link. The **Install** button opens a `stremio://…` link: right-click it (or long-press on a
   phone) and copy the link address, or use the page's copy-link option.
5. In RD Wave, open **Sources**, paste the link (`stremio://…` or `https://…/manifest.json` both work) and
   press **Add**.

**Keep that link private.** It contains your Real-Debrid API token. Anyone who has it can use your account.
Don't post it or put it in a bug report. RD Wave's **Report a problem** takes it out for you.

If you already use Torrentio in Stremio, you don't need to set it up again. Sign in to Stremio in
**Settings → Stremio** and press **Use my Stremio add-ons**.

### Without Real-Debrid (Windows and Android)

RD Wave on Windows and Android has its own torrent engine. With Real-Debrid not connected, plain Torrentio's
results show a **Play** button and stream straight from the torrent. You can seek, use Next episode, and share
in Watch together rooms. Things to know:

- This connects you to other people sharing the torrent. While it plays, your device downloads from them and
  uploads to them, from your own internet address.
- How fast it starts depends on how many seeders a result has. Pick ones with plenty.
- The LG app needs Real-Debrid. It has no torrent engine.

### Changing or removing it

- **To change Torrentio's settings:** set it up again on the configure page, then add the new link in
  **Sources**.
- **To remove the old one:** press **Remove** next to it in Sources. Keep only one Torrentio, so each film
  doesn't ask Torrentio twice.
- **To switch from plain Torrentio to the Real-Debrid one:** add the configured link, then remove the plain one.
- **If you remove every source:** the **Add Torrentio** button comes back.

## Updating

RD Wave keeps itself up to date:

- **Settings → Updates** shows what's new in each update, with pictures, and **Install** gets it. Each file is
  checked against the SHA-256 listed in the release before it's installed.
- Past updates are listed there too, back to the very first version.
- When an update is out, the app tells you once.
- **On Android**, Android asks you to confirm the update.
- **On an LG TV**, install the new `RDWave-LG.ipk` with webOS Dev Manager the same way as the first time.
  Updates on the TV says when there's one.

Your sign-ins, sources and settings stay through updates.

## If something goes wrong

- **No sources for a title:**
  - check **Sources** has Torrentio (or another add-on that gives streams);
  - some titles have no torrents;
  - if every source fails, Torrentio may be busy, so try again in a minute.
- **"Connect Real-Debrid first":** connect it, or on Windows and Android use plain Torrentio without
  Real-Debrid.
- **Purple and green picture:** that release is Dolby Vision only (marked **DV only**). Pick another one.
- **Slow on your connection:** Torrentio, Real-Debrid and GitHub can be slow on some networks. A
  proxy set in Windows' settings is used for downloads and updates.
- **Anything else:** use **Settings → Report a problem**. It collects what's needed with keys, links and
  addresses taken out, and you can read all of it before sending it as an
  [issue](https://github.com/X2NON/rd-wave/issues).
