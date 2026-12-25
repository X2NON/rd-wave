using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Documents;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using System.Windows.Threading;
using Path = System.Windows.Shapes.Path;

namespace RdPlayer
{
    public class PlayRequest
    {
        public string Target;                    // a file on this PC, or an http(s) link
        public string Title;
        public string Subtitle;                  // the file's name, under the title
        public double StartSec, StopSec;
        public double ResumeSec;                 // offer to pick up here (0 = nothing to resume)
        public Func<long[]> Progress;            // {downloaded bytes, total bytes, 1 if still downloading} for a growing file
        public Action<double, double> SavePosition;   // (seconds, length) on close and every few seconds
        public Action<double, double, bool> Done;   // on close: (seconds, length, watched to the end or into the credits)
        public bool SkipIntro = true;            // offer "Skip Intro" / "Skip Recap" (a setting in RD Wave)
        public double[] Intro, Recap;            // {from, to} seconds, looked up by RD Wave (null = not known)
        public string FileName;                  // the file's name (for "Next episode"), when known
        public bool Episode;                     // RD Wave knows it's an episode of a show (shows "Next episode" whatever the file is called)
        public bool Room;                        // watching together: opens paused, tells the page what you do, takes the room's commands
        public bool Guest;                       // ... as a guest, playing the host's video as it arrives
        public bool StartPaused;
        public long GuardMargin, ResumeExtra;    // a growing file: how far ahead it must be to play on, and to carry on after waiting (0 = usual)
        public Func<long, long> HaveFrom;        // a guest's copy: where the run of arrived bytes from this byte ends
        public string Link;                   // its Real-Debrid link, when known
        public List<OnlineSub> OnlineSubs;       // subtitles from the internet for this film or episode, best match first (see PlayerSubs)
        public string Accent = "#8fd3ff";        // RD Wave's theme
        public string[] Sky = { "#06122c", "#0d3478", "#02060f" };
    }

    /// <summary>A child window for libVLC to draw the video into. It is black until the first picture
    /// arrives (a stock "static" window would show the system's light grey while the video opens).</summary>
    class VideoHost : HwndHost
    {
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern IntPtr CreateWindowEx(int exStyle, string cls, string name, int style, int x, int y, int w, int h, IntPtr parent, IntPtr menu, IntPtr inst, IntPtr param);
        [DllImport("user32.dll")]
        static extern bool DestroyWindow(IntPtr hwnd);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern ushort RegisterClassEx(ref WndClassEx wc);
        [DllImport("gdi32.dll")]
        static extern IntPtr GetStockObject(int obj);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll", CharSet = CharSet.Ansi)]
        static extern IntPtr GetProcAddress(IntPtr module, string name);

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        struct WndClassEx
        {
            public int cbSize;
            public uint style;
            public IntPtr lpfnWndProc;
            public int cbClsExtra, cbWndExtra;
            public IntPtr hInstance, hIcon, hCursor, hbrBackground;
            public string lpszMenuName, lpszClassName;
            public IntPtr hIconSm;
        }

        static string windowClass;

        /// <summary>A window class painted with the black stock brush, handled entirely by Windows' own DefWindowProc.</summary>
        static string BlackClass()
        {
            if (windowClass != null) return windowClass;
            const string name = "RDWaveVideo";
            try
            {
                WndClassEx wc = new WndClassEx();
                wc.cbSize = Marshal.SizeOf(typeof(WndClassEx));
                wc.lpfnWndProc = GetProcAddress(GetModuleHandle("user32.dll"), "DefWindowProcW");
                wc.hInstance = GetModuleHandle(null);
                wc.hbrBackground = GetStockObject(4);   // BLACK_BRUSH
                wc.lpszClassName = name;
                if (wc.lpfnWndProc != IntPtr.Zero && (RegisterClassEx(ref wc) != 0 || Marshal.GetLastWin32Error() == 1410)) return windowClass = name;   // 1410: already registered
                Paths.Log("player: black video window unavailable (" + Marshal.GetLastWin32Error() + ")");
            }
            catch (Exception ex) { Paths.Log("player: black video window unavailable: " + ex.Message); }
            return windowClass = "static";
        }

        public IntPtr Child;

        protected override HandleRef BuildWindowCore(HandleRef parent)
        {
            const int WS_CHILD = 0x40000000, WS_VISIBLE = 0x10000000, WS_CLIPCHILDREN = 0x02000000, WS_CLIPSIBLINGS = 0x04000000;
            Child = CreateWindowEx(0, BlackClass(), "", WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 64, 64, parent.Handle, IntPtr.Zero, GetModuleHandle(null), IntPtr.Zero);
            if (Child == IntPtr.Zero && windowClass != "static")
            {
                windowClass = "static";
                Child = CreateWindowEx(0, "static", "", WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN | WS_CLIPSIBLINGS, 0, 0, 64, 64, parent.Handle, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
            }
            return new HandleRef(this, Child);
        }

        protected override void DestroyWindowCore(HandleRef hwnd)
        {
            DestroyWindow(hwnd.Handle);
        }
    }

    /// <summary>
    /// RD Wave's player: the video from libVLC fills the RD Wave window, and the controls sit in a
    /// see-through window kept exactly over it (WPF can't draw on top of a native video surface).
    /// Styled like the rest of RD Wave: thin type, the theme's accent, glow, and eased fades.
    /// </summary>
    public partial class Player
    {
        [DllImport("user32.dll")]
        static extern int GetWindowLong(IntPtr h, int index);
        [DllImport("user32.dll")]
        static extern int SetWindowLong(IntPtr h, int index, int value);
        [DllImport("user32.dll")]
        static extern IntPtr SetFocus(IntPtr h);

        readonly WaveWindow win;
        readonly Grid stage;
        readonly PlayRequest req;
        readonly VideoHost host = new VideoHost();
        VlcPlayback vlc;
        Window ov;
        readonly DispatcherTimer tick = new DispatcherTimer();
        DateTime lastMove = DateTime.Now, lastSave = DateTime.Now;
        bool buffering, userPaused, scrubbing, closed, began, started;
        long length;
        int clickCount;
        DispatcherTimer clickTimer;

        public event Action Closed;
        public bool IsClosed { get { return closed; } }

        // Next episode: shown for an episode of a show (RD Wave says so, or the file is named like one: S08E01, 8x01);
        // RD Wave finds and starts the next one
        static readonly System.Text.RegularExpressions.Regex EpisodeName = new System.Text.RegularExpressions.Regex(
            @"S\d{1,2}[ ._-]*E\d{1,3}|(^|[^A-Za-z0-9])\d{1,2}x\d{2,3}([^0-9]|$)", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        static int nextSeq;
        int nextId;
        string nextNote;
        bool nextSpin;
        DispatcherTimer nextTimer;
        /// <summary>The room's video is an episode: its player offers Next, which moves the whole room on.</summary>
        public static bool RoomNext;
        /// <summary>In a room only the host's player moves on by itself at the end (else everyone's would ask, and skip episodes).</summary>
        public static bool RoomHost;
        bool CanAutoplay { get { return HasNext && req.StopSec <= 0 && (!req.Room || RoomHost); } }
        long lastPos;              // where it last was while playing: a stream that breaks off also "ends"
        bool stalled;              // the download it plays from has stopped part way
        long restartAt;            // Play after a stream broke off: carry on from here
        long brokeAt = -1;         // where a stream last broke off
        bool shortEnd;             // it ended twice at that same place: the copy itself stops there
        bool endNoted;             // this ending has been looked at
        bool resumeHold;           // "Pick up at…" is unanswered: closing now must not wipe the place
        SizeChangedEventHandler onStageSize;
        DateTime nextSaidAt;       // the last word about the next episode
        bool autoTried;            // this ending already asked for the next one
        DateTime autoAt;           // when the next one starts (default: not counting)
        Border autoTrack;
        FrameworkElement autoThumb;
        Path autoGlyph;
        bool HasNext
        {
            get
            {
                if (req.Room) return RoomNext;    // in a room: when the room's video is an episode (anyone can move everyone on)
                if (req.Episode) return true;
                foreach (string s in new[] { req.FileName, req.Title, req.Subtitle })
                    if (!string.IsNullOrEmpty(s) && EpisodeName.IsMatch(s)) return true;
                return false;
            }
        }
        public string Target { get { return req.Target; } }
        public bool IsRoom { get { return req.Room; } }

        // watching together
        long pendingSeek = -1;   // a guest asked to go where the video hasn't arrived yet: goes once it has
        bool waitingNow, waitSent;

        // the tracks and volume chosen in earlier videos (PlayerPrefs), applied in the first seconds
        bool userSubs, userAudio, userVol, volDirty;
        int prefTicks, subsSeen = -1, audioSeen = -1, subsSet = int.MinValue, audioSet = int.MinValue;
        DispatcherTimer prefSave;

        // Skip Intro: from the file's own chapters (named Intro, Opening, Recap...) or RD Wave's lookup
        class Segment { public string Kind, Source; public double From, To; }
        readonly List<Segment> segs = new List<Segment>();
        Segment shownSeg;
        int chapterTries;

        // look
        readonly Color accent, deep, sky0;
        readonly Brush text, dim, faint, line, accentBrush, panel, panelStrong;
        static readonly FontFamily Font = new FontFamily("Segoe UI");
        static readonly IEasingFunction Out = new CubicEase { EasingMode = EasingMode.EaseOut };
        static readonly IEasingFunction InOut = new SineEase { EasingMode = EasingMode.EaseInOut };

        // controls
        Grid root, seek, rail;
        FrameworkElement topBar, bottomBar, scrimTop, scrimBottom;
        readonly TranslateTransform topT = new TranslateTransform(), bottomT = new TranslateTransform();
        Rectangle trackAll, trackDown, trackPlayed;
        Ellipse thumb;
        readonly ScaleTransform railScale = new ScaleTransform(1, 1), thumbScale = new ScaleTransform(1, 1);
        Border bubble;
        TextBlock bubbleText;
        TextBlock tTitle, tSub, tDate, tClock, tTime, tLeft, tStatus;
        Border playBtn, flash;
        Path playGlyph, flashGlyph;
        RibbonRing spinner;
        readonly ScaleTransform flashScale = new ScaleTransform(1, 1);
        Border menu;
        StackPanel menuList;
        readonly List<Border> menuRows = new List<Border>();
        readonly List<KeyValuePair<int, string>> menuItems = new List<KeyValuePair<int, string>>();
        int menuIndex;
        bool menuSubs, menuOpen;
        readonly TranslateTransform menuT = new TranslateTransform();
        Border resumeBox;
        Border[] resumePills;
        int resumeChoice;
        Border skipBtn;
        TextBlock skipText;
        Path skipGlyph;
        readonly TranslateTransform skipT = new TranslateTransform();
        Border osd;
        TextBlock osdText;
        Rectangle osdFill;
        Grid osdBar;
        DispatcherTimer osdTimer;
        Rectangle volFill;
        Ellipse volKnob;
        Path volGlyph;
        Grid volTrack;

        const string GPlay = "M8,5 L19,12 L8,19 Z";
        const string GNext = "M5.5,5.5 L15,12 L5.5,18.5 Z M18.5,5.5 V18.5";
        const string GPause = "M7,5 H10.5 V19 H7 Z M13.5,5 H17 V19 H13.5 Z";
        const string GSpeaker = "M4,9 H8 L13,5 V19 L8,15 H4 Z M16.5,9.5 A3.5,3.5 0 0 1 16.5,14.5 M18.8,7 A7,7 0 0 1 18.8,17";
        const string GMuted = "M4,9 H8 L13,5 V19 L8,15 H4 Z M16.5,9.5 L21.5,14.5 M21.5,9.5 L16.5,14.5";

        public Player(WaveWindow win, Grid stage, PlayRequest r)
        {
            this.win = win;
            this.stage = stage;
            req = r;
            accent = Hex(r.Accent, Color.FromRgb(0x8f, 0xd3, 0xff));
            sky0 = Hex(r.Sky != null && r.Sky.Length > 0 ? r.Sky[0] : null, Color.FromRgb(6, 18, 44));
            Color s2 = Hex(r.Sky != null && r.Sky.Length > 2 ? r.Sky[2] : null, Color.FromRgb(2, 6, 15));
            deep = Mix(s2, Colors.Black, .35);
            text = Frozen(Color.FromRgb(0xf4, 0xf8, 0xff), 1);
            dim = Frozen(Color.FromRgb(0xf4, 0xf8, 0xff), .62);
            faint = Frozen(Color.FromRgb(0xf4, 0xf8, 0xff), .38);
            line = Frozen(Colors.White, .16);
            accentBrush = Frozen(accent, 1);
            panel = Frozen(Mix(sky0, Colors.Black, .45), .62);
            panelStrong = Frozen(Mix(sky0, Colors.Black, .55), .88);
            PlayerPrefs.Load();
        }

        static Color Hex(string hex, Color fallback)
        {
            try { return string.IsNullOrEmpty(hex) ? fallback : (Color)ColorConverter.ConvertFromString(hex); }
            catch { return fallback; }
        }

        static Color Mix(Color a, Color b, double t)
        {
            return Color.FromRgb((byte)(a.R + (b.R - a.R) * t), (byte)(a.G + (b.G - a.G) * t), (byte)(a.B + (b.B - a.B) * t));
        }

        static SolidColorBrush Frozen(Color c, double alpha)
        {
            SolidColorBrush b = new SolidColorBrush(Color.FromArgb((byte)Math.Round(alpha * 255), c.R, c.G, c.B));
            b.Freeze();
            return b;
        }

        /// <summary>Uppercase with a little air between the letters, like RD Wave's labels.</summary>
        static string Spaced(string s)
        {
            StringBuilder sb = new StringBuilder();
            foreach (char ch in (s ?? "").ToUpper(CultureInfo.CurrentCulture))
            {
                if (sb.Length > 0) sb.Append(' ');
                sb.Append(ch);
            }
            return sb.ToString();
        }

        static void Anim(IAnimatable el, DependencyProperty p, double to, int ms, IEasingFunction ease)
        {
            el.BeginAnimation(p, new DoubleAnimation(to, TimeSpan.FromMilliseconds(ms)) { EasingFunction = ease ?? Out });
        }

        // ------------------------------------------------------------------ playback

        public void Start()
        {
            BuildOverlay();
            Sync();
            stage.Children.Add(host);
            if (host.Child != IntPtr.Zero) Begin();
            else host.Loaded += delegate { Begin(); };
            try { SetFocus(new WindowInteropHelper(win).Handle); }
            catch { }
        }

        void Begin()
        {
            if (began || closed) return;
            began = true;
            try
            {
                vlc = new VlcPlayback(req.Target, req.StartSec, req.StopSec, req.StartPaused);
                if (req.StartPaused) userPaused = true;
                LibVlc.libvlc_media_player_set_hwnd(vlc.Mp, host.Child);
                LibVlc.libvlc_media_player_play(vlc.Mp);
                PlayBoost.Start();
                Paths.Log("player: opened " + (req.Target.StartsWith("http", StringComparison.OrdinalIgnoreCase) ? "<stream link>" : req.Target) +
                          (req.StartSec >= 1 ? " at " + Fmt.Clock(req.StartSec) : ""));
            }
            catch (Exception ex)
            {
                Paths.Log("player: " + ex.Message);
                Status("Couldn't play this: " + ex.Message, false);
                return;
            }
            if (req.ResumeSec >= 30 && req.StartSec < 1 && !req.Room) ShowResume();
            MediaKeys.Start(new WindowInteropHelper(win).Handle, req.Title, req.Subtitle, HasNext, MediaPress);
            tick.Interval = TimeSpan.FromMilliseconds(200);
            tick.Tick += delegate { Update(); };
            tick.Start();
            Update();
        }

        /// <summary>Stops playing and hands the window back to RD Wave.</summary>
        public void Close()
        {
            if (closed) return;
            closed = true;
            tick.Stop();
            MediaKeys.Stop();
            StopSocial();
            SavePos();
            if (prefSave != null) prefSave.Stop();
            if (volDirty) { volDirty = false; PlayerPrefs.Save(); }
            bool watched = Watched();
            double atSec = vlc != null && length > 0 ? PlaceMs() / 1000.0 : 0, lenSec = length / 1000.0;
            if (ResumeHeld()) { atSec = req.ResumeSec; watched = false; }   // opened, never chose, left: the place it had stays
            if (onStageSize != null) { stage.SizeChanged -= onStageSize; onStageSize = null; }
            VlcPlayback v = vlc;
            vlc = null;
            if (ov != null)
            {
                Window o = ov;
                ov = null;
                DoubleAnimation fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(180)) { EasingFunction = Out };
                fade.Completed += delegate { try { o.Close(); } catch { } };
                root.BeginAnimation(UIElement.OpacityProperty, fade);
            }
            if (req.Room) win.PlayerEvent("closed", atSec, lenSec, watched);
            Action c = Closed;
            if (c != null) c();
            PlayBoost.Stop();
            Paths.Log("player: closed" + (watched ? " (watched)" : ""));
            if (req.Done != null) try { req.Done(atSec, lenSec, watched); } catch (Exception ex) { Paths.Log("player done: " + ex.Message); }
            // Stopping a stream can take a moment; the window doesn't wait for it.
            Task.Run(() => { if (v != null) v.Dispose(); }).ContinueWith(t =>
                stage.Dispatcher.BeginInvoke(new Action(() =>
                {
                    stage.Children.Remove(host);
                    // A film leaves large pieces of memory behind; packing them together keeps room for the next one
                    // (RD Wave is a 32-bit program, as VLC is).
                    System.Runtime.GCSettings.LargeObjectHeapCompactionMode = System.Runtime.GCLargeObjectHeapCompactionMode.CompactOnce;
                    GC.Collect();
                    Paths.Log("player: memory after closing " + (GC.GetTotalMemory(false) >> 20) + " MB managed, " + (System.Diagnostics.Process.GetCurrentProcess().PrivateMemorySize64 >> 20) + " MB in all");
                })));
        }

