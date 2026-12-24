/*
 * This copy of RD Wave is an experimental build: things being tried before a normal release.
 * Settings → Updates shows these notes, and the name in the corner carries a small "experimental" tag.
 * For a normal release: window.WAVE_EXPERIMENTAL = null (and the notes go into the release instead).
 */
window.WAVE_EXPERIMENTAL = {
  name: 'Experimental build',
  date: '2026-12-25',
  notes: `**This is a test build.** It has new things that haven't been through a normal release yet. If something misbehaves, Settings → Report a problem says which build you are on.

**Finding something to watch**

- **Play best.** A title's sources now start with one button that plays the best version that can start right away. Pick a quality chip to change what "best" means.
- **Sources you can sort and filter:** by size or seeders, by quality, HDR only, or only what your debrid service already has. Cinema recordings and Dolby-Vision-only copies go to the bottom.
- **Your own library, on this device.** Continue watching, My list and watched ticks work without a Stremio account.
- **New episodes.** When a series you are caught up on puts out an episode, it comes back to Continue watching with a NEW badge.
- **Just out and Coming up.** The Series page shows episodes of your series that aired this week and you haven't watched, and the next episode of each with the day it airs. Both work with your Stremio library too.
- **Find in your Real-Debrid.** A long list gets a box to find things by name, a line saying how many items there are and how big, and a button that puts the list in order: newest first, by name, or largest first.
- **Pause all and Resume all** on the Downloads page when several are going, with a line that adds up their speed and the time left.
- **Search takes links.** Paste an IMDb link or number to open that exact title, or a magnet link to send it to Real-Debrid.
- **Test a source.** Each source on the Sources page has a Test button: it says whether the source answers, how fast, and with how many streams. It waits as long as a title's page would, so a slow source is called slow, not down.
- **Browse by genre**, with Surprise me, and your **recent searches** under the search box.
- Press **?** for a card of every keyboard shortcut.

**The player**

- **Speed** from 0.5× to 2×. Voices keep their pitch.
- **Sleep timer:** 15 to 90 minutes, or when this video ends. It pauses and keeps your place.
- **Sound timing**, for Bluetooth speakers that lag behind the picture. It is remembered.
- On the PC: **Tab** shows details about the video, with the time it will end at the speed you are watching, and **P** opens More.
- On Android: a More button (three dots) has the same three. The video also pauses when headphones are unplugged or a call comes in.
- On Android phones and tablets: **swipe up or down** on the left half of the video for the screen's brightness, on the right half for the volume. The brightness is for that video only.
- On Android phones and tablets: **a small window.** Press Home while a video plays and it carries on in a corner of the screen, over whatever you do next. Tap it to make it full again, or close it with its X. Not in a room, and not on TVs. If you would rather it stopped, your phone's settings for RD Wave have a switch called Picture-in-picture.
- On LG TVs: speed and the sleep timer, and the TV now saves your place while you watch, not only when you leave.

**Fixes**

- **Down goes down.** With the arrow keys or a controller, Down from a poster now goes to the shelf below. Before, on most screens it slid along the same shelf instead.
- **Left and right stay on their row.** At the end of a shelf, Right no longer jumps into the middle of the shelf above or below.
- A stream whose connection drops is no longer treated as "watched to the end". The player says the connection dropped, and Play carries on from where it stopped.
- Opening a video for a few seconds no longer wipes the place you had in it.
- A game controller only steers RD Wave while RD Wave is the window in front. Before, playing a game beside it could move its menus and press its buttons.
- Android downloads wait for the internet to come back instead of failing.
- On the PC and LG TVs, RD Wave says when the internet has gone and when it is back, and a page that failed meanwhile loads again by itself.
- Keys and private parts of addresses are removed from the log that goes into problem reports.

**How far it has been tried:** the PC parts on a PC; the Android parts on an emulated phone and an emulated TV, not real ones (the small window only on Android 15); the LG TV parts only inside the PC's window, not on a TV.`
};
