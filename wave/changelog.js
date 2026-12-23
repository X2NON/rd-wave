/*
 * What changed in the versions from before RD Wave was on GitHub (RD Player 1.0 to RD Wave 3.14 / Android 1.23).
 * From 3.15 on, each version's notes are its GitHub release; Settings → Updates shows those first, then these.
 * Newest first. pc / android: that version's number on each, when it had one.
 */
window.WAVE_EARLY = [
  {
    pc: '3.14', android: '1.23', date: '2026-12-12T01:12:00+08:00', name: 'RD Wave 3.14 / Android 1.23',
    notes: `**Crop and aspect ratio are remembered for each film and show.**

- When you change crop (C) or aspect ratio (Z), it's saved under that film's or show's name.
- Every episode of a series opens the same way, including when you press Next. The player puts your setting back as soon as the video starts and shows it on screen for a moment.
- Titles you've never changed open at Default. Going back to Default for both makes the title forget its setting.`
  },
  {
    pc: '3.13', android: '1.22', date: '2026-12-12T00:01:00+08:00', name: 'RD Wave 3.13 / Android 1.22',
    notes: `**Subtitle style settings.** Settings has a new Subtitles section:

- **Text colour:** 7 preset colours, or pick any colour.
- **Text opacity and size**, from 50% to 250%.
- **Bold** on or off.
- **Outline:** None, Thin, Normal or Thick, with its own colour and opacity.
- **Shadow** on or off.
- **Background box** with its own opacity and colour.
- **Back to normal** resets everything.

A sample line at the top shows your changes as you make them. They apply from the next video you open. Subtitles that bring their own styling (mostly anime) keep their own look.`
  },
  {
    pc: '3.12', android: '', date: '2026-12-11T20:18:00+08:00', name: 'RD Wave 3.12',
    notes: `**Fix for "out of memory" crashes on long, high-bitrate films.**

- RD Wave can now use 4 GB of memory instead of 2 GB.
- When a stream slows down, the extra connections that keep it going now reuse the same few memory blocks instead of taking new ones every second.
- When a video closes, RD Wave tidies its memory so the next one has room, and the log records how much memory it uses.

In a test of 4 episodes back to back through a deliberately slow server, memory stayed flat instead of climbing.`
  },
  {
    pc: '3.11', android: '1.21', date: '2026-12-11T19:41:00+08:00', name: 'RD Wave 3.11 / Android 1.21',
    notes: `**Subtitle delay.**

- **Windows:** G shows subtitles 0.1 s earlier and H 0.1 s later; Shift+G and Shift+H move them a whole second. In a Watch together room G still opens the games, so use Shift+G there.
- The Subtitles menu has a **Delay** line at the top with − and + buttons. Clicking the value puts the subtitles back in sync.
- A note at the top of the screen shows the current delay, like "Subtitles +2.5 s later".
- **Phone:** the same Delay line, tap for 0.1 s, hold for a whole second.
- The delay is for the current video only.

**Also:** a slow or blocked subtitle service can no longer hold up the start of a video by more than about 3.5 seconds.`
  },
  {
    pc: '3.10', android: '1.20', date: '2026-12-11T19:08:00+08:00', name: 'RD Wave 3.10 / Android 1.20',
    notes: `**Online subtitles** for every film and episode.

- The Subtitles menu has an "Online · OpenSubtitles" section, through Stremio's free OpenSubtitles service: no account or key needed.
- If a video has no subtitles in your language, the best match is added by itself a few seconds in. There's a switch for this in Settings → Playback.

**Android catches up with Windows:**

- **Next episode works in the player.** Android was freezing the part of the app that finds the next episode while the player was in front.
- Each episode keeps its own "continue watching" point; before, a new episode offered to resume at the last one's time.
- Volume from 0 to 150%, with mute (long-press the speaker), remembered between videos.
- Crop, to cut off black bars.
- Keyboard, TV remote and headset buttons: Space plays and pauses, arrows jump, N next, S subtitles, A audio, V volume, C crop, M mute.
- "The end" shows when a video finishes, and the audio menu lost its pointless "Disable" row.`
  },
  {
    pc: '3.9', android: '', date: '2026-12-11T02:05:00+08:00', name: 'RD Wave 3.9',
    notes: `**The pop quiz no longer hangs on "writing questions…".**

- Each AI model now gets 45 seconds. A stuck or overloaded one is skipped and a lighter model is tried straight away. If two in a row don't answer, everyone sees a clear message and the host gets a Try again button.
- Questions come back faster: the model is told to keep its thinking short.
- Everyone's quiz screen shows a seconds counter while the questions are being written.
- The log says which model was asked, how long it took and why it failed.

The phone got this in Android 1.20.`
  },
  {
    pc: '3.8', android: '1.19', date: '2026-12-11T00:29:00+08:00', name: 'RD Wave 3.8 / Android 1.19',
    notes: `**Aspect ratio and Crop, like VLC.**

- **Aspect ratio** (button, or Z): every step works now, including 2.21:1, 2.35:1 and 2.39:1, which silently did nothing in 3.7.
- **Crop** (new button next to it, or C like VLC): VLC's crop list, then your screen's own shape, which fills the whole screen with no stretching by trimming the top and bottom. Crop 2.39:1 removes black bars that are part of the picture itself.
- In a room, chat moved from C to **T**, so C can be Crop.`
  },
  {
    pc: '3.7', android: '1.18', date: '2026-12-11T00:18:00+08:00', name: 'RD Wave 3.7 / Android 1.18',
    notes: `**The picture size button now goes through aspect ratios the way VLC does:** Default, 16:9, 4:3, 1:1, 16:10, 2.21:1, 2.35:1, 2.39:1, 5:4, then your screen's own ratio, then back to Default. Each press shows the name on screen. The fill and crop modes from 3.6 are gone. The phone's button goes through the same steps.`
  },
  {
    pc: '3.6', android: '1.17', date: '2026-12-11T00:14:00+08:00', name: 'RD Wave 3.6 / Android 1.17',
    notes: `**Dolby Vision warning.**

- A Dolby Vision-only release gets an orange **"DV only"** label in the source list, with a note that its colours will look purple and green. Releases that also carry HDR show **"DV HDR"** and play fine.
- You're also warned when you start a DV-only file, and in the "Which file?" list.
- When picking the next episode by itself, the app prefers a version that isn't DV-only (keeping the same release still comes first).
- Blu-ray and REMUX releases aren't flagged.

**Picture size button** next to Full screen (or Z), with sizes from Best fit to Original size. The size goes back to Best fit for each new video, and only changes your own screen in a room.`
  },
  {
    pc: '3.5', android: '1.16', date: '2026-12-10T20:47:00+08:00', name: 'RD Wave 3.5 / Android 1.16',
    notes: `**Pop quiz in rooms**, written by Google's Gemini (free tier) about what you've all watched so far.

- **Your key:** Settings → "Pop quiz (Gemini)", paste your free key from aistudio.google.com. The app checks it with Google before saving. Only the host needs one; it stays on your device and never goes in the log.
- **What it knows:** while you host, the app reads the film's own subtitles and takes a small picture every minute.
- **Playing:** "Pop quiz" is in Games, and only the host can start it. You get 5 multiple-choice questions; the film pauses for everyone, each person answers on their own screen within 20 seconds, and faster right answers score more.
- After each question it shows the right answer and the subtitle line that proves it. A scoreboard and a winner come at the end, then the film carries on.
- A question is thrown out unless its proof really is in the subtitles, and anything about a later scene is thrown out too.

In mainland China the quiz needs your proxy on.`
  },
  {
    pc: '3.4', android: '1.15', date: '2026-12-10T20:34:00+08:00', name: 'RD Wave 3.4 / Android 1.15',
    notes: `**Rooms stay in sync on real long-distance connections.**

- **Late joiners go straight in:** their player opens by itself and jumps to where everyone is.
- **An old update can't undo a newer one.** Messages are numbered and older ones are ignored, so a late "playing at 1:10" can't cancel a pause or a seek.
- Pause, play, seek, start and stop go over the direct connection and the meeting place at once, and whichever arrives first counts. A dead direct connection no longer swallows them.
- Right after a pause, the host can no longer tell everyone "still playing" by mistake.
- A guest's own pause or seek stands until the host confirms it (up to 8 s), instead of being undone after 2.5 s on a slow link.
- The log now records what each person did in the room, like "Ben paused (relay); telling everyone".`
  },
  {
    pc: '3.3', android: '1.14', date: '2026-12-10T19:51:00+08:00', name: 'RD Wave 3.3 / Android 1.14',
    notes: `**"My Real-Debrid" for room guests now goes through Torrentio properly.**

1. Torrentio finds the release the host is playing.
2. That torrent is added to the guest's own Real-Debrid, with the right file (the right episode for a series).
3. While Real-Debrid fetches it, the guest sees its progress, like "Torrentio → your Real-Debrid: 42% · 3.1 MB/s".
4. Then the guest's app downloads it from Real-Debrid and plays in sync with the room.

If Real-Debrid can't get the torrent, the guest is told and gets the video from the host instead. The guest now waits up to about an hour for Real-Debrid, not 15 minutes.`
  },
  {
    pc: '3.2', android: '1.13', date: '2026-12-10T19:42:00+08:00', name: 'RD Wave 3.2 / Android 1.13',
    notes: `**Fix:** the Together page (and a few others) showed "[object HTMLSpanElement]" instead of its icons after the games update. The games' icon helper had taken over the app's own one by sharing its name.`
  },
  {
    pc: '3.1', android: '1.12', date: '2026-12-10T10:52:00+08:00', name: 'RD Wave 3.1 / Android 1.12',
    notes: `**Pen colours and an eraser.**

- When the pen is on, a small toolbar opens with **9 colours** (your room colour first).
- **Eraser:** rub over a line and it disappears for everyone. Guests can erase only their own lines; the host can erase anyone's.
- **Erase everything:** the host's bin button wipes every line for everyone.
- Lines now stay until someone erases them. The name at the start of a line still fades after a few seconds.`
  },
  {
    pc: '3.0', android: '1.11', date: '2026-12-10T10:45:00+08:00', name: 'RD Wave 3.0 / Android 1.11',
    notes: `**Draw on the video in a room**, and everyone sees it.

- A new **pen button** sits with the reaction buttons beside the video (on PC, also **D**).
- While the pen is on, dragging draws instead of pausing. Each person draws in their room colour, with their name at the start of the line.
- Lines appear for everyone as you draw, on the same spot of the picture whatever the window's size or shape.
- To stop drawing: click the pen again, right-click, or press D or Esc (on the phone, tap the pen or press back).`
  },
  {
    pc: '2.9', android: '1.10', date: '2026-12-10T10:33:00+08:00', name: 'RD Wave 2.9 / Android 1.10',
    notes: `**Box Office**, an original property-trading board game for rooms.

- Roll and move around a 40-space film-studio board. Buy places you land on, or put them up for a 10-second auction.
- Others pay you rent on your places. A whole colour doubles it; then add set pieces and a premiere stage for much more.
- Mortgage places for cash, and trade places or money with other players.
- "Premiere" and "Gossip" squares draw an event card. "Reshoots!" sends you to the Cutting Room: roll doubles, pay 50 or use a free pass to get out.
- Run out of money and you're bankrupt; the last player left wins. Whoever started the game can end it early, and the richest player wins.

It has a gold-framed board, hand-drawn icons for every place, a lit marquee, ticket-shaped event cards, hopping game pieces and coins that fly between players. The other games now use line icons instead of emoji too.`
  },
  {
    pc: '2.8', android: '1.9', date: '2026-12-10T10:01:00+08:00', name: 'RD Wave 2.8 / Android 1.9',
    notes: `**The room games, polished.**

- **No more win sound** repeating every couple of seconds.
- **Snake doesn't lag for guests any more.** Game updates used to queue behind the video on the same connection; Snake now has its own, and each screen smooths the movement.
- **Snake:** glowing snakes with blinking eyes, glowing food and sparks, crashes that burst apart with messages like "Ana crashed into Ben", "+1" pop-ups, a crown for the leader and a countdown ring while you wait to come back.
- **Four in a Row:** a real board with discs that drop in and bounce, a disc that follows your pointer, and a line, confetti and a banner on a win.
- **The card game, now Duo, seats everyone round a table** with you at the bottom. A pointer swings to whoever's turn it is and arrows show which way play goes, flipping on a reverse. Cards fly to the pile and to players, and your hand fans out.`
  },
  {
    pc: '2.7', android: '1.8', date: '2026-12-10T09:34:00+08:00', name: 'RD Wave 2.7 / Android 1.8',
    notes: `**Chat, reactions and games in rooms.**

- **Chat over the video:** messages fly across the picture with the sender's name in their colour. A checkbox turns them off.
- **Reactions:** confetti from both corners, plus thumbs up, thumbs down and crying-laughing that float up with the sender's name.
- A **button column** beside the video holds the reactions, chat and games, and fades with the other controls.
- A **side panel** with Chat and Games tabs; the video slides over to make room.
- **Games:** Last Card (a shedding card game with privately dealt hands), Four in a Row and Snake on a big map.

**Android 1.8 also gets the built-in torrent engine from Windows 2.5**, so Torrentio torrents play on the phone without Real-Debrid too.`
  },
  {
    pc: '2.6', android: '', date: '2026-12-10T08:58:00+08:00', name: 'RD Wave 2.6',
    notes: `**Room guests no longer speed up or slow down to stay in sync**, so the sound never changes pitch. A guest more than 1 second off the host jumps to the host's spot instead, at most once every 5 seconds.

**The torrent engine is sturdier:** a piece can no longer get stuck if its cache can't be read, a malformed message from a peer can't make the app grab huge amounts of memory, and the file list is asked for again if it arrives damaged.`
  },
  {
    pc: '2.5', android: '', date: '2026-12-10T08:32:00+08:00', name: 'RD Wave 2.5',
    notes: `**Plays Torrentio torrents without Real-Debrid, like Stremio.** RD Wave has its own torrent engine now.

- With Real-Debrid not connected, torrent sources show **Play** and stream straight from the torrent, with seeking.
- **Watch together** works from a torrent too: a host without Real-Debrid can share it in a room, and a Torrentio guest can find the same torrent.
- **Next episode** works without Real-Debrid.`
  },
  {
    pc: '2.4', android: '1.7', date: '2026-12-10T03:27:00+08:00', name: 'RD Wave 2.4 / Android 1.7',
    notes: `**Phone layout fixes.**

- **Bottom bar:** every label fits now. Sources moved into Settings, and Real-Debrid is "RD" in the bar.
- **Your name in rooms** is at the top of the Together page. If you press Host or Join without one, a small box asks "What should the others call you?" and carries on.
- **Host and Join cards** are much shorter, so both fit on one screen.`
  },
  {
    pc: '2.3', android: '1.6', date: '2026-12-10T03:19:00+08:00', name: 'RD Wave 2.3 / Android 1.6',
    notes: `**Room fixes**, found by testing a phone as guest and as host.

- A skip to a part that hadn't downloaded yet was lost, and everyone jumped back. Now everyone waits at the new spot and starts together when it arrives.
- After a skip, the phone kept downloading the old part first. One of its connections now switches over straight away.
- A room could reuse a download with the same link but a different size, leaving the guest waiting forever.`
  },
  {
    pc: '2.2', android: '1.5', date: '2026-12-10T02:47:00+08:00', name: 'RD Wave 2.2 / Android 1.5',
    notes: `**Windows:** a click anywhere on the video pauses it, and a double-click switches full screen. Before, only the dark bars above and below the picture reacted.

**Android 1.5:**

- **Together tab:** host a room or join one with a code, just like on the PC. Phones and PCs can be in the same room, and a friend without Real-Debrid gets the video from the host.
- The player remembers subtitles on or off, the subtitle language and the audio language from one video to the next.
- The episode line "S1 · E8 · Episode name" shows under the title.
- Next episode shows for streamed episodes too.
- If the screen turns off or you switch apps during a room, the video pauses for everyone so nobody falls behind.`
  },
  {
    pc: '2.1', android: '', date: '2026-12-10T00:19:00+08:00', name: 'RD Wave 2.1',
    notes: `**Watch together.** One person hosts a room and others join with a room code. Guests don't need Real-Debrid: the video goes straight from the host's PC to theirs.

- Before you press play, the room shows each person's download and upload speed, how much they have, and a ring that turns green when their download is fast enough.
- Once playing, everyone stays within a split second of each other. Pause, play and skip by anyone happen for everyone, and a skip to a part that hasn't downloaded yet makes everyone wait there and start together.
- A guest with their own Real-Debrid can pick "My Real-Debrid" instead.

**A setup file for other computers.** \`RDWave-Setup.exe\` installs for your Windows account (no admin password) and includes the video player and the downloader, so VLC isn't needed.

**The player:**

- The opening screen is black instead of white.
- A **Next episode** button at the bottom left, by the volume. It shows for streamed episodes too.
- It remembers subtitles on or off, subtitle language, audio language and volume across every video, matched by language rather than track number. It prefers full subtitles over a "Forced" track, and volume is never saved at 0.
- The title shows the show's name with "S1 · E9" and the episode name, instead of the file name.

**Next episode finds the right show.** It used to guess from file names and could jump to a different show whose name starts the same way. Now it asks Torrentio for the exact show, prefers the release you're watching, skips specials, moves on to the next season, and says when there are no more episodes.`
  },
  {
    pc: '2.0', android: '1.4', date: '2026-12-09T00:50:00+08:00', name: 'RD Wave 2.0 / Android 1.0 to 1.4',
    notes: `**RD Player becomes RD Wave**, with a whole new interface for finding and playing films and shows, and an Android app.

- **Browse like Stremio:** Movies, Series and Search with poster shelves, title pages with details and episode lists, and a sources panel with quality filters, 4K and HDR badges, sizes and seeders.
- **Send any source to Real-Debrid** and watch its progress live ("Real-Debrid is downloading · 50% · 6.0 MB/s"), then play it.
- **A wave theme:** moving light ribbons behind everything, and a layout of its own. It works with mouse, keyboard or a game controller.
- **Cards spring up and tilt toward the pointer** when you hover over them; Calm mode keeps them still.
- **Menu music, sound effects and a start-up intro**, with a setting to skip the intro. The music fades out when you switch to another window and carries on when you come back.
- **Its own video player** with the title and clock along the top, the seek bar, −10 / +30, full screen, and a **Skip Intro / Skip Recap** button from the file's chapters or from free intro-timing databases.
- **Continue watching** from your Stremio progress, saved back when you close the player.

**Android app (1.0 to 1.4):** the same interface with a bottom dock, its own downloader into Movies › RD Wave with a notification, offline playback in the same style of player, Next episode (using the downloaded copy when there is one), deleting a file after you've watched it, and Stremio progress.`
  },
  {
    pc: '1.2.1', android: '', date: '2026-12-04T22:47:00+08:00', name: 'RD Player 1.2.1',
    notes: `**Downloads use 16 connections instead of 8**, which more than doubles the speed on connections that slow down each one after a short burst.`
  },
  {
    pc: '1.2', android: '', date: '2026-12-04T22:37:00+08:00', name: 'RD Player 1.2',
    notes: `**Downloads go through your proxy** whenever the Windows proxy is switched on. On connections that slow down direct downloads, this was the difference between 1–2 MB/s and 7–11 MB/s. If the proxy is off, or set but not running, downloads go direct so they don't break.`
  },
  {
    pc: '1.1', android: '', date: '2026-11-25T21:22:00+08:00', name: 'RD Player 1.1',
    notes: `**Download only part of a film.** Tick **Only download part of it** and type From and To (\`1:12\`, \`1:12:00\`, \`72\` and \`1h12m\` all work). It downloads just that part, plus a few MB of the file's header and seek index; VLC opens at the start and stops at the end. You can add another part later, or press Play without the box ticked to get the rest. Works for MKV, MP4 and TS/M2TS. **Stream from** also starts at your time.

**Your sign-in stays saved** after closing and reopening the app.`
  },
  {
    pc: '1.0', android: '', date: '2026-11-24T18:29:00+08:00', name: 'RD Player 1.0',
    notes: `**The first version: your Real-Debrid files, played in VLC.**

- Sign in once with a code at real-debrid.com/device.
- **Torrents** and **Downloads** tabs list what's in your Real-Debrid account, with a search box.
- **Play in VLC** downloads the original file (so 4K HDR stays 4K HDR) over 8 connections into your Downloads folder, and VLC opens by itself once the first 200 MB are there.
- **On this PC** lists what the app has downloaded, so you can rewatch, resume a stopped download or delete files to free space.
- **Stream without downloading** hands the link straight to VLC.`
  }
];