        /// <summary>Played to the end, or closed in the credits: the last 3 minutes, or the last 8% of a long film
        /// (whichever starts first). A part of a file counts once it is within 30 seconds of the part's end.</summary>
        bool Watched()
        {
            if (vlc == null) return false;
            int st = LibVlc.libvlc_media_player_get_state(vlc.Mp);
            bool ended = st == VlcPlayback.Ended;
            if (ended && req.StopSec <= 0) return ReallyEnded();   // a stream that broke off "ends" too
            double t = (ended ? lastPos : PlaceMs()) / 1000.0, len = length / 1000.0;
            if (t <= 0 || len <= 0) return false;
            if (req.StopSec > 0) return t >= req.StopSec - 30;
            double from = Fmt.WatchedFrom(len);
            return t >= from;
        }

        /// <summary>How close to its length a video's real end is: its last 90 seconds or its last thirtieth; for a short one, its last eighth.</summary>
        long EndMargin() { return length < 1440000 ? Math.Min(90000, length / 8) : Math.Max(90000, length / 30); }

        /// <summary>The video reached its real end, not a stream that broke off.</summary>
        bool ReallyEnded() { return length > 0 && lastPos >= length - EndMargin(); }

        /// <summary>"Pick up at…" was offered and nobody chose: until two minutes have played, the place it had is kept.</summary>
        bool ResumeHeld()
        {
            if (!resumeHold || vlc == null) return false;
            if (LibVlc.libvlc_media_player_get_time(vlc.Mp) >= 120000) resumeHold = false;
            return resumeHold;
        }

        void SavePos()
        {
            if (vlc == null || req.SavePosition == null || length <= 0) return;
            if (ResumeHeld()) return;
            try
            {
                req.SavePosition(PlaceMs() / 1000.0, length / 1000.0);
            }
            catch { }
        }

        public int State { get { return vlc == null ? 0 : LibVlc.libvlc_media_player_get_state(vlc.Mp); } }
        public long TimeMs { get { return vlc == null ? 0 : LibVlc.libvlc_media_player_get_time(vlc.Mp); } }

        void Update()
        {
            if (vlc != null) PlayBoost.Frames(vlc.Mp);
            if (vlc == null) return;
            int st = LibVlc.libvlc_media_player_get_state(vlc.Mp);
            long t = LibVlc.libvlc_media_player_get_time(vlc.Mp);
            long len = LibVlc.libvlc_media_player_get_length(vlc.Mp);
            if (len > 0) length = len;
            if (!started && (st == VlcPlayback.Playing || (st == VlcPlayback.Paused && length > 0)))
            {
                started = true;
                startedAt = DateTime.Now;
                Paths.Log("player: " + (st == VlcPlayback.Playing ? "playing" : "open, paused") + ", length " + Fmt.Clock(length / 1000.0));
                Emit("ready", false);
                RestorePicture();
            }
            if (started && req.SkipIntro && chapterTries < 12) FindSegments();
            if (started && prefTicks < 50) ApplyPrefs();
            if (started && !onlineAutoTried) AutoOnline();
            ExtrasTick(st);

            // A file that is still downloading: don't play past what has arrived.
            long[] pr = req.Progress != null ? req.Progress() : null;
            double downFrac = 1;
            bool waiting = false;
            if (pr != null && pr[1] > 0)
            {
                downFrac = Math.Min(1, (double)pr[0] / pr[1]);
                bool active = pr[2] >= 1;   // arriving, or stopped part way: either way the video can't go past it
                stalled = pr[2] == 2;
                if (active && length > 0)
                {
                    double at = (double)t / length;
                    long margin = req.GuardMargin > 0 ? req.GuardMargin : Math.Max(48L << 20, pr[1] / 60);   // ~1.5% or 48 MB
                    long need = (long)(at * pr[1]) + margin;
                    if (!buffering && !userPaused && st == VlcPlayback.Playing && pr[0] < need)
                    {
                        buffering = true;
                        LibVlc.libvlc_media_player_set_pause(vlc.Mp, 1);
                        Paths.Log("player: waiting for the download at " + Fmt.Clock(t / 1000.0));
                    }
                    else if (buffering && pendingSeek < 0 && pr[0] >= need + (req.ResumeExtra > 0 ? req.ResumeExtra : Math.Max(150L << 20, pr[1] / 25)))
                    {
                        buffering = false;
                        if (!userPaused) LibVlc.libvlc_media_player_set_pause(vlc.Mp, 0);
                    }
                    if (buffering) waiting = true;   // how far the download is shows on the seek bar
                }
                else if (buffering && pendingSeek < 0)
                {
                    buffering = false;
                    if (!userPaused) LibVlc.libvlc_media_player_set_pause(vlc.Mp, 0);
                }
            }
            else if (buffering && pendingSeek < 0)
            {
                // the download finished (and left the list) while waiting for it
                buffering = false;
                if (!userPaused) LibVlc.libvlc_media_player_set_pause(vlc.Mp, 0);
            }
            // a room jump to where the video hasn't arrived yet: go once that part is in
            if (pendingSeek >= 0 && length > 0 && req.HaveFrom != null)
            {
                // no figures any more means the download is done (a finished one leaves the list)
                long b = pr != null && pr[1] > 0 ? (long)((double)pendingSeek / length * pr[1]) : 0;
                if (pr == null || pr[1] <= 0 || pr[2] != 1 || req.HaveFrom(Math.Max(0, b - (1L << 20))) >= Math.Min(pr[1], b + Math.Max(4L << 20, req.GuardMargin / 2)))
                {
                    LibVlc.libvlc_media_player_set_time(vlc.Mp, pendingSeek);
                    pendingSeek = -1;
                }
                else waiting = true;
            }
            // VLC catching its breath mid-film only counts once it lasts, so a blip doesn't flash the ring
            bool vlcWait = st == VlcPlayback.Opening || st == VlcPlayback.Buffering;
            if (!vlcWait) vlcWaitSince = 0;
            else if (vlcWaitSince == 0) vlcWaitSince = Environment.TickCount;
            if (vlcWait && (t == 0 || Environment.TickCount - vlcWaitSince > 450)) waiting = true;
            waitingNow = waiting || pendingSeek >= 0;
            if (req.Room && waitingNow != waitSent) { waitSent = waitingNow; Emit("waiting", waitingNow); }
            CheckAway(st, t);
            if (away && nextNote == null) AwayTick();
            else if (nextNote != null) Status(nextNote.Length > 0 ? nextNote : null, nextSpin);
            else if (waiting && buffering && stalled) Status("The download has stopped. Start it again in Downloads.", false);
            else if (waiting) Status(null, true);
            else if (st == VlcPlayback.Error) Status("VLC couldn't play this file.", false);
            else if (st == VlcPlayback.Ended) AtEnd();
            else Status(null, false);

            bool playing = st == VlcPlayback.Playing;
            if (playing) { autoTried = false; autoAt = default(DateTime); endNoted = false; if (t > 0 && !Settling(t)) lastPos = t; }
            MediaKeys.State(playing || (buffering && !userPaused) ? "playing" : "paused");
            Watch(st, t);
            SetGlyph(playGlyph, playing || buffering ? GPause : GPlay);
            if (away || restartAt > 0 || settleAt > 0) t = PlaceMs();   // the bar stays where it carries on
            if (!scrubbing) SetBar(length > 0 ? (double)t / length : 0, downFrac);
            UpdateSkip(t / 1000.0);
            if (!scrubbing) tTime.Text = Fmt.Clock(t / 1000.0);
            tLeft.Text = length > 0 ? "−" + Fmt.Clock(Math.Max(0, length - t) / 1000.0) : "";
            DateTime now = DateTime.Now;
            tClock.Text = now.ToString("t", CultureInfo.CurrentCulture);
            tDate.Text = Spaced(now.ToString("ddd d MMM", CultureInfo.CurrentCulture));

            // controls fade out while watching
            bool idle = (DateTime.Now - lastMove).TotalSeconds > 3 && playing && !menuOpen && resumeBox.Visibility != Visibility.Visible && !scrubbing;
            ShowControls(!idle);
            if ((DateTime.Now - lastSave).TotalSeconds > 15 && playing) { lastSave = DateTime.Now; SavePos(); }
        }

        // ------------------------------------------------------------------ a picture that stops

        int wrongSince, stillSince, lookedAt, nudges, nudgedAt;
        int pics = -1, shownPics, sounds;
        string lastDid = "opening";   // the last pause, play or jump, for the log
        int lastDidAt = Environment.TickCount;
        bool fakeStill;               // tests

        void Did(string what) { lastDid = what; lastDidAt = Environment.TickCount; }

        /// <summary>
        /// Watches for a player that has got stuck: VLC paused while it should play (or the other way round), or
        /// "playing" with no new pictures for 4 seconds. It writes down what was going on and gets it moving again: a
        /// jump to where it already is makes VLC start its pictures afresh. At most three times a video, 15 s apart.
        /// A stream may just be waiting for the internet, so there it only writes it down.
        /// </summary>
        void Watch(int st, long t)
        {
            int now = Environment.TickCount;
            bool mine = started && pendingSeek < 0 && !buffering && nextNote == null && !closed;
            bool wrong = mine && ((st == VlcPlayback.Paused && !userPaused) || (st == VlcPlayback.Playing && userPaused));
            if (!wrong) wrongSince = 0;
            else if (wrongSince == 0) wrongSince = now == 0 ? 1 : now;
            else if (now - wrongSince > 800)
            {
                Paths.Log("player: VLC was " + (userPaused ? "playing though paused" : "paused though playing") + " at " + Fmt.Clock(t / 1000.0) + ", " + Since(now) + "; put right");
                LibVlc.libvlc_media_player_set_pause(vlc.Mp, userPaused ? 1 : 0);
                wrongSince = 0;
            }
            if (now - lookedAt < 500) return;
            lookedAt = now;
            LibVlc.Stats s = new LibVlc.Stats();
            IntPtr md = LibVlc.libvlc_media_player_get_media(vlc.Mp);
            bool ok = md != IntPtr.Zero && LibVlc.libvlc_media_get_stats(md, out s) != 0;
            if (md != IntPtr.Zero) LibVlc.libvlc_media_release(md);
            if (!ok) return;
            bool still = mine && !userPaused && st == VlcPlayback.Playing && s.i_decoded_video > 0 && (s.i_decoded_video == pics || fakeStill) && (length <= 0 || t < length - 8000);
            pics = s.i_decoded_video;
            if (!still) { stillSince = 0; shownPics = s.i_displayed_pictures; sounds = s.i_played_abuffers; return; }
            if (stillSince == 0) { stillSince = now == 0 ? 1 : now; return; }
            if (now - stillSince < 4000 || (nudges > 0 && now - nudgedAt < 15000)) return;
            bool net = req.Target.StartsWith("http", StringComparison.OrdinalIgnoreCase), act = !net && nudges < 3;
            Paths.Log("player: the picture has stood still for " + (now - stillSince) / 1000 + " s at " + Fmt.Clock(t / 1000.0) + ", " + Since(now) + (req.Room ? ", in a room" : "") +
                      "; pictures decoded " + s.i_decoded_video + ", shown since " + (s.i_displayed_pictures - shownPics) + ", lost " + s.i_lost_pictures + ", sound " + (s.i_played_abuffers > sounds ? "goes on" : "stopped too") +
                      ", window " + (win.IsActive ? "in front" : "not in front") + (act ? "; starting it again" : net ? "; a stream: left alone" : "; tried three times already"));
            nudgedAt = now;
            stillSince = 0;
            nudges++;
            fakeStill = false;
            if (act) LibVlc.libvlc_media_player_set_time(vlc.Mp, Math.Max(0, t));
        }

        string Since(int now) { return ((now - lastDidAt) / 1000) + " s after " + lastDid; }

        /// <summary>The end: with Autoplay on, five seconds' notice and then the next episode (once; it isn't asked for again
        /// if there's none). Playing again, or turning Autoplay off, stops the count.</summary>
        void AtEnd()
        {
            if (!started && length <= 0) { Status("This video couldn't be opened.", false); return; }
            bool really = length > 0 && lastPos >= length - EndMargin();
            // A stream that stops long before its end hasn't ended: the connection went. Say so, and Play carries on from there.
            // Twice at the same place is the copy itself being cut short: that one is its end (though not a video seen through).
            bool stream = !really && length > 0 && !req.Room && req.StopSec <= 0 && req.Progress == null && req.Target != null
                && req.Target.StartsWith("http", StringComparison.OrdinalIgnoreCase);
            if (stream && !endNoted)
            {
                endNoted = true;
                if (brokeAt >= 0 && Math.Abs(lastPos - brokeAt) < 5000) { shortEnd = true; Paths.Log("player: ended again at " + Fmt.Clock(lastPos / 1000.0) + ": this copy stops here"); }
                else { brokeAt = lastPos; shortEnd = false; Paths.Log("player: the stream broke off at " + Fmt.Clock(lastPos / 1000.0) + " of " + Fmt.Clock(length / 1000.0)); }
            }
            if (stream && !shortEnd) { autoAt = default(DateTime); Status("The connection dropped. Press play to carry on.", false); return; }
            if (SleepHoldsEnd && really && !autoTried)
            {
                autoTried = true; sleepAtEnd = false; sleepAt = default(DateTime);
                Paths.Log("player: the end, and the sleep timer stops here");
            }
            if (!PlayerPrefs.Autoplay || !CanAutoplay || autoTried || !really) { autoAt = default(DateTime); Status("The end", false); return; }
            if (autoAt == default(DateTime)) { autoAt = DateTime.Now.AddSeconds(5); Paths.Log("player: the end, next episode in 5 s (autoplay)"); }
            double left = (autoAt - DateTime.Now).TotalSeconds;
            if (left > 0) { Status("Next episode in " + (int)Math.Ceiling(left), false); return; }
            autoTried = true;
            autoAt = default(DateTime);
            RequestNext();
        }

        void ToggleAutoplay()
        {
            PlayerPrefs.Autoplay = !PlayerPrefs.Autoplay;
            PlayerPrefs.Save();
            autoTried = false;
            DrawAutoplay(true);
            Osd(PlayerPrefs.Autoplay ? "Autoplay is on" : "Autoplay is off", -1);
        }

        /// <summary>A small switch, its knob showing play (on) or pause (off).</summary>
        Border AutoplayButton()
        {
            Grid g = new Grid { Width = 36, Height = 22 };
            autoTrack = new Border { Width = 34, Height = 14, CornerRadius = new CornerRadius(7), VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Center };
            Grid knob = new Grid { Width = 20, Height = 20, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center, RenderTransform = new TranslateTransform() };
            knob.Children.Add(new Ellipse { Fill = Brushes.White });
            autoGlyph = new Path { Width = 8, Height = 8, Stretch = Stretch.Uniform, Fill = Frozen(Color.FromRgb(0x12, 0x14, 0x1C), 1), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            knob.Children.Add(autoGlyph);
            autoThumb = knob;
            g.Children.Add(autoTrack);
            g.Children.Add(knob);
            Border b = Wrap(g, g, 44, delegate { ToggleAutoplay(); }, "Autoplay: the next episode starts by itself");
            DrawAutoplay(false);
            return b;
        }

        void DrawAutoplay(bool move)
        {
            if (autoTrack == null) return;
            bool on = PlayerPrefs.Autoplay;
            autoTrack.Background = on ? Frozen(accent, .75) : Frozen(Colors.White, .28);
            autoGlyph.Data = Geometry.Parse(on ? GPlay : GPause);
            Anim(autoThumb.RenderTransform, TranslateTransform.XProperty, on ? 16 : 0, move ? 160 : 0, Out);
        }

        string pressed;
        DateTime pressedAt;

        /// <summary>A media button, from Windows or as a key press in this window. Both can arrive for one press: the second is dropped.</summary>
        void MediaPress(string b)
        {
            if (closed || vlc == null) return;
            string kind = b == "play" || b == "pause" || b == "toggle" ? "toggle" : b;
            if (kind == pressed && (DateTime.Now - pressedAt).TotalMilliseconds < 250) return;
            pressed = kind;
            pressedAt = DateTime.Now;
            int st = LibVlc.libvlc_media_player_get_state(vlc.Mp);
            bool going = !userPaused && st != VlcPlayback.Ended && st != VlcPlayback.Stopped;
            switch (b)
            {
                case "toggle": Toggle(); break;
                case "play": if (!going) Toggle(); break;
                case "pause": case "stop": if (going) Toggle(); break;
                case "next": RequestNext(); break;
                case "prev": case "back": SeekBy(-10); break;
                case "fwd": SeekBy(30); break;
            }
        }

        static void SetGlyph(Path p, string g)
        {
            if (p.Tag as string == g) return;
            p.Tag = g;
            p.Data = Geometry.Parse(g);
        }

        void Toggle()
        {
            if (vlc == null) return;
            if (away) { AwayNow(); return; }
            int st = LibVlc.libvlc_media_player_get_state(vlc.Mp);
            if (st == VlcPlayback.Ended || st == VlcPlayback.Stopped)
            {
                restartAt = st == VlcPlayback.Ended && !ReallyEnded() && !shortEnd ? lastPos : 0;   // a copy cut short starts over
                shortEnd = false;
                LibVlc.libvlc_media_player_stop(vlc.Mp);
                LibVlc.libvlc_media_player_play(vlc.Mp);
                userPaused = false;
                Flash(GPlay);
                Emit("play", false);
                return;
            }
            bool pause = !userPaused && (st == VlcPlayback.Playing || buffering || req.Room);
            userPaused = pause;
            Did(pause ? "a pause here" : "play here");
            if (!pause) buffering = false;
            if (!pause && nextNote != null && nextSpin) { nextNote = null; nextSpin = false; Status(null, false); }   // playing on: the wait for the next episode is over
            LibVlc.libvlc_media_player_set_pause(vlc.Mp, pause ? 1 : 0);
            Flash(pause ? GPause : GPlay);
            Emit(pause ? "pause" : "play", false);
            Update();
        }

        void SeekBy(double sec)
        {
            if (vlc == null) return;
            long t = LibVlc.libvlc_media_player_get_time(vlc.Mp) + (long)(sec * 1000);
            SeekTo(t);
            Osd((sec > 0 ? "+" : "−") + Math.Abs(sec) + " s", -1);
        }

        void SeekTo(long ms)
        {
            if (vlc == null) return;
            Did("a jump here");
            if (length > 0) ms = Math.Max(0, Math.Min(length - 500, ms));
            if (away || restartAt > 0)
            {
                // the video isn't there to jump in: it carries on from here once it is
                if (away) { awayAt = Math.Max(0, ms); awayMoved = true; } else restartAt = Math.Max(1, ms);
                lastPos = Math.Max(0, ms);
                if (length > 0) SetBar((double)ms / length, lastDown);
                return;
            }
            settleAt = 0;
            if (req.Guest || (req.Room && req.HaveFrom != null))
            {
                SeekRemote(ms);
                if (length > 0) SetBar((double)ms / length, lastDown);
                Emit("seek", false, ms);
                return;
            }
            long[] pr = req.Progress != null ? req.Progress() : null;
            if (pr != null && pr[2] >= 1 && length > 0 && pr[1] > 0)
            {
                // land with room to keep playing: twice the margin the download guard wants ahead
                long margin = Math.Max(48L << 20, pr[1] / 60);
                double maxFrac = (double)(pr[0] - 3 * margin) / pr[1];
                long cur = Math.Max(0, LibVlc.libvlc_media_player_get_time(vlc.Mp));
                if (ms > cur && (double)ms / length > maxFrac)
                {
                    ms = Math.Max(cur, (long)(Math.Max(0, maxFrac) * length));
                    Osd("That part hasn't downloaded yet", -1);
                }
            }
            LibVlc.libvlc_media_player_set_time(vlc.Mp, ms);
            // Dragged to the very end, it can be over before the next tick reads the place. Not once it has ended, though:
            // a jump does nothing then, and where the video really stopped is what says "ended" or "the connection dropped".
            int stNow = LibVlc.libvlc_media_player_get_state(vlc.Mp);
            if (!req.Room && stNow != VlcPlayback.Ended && stNow != VlcPlayback.Stopped && stNow != VlcPlayback.Error) lastPos = ms;
            if (length > 0) SetBar((double)ms / length, lastDown);
            Emit("seek", false, ms);
        }

        // ------------------------------------------------------------------ watching together

        void Emit(string ev, bool on) { Emit(ev, on, -1); }

        /// <summary>Tells the room what you did; atMs is where you went (a seek), else where the player is
        /// (or is about to be, when it waits for that part to arrive).</summary>
        void Emit(string ev, bool on, long atMs)
        {
            if (!req.Room || vlc == null) return;
            long ms = atMs >= 0 ? atMs : pendingSeek >= 0 ? pendingSeek : Math.Max(0, LibVlc.libvlc_media_player_get_time(vlc.Mp));
            win.PlayerEvent(ev, ms / 1000.0, length / 1000.0, on);
        }

        /// <summary>The byte the player needs next (where it is, or where it was asked to go), out of size.</summary>
        public long WantedByte(long size)
        {
            if (vlc == null || length <= 0) return 0;
            long ms = pendingSeek >= 0 ? pendingSeek : Math.Max(0, LibVlc.libvlc_media_player_get_time(vlc.Mp));
            return (long)((double)ms / length * size);
        }

        /// <summary>A room's player goes to ms: now if that part is here, else as soon as it arrives.</summary>
        void SeekRemote(long ms)
        {
            long[] pr = req.Progress != null ? req.Progress() : null;
            if (req.HaveFrom != null && pr != null && pr[1] > 0 && pr[2] == 1 && length > 0)
            {
                long b = (long)((double)ms / length * pr[1]);
                if (req.HaveFrom(Math.Max(0, b - (1L << 20))) < Math.Min(pr[1], b + Math.Max(4L << 20, req.GuardMargin / 2)))
                {
                    pendingSeek = ms;
                    if (!buffering) { buffering = true; LibVlc.libvlc_media_player_set_pause(vlc.Mp, 1); }
                    return;
                }
            }
            pendingSeek = -1;
            LibVlc.libvlc_media_player_set_time(vlc.Mp, ms);
        }

        /// <summary>The room's say: play, pause, seek (to t seconds) or rate (t), without telling the room back.</summary>
        public void Remote(string cmd, double t)
        {
            if (vlc == null) return;
            switch (cmd)
            {
                case "duck": return;   // older RD Waves asked for the film quieter while someone talks: not any more
                case "play":
                    if (!userPaused) return;
                    userPaused = false;
                    Did("the room's play");
                    if (!buffering) LibVlc.libvlc_media_player_set_pause(vlc.Mp, 0);
                    Flash(GPlay);
                    break;
                case "pause":
                    if (userPaused) return;
                    userPaused = true;
                    Did("the room's pause");
                    LibVlc.libvlc_media_player_set_pause(vlc.Mp, 1);
                    Flash(GPause);
                    break;
                case "seek":
                    {
                        long ms = (long)(t * 1000);
                        Did("the room's jump");
                        if (length > 0) ms = Math.Max(0, Math.Min(length - 500, ms));
                        if (req.Guest || req.HaveFrom != null) SeekRemote(ms);
                        else
                        {
                            // the host can't go past its own download either
                            long[] pr = req.Progress != null ? req.Progress() : null;
                            if (pr != null && pr[2] >= 1 && length > 0 && pr[1] > 0)
                            {
                                long margin = Math.Max(48L << 20, pr[1] / 60);
                                double maxFrac = (double)(pr[0] - 3 * margin) / pr[1];
                                long cur = Math.Max(0, LibVlc.libvlc_media_player_get_time(vlc.Mp));
                                if (ms > cur && (double)ms / length > maxFrac) ms = Math.Max(cur, (long)(Math.Max(0, maxFrac) * length));
                            }
                            LibVlc.libvlc_media_player_set_time(vlc.Mp, ms);
                        }
                        if (length > 0) SetBar((double)ms / length, lastDown);
                        break;
                    }
                case "rate":
                    LibVlc.libvlc_media_player_set_rate(vlc.Mp, (float)Math.Max(0.5, Math.Min(2, t)));
                    break;
            }
            Update();
        }

        public void RemoteNote(string text)
        {
            if (!string.IsNullOrEmpty(text)) Osd(text, -1, 3200);   // long enough to read who did what
        }

        /// <summary>Where the player is, for the room.</summary>
        /// <summary>A pop quiz's picture of the film: the frame on screen now, as a small JPEG (base64), and where it is.</summary>
        public Dictionary<string, object> Snap(int width)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = false;
            if (vlc == null || closed || !started) return d;
            string png = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "rdwave-snap-" + Guid.NewGuid().ToString("N") + ".png");
            try
            {
                double t = Math.Max(0, LibVlc.libvlc_media_player_get_time(vlc.Mp)) / 1000.0;
                if (LibVlc.libvlc_video_take_snapshot(vlc.Mp, 0, LibVlc.U8(png), (uint)Math.Max(160, Math.Min(1280, width)), 0) != 0 || !File.Exists(png)) return d;
                BitmapImage bi = new BitmapImage();
                using (FileStream fs = File.OpenRead(png))
                {
                    bi.BeginInit(); bi.CacheOption = BitmapCacheOption.OnLoad; bi.StreamSource = fs; bi.EndInit();
                }
                JpegBitmapEncoder enc = new JpegBitmapEncoder();
                enc.QualityLevel = 72;
                enc.Frames.Add(BitmapFrame.Create(bi));
                using (MemoryStream ms = new MemoryStream())
                {
                    enc.Save(ms);
                    d["data"] = Convert.ToBase64String(ms.ToArray());
                }
                d["t"] = t;
                d["ok"] = true;
            }
            catch (Exception e) { Paths.Log("snap: " + e.Message); }
            finally { try { File.Delete(png); } catch { } }
            return d;
        }

        public object RoomState()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["open"] = vlc != null && !closed;
            d["t"] = vlc == null ? 0 : Math.Max(0, (pendingSeek >= 0 ? pendingSeek : LibVlc.libvlc_media_player_get_time(vlc.Mp))) / 1000.0;
            d["len"] = length / 1000.0;
            d["paused"] = userPaused;
            d["waiting"] = waitingNow;
            if (Paths.TestMode) { d["vlc"] = State; d["decoded"] = pics; d["shown"] = shownPics; d["nudges"] = nudges; }
            d["ready"] = started;
            d["ended"] = vlc != null && LibVlc.libvlc_media_player_get_state(vlc.Mp) == VlcPlayback.Ended;
            return d;
        }

        int Vol { get { return vlc == null ? 100 : Math.Max(0, LibVlc.libvlc_audio_get_volume(vlc.Mp)); } }

        void SetVolume(int v, bool show)
        {
            if (vlc == null) return;
            v = Math.Max(0, Math.Min(150, v));
            LibVlc.libvlc_audio_set_volume(vlc.Mp, v);
            userVol = true;
            if (v > 0 && v != PlayerPrefs.Volume)   // never kept at 0: a video doesn't start silent
            {
                PlayerPrefs.Volume = v;
                volDirty = true;
                if (prefSave == null)
                {
                    prefSave = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) };
                    prefSave.Tick += delegate { prefSave.Stop(); if (volDirty) { volDirty = false; PlayerPrefs.Save(); } };
                }
                prefSave.Stop();
                prefSave.Start();
            }
            if (v > 0 && LibVlc.libvlc_audio_get_mute(vlc.Mp) != 0) LibVlc.libvlc_audio_set_mute(vlc.Mp, 0);
            DrawVolume(v, false);
            if (show) Osd("Volume", v);
        }

        void ToggleMute()
        {
            if (vlc == null) return;
            bool m = LibVlc.libvlc_audio_get_mute(vlc.Mp) == 0;
            LibVlc.libvlc_audio_set_mute(vlc.Mp, m ? 1 : 0);
            DrawVolume(Vol, m);
            Osd(m ? "Muted" : "Sound on", m ? -1 : Vol);
        }

        void DrawVolume(int v, bool muted)
        {
            if (volTrack == null) return;
            double w = volTrack.ActualWidth > 0 ? volTrack.ActualWidth : 92;
            double f = muted ? 0 : Math.Min(1, v / 150.0);
            volFill.Width = f * w;
            Canvas.SetLeft(volKnob, f * w - 5);
            SetGlyph(volGlyph, muted || v == 0 ? GMuted : GSpeaker);
        }

        public void OnKey(object sender, KeyEventArgs e)
        {
            if (ov == null || closed || resumeBox == null) return;   // a key in the moment before the player is built
            lastMove = DateTime.Now;
            Key k = e.Key == Key.System ? e.SystemKey : e.Key;
            bool shift = (Keyboard.Modifiers & ModifierKeys.Shift) != 0;
            if (TalkKey(k, true, e.IsRepeat)) { e.Handled = true; return; }   // a room's push-to-talk
            // a key held down repeats only where that is wanted: moving, jumping, volume, timings
            if (e.IsRepeat && k != Key.Left && k != Key.Right && k != Key.Up && k != Key.Down && k != Key.J && k != Key.L && k != Key.G && k != Key.H
                && k != Key.OemComma && k != Key.OemPeriod) { e.Handled = true; return; }
            if (menuOpen)
            {
                switch (k)
                {
                    case Key.Up: MenuMove(-1); break;
                    case Key.Down: MenuMove(1); break;
                    case Key.Enter: case Key.Space: case Key.Right: MenuPick(menuIndex); break;
                    case Key.Escape: case Key.Left: case Key.Back:
                        if (menuOpts != null && menuKind != "more") MoreMenu();   // a menu inside More: back to More
                        else HideMenu();
                        break;
                    case Key.A: case Key.S: ShowMenu(k == Key.S); break;
                    case Key.P: MoreMenu(); break;
                    case Key.G: SubDelayBy(shift ? -1000 : -100); break;
                    case Key.H: SubDelayBy(shift ? 1000 : 100); break;
                    default: return;
                }
                e.Handled = true;
                return;
            }
            if (resumeBox.Visibility == Visibility.Visible)
            {
                switch (k)
                {
                    case Key.Left: case Key.Right: case Key.Tab: SelectResume(1 - resumeChoice); e.Handled = true; return;
                    case Key.Enter: case Key.Space: PickResume(resumeChoice); e.Handled = true; return;
                    case Key.Escape: case Key.Back: PickResume(1); e.Handled = true; return;
                }
            }
            switch (k)
            {
                case Key.Space: case Key.K: Toggle(); break;
                case Key.MediaPlayPause: case Key.Play: case Key.Pause: MediaPress("toggle"); break;
                case Key.MediaStop: MediaPress("stop"); break;
                case Key.MediaPreviousTrack: MediaPress("prev"); break;
                case Key.Left: case Key.J: SeekBy(shift ? -60 : -10); break;
                case Key.Right: case Key.L: SeekBy(shift ? 60 : 10); break;
                case Key.Up: SetVolume(Vol + 5, true); break;
                case Key.Down: SetVolume(Vol - 5, true); break;
                case Key.Enter: if (shownSeg != null) Skip(); else win.ToggleFullFromPlayer(); break;
                case Key.I: Skip(); break;
                case Key.F: case Key.F11: win.ToggleFullFromPlayer(); break;
                case Key.Escape:
                    if (penOn) Pen(false);
                    else if (win.IsFull) win.ToggleFullFromPlayer();
                    else Close();
                    break;
                case Key.Back: case Key.BrowserBack: Close(); break;
                case Key.A: ShowMenu(false); break;
                case Key.S: case Key.V: ShowMenu(true); break;
                case Key.M: ToggleMute(); break;
                case Key.Z:
                    if ((Keyboard.Modifiers & ModifierKeys.Control) != 0) { if (!penOn) return; UndoMine(); break; }   // Ctrl+Z while drawing: undo your last line
                    CycleScale(); break;
                case Key.Home: SeekTo(0); break;
                case Key.N: RequestNext(); break;
                case Key.MediaNextTrack: MediaPress("next"); break;
                case Key.O: if (!req.Room) return; PostVoice("hud", true); break;   // who's in voice: shown over the video or not
                case Key.B: if (!req.Room) return; PostVoice("break", true); break;   // the host: a break for everyone (party.js)
                case Key.C: CycleCrop(); break;   // as in VLC
                case Key.T: if (!req.Room) return; win.SetPanel(true, "chat", null, true); break;
                // subtitle delay, as in VLC: G earlier, H later (Shift: a whole second). In a room plain G opens the games.
                case Key.G:
                    if (req.Room && !shift) { win.SetPanel(true, "games", null, true); break; }
                    SubDelayBy(req.Room ? -100 : shift ? -1000 : -100);
                    break;
                case Key.H: SubDelayBy(shift ? 1000 : 100); break;
                case Key.D: if (!req.Room || drawLayer == null) return; Pen(!penOn); break;
                // More: speed, sleep timer, sound timing, details
                case Key.P: MoreMenu(); break;
                case Key.OemOpenBrackets: SpeedBy(-1); break;
                case Key.OemCloseBrackets: SpeedBy(1); break;
                case Key.OemComma: AudioDelayBy(-50); break;
                case Key.OemPeriod: AudioDelayBy(50); break;
                case Key.Tab: ToggleDetails(); break;
                case Key.D1: case Key.D2: case Key.D3: case Key.D4:
                    if (!req.Room) return;
                    SendReact(ReactKeys[k - Key.D1]);
                    break;
                default: return;
            }
            e.Handled = true;
        }

        // ------------------------------------------------------------------ audio and subtitle tracks

        List<KeyValuePair<int, string>> TrackList(bool subs)
        {
            if (vlc == null) return new List<KeyValuePair<int, string>>();
            List<KeyValuePair<int, string>> list = LibVlc.Tracks(subs ? LibVlc.libvlc_video_get_spu_description(vlc.Mp) : LibVlc.libvlc_audio_get_track_description(vlc.Mp));
            // an online subtitle added to the video: its language, not VLC's "Track 3"
            if (subs && trackNames.Count > 0)
                for (int i = 0; i < list.Count; i++) { string n; if (trackNames.TryGetValue(list[i].Key, out n)) list[i] = new KeyValuePair<int, string>(list[i].Key, n); }
            return list;
        }

        int CurrentTrack(bool subs)
        {
            return vlc == null ? -1 : subs ? LibVlc.libvlc_video_get_spu(vlc.Mp) : LibVlc.libvlc_audio_get_track(vlc.Mp);
        }

        /// <summary>You picked a track: it plays now, and later videos pick the same language (see PlayerPrefs).</summary>
        void SetTrack(bool subs, int id, string desc)
        {
            if (vlc == null) return;
            if (subs) LibVlc.libvlc_video_set_spu(vlc.Mp, id);
            else LibVlc.libvlc_audio_set_track(vlc.Mp, id);
            Remember(subs, id, desc);
            Osd((subs ? "Subtitles · " : "Audio · ") + (id < 0 ? "Off" : desc), -1);
        }

        void Remember(bool subs, int id, string desc)
        {
            if (subs)
            {
                userSubs = true;
                PlayerPrefs.SubsOn = id >= 0;
                if (id >= 0) { PlayerPrefs.SubLang = PlayerPrefs.Lang(desc); PlayerPrefs.SubName = desc; }
            }
            else
            {
                if (id < 0) return;
                userAudio = true;
                PlayerPrefs.AudioLang = PlayerPrefs.Lang(desc);
                PlayerPrefs.AudioName = desc;
            }
            PlayerPrefs.Save();
            Paths.Log("player: remembering " + (subs ? "subtitles " + (id < 0 ? "off" : PlayerPrefs.SubLang ?? desc) : "audio " + (PlayerPrefs.AudioLang ?? desc)));
        }

        /// <summary>The first seconds of a video: the volume and tracks chosen in earlier videos. Tracks can turn up
        /// one by one, and the file can switch on its own default subtitles meanwhile, so it looks again whenever
        /// something changes, until you choose something yourself.</summary>
        void ApplyPrefs()
        {
            prefTicks++;
            if (prefTicks == 1 && !userVol && LibVlc.libvlc_audio_get_mute(vlc.Mp) == 1)
            {
                LibVlc.libvlc_audio_set_mute(vlc.Mp, 0);
                DrawVolume(Vol, false);
                Paths.Log("player: it opened muted; unmuted");
            }
            if (!userVol && PlayerPrefs.Volume > 0 && LibVlc.libvlc_audio_get_volume(vlc.Mp) != PlayerPrefs.Volume)
            {
                LibVlc.libvlc_audio_set_volume(vlc.Mp, Math.Min(150, PlayerPrefs.Volume));
                DrawVolume(Vol, LibVlc.libvlc_audio_get_mute(vlc.Mp) != 0);
            }
            if (!userAudio && (PlayerPrefs.AudioLang != null || PlayerPrefs.AudioName != null))
            {
                List<KeyValuePair<int, string>> list = TrackList(false);
                int cur = CurrentTrack(false);
                if (list.Count != audioSeen || (audioSet != int.MinValue && cur != audioSet))
                {
                    audioSeen = list.Count;
                    int id = PlayerPrefs.Best(list, PlayerPrefs.AudioLang, PlayerPrefs.AudioName);
                    if (id >= 0)
                    {
                        if (id != cur) LibVlc.libvlc_audio_set_track(vlc.Mp, id);
                        if (audioSet != id) Paths.Log("player: audio " + (PlayerPrefs.AudioLang ?? PlayerPrefs.AudioName) + " as before (track " + id + ")");
                        audioSet = id;
                    }
                }
            }
            if (!userSubs && PlayerPrefs.SubsOn.HasValue)
            {
                List<KeyValuePair<int, string>> list = TrackList(true);
                int cur = CurrentTrack(true);
                if (list.Count != subsSeen || (subsSet != int.MinValue && cur != subsSet))
                {
                    subsSeen = list.Count;
                    // off; or the same language (-2: this file doesn't have it, so its own choice stands)
                    int id = PlayerPrefs.SubsOn.Value ? PlayerPrefs.Best(list, PlayerPrefs.SubLang, PlayerPrefs.SubName) : -1;
                    if (id != -2)
                    {
                        if (id != cur) LibVlc.libvlc_video_set_spu(vlc.Mp, id);
                        if (subsSet != id) Paths.Log("player: subtitles " + (id < 0 ? "off" : (PlayerPrefs.SubLang ?? PlayerPrefs.SubName) + " (track " + id + ")") + " as before");
                        subsSet = id;
                    }
                }
            }
        }

        void CycleTrack(bool subs)
        {
            List<KeyValuePair<int, string>> list = TrackList(subs);
            if (!subs) list.RemoveAll(x => x.Key < 0);
            if (list.Count == 0) { Osd(subs ? "No subtitles" : "No other audio", -1); return; }
            int cur = CurrentTrack(subs);
            int i = list.FindIndex(x => x.Key == cur);
            KeyValuePair<int, string> next = list[(i + 1) % list.Count];
            SetTrack(subs, next.Key, next.Value);
        }

        /// <summary>The track list: a panel that slides in from the right, one row per track, like RD Wave's menus.</summary>
        void ShowMenu(bool subs)
        {
            if (menuOpen && menuOpts == null && menuSubs == subs) { HideMenu(); return; }
            menuOpts = null;
            menuKind = "";
            menuRedraw = null;
            menuSubs = subs;
            menuItems.Clear();
            menuItems.AddRange(TrackList(subs));
            if (!subs) menuItems.RemoveAll(x => x.Key < 0);
            int ownCount = menuItems.Count;
            if (subs) menuItems.AddRange(OnlineRows());
            int cur = CurrentTrack(subs);
            menuList.Children.Clear();
            menuRows.Clear();
            menuList.Children.Add(new TextBlock
            {
                Text = Spaced(subs ? "Subtitles" : "Audio"), FontSize = 11.5, Foreground = accentBrush, Margin = new Thickness(18, 0, 18, 12), Opacity = .9
            });
            if (ownCount == 0)
                menuList.Children.Add(new TextBlock { Text = subs ? "This video has no subtitles." : "There's only one audio track.", Foreground = dim, FontSize = 16, FontWeight = FontWeights.Light, Margin = new Thickness(18, 4, 18, 10) });
            if (subs && menuItems.Count > 0) menuList.Children.Add(DelayRow());
            menuIndex = Math.Max(0, menuItems.FindIndex(x => x.Key == cur));
            for (int i = 0; i < menuItems.Count; i++)
            {
                int idx = i;
                KeyValuePair<int, string> kv = menuItems[i];
                if (i == ownCount && kv.Key <= OnlineKey)
                    menuList.Children.Add(new TextBlock { Text = Spaced("Online · OpenSubtitles"), FontSize = 11, Foreground = dim, Margin = new Thickness(18, 14, 18, 6) });
                bool on = kv.Key == cur;
                Ellipse dot = new Ellipse { Width = 6, Height = 6, Fill = accentBrush, Margin = new Thickness(0, 0, 12, 0), VerticalAlignment = VerticalAlignment.Center, Opacity = on ? 1 : 0 };
                dot.Effect = new DropShadowEffect { Color = accent, BlurRadius = 10, ShadowDepth = 0, Opacity = .9 };
                TextBlock tb = new TextBlock
                {
                    Text = kv.Key <= OnlineKey ? kv.Value : kv.Key < 0 ? "Off" : kv.Value, FontSize = kv.Key <= OnlineKey ? 15 : 17, FontWeight = FontWeights.Light, Foreground = on ? accentBrush : text,
                    TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center
                };
                if (on) tb.Effect = new DropShadowEffect { Color = accent, BlurRadius = 14, ShadowDepth = 0, Opacity = .55 };
                DockPanel dp = new DockPanel();
                DockPanel.SetDock(dot, Dock.Left);
                dp.Children.Add(dot);
                dp.Children.Add(tb);
                Border row = new Border { Child = dp, Padding = new Thickness(18, 10, 18, 10), CornerRadius = new CornerRadius(14), Cursor = Cursors.Hand, Background = Brushes.Transparent, Opacity = 0 };
                row.RenderTransform = new TranslateTransform(18, 0);
                row.MouseEnter += delegate { MenuHighlight(idx); };
                row.MouseLeftButtonUp += (s, e) => { e.Handled = true; MenuPick(idx); };
                menuList.Children.Add(row);
                menuRows.Add(row);
                // the rows arrive one after another
                DoubleAnimation fade = new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(260)) { BeginTime = TimeSpan.FromMilliseconds(40 + 28 * i), EasingFunction = Out };
                DoubleAnimation slide = new DoubleAnimation(18, 0, TimeSpan.FromMilliseconds(320)) { BeginTime = TimeSpan.FromMilliseconds(40 + 28 * i), EasingFunction = Out };
                row.BeginAnimation(UIElement.OpacityProperty, fade);
                row.RenderTransform.BeginAnimation(TranslateTransform.XProperty, slide);
            }
            MenuHighlight(menuIndex);
            menu.MaxHeight = Math.Max(160, root.ActualHeight - 300);
            menu.Visibility = Visibility.Visible;
            menuOpen = true;
            menu.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(220)) { EasingFunction = Out });
            menuT.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(36, 0, TimeSpan.FromMilliseconds(320)) { EasingFunction = Out });
        }

        void HideMenu()
        {
            if (!menuOpen) return;
            menuOpen = false;
            menuKind = "";
            DoubleAnimation fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(200)) { EasingFunction = Out };
            fade.Completed += delegate { if (!menuOpen) menu.Visibility = Visibility.Collapsed; };
            menu.BeginAnimation(UIElement.OpacityProperty, fade);
            menuT.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(28, TimeSpan.FromMilliseconds(220)) { EasingFunction = Out });
        }

        void MenuMove(int d)
        {
            if (menuRows.Count == 0) return;
            MenuHighlight(Math.Max(0, Math.Min(menuRows.Count - 1, menuIndex + d)));
            menuRows[menuIndex].BringIntoView();
        }

        void MenuHighlight(int i)
        {
            menuIndex = i;
            for (int n = 0; n < menuRows.Count; n++)
                menuRows[n].Background = n == i ? (Brush)Frozen(Colors.White, .08) : Brushes.Transparent;
        }

        void MenuPick(int i)
        {
            if (PickOption(i)) return;
            if (i < 0 || i >= menuItems.Count) { HideMenu(); return; }
            KeyValuePair<int, string> kv = menuItems[i];
            if (menuSubs && kv.Key <= OnlineKey) AddOnline(OnlineKey - kv.Key, true);
            else SetTrack(menuSubs, kv.Key, kv.Value);
            HideMenu();
        }

        // ------------------------------------------------------------------ the controls window

        void BuildOverlay()
        {
            ov = new Window
            {
                Owner = win, WindowStyle = WindowStyle.None, AllowsTransparency = true, ShowInTaskbar = false,
                ResizeMode = ResizeMode.NoResize, ShowActivated = false,
                Background = new SolidColorBrush(Color.FromArgb(1, 0, 0, 0)),   // nearly clear, but it still gets the mouse
                FontFamily = Font, Foreground = text
            };
            ov.SourceInitialized += delegate
            {
                // Clicks reach the controls without taking focus from RD Wave's window, which keeps the keyboard.
                IntPtr h = new WindowInteropHelper(ov).Handle;
                const int GWL_EXSTYLE = -20, WS_EX_NOACTIVATE = 0x08000000;
                SetWindowLong(h, GWL_EXSTYLE, GetWindowLong(h, GWL_EXSTYLE) | WS_EX_NOACTIVATE);
            };
            ov.PreviewKeyDown += OnKey;
            ov.PreviewKeyUp += OnKeyUp;
            ov.PreviewMouseDown += delegate { if (!win.IsActive) win.Activate(); win.FocusPlayer(); };
            ov.MouseMove += delegate { lastMove = DateTime.Now; };
            ov.MouseWheel += (s, e) => { lastMove = DateTime.Now; if (!menuOpen) SetVolume(Vol + (e.Delta > 0 ? 5 : -5), true); };
            ov.Closing += (s, e) => { if (!closed) e.Cancel = true; };

            // a clear background, so a click anywhere on the picture lands here (one pauses, two switch full screen)
            root = new Grid { Opacity = 0, Background = Brushes.Transparent };
            root.MouseLeftButtonUp += OnSurfaceClick;
            ov.Content = root;
            TextOptions.SetTextFormattingMode(root, TextFormattingMode.Ideal);
            TextOptions.SetTextRenderingMode(root, TextRenderingMode.Grayscale);

            // soft shade behind the controls, tinted with the theme
            scrimTop = new Border
            {
                VerticalAlignment = VerticalAlignment.Top, Height = 210, IsHitTestVisible = false,
                Background = new LinearGradientBrush(new GradientStopCollection
                {
                    new GradientStop(Color.FromArgb(200, deep.R, deep.G, deep.B), 0),
                    new GradientStop(Color.FromArgb(90, deep.R, deep.G, deep.B), .55),
                    new GradientStop(Color.FromArgb(0, deep.R, deep.G, deep.B), 1)
                }, 90)
            };
            scrimBottom = new Border
            {
                VerticalAlignment = VerticalAlignment.Bottom, Height = 300, IsHitTestVisible = false,
                Background = new LinearGradientBrush(new GradientStopCollection
                {
                    new GradientStop(Color.FromArgb(0, deep.R, deep.G, deep.B), 0),
                    new GradientStop(Color.FromArgb(120, deep.R, deep.G, deep.B), .45),
                    new GradientStop(Color.FromArgb(226, deep.R, deep.G, deep.B), 1)
                }, 90)
            };
            root.Children.Add(scrimTop);
            root.Children.Add(scrimBottom);

            BuildTop();
            BuildCentre();
            BuildBottom();
            BuildMenu();
            BuildResume();
            BuildSkip();
            BuildOsd();
            BuildDetails();
            if (req.Room) { BuildSocial(); BuildVoice(); }

            ov.Show();
            root.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(380)) { EasingFunction = Out });
            topT.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(-14, 0, TimeSpan.FromMilliseconds(480)) { EasingFunction = Out });
            bottomT.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(18, 0, TimeSpan.FromMilliseconds(520)) { EasingFunction = Out });
        }

        void BuildTop()
        {
            Grid top = new Grid { VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(36, 26, 40, 0), RenderTransform = topT };
            top.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            top.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            top.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });

            Border back = IconButton("M14.5,5 L7.5,12 L14.5,19", 46, 22, false, delegate { Close(); }, "Back to RD Wave (Backspace)");
            back.VerticalAlignment = VerticalAlignment.Top;
            back.Margin = new Thickness(0, 2, 14, 0);
            top.Children.Add(back);

            StackPanel titles = new StackPanel { VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 0, 30, 0) };
            tTitle = new TextBlock { Text = req.Title ?? "", FontSize = 30, FontWeight = FontWeights.Light, TextTrimming = TextTrimming.CharacterEllipsis, Foreground = text };
            tTitle.Effect = new DropShadowEffect { Color = Colors.White, BlurRadius = 22, ShadowDepth = 0, Opacity = .28 };
            tSub = new TextBlock { FontSize = 13, Foreground = dim, TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(1, 3, 0, 0) };
            // an episode: "S1 · E8" in the theme's colour, then its name; anything else (a file's name) as it is
            System.Text.RegularExpressions.Match em = System.Text.RegularExpressions.Regex.Match(req.Subtitle ?? "", @"^(S\d+ · E\d+)(?: · (.+))?$");
            if (em.Success)
            {
                tSub.FontSize = 16;
                tSub.Margin = new Thickness(1, 5, 0, 0);
                tSub.Inlines.Add(new Run(em.Groups[1].Value.Replace(" · ", "  ·  ")) { Foreground = accentBrush });
                if (em.Groups[2].Success) tSub.Inlines.Add(new Run("     " + em.Groups[2].Value) { Foreground = text, FontWeight = FontWeights.Light });
            }
            else tSub.Text = req.Subtitle ?? "";
            if (string.IsNullOrEmpty(req.Subtitle)) tSub.Visibility = Visibility.Collapsed;
            titles.Children.Add(tTitle);
            titles.Children.Add(tSub);
            Grid.SetColumn(titles, 1);
            top.Children.Add(titles);

            StackPanel clock = new StackPanel { HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 4, 0, 0) };
            tDate = new TextBlock { FontSize = 11, Foreground = dim, HorizontalAlignment = HorizontalAlignment.Right };
            tClock = new TextBlock { FontSize = 26, FontWeight = FontWeights.Light, Foreground = text, HorizontalAlignment = HorizontalAlignment.Right, Margin = new Thickness(0, -1, 0, 0) };
            tClock.Effect = new DropShadowEffect { Color = Colors.White, BlurRadius = 18, ShadowDepth = 0, Opacity = .3 };
            clock.Children.Add(tDate);
            clock.Children.Add(tClock);
            Grid.SetColumn(clock, 2);
            top.Children.Add(clock);
            topBar = top;
            root.Children.Add(top);
        }

        void BuildCentre()
        {
            // play/pause flash: a glass disc that swells and fades
            flashGlyph = new Path { Fill = text, Width = 34, Height = 34, Stretch = Stretch.Uniform, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            flash = new Border
            {
                Width = 104, Height = 104, CornerRadius = new CornerRadius(52), Background = panel, BorderBrush = Frozen(Colors.White, .22), BorderThickness = new Thickness(1),
                Child = flashGlyph, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Opacity = 0, IsHitTestVisible = false,
                RenderTransform = flashScale, RenderTransformOrigin = new Point(.5, .5)
            };
            flash.Effect = new DropShadowEffect { Color = accent, BlurRadius = 40, ShadowDepth = 0, Opacity = .55 };
            root.Children.Add(flash);

            // opening / waiting: ribbons of light wound into a ring (no words), and a line of text for notes and errors
            StackPanel sp = new StackPanel { HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
            spinner = new RibbonRing(accent) { HorizontalAlignment = HorizontalAlignment.Center, Opacity = 0 };
            tStatus = new TextBlock { FontSize = 18, FontWeight = FontWeights.Light, Foreground = text, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 18, 0, 0), Opacity = 0, TextAlignment = TextAlignment.Center };
            tStatus.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 14, ShadowDepth = 0, Opacity = .9 };
            sp.Children.Add(spinner);
            sp.Children.Add(tStatus);
            root.Children.Add(sp);
        }

        void BuildBottom()
        {
            Grid bottom = new Grid { VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(40, 0, 40, 26), RenderTransform = bottomT };
            bottom.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            bottom.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });

            // the seek bar, with the time on either side
            Grid seekRow = new Grid();
            seekRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            seekRow.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });
            seekRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            tTime = new TextBlock { FontSize = 14, Foreground = text, VerticalAlignment = VerticalAlignment.Center, MinWidth = 64 };
            tLeft = new TextBlock { FontSize = 14, Foreground = dim, VerticalAlignment = VerticalAlignment.Center, MinWidth = 64, TextAlignment = TextAlignment.Right };
            Typography.SetNumeralAlignment(tTime, FontNumeralAlignment.Tabular);
            Typography.SetNumeralAlignment(tLeft, FontNumeralAlignment.Tabular);
            seek = BuildSeek();
            Grid.SetColumn(seek, 1);
            Grid.SetColumn(tLeft, 2);
            seekRow.Children.Add(tTime);
            seekRow.Children.Add(seek);
            seekRow.Children.Add(tLeft);
            bottom.Children.Add(seekRow);

            Grid buttons = new Grid { Margin = new Thickness(-8, 8, -8, 0) };
            StackPanel left = new StackPanel { Orientation = Orientation.Horizontal, VerticalAlignment = VerticalAlignment.Center };
            playBtn = IconButton(GPause, 58, 22, true, delegate { Toggle(); }, "Play / pause (Space)");
            playGlyph = (Path)((Grid)playBtn.Child).Children[0];
            playBtn.Background = Frozen(accent, .16);
            playBtn.BorderBrush = Frozen(accent, .55);
            playBtn.BorderThickness = new Thickness(1.2);
            left.Children.Add(playBtn);
            left.Children.Add(Gap(6));
            left.Children.Add(SeekIconButton(true, "10", delegate { SeekBy(-10); }, "Back 10 seconds (Left)"));
            left.Children.Add(SeekIconButton(false, "30", delegate { SeekBy(30); }, "Forward 30 seconds"));
            left.Children.Add(Gap(10));
            // Next episode sits just before the sound controls
            if (HasNext) left.Children.Add(IconButton(GNext, 44, 19, false, delegate { RequestNext(); }, "Next episode (N)"));
            Border speaker = IconButton(GSpeaker, 44, 22, false, delegate { ToggleMute(); }, "Mute (M)");
            volGlyph = (Path)((Grid)speaker.Child).Children[0];
            left.Children.Add(speaker);
            left.Children.Add(BuildVolume());
            buttons.Children.Add(left);

            StackPanel right = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center };
            if (CanAutoplay) right.Children.Add(AutoplayButton());
            right.Children.Add(IconButton("M5,12 A1.2,1.2 0 1 1 5,12.01 Z M12,12 A1.2,1.2 0 1 1 12,12.01 Z M19,12 A1.2,1.2 0 1 1 19,12.01 Z", 44, 22, false, delegate { MoreMenu(); }, "More: speed, sleep timer, sound timing, details (P)"));
            right.Children.Add(IconButton("M5,6 H19 A2,2 0 0 1 21,8 V16 A2,2 0 0 1 19,18 H5 A2,2 0 0 1 3,16 V8 A2,2 0 0 1 5,6 Z M6.5,11 H10 M12,11 H17.5 M6.5,14.5 H14", 44, 22, false, delegate { ShowMenu(true); }, "Subtitles (S)"));
            right.Children.Add(IconButton("M9,18 V7 L20,5 V16 M9,18 A2.5,2.5 0 1 1 4,18 A2.5,2.5 0 1 1 9,18 Z M20,16 A2.5,2.5 0 1 1 15,16 A2.5,2.5 0 1 1 20,16 Z", 44, 21, false, delegate { ShowMenu(false); }, "Audio track (A)"));
            right.Children.Add(IconButton("M7,3 V17 H21 M3,7 H17 V21", 44, 20, false, delegate { CycleCrop(); }, "Crop (C)"));
            right.Children.Add(IconButton("M3,6 H21 V18 H3 Z M7,10 V9 H10 M17,14 V15 H14", 44, 21, false, delegate { CycleScale(); }, "Aspect ratio (Z)"));
            right.Children.Add(IconButton("M4,9 V4 H9 M15,4 H20 V9 M20,15 V20 H15 M9,20 H4 V15", 44, 20, false, delegate { win.ToggleFullFromPlayer(); }, "Full screen (F)"));
            buttons.Children.Add(right);
            Grid.SetRow(buttons, 1);
            bottom.Children.Add(buttons);
            bottomBar = bottom;
            root.Children.Add(bottom);
        }

        static FrameworkElement Gap(double w) { return new Border { Width = w }; }

        Grid BuildSeek()
        {
            Grid g = new Grid { Height = 34, Background = Brushes.Transparent, Cursor = Cursors.Hand, Margin = new Thickness(16, 0, 16, 0) };
            Canvas c = new Canvas { ClipToBounds = false };
            rail = new Grid { Height = 3, VerticalAlignment = VerticalAlignment.Center, HorizontalAlignment = HorizontalAlignment.Left, RenderTransform = railScale, RenderTransformOrigin = new Point(.5, .5) };
            trackAll = new Rectangle { RadiusX = 1.5, RadiusY = 1.5, Fill = Frozen(Colors.White, .16), HorizontalAlignment = HorizontalAlignment.Left };
            trackDown = new Rectangle { RadiusX = 1.5, RadiusY = 1.5, Fill = Frozen(Colors.White, .30), HorizontalAlignment = HorizontalAlignment.Left };
            trackPlayed = new Rectangle { RadiusX = 1.5, RadiusY = 1.5, Fill = new LinearGradientBrush(Mix(accent, Colors.White, .25), accent, 0), HorizontalAlignment = HorizontalAlignment.Left };
            trackPlayed.Effect = new DropShadowEffect { Color = accent, BlurRadius = 12, ShadowDepth = 0, Opacity = .95 };
            rail.Children.Add(trackAll);
            rail.Children.Add(trackDown);
            rail.Children.Add(trackPlayed);
            thumb = new Ellipse { Width = 13, Height = 13, Fill = text, RenderTransform = thumbScale, RenderTransformOrigin = new Point(.5, .5) };
            thumb.Effect = new DropShadowEffect { Color = accent, BlurRadius = 16, ShadowDepth = 0, Opacity = 1 };
            bubbleText = new TextBlock { FontSize = 12.5, Foreground = text };
            Typography.SetNumeralAlignment(bubbleText, FontNumeralAlignment.Tabular);
            bubble = new Border { Child = bubbleText, Background = panelStrong, BorderBrush = line, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(11), Padding = new Thickness(10, 3, 10, 4), Opacity = 0, IsHitTestVisible = false };
            c.Children.Add(rail);
            c.Children.Add(thumb);
            c.Children.Add(bubble);
            Canvas.SetTop(rail, 15.5);
            Canvas.SetTop(thumb, 10.5);
            Canvas.SetTop(bubble, -24);
            g.Children.Add(c);
            g.SizeChanged += delegate { SetBar(lastPlayed, lastDown); };
            g.MouseEnter += delegate
            {
                Anim(railScale, ScaleTransform.ScaleYProperty, 1.8, 180, null);
                Anim(thumbScale, ScaleTransform.ScaleXProperty, 1.25, 180, null);
                Anim(thumbScale, ScaleTransform.ScaleYProperty, 1.25, 180, null);
                Anim(bubble, UIElement.OpacityProperty, 1, 160, null);
            };
            g.MouseLeave += delegate
            {
                if (scrubbing) return;
                Anim(railScale, ScaleTransform.ScaleYProperty, 1, 260, null);
                Anim(thumbScale, ScaleTransform.ScaleXProperty, 1, 260, null);
                Anim(thumbScale, ScaleTransform.ScaleYProperty, 1, 260, null);
                Anim(bubble, UIElement.OpacityProperty, 0, 220, null);
            };
            g.MouseLeftButtonDown += (s, e) => { scrubbing = true; g.CaptureMouse(); Scrub(e.GetPosition(g).X, g.ActualWidth); e.Handled = true; };
            g.MouseMove += (s, e) =>
            {
                double x = e.GetPosition(g).X;
                if (length > 0)
                {
                    bubbleText.Text = Fmt.Clock(Math.Max(0, Math.Min(1, x / g.ActualWidth)) * length / 1000.0);
                    bubble.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
                    double bw = bubble.DesiredSize.Width;
                    Canvas.SetLeft(bubble, Math.Max(-8, Math.Min(g.ActualWidth - bw + 8, x - bw / 2)));
                }
                if (scrubbing) Scrub(x, g.ActualWidth);
            };
            g.MouseLeftButtonUp += (s, e) =>
            {
                if (!scrubbing) return;
                scrubbing = false;
                g.ReleaseMouseCapture();
                double f = Math.Max(0, Math.Min(1, e.GetPosition(g).X / g.ActualWidth));
                if (length > 0) SeekTo((long)(f * length));
                if (!g.IsMouseOver)
                {
                    Anim(railScale, ScaleTransform.ScaleYProperty, 1, 260, null);
                    Anim(bubble, UIElement.OpacityProperty, 0, 220, null);
                }
                e.Handled = true;
            };
            return g;
        }

        FrameworkElement BuildVolume()
        {
            volTrack = new Grid { Width = 92, Height = 30, Background = Brushes.Transparent, Cursor = Cursors.Hand, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(2, 0, 6, 0) };
            Canvas c = new Canvas();
            Rectangle bg = new Rectangle { Width = 92, Height = 3, RadiusX = 1.5, RadiusY = 1.5, Fill = Frozen(Colors.White, .18) };
            volFill = new Rectangle { Width = 61, Height = 3, RadiusX = 1.5, RadiusY = 1.5, Fill = text };
            volKnob = new Ellipse { Width = 10, Height = 10, Fill = text };
            volKnob.Effect = new DropShadowEffect { Color = accent, BlurRadius = 12, ShadowDepth = 0, Opacity = .9 };
            c.Children.Add(bg);
            c.Children.Add(volFill);
            c.Children.Add(volKnob);
            Canvas.SetTop(bg, 13.5);
            Canvas.SetTop(volFill, 13.5);
            Canvas.SetTop(volKnob, 10);
            Canvas.SetLeft(volKnob, 56);
            volTrack.Children.Add(c);
            bool drag = false;
            Action<MouseEventArgs> set = e => SetVolume((int)Math.Round(Math.Max(0, Math.Min(1, e.GetPosition(volTrack).X / 92)) * 150), true);
            volTrack.MouseLeftButtonDown += (s, e) => { drag = true; volTrack.CaptureMouse(); set(e); e.Handled = true; };
            volTrack.MouseMove += (s, e) => { if (drag) set(e); };
            volTrack.MouseLeftButtonUp += (s, e) => { drag = false; volTrack.ReleaseMouseCapture(); e.Handled = true; };
            return volTrack;
        }

        void BuildMenu()
        {
            menuList = new StackPanel();
            ScrollViewer sv = new ScrollViewer { Content = menuList, VerticalScrollBarVisibility = ScrollBarVisibility.Hidden };
            menu = new Border
            {
                Child = sv, Visibility = Visibility.Collapsed, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom,
                Margin = new Thickness(0, 0, 40, 148), Padding = new Thickness(8, 20, 8, 12), CornerRadius = new CornerRadius(22), Width = 360,
                Background = panelStrong, BorderBrush = line, BorderThickness = new Thickness(1), RenderTransform = menuT
            };
            menu.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 40, ShadowDepth = 0, Opacity = .45 };
            menu.MouseLeftButtonUp += (s, e) => e.Handled = true;
            root.Children.Add(menu);
        }

        void BuildResume()
        {
            resumeBox = new Border
            {
                Visibility = Visibility.Collapsed, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
                Padding = new Thickness(38, 28, 38, 30), CornerRadius = new CornerRadius(26),
                Background = panelStrong, BorderBrush = line, BorderThickness = new Thickness(1),
                RenderTransform = new TranslateTransform(), RenderTransformOrigin = new Point(.5, .5)
            };
            resumeBox.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 50, ShadowDepth = 0, Opacity = .5 };
            resumeBox.MouseLeftButtonUp += (s, e) => e.Handled = true;
            root.Children.Add(resumeBox);
        }

        void BuildSkip()
        {
            StackPanel sk = new StackPanel { Orientation = Orientation.Horizontal };
            skipText = new TextBlock { Text = Spaced("Skip Intro"), FontSize = 13.5, FontWeight = FontWeights.SemiBold, Foreground = text, VerticalAlignment = VerticalAlignment.Center };
            skipGlyph = new Path { Data = Geometry.Parse("M4,6 L11,12 L4,18 Z M11,6 L18,12 L11,18 Z M19.5,6 V18"), Fill = text, Stroke = text, StrokeThickness = 1.4, Width = 15, Height = 15, Stretch = Stretch.Uniform, Margin = new Thickness(12, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            sk.Children.Add(skipText);
            sk.Children.Add(skipGlyph);
            skipBtn = new Border
            {
                Child = sk, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom,
                Margin = new Thickness(0, 0, 40, 148), Padding = new Thickness(24, 12, 22, 12), CornerRadius = new CornerRadius(26), Cursor = Cursors.Hand,
                Background = panel, BorderBrush = Frozen(Colors.White, .5), BorderThickness = new Thickness(1.2),
                Opacity = 0, IsHitTestVisible = false, RenderTransform = skipT
            };
            DropShadowEffect glow = new DropShadowEffect { Color = accent, BlurRadius = 24, ShadowDepth = 0, Opacity = .35 };
            skipBtn.Effect = glow;
            Brush dark = Frozen(deep, 1);
            skipBtn.MouseEnter += delegate { skipBtn.Background = accentBrush; skipBtn.BorderBrush = accentBrush; skipText.Foreground = dark; skipGlyph.Fill = skipGlyph.Stroke = dark; Anim(glow, DropShadowEffect.OpacityProperty, .9, 160, null); };
            skipBtn.MouseLeave += delegate { skipBtn.Background = panel; skipBtn.BorderBrush = Frozen(Colors.White, .5); skipText.Foreground = text; skipGlyph.Fill = skipGlyph.Stroke = text; Anim(glow, DropShadowEffect.OpacityProperty, .35, 260, null); };
            skipBtn.MouseLeftButtonUp += (s, e) => { e.Handled = true; Skip(); };
            root.Children.Add(skipBtn);
        }

        void BuildOsd()
        {
            osdText = new TextBlock { FontSize = 12, Foreground = text, VerticalAlignment = VerticalAlignment.Center };
            osdBar = new Grid { Width = 110, Height = 3, Margin = new Thickness(14, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center };
            osdBar.Children.Add(new Rectangle { RadiusX = 1.5, RadiusY = 1.5, Fill = Frozen(Colors.White, .2) });
            osdFill = new Rectangle { RadiusX = 1.5, RadiusY = 1.5, Fill = accentBrush, HorizontalAlignment = HorizontalAlignment.Left, Width = 0 };
            osdFill.Effect = new DropShadowEffect { Color = accent, BlurRadius = 10, ShadowDepth = 0, Opacity = .9 };
            osdBar.Children.Add(osdFill);
            StackPanel sp = new StackPanel { Orientation = Orientation.Horizontal };
            sp.Children.Add(osdText);
            sp.Children.Add(osdBar);
            osd = new Border
            {
                Child = sp, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 112, 0, 0),
                Padding = new Thickness(20, 9, 20, 10), CornerRadius = new CornerRadius(20), Background = panelStrong, BorderBrush = line, BorderThickness = new Thickness(1),
                Opacity = 0, IsHitTestVisible = false, RenderTransform = new TranslateTransform()
            };
            root.Children.Add(osd);
        }

        // ------------------------------------------------------------------ buttons

        ToolTip Tip(string s)
        {
            FrameworkElementFactory b = new FrameworkElementFactory(typeof(Border));
            b.SetValue(Border.BackgroundProperty, panelStrong);
            b.SetValue(Border.BorderBrushProperty, line);
            b.SetValue(Border.BorderThicknessProperty, new Thickness(1));
            b.SetValue(Border.CornerRadiusProperty, new CornerRadius(10));
            b.SetValue(Border.PaddingProperty, new Thickness(12, 5, 12, 6));
            b.AppendChild(new FrameworkElementFactory(typeof(ContentPresenter)));
            ToolTip tt = new ToolTip { Content = s, Foreground = text, FontFamily = Font, FontSize = 12.5, HasDropShadow = false, Background = Brushes.Transparent, BorderThickness = new Thickness(0) };
            tt.Template = new ControlTemplate(typeof(ToolTip)) { VisualTree = b };
            return tt;
        }

        Border IconButton(string geometry, double size, double icon, bool filled, Action onClick, string tip)
        {
            Path p = new Path { Data = Geometry.Parse(geometry), Width = icon, Height = icon, Stretch = Stretch.Uniform, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center };
            p.Tag = geometry;
            if (filled) p.Fill = text;
            else { p.Stroke = text; p.StrokeThickness = 1.6; p.StrokeLineJoin = PenLineJoin.Round; p.StrokeStartLineCap = PenLineCap.Round; p.StrokeEndLineCap = PenLineCap.Round; }
            Grid g = new Grid();
            g.Children.Add(p);
            return Wrap(g, p, size, onClick, tip);
        }

        /// <summary>Back / forward by some seconds: a ring with an opening at the top, an arrowhead where it starts, the seconds inside.
        /// Drawn on a fixed 28-point grid (not stretched), so the ring sits centred round the number.</summary>
        Border SeekIconButton(bool back, string label, Action onClick, string tip)
        {
            Grid g = new Grid { Width = 28, Height = 28 };
            // centre (14,15), radius 9: from the top, round the far side, to 60 degrees short of the top
            Geometry ring = Geometry.Parse("M14,6 A9,9 0 1 1 6.21,10.5");
            Geometry head = Geometry.Parse("M10.2,6 L15,2.6 L15,9.4 Z");
            Transform flip = back ? Transform.Identity : (Transform)new ScaleTransform(-1, 1, 14, 0);
            g.Children.Add(new Path { Data = ring, Stroke = text, StrokeThickness = 1.7, StrokeStartLineCap = PenLineCap.Flat, StrokeEndLineCap = PenLineCap.Round, RenderTransform = flip });
            g.Children.Add(new Path { Data = head, Fill = text, RenderTransform = flip });
            g.Children.Add(new TextBlock { Text = label, FontSize = 9, FontWeight = FontWeights.SemiBold, Foreground = text, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 2, 0, 0) });
            return Wrap(g, g, 44, onClick, tip);
        }

        Border Wrap(FrameworkElement content, FrameworkElement glowOn, double size, Action onClick, string tip)
        {
            ScaleTransform sc = new ScaleTransform(1, 1);
            Border b = new Border
            {
                Child = content, Width = size, Height = size, CornerRadius = new CornerRadius(size / 2), Background = Brushes.Transparent, Cursor = Cursors.Hand,
                ToolTip = Tip(tip), Margin = new Thickness(2, 0, 2, 0), RenderTransform = sc, RenderTransformOrigin = new Point(.5, .5)
            };
            ToolTipService.SetInitialShowDelay(b, 700);
            DropShadowEffect glow = new DropShadowEffect { Color = accent, BlurRadius = 16, ShadowDepth = 0, Opacity = 0 };
            glowOn.Effect = glow;
            Brush rest = null;
            b.MouseEnter += delegate
            {
                if (rest == null) rest = b.Background;
                if (b.Background == Brushes.Transparent) b.Background = Frozen(Colors.White, .09);
                Anim(glow, DropShadowEffect.OpacityProperty, .95, 160, null);
            };
            b.MouseLeave += delegate
            {
                if (rest != null) b.Background = rest;
                Anim(glow, DropShadowEffect.OpacityProperty, 0, 300, null);
                Anim(sc, ScaleTransform.ScaleXProperty, 1, 200, null);
                Anim(sc, ScaleTransform.ScaleYProperty, 1, 200, null);
            };
            b.MouseLeftButtonDown += (s, e) =>
            {
                Anim(sc, ScaleTransform.ScaleXProperty, .9, 90, null);
                Anim(sc, ScaleTransform.ScaleYProperty, .9, 90, null);
                e.Handled = true;
            };
            b.MouseLeftButtonUp += (s, e) =>
            {
                e.Handled = true;
                Anim(sc, ScaleTransform.ScaleXProperty, 1, 220, new BackEase { EasingMode = EasingMode.EaseOut, Amplitude = .5 });
                Anim(sc, ScaleTransform.ScaleYProperty, 1, 220, new BackEase { EasingMode = EasingMode.EaseOut, Amplitude = .5 });
                lastMove = DateTime.Now;
                onClick();
            };
            return b;
        }

        Border Pill(string label, bool primary, Action onClick)
        {
            Brush dark = Frozen(deep, 1);
            TextBlock tb = new TextBlock { Text = label, FontSize = 15.5, Foreground = primary ? dark : text };
            Border b = new Border
            {
                Child = tb, Padding = new Thickness(24, 10, 24, 11), CornerRadius = new CornerRadius(22), Margin = new Thickness(6, 0, 6, 0), Cursor = Cursors.Hand,
                Background = primary ? accentBrush : Frozen(Colors.White, .07), BorderBrush = primary ? accentBrush : line, BorderThickness = new Thickness(1)
            };
            b.MouseEnter += delegate { SelectResume(Array.IndexOf(resumePills, b)); };
            b.MouseLeftButtonUp += (s, e) => { e.Handled = true; onClick(); };
            return b;
        }

        // ------------------------------------------------------------------ skip intro

        void FindSegments()
        {
            chapterTries++;
            List<Tuple<double, double, string>> ch = LibVlc.Chapters(vlc.Mp);
            if (ch.Count == 0 && chapterTries < 12) return;   // chapters can take a moment to be read
            chapterTries = 99;
            double len = length / 1000.0;
            foreach (Tuple<double, double, string> c in ch)
            {
                string kind = KindOf(c.Item3);
                double span = c.Item2 - c.Item1;
                if (kind == null || span < 8 || span > 300 || segs.Exists(x => x.Kind == kind)) continue;
                segs.Add(new Segment { Kind = kind, From = c.Item1, To = c.Item2, Source = "chapter \"" + c.Item3 + "\"" });
            }
            AddKnown("intro", req.Intro, len);
            AddKnown("recap", req.Recap, len);
            if (segs.Count > 0)
                Paths.Log("player: skip " + string.Join(", ", segs.ConvertAll(x => x.Kind + " " + Fmt.Clock(x.From) + "-" + Fmt.Clock(x.To) + " (" + x.Source + ")").ToArray()));
        }

        void AddKnown(string kind, double[] r, double len)
        {
            if (r == null || r.Length != 2 || segs.Exists(x => x.Kind == kind)) return;
            if (r[1] - r[0] < 5 || r[1] - r[0] > 300 || (len > 0 && r[1] > len - 5)) return;
            segs.Add(new Segment { Kind = kind, From = Math.Max(0, r[0]), To = r[1], Source = "intro database" });
        }

        static string KindOf(string name)
        {
            string n = (name ?? "").Trim().ToLowerInvariant();
            if (n.Contains("recap") || n.Contains("previously")) return "recap";
            if (n.Contains("intro") || n.Contains("opening") || n == "op" || n.StartsWith("op ", StringComparison.Ordinal) || n.Contains("title sequence") ||
                n.Contains("main title") || n.Contains("theme song") || n == "theme") return "intro";
            return null;
        }

        void UpdateSkip(double t)
        {
            Segment now = null;
            if (req.SkipIntro && !scrubbing)
                foreach (Segment s in segs)
                    if (t >= s.From - 0.3 && t < s.To - 2) { now = s; break; }
            if (now == shownSeg) return;
            shownSeg = now;
            if (now != null) skipText.Text = Spaced(now.Kind == "recap" ? "Skip Recap" : "Skip Intro");
            Anim(skipBtn, UIElement.OpacityProperty, now != null ? 1 : 0, now != null ? 320 : 420, null);
            if (now != null) skipT.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(14, 0, TimeSpan.FromMilliseconds(420)) { EasingFunction = Out });
            skipBtn.IsHitTestVisible = now != null;
        }

        void Skip()
        {
            Segment s = shownSeg;
            if (s == null || vlc == null) return;
            SeekTo((long)(s.To * 1000));
            Osd(s.Kind == "recap" ? "Skipped the recap" : "Skipped the intro", -1);
            Paths.Log("player: skipped " + s.Kind + " to " + Fmt.Clock(s.To));
        }

        // ------------------------------------------------------------------ the seek bar

        double lastPlayed, lastDown = 1;

        void Scrub(double x, double w)
        {
            double f = Math.Max(0, Math.Min(1, x / w));
            SetBar(f, lastDown);
            if (length > 0) tTime.Text = Fmt.Clock(f * length / 1000.0);
        }

        void SetBar(double played, double down)
        {
            lastPlayed = played;
            lastDown = down;
            if (seek == null) return;
            double w = seek.ActualWidth;
            if (w <= 0) return;
            rail.Width = w;
            trackAll.Width = w;
            trackDown.Width = Math.Max(0, Math.Min(1, down)) * w;
            trackPlayed.Width = Math.Max(0, Math.Min(1, played)) * w;
            Canvas.SetLeft(thumb, Math.Max(0, Math.Min(1, played)) * w - 6.5);
        }

        // ------------------------------------------------------------------ surface clicks, flashes, status

        void OnSurfaceClick(object sender, MouseButtonEventArgs e)
        {
            if (e.Handled) return;
            if (menuOpen) { HideMenu(); return; }
            // one click pauses, two quick clicks switch full screen
            clickCount++;
            if (clickTimer == null)
            {
                clickTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(260) };
                clickTimer.Tick += delegate
                {
                    clickTimer.Stop();
                    if (clickCount >= 2) win.ToggleFullFromPlayer();
                    else Toggle();
                    clickCount = 0;
                };
            }
            clickTimer.Stop();
            clickTimer.Start();
        }

        // ------------------------------------------------------------------ aspect ratio, as in VLC

        // VLC's own lists, in VLC's order, then the screen's own shape (fills a wide screen). VLC only reads whole
        // numbers, so 2.21:1 goes to it as 221:100.
        static readonly string[] Aspects = { "Default", "16:9", "4:3", "1:1", "16:10", "2.21:1", "2.35:1", "2.39:1", "5:4", "screen" };
        static readonly string[] Crops = { "Default", "16:10", "16:9", "4:3", "1.85:1", "2.21:1", "2.35:1", "2.39:1", "5:3", "5:4", "1:1", "screen" };
        int scaleMode, cropMode;
        bool screenHooked;

        /// <summary>The aspect ratio button and Z: stretches the picture to another shape.</summary>
        void CycleScale()
        {
            if (vlc == null || closed) return;
            scaleMode = (scaleMode + 1) % Aspects.Length;
            ApplyPicture();
            RememberPicture();
            Osd("Aspect ratio: " + PictureName(Aspects[scaleMode]), -1);
        }

        /// <summary>The crop button and C: cuts the picture to another shape (black bars inside the video, a wide screen).</summary>
        void CycleCrop()
        {
            if (vlc == null || closed) return;
            cropMode = (cropMode + 1) % Crops.Length;
            ApplyPicture();
            RememberPicture();
            Osd("Crop: " + PictureName(Crops[cropMode]), -1);
        }

        /// <summary>Kept for this film or show: its other episodes, and next time, open the same way.</summary>
        void RememberPicture()
        {
            PlayerPrefs.SetPicture(req.Title, Aspects[scaleMode], Crops[cropMode]);
            Paths.Log("player: picture for this title is " + Aspects[scaleMode] + " / crop " + Crops[cropMode]);
        }

        /// <summary>Opens a film or show with the aspect ratio and crop picked for it before.</summary>
        void RestorePicture()
        {
            string[] p = PlayerPrefs.Picture(req.Title);
            if (p == null) return;
            int a = Array.IndexOf(Aspects, p[0]), c = Array.IndexOf(Crops, p[1]);
            if (a < 0 && c < 0) return;
            scaleMode = Math.Max(0, a);
            cropMode = Math.Max(0, c);
            ApplyPicture();
            List<string> said = new List<string>();
            if (scaleMode > 0) said.Add("Aspect ratio: " + PictureName(Aspects[scaleMode]));
            if (cropMode > 0) said.Add("Crop: " + PictureName(Crops[cropMode]));
            if (said.Count > 0) Osd(string.Join(" · ", said.ToArray()), -1);
            Paths.Log("player: picture as before for this title, " + Aspects[scaleMode] + " / crop " + Crops[cropMode]);
        }

        void ApplyPicture()
        {
            if (vlc == null || closed) return;
            if (!screenHooked)
            {
                screenHooked = true;   // "your screen" follows the window: full screen, resizing
                onStageSize = delegate { if (Aspects[scaleMode] == "screen" || Crops[cropMode] == "screen") ApplyPicture(); };
                stage.SizeChanged += onStageSize;
            }
            string a = VlcRatio(Aspects[scaleMode]), c = VlcRatio(Crops[cropMode]);
            LibVlc.libvlc_video_set_aspect_ratio(vlc.Mp, a == null ? null : LibVlc.U8(a));
            LibVlc.libvlc_video_set_crop_geometry(vlc.Mp, c == null ? null : LibVlc.U8(c));
        }

        /// <summary>A ratio as VLC reads it ("2.35:1" becomes "235:100"); null for Default.</summary>
        string VlcRatio(string r)
        {
            if (r == "Default") return null;
            if (r == "screen") return Math.Max(1, (int)Math.Round(stage.ActualWidth)) + ":" + Math.Max(1, (int)Math.Round(stage.ActualHeight));
            string[] p = r.Split(':');
            double n = double.Parse(p[0], CultureInfo.InvariantCulture), d = double.Parse(p[1], CultureInfo.InvariantCulture);
            return (int)Math.Round(n * 100) + ":" + (int)Math.Round(d * 100);
        }

        string PictureName(string r)
        {
            if (r != "screen") return r;
            return RatioName(Math.Max(1, stage.ActualWidth) / Math.Max(1, stage.ActualHeight)) + " (your screen)";
        }

        static string RatioName(double r)
        {
            string[] names = { "32:9", "21:9", "16:9", "16:10", "3:2", "4:3", "5:4" };
            double[] vals = { 32 / 9.0, 64 / 27.0, 16 / 9.0, 1.6, 1.5, 4 / 3.0, 1.25 };
            for (int i = 0; i < vals.Length; i++) if (Math.Abs(r - vals[i]) / vals[i] < .015) return names[i];
            return r.ToString("0.00", CultureInfo.InvariantCulture) + ":1";
        }

        void Flash(string glyph)
        {
            flashGlyph.Data = Geometry.Parse(glyph);
            flashGlyph.Margin = glyph == GPlay ? new Thickness(6, 0, 0, 0) : new Thickness(0);
            flash.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimationUsingKeyFrames
            {
                KeyFrames = new DoubleKeyFrameCollection
                {
                    new EasingDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(90)), Out),
                    new EasingDoubleKeyFrame(1, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(260))),
                    new EasingDoubleKeyFrame(0, KeyTime.FromTimeSpan(TimeSpan.FromMilliseconds(720)), InOut)
                }
            });
            DoubleAnimation grow = new DoubleAnimation(.82, 1.12, TimeSpan.FromMilliseconds(720)) { EasingFunction = Out };
            flashScale.BeginAnimation(ScaleTransform.ScaleXProperty, grow);
            flashScale.BeginAnimation(ScaleTransform.ScaleYProperty, grow);
        }

        string statusNow;
        bool spinNow;
        int vlcWaitSince;

        /// <summary>Next episode: pauses this one and asks RD Wave for the next; its player then takes over from this one.</summary>
        void RequestNext()
        {
            if (closed || !HasNext) return;
            if (nextNote != null && nextSpin) return;   // already on it
            nextId = ++nextSeq;
            if (vlc != null && LibVlc.libvlc_media_player_get_state(vlc.Mp) == VlcPlayback.Playing)
            {
                LibVlc.libvlc_media_player_set_pause(vlc.Mp, 1);
                userPaused = true;
            }
            SavePos();
            if (nextTimer != null) nextTimer.Stop();
            nextNote = "";   // the ring alone until RD Wave knows which episode it is
            nextSpin = true;
            nextSaidAt = DateTime.Now;
            Osd("Next episode", -1);
            Paths.Log("player: next episode asked for");
            win.RequestNext(nextId, req.FileName, req.Title, req.Link);
        }

        /// <summary>RD Wave's progress finding the next episode (or why it couldn't).</summary>
        public void NextNote(long id, string text, bool failed)
        {
            if (closed || id != nextId || string.IsNullOrEmpty(text)) return;
            nextNote = text;
            nextSpin = !failed;
            nextSaidAt = DateTime.Now;
            if (nextTimer == null)
            {
                nextTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(6) };
                nextTimer.Tick += delegate { nextTimer.Stop(); if (!nextSpin) nextNote = null; };
            }
            nextTimer.Stop();
            if (failed) { Paths.Log("player: no next episode: " + text); nextTimer.Start(); }
        }

        /// <summary>The middle of the screen: the ring while something is opening or on its way (spin), and a line of text for notes and errors (null for none).</summary>
        void Status(string s, bool spin)
        {
            if (s == statusNow && spin == spinNow) return;
            bool was = statusNow != null;
            statusNow = s;
            spinNow = spin;
            if (s != null) tStatus.Text = s;
            Anim(tStatus, UIElement.OpacityProperty, s != null ? 1 : 0, s != null ? 300 : 400, null);
            spinner.Wanted = spin;
            Anim(spinner, UIElement.OpacityProperty, spin ? 1 : 0, spin ? 350 : 450, null);
            if (s != null && !was) tStatus.BeginAnimation(FrameworkElement.MarginProperty, new ThicknessAnimation(new Thickness(0, 26, 0, 0), new Thickness(0, 18, 0, 0), TimeSpan.FromMilliseconds(420)) { EasingFunction = Out });
        }

        /// <summary>A short note at the top: volume, seeking, tracks. level 0-150 shows a bar, -1 none.</summary>
        void Osd(string s, int level, int ms = 1300)
        {
            osdText.Text = Spaced(s);
            osdBar.Visibility = level >= 0 ? Visibility.Visible : Visibility.Collapsed;
            if (level >= 0) osdFill.Width = Math.Min(1, level / 150.0) * 110;
            if (level >= 0) osdText.Text = Spaced(s) + "  " + level;
            if (osd.Opacity < .5) osd.RenderTransform.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(-10, 0, TimeSpan.FromMilliseconds(320)) { EasingFunction = Out });
            Anim(osd, UIElement.OpacityProperty, 1, 160, null);
            if (osdTimer == null)
            {
                osdTimer = new DispatcherTimer();
                osdTimer.Tick += delegate { osdTimer.Stop(); Anim(osd, UIElement.OpacityProperty, 0, 500, null); };
            }
            osdTimer.Stop();
            osdTimer.Interval = TimeSpan.FromMilliseconds(ms);
            osdTimer.Start();
        }

        bool shown = true;

        void ShowControls(bool show)
        {
            if (show == shown || ov == null) return;
            shown = show;
            int ms = show ? 260 : 600;
            if (reactRail != null) Anim(reactRail, UIElement.OpacityProperty, show ? 1 : 0, ms, show ? Out : InOut);
            if (moreGrid != null) { Anim(moreGrid, UIElement.OpacityProperty, show ? 1 : 0, ms, show ? Out : InOut); if (!show) ShowMore(false); }
            foreach (UIElement el in new UIElement[] { topBar, bottomBar, scrimTop, scrimBottom }) Anim(el, UIElement.OpacityProperty, show ? 1 : 0, ms, show ? Out : InOut);
            Anim(topT, TranslateTransform.YProperty, show ? 0 : -12, ms, show ? Out : InOut);
            VoiceMove(show, ms);
            Anim(bottomT, TranslateTransform.YProperty, show ? 0 : 14, ms, show ? Out : InOut);
            // Skip Intro sits just above the controls, and drops down when they fade
            skipBtn.BeginAnimation(FrameworkElement.MarginProperty, new ThicknessAnimation(new Thickness(0, 0, 40, show ? 148 : 52), TimeSpan.FromMilliseconds(ms)) { EasingFunction = show ? Out : InOut });
            ov.Cursor = show ? Cursors.Arrow : Cursors.None;
        }

        void ShowResume()
        {
            StackPanel sp = new StackPanel();
            sp.Children.Add(new TextBlock { Text = Spaced("Continue watching"), FontSize = 11.5, Foreground = accentBrush, HorizontalAlignment = HorizontalAlignment.Center });
            TextBlock big = new TextBlock { Text = "Pick up at " + Fmt.Clock(req.ResumeSec), FontSize = 28, FontWeight = FontWeights.Light, Foreground = text, HorizontalAlignment = HorizontalAlignment.Center, Margin = new Thickness(0, 8, 0, 22) };
            big.Effect = new DropShadowEffect { Color = Colors.White, BlurRadius = 20, ShadowDepth = 0, Opacity = .25 };
            sp.Children.Add(big);
            StackPanel row = new StackPanel { Orientation = Orientation.Horizontal, HorizontalAlignment = HorizontalAlignment.Center };
            resumePills = new Border[2];
            resumePills[0] = Pill("Continue", true, delegate { PickResume(0); });
            resumePills[1] = Pill("From the start", false, delegate { PickResume(1); });
            row.Children.Add(resumePills[0]);
            row.Children.Add(resumePills[1]);
            sp.Children.Add(row);
            resumeBox.Child = sp;
            resumeBox.Visibility = Visibility.Visible;
            resumeHold = true;
            SelectResume(0);
            resumeBox.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(360)) { EasingFunction = Out });
            resumeBox.RenderTransform.BeginAnimation(TranslateTransform.YProperty, new DoubleAnimation(16, 0, TimeSpan.FromMilliseconds(460)) { EasingFunction = Out });
            DispatcherTimer hide = new DispatcherTimer { Interval = TimeSpan.FromSeconds(12) };
            hide.Tick += delegate { if (away && !closed) return; hide.Stop(); if (resumeBox.Visibility == Visibility.Visible) PickResume(1, false); };
            hide.Start();
        }

        void SelectResume(int i)
        {
            if (resumePills == null || i < 0) return;
            resumeChoice = i;
            for (int n = 0; n < resumePills.Length; n++)
            {
                bool on = n == i;
                resumePills[n].Effect = on ? new DropShadowEffect { Color = accent, BlurRadius = 22, ShadowDepth = 0, Opacity = .8 } : null;
                resumePills[n].BorderBrush = on ? accentBrush : n == 0 ? accentBrush : line;
            }
        }

        void PickResume(int i, bool byHand = true)
        {
            if (resumeBox.Visibility != Visibility.Visible) return;
            if (byHand) resumeHold = false;
            if (i == 0) SeekTo((long)(req.ResumeSec * 1000));
            DoubleAnimation fade = new DoubleAnimation(0, TimeSpan.FromMilliseconds(220)) { EasingFunction = Out };
            fade.Completed += delegate { resumeBox.Visibility = Visibility.Collapsed; };
            resumeBox.BeginAnimation(UIElement.OpacityProperty, fade);
        }

        // ------------------------------------------------------------------ keep the controls window over the video

        public void Sync()
        {
            if (ov == null || closed) return;
            if (win.WindowState == WindowState.Minimized) return;
            try
            {
                PresentationSource ps = PresentationSource.FromVisual(stage);
                if (ps == null || ps.CompositionTarget == null) return;
                Point topLeft = stage.PointToScreen(new Point(0, 0));
                Point dip = ps.CompositionTarget.TransformFromDevice.Transform(topLeft);
                ov.Left = dip.X;
                ov.Top = dip.Y;
                ov.Width = Math.Max(1, stage.ActualWidth);
                ov.Height = Math.Max(1, stage.ActualHeight);
            }
            catch (InvalidOperationException) { }
        }

        // ------------------------------------------------------------------ for automated checks

        public string Describe()
        {
            if (vlc == null) return "no player";
            uint w = 0, h = 0;
            LibVlc.libvlc_video_get_size(vlc.Mp, 0, out w, out h);
            List<KeyValuePair<int, string>> audio = TrackList(false), subs = TrackList(true);
            return "away=" + away + " place=" + Fmt.Clock(PlaceMs() / 1000.0) + " speed=" + SpeedLabel(speed) + " rate=" + LibVlc.libvlc_media_player_get_rate(vlc.Mp).ToString("0.##", CultureInfo.InvariantCulture) + " adelay=" + (LibVlc.libvlc_audio_get_delay(vlc.Mp) / 1000) + " sleep=" + SleepWords().Replace(' ', '_') +
                   " details=" + (detailsOn ? (detailsText.Text ?? "").Replace("\n", " / ") : "off") + " menu=" + (menuOpen ? (menuOpts != null ? menuKind + ":" + string.Join(",", menuOpts.ConvertAll(x => x.Label.Replace(' ', '_')).ToArray()) : "tracks") : "closed") + " paused=" + userPaused +
                   " state=" + State + " says=" + (statusNow ?? "-").Replace(' ', '_') + " time=" + Fmt.Clock(TimeMs / 1000.0) + " length=" + Fmt.Clock(length / 1000.0) + " video=" + w + "x" + h +
                   " audio=[" + string.Join(" | ", audio.ConvertAll(x => x.Key + ":" + x.Value).ToArray()) + "] now=" + CurrentTrack(false) +
                   " subs=[" + string.Join(" | ", subs.ConvertAll(x => x.Key + ":" + x.Value).ToArray()) + "] buffering=" + buffering +
                   " skip=" + (shownSeg == null ? "-" : shownSeg.Kind) + " segments=" + segs.Count + " volume=" + Vol + " vlcvol=" + (vlc == null ? -1 : LibVlc.libvlc_audio_get_volume(vlc.Mp)) + " voice=" + (voiceHud == null ? -1 : voiceHud.Children.Count) + " full=" + win.IsFull +
                   " next=" + HasNext + " subNow=" + CurrentTrack(true) + " file=" + (req.FileName ?? "-") + " drawn=" + (drawLayer == null ? -1 : drawLayer.Children.Count) + " scale=" + scaleMode + " crop=" + cropMode + " subDelay=" + (LibVlc.libvlc_video_get_spu_delay(vlc.Mp) / 1000) + " online=" + (req.OnlineSubs == null ? 0 : req.OnlineSubs.Count);
        }

        public void TestCommand(string cmd, string arg)
        {
            switch (cmd)
            {
                case "pseek": SeekTo((long)(double.Parse(arg, CultureInfo.InvariantCulture) * 1000)); break;
                case "ptoggle": Toggle(); break;
                case "presume": PickResume(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                case "pclose": Close(); break;
                case "pscale": CycleScale(); break;
                case "pcrop": CycleCrop(); break;
                case "paspect": CycleScale(); break;
                case "paudio": CycleTrack(false); break;
                case "psubs": CycleTrack(true); break;
                case "psetsub":
                case "psetaudio":
                    {
                        bool subs = cmd == "psetsub";
                        int id = int.Parse(arg, CultureInfo.InvariantCulture);
                        KeyValuePair<int, string> t = TrackList(subs).Find(x => x.Key == id);
                        SetTrack(subs, id, t.Value ?? "Off");
                        break;
                    }
                case "pmenu": ShowMenu(arg == "subs"); break;
                case "pfull": win.ToggleFullFromPlayer(); break;
                case "pshow": lastMove = DateTime.Now; ShowControls(true); break;
                case "pdraw": TestDraw(arg); break;
                case "ptalk": TalkKey(KeyInterop.KeyFromVirtualKey(TalkVk), arg == "1", false); break;   // the push-to-talk key, pressed or let go
                case "pskip": Skip(); break;
                case "pvol": SetVolume(int.Parse(arg, CultureInfo.InvariantCulture), true); break;
                case "pnext": RequestNext(); break;
                case "pauto": ToggleAutoplay(); break;
                case "phud": PostVoice("hud", true); break;
                case "pstick": if (arg == "pause") LibVlc.libvlc_media_player_set_pause(vlc.Mp, userPaused ? 0 : 1); else fakeStill = true; break;   // VLC out of step, or a picture that seems to stand still
                case "pdelay": SubDelayBy(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                case "pspeed": SetSpeed(double.Parse(arg, CultureInfo.InvariantCulture), true); break;
                case "pspeedby": SpeedBy(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                case "padelay": AudioDelayBy(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                case "psleep": if (arg == "end") SetSleep(0, true); else if (arg == "soon") { SetSleep(1, false); sleepAt = DateTime.Now.AddSeconds(4); } else SetSleep(int.Parse(arg, CultureInfo.InvariantCulture), false); break;
                case "pdetails": ToggleDetails(); break;
                case "pmore": if (arg == "speed") SpeedMenu(); else if (arg == "sleep") SleepMenu(); else if (arg == "timing") TimingMenu(); else MoreMenu(); break;
                case "ppick": MenuPick(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                case "pvopen": TestOpenVolume(); break;   // the first other person's volume, as a click on their name
                case "pvset": TestSetVolume(arg); break;  // n (0-100) or "off", as the slider or the mute button
                case "ponline": AddOnline(int.Parse(arg, CultureInfo.InvariantCulture), true); break;
                case "psnap":
                    if (vlc != null) LibVlc.libvlc_video_take_snapshot(vlc.Mp, 0, LibVlc.U8(arg), 0, 0);
                    break;
                case "puisnap":
                    {
                        root.UpdateLayout();
                        RenderTargetBitmap bmp = new RenderTargetBitmap((int)Math.Max(1, root.ActualWidth), (int)Math.Max(1, root.ActualHeight), 96, 96, PixelFormats.Pbgra32);
                        DrawingVisual dv = new DrawingVisual();
                        using (DrawingContext dc = dv.RenderOpen())
                        {
                            dc.DrawRectangle(new SolidColorBrush(Color.FromRgb(40, 52, 70)), null, new Rect(0, 0, root.ActualWidth, root.ActualHeight));
                            dc.DrawRectangle(new VisualBrush(root), null, new Rect(0, 0, root.ActualWidth, root.ActualHeight));
                        }
                        bmp.Render(dv);
                        PngBitmapEncoder enc = new PngBitmapEncoder();
                        enc.Frames.Add(BitmapFrame.Create(bmp));
                        using (FileStream fs = File.Create(arg)) enc.Save(fs);
                        break;
                    }
            }
        }
    }

    /// <summary>
    /// What you chose in the player, carried over to every video after it and kept across launches (player.json):
    /// subtitles on or off and which language, the audio (dub) language, and the volume.
    /// Tracks are matched by language, so "English subtitles" follows you from one file to the next
    /// even though each file numbers and names its tracks its own way.
    /// </summary>
    public static class PlayerPrefs
    {
        public static bool? SubsOn;              // null: never chosen, the file decides
        public static string SubLang, SubName;   // the subtitle track last picked
        public static string AudioLang, AudioName;
        public static int Volume = -1;           // -1: never changed
        public static bool Autoplay = true;      // at the end of an episode the next one starts by itself
        public static long AudioDelayMs;         // the sound moved earlier (-) or later (+), for speakers that play late
        public static string SubStyle;           // how subtitles look (JSON from Settings, see SubStyleArgs)
        public static Dictionary<string, string> Pictures = new Dictionary<string, string>();   // film or show -> "aspect|crop" picked for it
        static List<string> pictureOrder = new List<string>();   // oldest first, so the list stays short

        /// <summary>The aspect ratio and crop last picked for this film or show (null: never changed).</summary>
        public static string[] Picture(string title)
        {
            string v;
            if (string.IsNullOrEmpty(title) || !Pictures.TryGetValue(title.Trim().ToLowerInvariant(), out v)) return null;
            string[] p = v.Split('|');
            return p.Length == 2 ? p : null;
        }

        public static void SetPicture(string title, string aspect, string crop)
        {
            if (string.IsNullOrEmpty(title)) return;
            string k = title.Trim().ToLowerInvariant();
            pictureOrder.Remove(k);
            if (aspect == "Default" && crop == "Default") Pictures.Remove(k);
            else { Pictures[k] = aspect + "|" + crop; pictureOrder.Add(k); }
            while (pictureOrder.Count > 400) { Pictures.Remove(pictureOrder[0]); pictureOrder.RemoveAt(0); }
            Save();
        }

        static bool loaded;
        static string FilePath { get { return System.IO.Path.Combine(Paths.DataDir, "player.json"); } }

        public static void Load()
        {
            if (loaded) return;
            loaded = true;
            try
            {
                if (!File.Exists(FilePath)) return;
                object o = Json.Parse(File.ReadAllText(FilePath));
                object on = Json.Get(o, "subsOn");
                if (on is bool) SubsOn = (bool)on;
                SubLang = Json.S(o, "subLang");
                SubName = Json.S(o, "subName");
                AudioLang = Json.S(o, "audioLang");
                AudioName = Json.S(o, "audioName");
                if (Json.Get(o, "volume") != null) Volume = (int)Json.L(o, "volume");
                if (Json.Get(o, "autoplay") is bool) Autoplay = (bool)Json.Get(o, "autoplay");
                if (Json.Get(o, "audioDelay") != null) AudioDelayMs = Math.Max(-3000, Math.Min(3000, Json.L(o, "audioDelay")));
                SubStyle = Json.S(o, "subStyle");
                Dictionary<string, object> pics = Json.Get(o, "pictures") as Dictionary<string, object>;
                if (pics != null) foreach (KeyValuePair<string, object> kv in pics)
                    {
                        string v = kv.Value as string;
                        if (v == null || Pictures.ContainsKey(kv.Key)) continue;
                        Pictures[kv.Key] = v;
                        pictureOrder.Add(kv.Key);
                    }
            }
            catch (Exception ex) { Paths.Log("player settings: " + ex.Message); }
        }

        public static void Save()
        {
            try
            {
                Dictionary<string, object> d = new Dictionary<string, object>();
                if (SubsOn.HasValue) d["subsOn"] = SubsOn.Value;
                d["subLang"] = SubLang;
                d["subName"] = SubName;
                d["audioLang"] = AudioLang;
                d["audioName"] = AudioName;
                d["volume"] = Volume;
                d["autoplay"] = Autoplay;
                d["audioDelay"] = AudioDelayMs;
                if (SubStyle != null) d["subStyle"] = SubStyle;
                Dictionary<string, object> pics = new Dictionary<string, object>();
                foreach (string k in pictureOrder) pics[k] = Pictures[k];
                d["pictures"] = pics;
                string tmp = FilePath + ".tmp";
                File.WriteAllText(tmp, Json.Write(d));
                if (File.Exists(FilePath)) File.Replace(tmp, FilePath, null);
                else File.Move(tmp, FilePath);
            }
            catch (Exception ex) { Paths.Log("player settings: " + ex.Message); }
        }

        static readonly string[][] Languages =
        {
            new[] { "english", "en", "eng" }, new[] { "japanese", "ja", "jpn", "jap" }, new[] { "spanish", "es", "spa", "esp", "español", "espanol", "castellano" },
            new[] { "french", "fr", "fre", "fra", "français", "francais" }, new[] { "german", "de", "ger", "deu", "deutsch" }, new[] { "italian", "it", "ita", "italiano" },
            new[] { "portuguese", "pt", "por", "português", "portugues", "brazilian" }, new[] { "russian", "ru", "rus" },
            new[] { "chinese", "zh", "chi", "zho", "mandarin", "中文" }, new[] { "cantonese", "yue" }, new[] { "korean", "ko", "kor" },
            new[] { "arabic", "ar", "ara" }, new[] { "hindi", "hi", "hin" }, new[] { "turkish", "tr", "tur" }, new[] { "polish", "pl", "pol" },
            new[] { "dutch", "nl", "dut", "nld" }, new[] { "swedish", "sv", "swe" }, new[] { "norwegian", "no", "nor", "nob", "nb" },
            new[] { "danish", "da", "dan" }, new[] { "finnish", "fi", "fin" }, new[] { "greek", "el", "gre", "ell" }, new[] { "hebrew", "he", "heb" },
            new[] { "thai", "th", "tha" }, new[] { "vietnamese", "vi", "vie" }, new[] { "indonesian", "id", "ind" }, new[] { "malay", "ms", "may", "msa" },
            new[] { "czech", "cs", "cze", "ces" }, new[] { "hungarian", "hu", "hun" }, new[] { "romanian", "ro", "rum", "ron" },
            new[] { "ukrainian", "uk", "ukr" }, new[] { "persian", "fa", "per", "fas", "farsi" }, new[] { "tagalog", "tl", "tgl", "filipino", "fil" }
        };

        /// <summary>The language of a track as libVLC describes it ("Track 2 - [Japanese]", "English SDH - [English]", "eng"),
        /// as one lower-case English name; null when it doesn't say.</summary>
        public static string Lang(string desc)
        {
            if (string.IsNullOrEmpty(desc)) return null;
            System.Text.RegularExpressions.Match m = System.Text.RegularExpressions.Regex.Match(desc, @"\[([^\]]+)\]\s*$");
            string[] tries = m.Success ? new[] { m.Groups[1].Value, desc } : new[] { desc };
            foreach (string t in tries)
            {
                string s = t.Trim().ToLowerInvariant();
                foreach (string[] l in Languages)
                    foreach (string n in l)
                        if (s == n) return l[0];
                // a longer name: a language word in it ("English (Forced)", "Latin American Spanish")
                foreach (string[] l in Languages)
                    foreach (string n in l)
                        if (n.Length > 3 && System.Text.RegularExpressions.Regex.IsMatch(s, @"(^|[^\p{L}])" + System.Text.RegularExpressions.Regex.Escape(n) + @"($|[^\p{L}])")) return l[0];
            }
            return m.Success ? m.Groups[1].Value.Trim().ToLowerInvariant() : null;
        }

        static bool Has(string s, string word)
        {
            return s != null && System.Text.RegularExpressions.Regex.IsMatch(s, @"(^|[^\p{L}])" + word + @"($|[^\p{L}])", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        }

        static bool Forced(string s) { return Has(s, "forced") || Has(s, "signs") || Has(s, "songs"); }
        static bool Sdh(string s) { return Has(s, "sdh") || Has(s, "cc") || Has(s, "hearing impaired"); }

        /// <summary>The track in this file that best matches the one picked before: same language first, then the
        /// same kind (full vs forced/signs-only, plain vs SDH), then the same name. -2 when none matches.</summary>
        public static int Best(List<KeyValuePair<int, string>> tracks, string lang, string name)
        {
            int best = -2, bestScore = 0;
            foreach (KeyValuePair<int, string> t in tracks)
            {
                if (t.Key < 0) continue;
                int score;
                if (lang != null) { if (Lang(t.Value) != lang) continue; score = 10; }
                else if (name != null && t.Value == name) score = 10;
                else continue;
                if (name != null)
                {
                    if (Forced(t.Value) == Forced(name)) score += 4;
                    if (Sdh(t.Value) == Sdh(name)) score += 2;
                    if (t.Value == name) score += 1;
                }
                if (score > bestScore) { bestScore = score; best = t.Key; }
            }
            return best;
        }
    }

    /// <summary>
    /// The player's waiting sign: three thin ribbons of light wound into a ring. Each one ripples at its own
    /// pace, so they drift through each other the way the menu's waves do, while the ring turns slowly and a
    /// spark runs round the brightest one. It is drawn only while it is wanted or still fading out.
    /// </summary>
    public class RibbonRing : FrameworkElement
    {
        readonly Pen[] pens = new Pen[3];
        readonly Brush sparkFill;
        readonly System.Diagnostics.Stopwatch clock = System.Diagnostics.Stopwatch.StartNew();
        static readonly double[] Lobes = { 3, 4, 5 }, Speed = { 1.25, -0.9, 0.65 }, Amp = { 3.4, 2.6, 2.0 }, Phase = { 0, 2.1, 4.2 };
        bool hooked, wanted;

        public RibbonRing(Color accent)
        {
            Width = 76;
            Height = 76;
            IsHitTestVisible = false;
            double[] alpha = { .95, .5, .3 }, thick = { 1.9, 1.3, 1.0 };
            for (int i = 0; i < 3; i++)
            {
                Color c = i == 0 ? accent : Color.FromRgb((byte)((accent.R + 255) / 2), (byte)((accent.G + 255) / 2), (byte)((accent.B + 255) / 2));
                SolidColorBrush b = new SolidColorBrush(Color.FromArgb((byte)(alpha[i] * 255), c.R, c.G, c.B));
                b.Freeze();
                pens[i] = new Pen(b, thick[i]) { LineJoin = PenLineJoin.Round };
                pens[i].Freeze();
            }
            sparkFill = new SolidColorBrush(Colors.White);
            sparkFill.Freeze();
            Effect = new DropShadowEffect { Color = accent, BlurRadius = 16, ShadowDepth = 0, Opacity = .85 };
            Unloaded += delegate { Hook(false); };
        }

        public bool Wanted
        {
            get { return wanted; }
            set { wanted = value; if (value) Hook(true); }
        }

        void Hook(bool on)
        {
            if (on == hooked) return;
            hooked = on;
            if (on) CompositionTarget.Rendering += Frame;
            else CompositionTarget.Rendering -= Frame;
        }

        void Frame(object sender, EventArgs e)
        {
            if (!wanted && Opacity < .01) { Hook(false); return; }
            InvalidateVisual();
        }

        double Radius(int i, double a, double t, double r0)
        {
            double breathe = .65 + .35 * Math.Sin(t * 1.1 + i * 1.7);
            return r0 + Amp[i] * breathe * Math.Sin(Lobes[i] * a + Speed[i] * t * 2 + Phase[i])
                      + 1.2 * Math.Sin(2 * a - t * .8 + i);
        }

        protected override void OnRender(DrawingContext dc)
        {
            double t = clock.Elapsed.TotalSeconds;
            double cx = ActualWidth / 2, cy = ActualHeight / 2, r0 = Math.Min(cx, cy) - 10;
            double turn = t * .55;
            const int N = 128;
            for (int i = 2; i >= 0; i--)
            {
                StreamGeometry g = new StreamGeometry();
                using (StreamGeometryContext c = g.Open())
                {
                    for (int j = 0; j < N; j++)
                    {
                        double a = j * 2 * Math.PI / N;
                        double r = Radius(i, a, t, r0);
                        Point p = new Point(cx + r * Math.Cos(a + turn), cy + r * Math.Sin(a + turn));
                        if (j == 0) c.BeginFigure(p, false, true);
                        else c.LineTo(p, true, true);
                    }
                }
                g.Freeze();
                dc.DrawGeometry(null, pens[i], g);
            }
            // the spark, running ahead of the ring's own turn
            double sa = t * 2.4;
            double sr = Radius(0, sa, t, r0);
            double pulse = 2.1 + .5 * Math.Sin(t * 5);
            dc.DrawEllipse(sparkFill, null, new Point(cx + sr * Math.Cos(sa + turn), cy + sr * Math.Sin(sa + turn)), pulse, pulse);
        }
    }
}
