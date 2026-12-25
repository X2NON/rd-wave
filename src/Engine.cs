using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Threading;
using Microsoft.Win32;

namespace RdPlayer
{
    public class PlaySource
    {
        public string Name;
        public string Title;
        public long Bytes;
        public string Link;
        public string DirectUrl;
        public LocalEntry Local;
    }

    /// <summary>What a link resolved to: a direct URL and the file's exact size.</summary>
    public class Resolved
    {
        public string Url;
        public string Name;
        public long Size;
    }

    /// <summary>The seek index of one file, read once and kept for this session.</summary>
    public class ProbeState
    {
        public string Url;
        public string Name;
        public long Size;
        public MediaIndex Index;
        public string Error;
        public Task Running;
    }

    public class PartRequest
    {
        public double From;
        public double To;
        public ProbeState Probe;
    }

    public class PartPlan
    {
        public long Done;           // bytes the control file marks as done
        public long Fake;           // of those, bytes that are only skipped, not on disk
        public RangeSet Union;      // everything asked for so far; null = the whole file
        public bool NothingLeft;
    }

    /// <summary>Something the user should be told as it is (not a fault in the app).</summary>
    public class Problem : Exception
    {
        public Problem(string message) : base(message) { }
    }

    /// <summary>
    /// Everything behind RD Wave on this PC: the Real-Debrid sign-in, downloads with aria2
    /// (whole files or only part of one), the files on this PC, and playback. Runs on the UI thread;
    /// WaveServer hands requests over with <see cref="OnUi{T}"/>.
    /// </summary>
    public partial class Engine
    {
        const long BufferBytes = 200L * 1024 * 1024;

        public readonly RdClient Rd = new RdClient();
        readonly Aria2 aria = new Aria2();
        readonly Store store = new Store();
        readonly HttpClient plain = new HttpClient();
        readonly HttpClient probeHttp = new HttpClient();
        readonly List<Transfer> transfers = new List<Transfer>();
        readonly Dictionary<string, ProbeState> probes = new Dictionary<string, ProbeState>();
        readonly Dictionary<string, string> waveSkips = new Dictionary<string, string>();   // link or stream address -> intro/recap times
        readonly DispatcherTimer timer = new DispatcherTimer();
        readonly Dispatcher ui;
        DeviceCode device;
        bool polling, closing;
        int ticks;

        public WaveWindow Window;
        public string Accent = "#8fd3ff";
        public string[] Sky = { "#06122c", "#0d3478", "#02060f" };

        /// <summary>A short message for the page to show (text, whether it's bad news).</summary>
        public event Action<string, bool> Notice;
        /// <summary>Downloads or files on this PC changed.</summary>
        public event Action Changed;

        public Engine()
        {
            ui = Dispatcher.CurrentDispatcher;
            store.Load();
            plain.Timeout = TimeSpan.FromSeconds(15);
            probeHttp.Timeout = TimeSpan.FromMinutes(3);
            timer.Interval = TimeSpan.FromSeconds(1);
            timer.Tick += Tick;
        }

        public async Task Start()
        {
            if (!await aria.Start()) Paths.Log("downloader unavailable: " + aria.LastError);
            Task.Run(() => WaveServer.KeepSounds());
            Paths.Log("started RD Wave v" + App.Version + "; downloader=" + (aria.Running ? aria.ExePath : "unavailable") + "; vlc=" + (FindVlc() ?? "not found") +
                      "; signed in=" + Rd.HasAuth + "; downloads go " + SystemProxy.Describe(SystemProxy.For("https://real-debrid.com/")));
            timer.Start();
        }

        /// <summary>Runs f on the UI thread and hands back its result.</summary>
        public Task<T> OnUi<T>(Func<Task<T>> f)
        {
            if (ui.CheckAccess()) return f();
            return ui.InvokeAsync(f).Task.Unwrap();
        }

        public Task<T> OnUi<T>(Func<T> f)
        {
            if (ui.CheckAccess()) return Task.FromResult(f());
            return ui.InvokeAsync(f).Task;
        }

        void Notify(string text, bool bad)
        {
            Action<string, bool> n = Notice;
            if (n != null && !string.IsNullOrEmpty(text)) n(text, bad);
        }

        void Touch()
        {
            Action c = Changed;
            if (c != null) c();
        }

        public static string Friendly(Exception ex)
        {
            AggregateException agg = ex as AggregateException;
            if (agg != null && agg.InnerException != null) ex = agg.InnerException;
            if (ex is Problem) return ex.Message;
            RdException r = ex as RdException;
            if (r != null)
            {
                if (r.Status == 401 || r.Code == 8) return "Your Real-Debrid sign-in has expired. Connect again in Settings.";
                if (r.Status == 429 || r.Code == 5 || r.Code == 34) return "Real-Debrid is asking to slow down. Wait a minute, then try again.";
                if (r.Code == 24 || r.Code == 35 || r.Code == 7) return "Real-Debrid says this file is no longer available.";
                if (r.Code == 23) return "Your Real-Debrid traffic allowance is used up for now.";
                if (r.Code == 21) return "Real-Debrid says too many downloads are active on your account.";
                if (r.Code == 9 || r.Status == 403) return "Real-Debrid refused the request. Check that your premium is active.";
                if (r.Status >= 500) return "Real-Debrid is having trouble right now (error " + r.Status + "). Try again shortly.";
                return "Real-Debrid error: " + r.Message.Replace('_', ' ') + ".";
            }
            if (ex is HttpRequestException || ex is TaskCanceledException || ex is WebException)
                return "Couldn't reach Real-Debrid. Check your internet connection and try again.";
            return ex.Message;
        }

        // ------------------------------------------------------------------ state and settings

        public Dictionary<string, object> State()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["signedIn"] = Rd.HasAuth;
            d["player"] = store.Player;
            d["skipIntro"] = store.SkipIntro;
            d["dir"] = store.DownloadDir;
            long free = FreeBytes(Path.Combine(store.DownloadDir, "x"));
            d["free"] = free;
            d["vlc"] = FindVlc() != null;
            d["downloader"] = aria.Running;
            d["active"] = transfers.Count(t => t.State == "active");
            d["version"] = App.Version;
            return d;
        }

        public string PlayerChoice { get { return store.Player; } }

        public void SetPlayer(string p)
        {
            if (store.Player == p) return;
            store.Player = p;
            store.Save();
            Paths.Log("player set to " + p);
        }

        public void SetGameMode(bool on)
        {
            if (store.GameMode == on) return;
            store.GameMode = on;
            store.Save();
            Paths.Log("game mode " + (on ? "on" : "off"));
        }

        public void SetGentle(bool on)
        {
            if (store.Gentle == on) return;
            store.Gentle = on;
            store.Save();
            Paths.Log("gentle downloads " + (on ? "on" : "off"));
        }

        // What the built-in player is showing, and where it is (from its position reports every few seconds).
        string playPath;
        double playSec, playLen;
        DateTime playSeen;

        /// <summary>
        /// Full speed until a download is well ahead of what's playing, then a cap: a whole episode at full speed
        /// fills the internet line for half a minute, and games and calls beside RD Wave lag while it does.
        /// The cap is three times the video's own rate (at least 3 MB/s), and comes off again if playback catches up.
        /// A download nobody is watching while something else plays waits its turn at 3 MB/s.
        /// </summary>
        /// Game mode: while a game runs, every download holds to 3 MB/s, except the one playing, which gets just
        /// enough to stay ahead of the picture (one and a half times the video's rate).
        async Task Pace(Transfer t)
        {
            long cap = 0;
            string why = null;
            bool playing = Window != null && Window.IsPlaying && playLen > 60 && (DateTime.UtcNow - playSeen).TotalSeconds < 30;
            bool mine = playing && t.Total > 0 && string.Equals(playPath, t.FilePath, StringComparison.OrdinalIgnoreCase);
            if (store.Gentle && playing && t.Total > 0)
            {
                if (mine)
                {
                    double lead = (double)t.Prefix / t.Total * playLen - playSec;
                    if (lead > 300 || (t.Cap > 0 && t.CapWhy == "ahead" && lead > 120)) cap = Math.Max(3L << 20, (long)(t.Total / playLen * 3));
                }
                else cap = 3L << 20;
                if (cap > 0) why = "ahead";
            }
            string game = store.GameMode ? GameWatch.Current : null;
            if (game != null)
            {
                long g = mine ? Math.Max(3L << 20, (long)(t.Total / playLen * 1.5)) : 3L << 20;
                if (cap == 0 || g < cap) { cap = g; why = "game"; }
            }
            t.Game = why == "game" ? game : null;
            if (cap == t.Cap) return;
            try
            {
                await aria.Limit(t.Gid, cap);
                Paths.Log((cap == 0 ? "download at full speed again: "
                    : why == "game" ? "game mode: download at " + Fmt.Size(cap) + "/s while " + game + " runs: "
                    : "download gentler (" + Fmt.Size(cap) + "/s, far enough ahead): ") + t.Name);
                t.Cap = cap;
                t.CapWhy = why;
            }
            catch { }
        }

        public void SetAutoDelete(bool on)
        {
            if (store.AutoDelete == on) return;
            store.AutoDelete = on;
            store.Save();
            Paths.Log("delete after watching " + (on ? "on" : "off"));
        }

        /// <summary>A download was just watched: with the setting on, it goes (to the Recycle Bin when it fits there)
        /// once the player has let go of the file.</summary>
        async void DeleteWatched(string path)
        {
            for (int i = 0; i < 24; i++)
            {
                await Task.Delay(500);
                LocalEntry e = store.ByPath(path);
                if (e == null || !store.AutoDelete) return;
                if (Window != null && Window.Player != null && !Window.Player.IsClosed && string.Equals(Window.Player.Target, path, StringComparison.OrdinalIgnoreCase)) return;   // playing it again
                try
                {
                    await Delete(path, true);
                    Notify("Watched, so it's deleted: " + e.Name, false);
                    return;
                }
                catch (Problem) { /* still in use: try again in a moment */ }
            }
            Paths.Log("delete after watching: the file stayed in use");
        }

        [System.Runtime.InteropServices.StructLayout(System.Runtime.InteropServices.LayoutKind.Sequential, CharSet = System.Runtime.InteropServices.CharSet.Unicode, Pack = 1)]
        struct ShFileOp   // SHFILEOPSTRUCTW as the 32-bit shell has it (byte-packed); RD Wave is a 32-bit program
        {
            public IntPtr Hwnd;
            public uint Func;
            public string From;
            public string To;
            public ushort Flags;
            public int Aborted;
            public IntPtr Mappings;
            public string Title;
        }

        [System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
        static extern int SHFileOperation(ref ShFileOp op);

        /// <summary>To the Recycle Bin, without asking or showing anything. (Windows deletes outright what is too big for the bin.)</summary>
        static void Recycle(string file)
        {
            ShFileOp op = new ShFileOp();
            op.Func = 3;                                  // FO_DELETE
            op.From = file + "\0";                       // a list ended by two nulls
            op.Flags = 0x0004 | 0x0010 | 0x0040 | 0x0400; // silent, no confirmation, allow undo, no error UI
            int r = SHFileOperation(ref op);
            if (r != 0 || File.Exists(file)) throw new IOException("the file is in use (" + r + ")");
        }

        public void SetSkipIntro(bool on)
        {
            if (store.SkipIntro == on) return;
            store.SkipIntro = on;
            store.Save();
            Paths.Log("skip intro " + (on ? "on" : "off"));
        }

        public void SetTheme(string accent, string sky)
        {
            if (IsColor(accent)) Accent = accent;
            if (!string.IsNullOrEmpty(sky))
            {
                string[] s = sky.Split(',');
                if (s.Length == 3 && s.All(IsColor)) Sky = s;
            }
            if (Window != null) Window.ThemeChanged();
        }

        static bool IsColor(string c)
        {
            return c != null && System.Text.RegularExpressions.Regex.IsMatch(c, "^#[0-9a-fA-F]{6}$");
        }

        // ------------------------------------------------------------------ sign-in (the page shows it, the sign-in is kept here)

        public async Task<object> SignInStart()
        {
            device = await Rd.StartDevice();
            Paths.Log("sign-in: code issued, waiting for approval");
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["user_code"] = device.User;
            d["interval"] = device.Interval;
            d["expires_in"] = device.ExpiresIn;
            return d;
        }

        public async Task<bool> SignInPoll()
        {
            if (device == null) return false;
            bool ok = await Rd.PollDevice(device);
            if (ok)
            {
                device = null;
                Paths.Log("sign-in: approved");
            }
            return ok;
        }

        public async Task SignInToken(string token)
        {
            if (string.IsNullOrEmpty(token) || token.Trim().Length < 8) throw new Problem("Paste your API token from real-debrid.com/apitoken first.");
            try
            {
                await Rd.UseApiToken(token.Trim());
            }
            catch (RdException ex)
            {
                if (ex.Status == 401 || ex.Code == 8) throw new Problem("Real-Debrid didn't accept that token.");
                throw;
            }
            Paths.Log("sign-in: API token accepted and saved");
        }

        public void SignOut()
        {
            Rd.SignOut();
            device = null;
            Paths.Log("signed out");
        }

        // ------------------------------------------------------------------ from the page: play, download, stream

        string Skips(string key)
        {
            if (string.IsNullOrEmpty(key)) return null;
            lock (waveSkips) { string s; return waveSkips.TryGetValue(key, out s) ? s : null; }
        }

        readonly Dictionary<string, double> resumeHints = new Dictionary<string, double>();

        /// <summary>Where to offer to pick up a link the page is about to play (from the Stremio account).</summary>
        public void RememberResume(string key, double sec)
        {
            if (string.IsNullOrEmpty(key) || sec <= 0) return;
            lock (resumeHints) resumeHints[key] = sec;
        }

        double Resume(string key)
        {
            if (string.IsNullOrEmpty(key)) return 0;
            lock (resumeHints) { double s; return resumeHints.TryGetValue(key, out s) ? s : 0; }
        }

        readonly Dictionary<string, string> labels = new Dictionary<string, string>();

        /// <summary>The page's line for the player under the title ("S1 · E8 · The Name"), by link.</summary>
        public void RememberLabel(string key, string label)
        {
            if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(label)) return;
            lock (labels) labels[key] = label;
        }

        string Label(string key)
        {
            if (string.IsNullOrEmpty(key)) return null;
            lock (labels) { string s; return labels.TryGetValue(key, out s) ? s : null; }
        }

        readonly Dictionary<string, string> onlineSubs = new Dictionary<string, string>();

        /// <summary>The page's list of subtitles from the internet for a video (JSON), by link.</summary>
        public void RememberSubs(string key, string json)
        {
            if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(json) || json == "[]") return;
            lock (onlineSubs) onlineSubs[key] = json;
        }

        string SubsFor(string key)
        {
            if (string.IsNullOrEmpty(key)) return null;
            lock (onlineSubs) { string s; return onlineSubs.TryGetValue(key, out s) ? s : null; }
        }

        public void RememberSkips(string key, string skips)
        {
            if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(skips)) return;
            lock (waveSkips) waveSkips[key] = skips;
        }

        /// <summary>Downloads a Real-Debrid file to this PC (all of it, or from-to), and plays it once the start is in if asked.</summary>
        public async Task<string> Fetch(string link, string name, string title, long size, bool play, string from, string to)
        {
            if (string.IsNullOrEmpty(link)) throw new Problem("There's no link to download.");
            PlaySource src = new PlaySource();
            src.Link = link;
            src.Name = string.IsNullOrEmpty(name) ? "video" : name;
            src.Title = title;
            src.Bytes = size;
            PartRequest part = null;
            if (!string.IsNullOrEmpty(from) || !string.IsNullOrEmpty(to))
            {
                ProbeState st = await GetProbe(src);
                if (st.Index == null) throw new Problem(st.Error ?? "Couldn't read this file's length.");
                part = MakePart(st, from, to);
            }
            Paths.Log("RD Wave asked to " + (play ? "play " : "download ") + src.Name + (part != null ? " (" + Fmt.Clock(part.From) + "–" + Fmt.Clock(part.To) + ")" : ""));
            return await Get(src, part, play);
        }

        /// <summary>The file's length and how big a part of it is, for "only part of it".</summary>
        public async Task<object> Probe(string link, string name, long size, string from, string to)
        {
            PlaySource src = new PlaySource();
            src.Link = link;
            src.Name = name;
            src.Bytes = size;
            ProbeState st = await GetProbe(src);
            if (st.Index == null) throw new Problem(st.Error ?? "Couldn't read this file's length.");
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["duration"] = st.Index.Duration;
            d["durationText"] = Fmt.Clock(st.Index.Duration);
            d["size"] = st.Size;
            d["exact"] = st.Index.Exact;
            if (!string.IsNullOrEmpty(from) || !string.IsNullOrEmpty(to))
            {
                string problem;
                PartRequest req;
                if (TryPart(st, from, to, out req, out problem))
                {
                    long est = st.Index.Estimate(req.From, req.To);
                    d["estimate"] = est;
                    d["note"] = "About " + Fmt.Size(est) + " of " + Fmt.Size(st.Size) + "." + (st.Index.Exact ? "" : " The file has no seek index, so a little extra is fetched at each end.");
                }
                else d["problem"] = problem;
            }
            return d;
        }

        PartRequest MakePart(ProbeState st, string from, string to)
        {
            PartRequest req;
            string problem;
            if (!TryPart(st, from, to, out req, out problem)) throw new Problem(problem);
            return req;
        }

        static bool TryPart(ProbeState st, string from, string to, out PartRequest req, out string problem)
        {
            req = null;
            problem = null;
            double dur = st.Index.Duration;
            string ft = (from ?? "").Trim(), tt = (to ?? "").Trim();
            double f = 0, t = dur;
            if (ft.Length > 0 && !Fmt.TryParseClock(ft, dur, out f)) problem = "Type the start as hours:minutes:seconds, like 1:12:00.";
            else if (tt.Length > 0 && !Fmt.TryParseClock(tt, dur, out t)) problem = "Type the end as hours:minutes:seconds, like 2:05:00.";
            else if (f >= dur) problem = "That start is past the end. It runs " + Fmt.Clock(dur) + ".";
            else if (t <= f) problem = "The end has to come after the start.";
            else if (Math.Min(t, dur) - f < 5) problem = "Pick at least a few seconds.";
            if (problem != null) return false;
            req = new PartRequest();
            req.From = f;
            req.To = Math.Min(t, dur);
            req.Probe = st;
            return true;
        }

        /// <summary>A source that is already a direct link: play it without saving anything.</summary>
        public string Stream(string url, string title, string fileName, bool episode)
        {
            if (!IsHttpUrl(url)) throw new Problem("That isn't a link that can be played.");
            OpenPlayer(url, 0, 0, title, fileName, episode);
            return null;
        }

        // ------------------------------------------------------------------ downloads and files on this PC

        public object Downloads()
        {
            Prune();
            List<object> items = new List<object>();
            foreach (LocalEntry e in store.Library.OrderByDescending(x => x.Added))
            {
                Transfer t = FindTransfer(e.FilePath);
                bool active = t != null && t.State == "active";
                long want = e.WantedBytes;
                long fake = e.Bytes - want;
                long have = active ? Math.Max(e.RealDone, t.Done - fake) : e.RealDone;   // the downloader reports 0 for a moment after a resume
                if (e.Complete) have = want;
                string state = active ? "downloading" : e.Complete ? "done" : t != null && t.State == "error" ? "error" : "paused";
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["path"] = e.FilePath;
                d["name"] = e.Name;
                d["title"] = e.Title;
                d["link"] = e.Link;
                d["bytes"] = e.Bytes;
                d["want"] = want;
                d["have"] = have;
                d["pct"] = want > 0 ? Math.Min(100.0, have * 100.0 / want) : 0;
                d["state"] = state;
                d["speed"] = active ? t.Speed : 0;
                d["game"] = active ? t.Game : null;
                d["eta"] = active && t.Speed > 0 ? (t.Total - t.Done) / t.Speed : -1;
                d["part"] = e.Wanted == null ? null : e.PartsText(true);
                d["message"] = t != null && t.State == "error" ? t.Message : null;
                d["media"] = Fmt.IsMedia(e.Name);
                d["waiting"] = active && t.AutoPlay && !t.Opened;
                d["ready"] = e.Complete || (active && (t.Opened || BufferReady(t)) && t.Span == null);
                d["resume"] = e.ResumeSec;
                d["canResume"] = !e.Complete && !active && !string.IsNullOrEmpty(e.Link);
                d["added"] = (long)(e.Added.ToUniversalTime() - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
                items.Add(d);
            }
            Dictionary<string, object> r = new Dictionary<string, object>();
            r["items"] = items;
            r["dir"] = store.DownloadDir;
            r["free"] = FreeBytes(Path.Combine(store.DownloadDir, "x"));
            r["downloader"] = aria.Running;
            return r;
        }

        LocalEntry Entry(string path)
        {
            LocalEntry e = store.ByPath(path ?? "");
            if (e == null) throw new Problem("That file isn't in your downloads any more.");
            return e;
        }

        public async Task<string> Pause(string path)
        {
            Transfer t = FindTransfer(path ?? "");
            if (t == null || t.State != "active") return null;
            t.State = "stopped";
            t.Speed = 0;
            try { await aria.Remove(t.Gid); }
            catch (Exception ex) { Paths.Log("stop: " + ex.Message); }
            SaveProgress(t);
            transfers.Remove(t);
            Touch();
            return "Paused. What's downloaded so far is kept.";
        }

        public async Task<string> Resume(string path, bool play)
        {
            LocalEntry e = Entry(path);
            if (string.IsNullOrEmpty(e.Link)) throw new Problem("Real-Debrid no longer has a link for this file, so it can't be resumed.");
            PlaySource src = new PlaySource();
            src.Local = e;
            src.Name = e.Name;
            src.Title = e.Title;
            src.Bytes = e.Bytes;
            src.Link = e.Link;
            return await Get(src, null, play);
        }

        /// <summary>Plays a file from the downloads list: now if it's here, or once enough of it is.</summary>
        public async Task<string> PlayLocal(string path)
        {
            LocalEntry e = Entry(path);
            if (!Fmt.IsMedia(e.Name)) throw new Problem("This isn't a video file, so it can't be played here. Use Show in folder.");
            if (e.Complete && File.Exists(e.FilePath))
            {
                OpenPlayer(e.FilePath, e.FirstStart, 0, e.Title);
                return null;
            }
            Transfer t = FindTransfer(e.FilePath);
            if (t != null && t.State == "active")
            {
                t.AutoPlay = true;
                if (t.Opened || BufferReady(t))
                {
                    t.Opened = true;
                    OpenPlayer(t.FilePath, t.StartSec, t.StopSec, e.Title);
                    return null;
                }
                Touch();
                return "It starts playing once the beginning has downloaded.";
            }
            return await Resume(path, true);
        }

        public Task<string> Delete(string path) { return Delete(path, false); }

        async Task<string> Delete(string path, bool recycle)
        {
            LocalEntry e = Entry(path);
            Transfer t = FindTransfer(e.FilePath);
            if (t != null)
            {
                if (t.State == "active")
                {
                    t.State = "stopped";
                    try { await aria.Remove(t.Gid); }
                    catch { }
                    await Task.Delay(500);   // let aria2 let go of the file
                }
                transfers.Remove(t);
            }
            if (Window != null) Window.ClosePlayerFor(e.FilePath);
            try
            {
                if (File.Exists(e.FilePath)) { if (recycle) Recycle(e.FilePath); else File.Delete(e.FilePath); }
                if (File.Exists(e.FilePath + ".aria2")) File.Delete(e.FilePath + ".aria2");
            }
            catch (Exception ex)
            {
                throw new Problem("Couldn't delete it. If it's open in VLC, close VLC first. (" + ex.Message + ")");
            }
            store.Library.Remove(e);
            store.Save();
            Touch();
            Paths.Log("deleted a file from this PC");
            return "Deleted " + e.Name + " from this PC.";
        }

        public void Reveal(string path)
        {
            LocalEntry e = Entry(path);
            if (File.Exists(e.FilePath)) Process.Start("explorer.exe", "/select,\"" + e.FilePath + "\"");
            else OpenDir();
        }

        public void OpenDir()
        {
            Directory.CreateDirectory(store.DownloadDir);
            Process.Start(new ProcessStartInfo(store.DownloadDir) { UseShellExecute = true });
        }

        /// <summary>Asks where downloads go. Returns the folder, or null if the user cancelled.</summary>
        public string ChangeDir()
        {
            if (Paths.TestMode && Environment.GetEnvironmentVariable("RDPLAYER_TEST_DIR") != null)
            {
                store.DownloadDir = Environment.GetEnvironmentVariable("RDPLAYER_TEST_DIR");
                store.Save();
                return store.DownloadDir;
            }
            using (System.Windows.Forms.FolderBrowserDialog dlg = new System.Windows.Forms.FolderBrowserDialog())
            {
                dlg.Description = "Where should RD Wave save downloads?";
                dlg.SelectedPath = store.DownloadDir;
                System.Windows.Forms.IWin32Window owner = Window != null ? new Win32Owner(Window) : null;
                if (dlg.ShowDialog(owner) != System.Windows.Forms.DialogResult.OK) return null;
                store.DownloadDir = dlg.SelectedPath;
                store.Save();
                Paths.Log("download folder changed");
                Touch();
                return store.DownloadDir;
            }
        }

        class Win32Owner : System.Windows.Forms.IWin32Window
        {
            readonly IntPtr h;
            public Win32Owner(Window w) { h = new System.Windows.Interop.WindowInteropHelper(w).Handle; }
            public IntPtr Handle { get { return h; } }
        }

        public bool HasActive
        {
            get { return transfers.Any(t => t.State == "active"); }
        }

        /// <summary>Forget files that are gone from disk.</summary>
        void Prune()
        {
            bool pruned = false;
            for (int n = store.Library.Count - 1; n >= 0; n--)
            {
                LocalEntry e = store.Library[n];
                bool exists;
                try { exists = File.Exists(e.FilePath); }
                catch { exists = false; }
                bool driveThere;
                try { driveThere = Directory.Exists(Path.GetPathRoot(e.FilePath)); }
                catch { driveThere = false; }
                if (driveThere && !exists && FindTransfer(e.FilePath) == null)
                {
                    store.Library.RemoveAt(n);
                    pruned = true;
                }
            }
            if (pruned) store.Save();
        }

        // ------------------------------------------------------------------ the download itself

        async Task<ProbeState> GetProbe(PlaySource src)
        {
            string key = KeyOf(src);
            if (key == null) throw new Problem("There's no link for this file.");
            ProbeState st;
            if (probes.TryGetValue(key, out st))
            {
                if (st.Running != null) await st.Running;
                if (st.Index != null || st.Error != null) return st;
            }
            st = new ProbeState();
            probes[key] = st;
            TaskCompletionSource<bool> done = new TaskCompletionSource<bool>();
            st.Running = done.Task;
            try
            {
                Resolved link = await ResolveLink(src);
                st.Url = link.Url;
                st.Name = link.Name;
                st.Size = link.Size;
                st.Index = await MediaIndex.Probe(probeHttp, link.Url, link.Size);
                Paths.Log("read index of " + link.Name + ": " + st.Index.Kind + ", " + Fmt.Clock(st.Index.Duration) + ", " +
                          (st.Index.Kind == "ts" ? "clock search" : st.Index.Exact ? st.Index.Points + " seek points" : "no seek index, estimating") +
                          ", header/index " + Fmt.Size(st.Index.Meta.Total));
            }
            catch (NotSupportedException ex)
            {
                Paths.Log("index: not supported (" + ex.Message + ")");
                st.Error = "Picking a time range works for MKV, MP4 and TS/M2TS videos. This file can only be downloaded whole.";
            }
            catch (Exception ex)
            {
                Paths.Log("index: " + ex);
                st.Error = Friendly(ex);
                probes.Remove(key);   // let the next try start over
            }
            finally
            {
                st.Running = null;
                done.SetResult(true);
            }
            return st;
        }

        static string KeyOf(PlaySource s)
        {
            if (s == null) return null;
            if (!string.IsNullOrEmpty(s.Link)) return s.Link;
            if (!string.IsNullOrEmpty(s.DirectUrl)) return s.DirectUrl;
            return null;
        }

        async Task<Resolved> ResolveLink(PlaySource src)
        {
            Resolved r = new Resolved();
            r.Name = src.Name;
            r.Size = src.Bytes;
            if (IsHttpUrl(src.DirectUrl))
            {
                long len = await HeadLength(src.DirectUrl);
                if (len > 0)
                {
                    r.Url = src.DirectUrl;
                    r.Size = len;
                    return r;
                }
            }
            if (string.IsNullOrEmpty(src.Link)) throw new Problem("Real-Debrid no longer has a working link for this file.");
            object u = await Rd.Unrestrict(src.Link);
            r.Url = Json.S(u, "download");
            string fn = Json.S(u, "filename");
            if (!string.IsNullOrEmpty(fn)) r.Name = fn;
            long fs = Json.L(u, "filesize");
            if (fs > 0) r.Size = fs;
            if (!IsHttpUrl(r.Url)) throw new Problem("Real-Debrid returned a link this app can't use.");
            long exact = await HeadLength(r.Url);
            if (exact > 0) r.Size = exact;
            return r;
        }

        /// <summary>
        /// Gets a file onto this PC with aria2, or plays it straight away if it's already here.
        /// Returns what to tell the user (null when the player opened).
        /// </summary>
        readonly HashSet<string> starting = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        async Task<string> Get(PlaySource src, PartRequest part, bool autoPlay)
        {
            string k = KeyOf(src) ?? (src != null && src.Local != null ? src.Local.FilePath : null);
            if (k == null) return await GetOnce(src, part, autoPlay);
            if (part != null) k += "|" + part.From.ToString("0", CultureInfo.InvariantCulture) + "-" + part.To.ToString("0", CultureInfo.InvariantCulture);
            if (!starting.Add(k)) return "It's already starting.";
            try { return await GetOnce(src, part, autoPlay); }
            finally { starting.Remove(k); }
        }

        async Task<string> GetOnce(PlaySource src, PartRequest part, bool autoPlay)
        {
            double start = part != null ? part.From : 0;
            double stop = part != null && part.To < part.Probe.Index.Duration - 1 ? part.To : 0;
            string span = part != null ? Fmt.Clock(part.From) + "–" + Fmt.Clock(part.To) : null;

            // Already here, or already on its way?
            LocalEntry known = src.Local ?? store.ByLink(src.Link);
            if (known != null && File.Exists(known.FilePath))
            {
                if (!string.IsNullOrEmpty(src.Title) && known.Title != src.Title) { known.Title = src.Title; store.Save(); }
                bool covered = part == null
                    ? known.Wanted == null || src.Local != null
                    : known.Wanted == null || known.PartsCover(part.From, part.To);
                if (known.Complete && covered)
                {
                    if (!autoPlay) return "It's already on this PC.";
                    OpenPlayer(known.FilePath, part != null ? start : known.FirstStart, stop, known.Title);
                    return null;
                }
                string joined = JoinRunning(known.FilePath, part, part == null && src.Local == null, autoPlay);
                if (joined != null) return joined;
            }

            Resolved link = null;
            if (part != null && part.Probe.Url != null && await HeadLength(part.Probe.Url) == part.Probe.Size)
            {
                link = new Resolved();
                link.Url = part.Probe.Url;
                link.Name = part.Probe.Name;
                link.Size = part.Probe.Size;
            }
            if (link == null) link = await ResolveLink(src);

            if (!aria.Running && !await aria.Start()) throw new Problem("The downloader couldn't start. " + aria.LastError);

            string path = src.Local != null ? src.Local.FilePath : ResolveLocalPath(link.Name, link.Size);
            LocalEntry entry = store.ByPath(path);
            bool exists = File.Exists(path);
            bool control = File.Exists(path + ".aria2");
            bool media = Fmt.IsMedia(link.Name);

            // A whole finished copy is already here.
            if (exists && !control && (entry == null ? new FileInfo(path).Length == link.Size : entry.Complete && entry.Wanted == null))
            {
                if (entry == null)
                {
                    entry = new LocalEntry();
                    entry.Added = DateTime.Now;
                    store.Library.Add(entry);
                }
                entry.FilePath = path;
                entry.Name = Path.GetFileName(path);
                entry.Bytes = link.Size;
                entry.Done = link.Size;
                entry.Complete = true;
                entry.Wanted = null;
                entry.Parts.Clear();
                if (!string.IsNullOrEmpty(src.Link)) entry.Link = src.Link;
                if (!string.IsNullOrEmpty(src.Title)) entry.Title = src.Title;
                store.Save();
                Touch();
                if (!autoPlay || !media) return "It's already on this PC.";
                OpenPlayer(path, start, stop, entry.Title);
                return null;
            }
            string again = JoinRunning(path, part, part == null && src.Local == null, autoPlay);
            if (again != null) return again;

            bool rangeMode = part != null || (entry != null && entry.Wanted != null);
            bool whole = part == null && src.Local == null;
            Transfer t = new Transfer();
            if (!rangeMode)
            {
                if (exists && !control)
                {
                    // A partial file without aria2's progress record can't be resumed safely.
                    File.Delete(path);
                    exists = false;
                }
                if (!exists) CheckRoom(path, link.Size);
            }
            else
            {
                RangeSet spanBytes = null;
                if (part != null)
                {
                    long[] sp = await part.Probe.Index.Span(part.From, part.To);
                    spanBytes = new RangeSet();
                    spanBytes.Add(sp[0], sp[1]);
                    Paths.Log("part " + span + " of " + link.Name + " is bytes " + sp[0] + "-" + sp[1] + " of " + link.Size);
                }
                PartPlan plan = await PrepareRanges(path, entry, link.Url, link.Size, spanBytes,
                    part != null ? part.Probe.Index.Meta : null, whole);
                if (entry == null)
                {
                    entry = new LocalEntry();
                    entry.Added = DateTime.Now;
                    store.Library.Add(entry);
                }
                entry.FilePath = path;
                entry.Name = Path.GetFileName(path);
                entry.Bytes = link.Size;
                if (!string.IsNullOrEmpty(src.Link)) entry.Link = src.Link;
                if (!string.IsNullOrEmpty(src.Title)) entry.Title = src.Title;
                entry.Wanted = plan.Union;
                if (plan.Union == null) entry.Parts.Clear();
                else if (part != null && !entry.PartsCover(part.From, part.To)) entry.Parts.Add(new double[] { part.From, part.To });
                entry.Done = plan.Done;
                if (part == null && entry.Wanted != null)
                {
                    start = entry.FirstStart;
                    span = entry.PartsText(true);
                }
                if (entry.Wanted == null) span = null;
                if (plan.NothingLeft)
                {
                    entry.Complete = true;
                    store.Save();
                    Touch();
                    if (!autoPlay || !media) return "It's already on this PC.";
                    OpenPlayer(path, start, stop, entry.Title);
                    return null;
                }
                entry.Complete = false;
                t.Base = plan.Done;
                t.ReadyAt = plan.Done + Math.Min(BufferBytes, link.Size - plan.Done);
                store.Save();
            }

            string dir = Path.GetDirectoryName(path);
            Directory.CreateDirectory(dir);
            string downloadUrl = link.Url;
            string proxy = await Task.Run(() => SystemProxy.For(downloadUrl));
            t.ForRoom = roomFetch;
            t.Gid = await aria.AddUri(link.Url, dir, Path.GetFileName(path), proxy, t.ForRoom ? "4M" : null);
            t.Name = Path.GetFileName(path);
            t.FilePath = path;
            t.Link = src.Link;
            t.AutoPlay = autoPlay && media;
            t.Total = link.Size;
            t.StartSec = start;
            t.StopSec = stop;
            t.Span = span;
            transfers.RemoveAll(x => SamePath(x.FilePath, path));
            transfers.Insert(0, t);

            if (!rangeMode)
            {
                if (entry == null)
                {
                    entry = new LocalEntry();
                    entry.Added = DateTime.Now;
                    store.Library.Add(entry);
                }
                entry.FilePath = path;
                entry.Name = Path.GetFileName(path);
                entry.Bytes = link.Size;
                entry.Complete = false;
                entry.Wanted = null;
                entry.Parts.Clear();
                if (!string.IsNullOrEmpty(src.Link)) entry.Link = src.Link;
                if (!string.IsNullOrEmpty(src.Title)) entry.Title = src.Title;
            }
            store.Save();
            Touch();
            Paths.Log("download started: " + t.Name + " (" + (span == null ? "" : span + ", ") + Fmt.Size(link.Size - t.Base) + " to fetch, " +
                      SystemProxy.Describe(proxy) + ")");
            if (t.AutoPlay) return span != null ? "Downloading " + span + ". It starts playing in a moment." : "Downloading. It starts playing in a moment.";
            if (autoPlay && !media) return "This isn't a video file, so it's only being downloaded.";
            return span != null ? "Downloading " + span + " to this PC." : "Downloading to this PC.";
        }

        void CheckRoom(string path, long need)
        {
            long free = FreeBytes(path);
            if (free < 0 || need <= 0 || free >= need + 300L * 1024 * 1024) return;
            throw new Problem("There isn't enough free space. It needs " + Fmt.Size(need) + " and this drive has " + Fmt.Size(free) +
                              " free. Delete something in Downloads, or choose another download folder.");
        }

        /// <summary>
        /// Gets the file ready for aria2 to fetch only what's wanted: creates it (sparse) if
        /// needed, downloads the header and seek index directly, and writes aria2's control
        /// file with everything else marked as already done.
        /// </summary>
        async Task<PartPlan> PrepareRanges(string path, LocalEntry entry, string url, long size, RangeSet span, RangeSet meta, bool whole)
        {
            const long P = ControlFile.PieceLength;
            string ctl = path + ".aria2";
            bool exists = File.Exists(path);
            RangeSet oldWanted = entry != null ? entry.Wanted : null;

            // What is really on disk already.
            RangeSet real = null;
            if (exists && new FileInfo(path).Length == size)
            {
                if (File.Exists(ctl))
                {
                    real = ControlFile.ReadDone(ctl, size);
                    if (real != null && oldWanted != null) real = real.Intersect(oldWanted, size);
                }
                else if (entry == null) real = RangeSet.All(size);
                else if (entry.Complete) real = oldWanted == null ? RangeSet.All(size) : oldWanted.Clone();
            }
            if (real == null)
            {
                try
                {
                    if (File.Exists(ctl)) File.Delete(ctl);
                    if (File.Exists(path)) File.Delete(path);
                }
                catch (IOException)
                {
                    throw new Problem("The old copy of this file is in use. Close the player and try again.");
                }
                exists = false;
                real = new RangeSet();
                oldWanted = null;
            }

            RangeSet union;
            if (whole) union = null;
            else if (span == null) union = oldWanted;
            else union = (oldWanted ?? real).Union(span.Union(meta).AlignOut(P, size));
            if (union != null && union.Total >= size) union = null;

            if (!exists)
            {
                CheckRoom(path, union == null ? size : union.Total);
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                PartFile.CreateSparse(path, size);
            }

            if (span != null && meta != null)
            {
                RangeSet fetch = meta.AlignOut(P, size).Subtract(real, size);
                if (fetch.Total > 0)
                {
                    await PartFile.Fetch(probeHttp, url, path, fetch);
                    real = real.Union(fetch);
                }
            }

            PartPlan plan = new PartPlan();
            plan.Union = union;
            plan.Fake = union == null ? 0 : size - union.Total;
            RangeSet done = union == null ? real : real.Union(union.Complement(size));
            plan.Done = done.Total;
            if (plan.Done >= size)
            {
                plan.NothingLeft = true;
                try { if (File.Exists(ctl)) File.Delete(ctl); }
                catch { }
                return plan;
            }
            ControlFile.Write(ctl, size, done);
            Paths.Log("prepared " + Path.GetFileName(path) + ": " + Fmt.Size(size - plan.Done) + " to fetch, " +
                      Fmt.Size(real.Total) + " already here" + (union == null ? "" : ", " + Fmt.Size(plan.Fake) + " skipped"));
            return plan;
        }

        /// <summary>If this file is already downloading, just make sure it plays when asked. Null if it isn't.</summary>
        string JoinRunning(string path, PartRequest part, bool wantWhole, bool autoPlay)
        {
            Transfer t = FindTransfer(path);
            if (t == null || t.State != "active") return null;
            if (part != null && !(t.Span != null && t.StartSec <= part.From + 1 && (t.StopSec == 0 || t.StopSec >= part.To - 1)))
                throw new Problem(t.Span == null
                    ? "The whole file is already downloading. Pause it in Downloads first if you only want part of it."
                    : "Another part of this file (" + t.Span + ") is downloading. Wait for it to finish, or pause it first.");
            if (part == null && wantWhole && t.Span != null)
                throw new Problem("Only " + t.Span + " of this file is downloading. Pause it in Downloads first if you want the whole file.");
            if (!autoPlay) return "It's already downloading.";
            t.AutoPlay = true;
            if (t.Opened || BufferReady(t))
            {
                t.Opened = true;
                OpenPlayer(t.FilePath, t.StartSec, t.StopSec, EntryTitle(t.FilePath));
                return "";
            }
            Touch();
            return "It's still downloading the start. It plays by itself in a moment.";
        }

        static bool BufferReady(Transfer t)
        {
            long target = t.ReadyAt > 0 ? t.ReadyAt : Math.Min(t.Total, BufferBytes);
            return t.Total > 0 && t.Done >= target;
        }

        static bool SamePath(string a, string b)
        {
            return string.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>The finished stretches of a file, [from, to), from aria2's piece bitfield (hex, first piece first).</summary>
        static List<long[]> PieceRanges(string hex, long pieceLen, long total)
        {
            List<long[]> r = new List<long[]>();
            if (string.IsNullOrEmpty(hex) || pieceLen <= 0 || total <= 0) return r;
            long n = 0, start = -1;
            foreach (char ch in hex)
            {
                int v = Convert.ToInt32(ch.ToString(), 16);
                for (int b = 3; b >= 0; b--, n++)
                {
                    bool have = ((v >> b) & 1) == 1 && n * pieceLen < total;
                    if (have && start < 0) start = n * pieceLen;
                    else if (!have && start >= 0) { r.Add(new long[] { start, Math.Min(total, n * pieceLen) }); start = -1; }
                }
            }
            if (start >= 0) r.Add(new long[] { start, Math.Min(total, n * pieceLen) });
            return r;
        }

        Transfer FindTransfer(string path)
        {
            foreach (Transfer t in transfers)
                if (SamePath(t.FilePath, path)) return t;
            return null;
        }

        string EntryTitle(string path)
        {
            LocalEntry e = store.ByPath(path);
            return e != null ? e.Title : null;
        }

        static bool IsHttpUrl(string url)
        {
            Uri u;
            return !string.IsNullOrEmpty(url) && url.IndexOf('"') < 0 &&
                   Uri.TryCreate(url, UriKind.Absolute, out u) &&
                   (u.Scheme == Uri.UriSchemeHttp || u.Scheme == Uri.UriSchemeHttps);
        }

        async Task<long> HeadLength(string url)
        {
            try
            {
                HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Head, url);
                using (HttpResponseMessage resp = await plain.SendAsync(req, HttpCompletionOption.ResponseHeadersRead))
                {
                    if (!resp.IsSuccessStatusCode) return -1;
                    long? len = resp.Content.Headers.ContentLength;
                    return len.HasValue && len.Value > 0 ? len.Value : -1;
                }
            }
            catch
            {
                return -1;
            }
        }

        /// <summary>
        /// The file's place in the download folder. Reuses the name when what's there is this
        /// same file (finished or resumable); otherwise picks "name (2).ext" so nothing is overwritten.
        /// </summary>
        string ResolveLocalPath(string name, long size)
        {
            string safe = Fmt.SafeFileName(name);
            string stem = Path.GetFileNameWithoutExtension(safe);
            string ext = Path.GetExtension(safe);
            for (int n = 1; n < 100; n++)
            {
                string candidate = Path.Combine(store.DownloadDir, n == 1 ? safe : stem + " (" + n + ")" + ext);
                if (!File.Exists(candidate)) return candidate;
                LocalEntry e = store.ByPath(candidate);
                if (e != null ? e.Bytes == size : new FileInfo(candidate).Length == size) return candidate;
            }
            return Path.Combine(store.DownloadDir, Guid.NewGuid().ToString("N").Substring(0, 8) + " " + safe);
        }

        static long FreeBytes(string path)
        {
            try
            {
                return new DriveInfo(Path.GetPathRoot(Path.GetFullPath(path))).AvailableFreeSpace;
            }
            catch
            {
                return -1;   // network share, etc.
            }
        }

        // ------------------------------------------------------------------ playing

        public string FindVlc()
        {
            List<string> c = new List<string>();
            if (!string.IsNullOrEmpty(store.VlcPath)) c.Add(store.VlcPath);
            c.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"VideoLAN\VLC\vlc.exe"));
            // the 32-bit VLC the setup brings along, for a PC with none (or only the 64-bit one, which this 32-bit app can't load)
            c.Add(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"vlc\vlc.exe"));
            c.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"VideoLAN\VLC\vlc.exe"));
            foreach (RegistryView view in new RegistryView[] { RegistryView.Registry64, RegistryView.Registry32 })
            {
                try
                {
                    using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, view))
                    using (RegistryKey key = root.OpenSubKey(@"SOFTWARE\VideoLAN\VLC"))
                    {
                        string dir = key == null ? null : key.GetValue("InstallDir") as string;
                        if (!string.IsNullOrEmpty(dir)) c.Add(Path.Combine(dir, "vlc.exe"));
                    }
                }
                catch { }
            }
            c.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"vlc 4\VLC\vlc.exe"));
            foreach (string p in c)
            {
                try { if (File.Exists(p)) return p; }
                catch { }
            }
            return null;
        }

        /// <summary>Plays in RD Wave's own player (libVLC from the installed VLC), or in VLC itself if that's chosen or unavailable.</summary>
        public void OpenPlayer(string target, double startSec, double stopSec, string title, string fileName = null, bool episode = false)
        {
            bool isUrl = IsHttpUrl(target);
            string testPlayer = Environment.GetEnvironmentVariable("RDPLAYER_TEST_PLAYER");
            if (store.Player != "vlc" && Window != null && (Environment.GetEnvironmentVariable("RDPLAYER_NO_VLC") != "1" || !string.IsNullOrEmpty(testPlayer)))
            {
                string exe = FindVlc();
                if (exe != null && LibVlc.Load(Path.GetDirectoryName(exe)))
                {
                    try
                    {
                        OpenBuiltIn(target, startSec, stopSec, title, isUrl, fileName, episode);
                        return;
                    }
                    catch (Exception ex)
                    {
                        Paths.Log("built-in player failed, using VLC instead: " + ex.Message);
                    }
                }
                else Paths.Log("built-in player unavailable: " + (exe == null ? "VLC isn't installed" : LibVlc.Error));
            }
            string times = "";
            if (startSec >= 1) times += "--start-time=" + Math.Floor(startSec).ToString(CultureInfo.InvariantCulture) + " ";
            if (stopSec >= 1) times += "--stop-time=" + Math.Ceiling(stopSec).ToString(CultureInfo.InvariantCulture) + " ";
            string shown = times + (isUrl ? "<stream link>" : target);
            if (Environment.GetEnvironmentVariable("RDPLAYER_NO_VLC") == "1")
            {
                Paths.Log("VLC (skipped in test): " + shown);
                return;
            }
            string vlc = FindVlc();
            if (vlc == null) throw new Problem("VLC media player isn't installed on this PC. RD Wave's player uses it; install VLC, then try again.");
            if (target.IndexOf('"') >= 0) throw new Problem("That file name can't be passed to VLC.");
            ProcessStartInfo psi = new ProcessStartInfo(vlc, times + "\"" + target + "\"");
            psi.UseShellExecute = false;
            Process.Start(psi);
            Paths.Log("VLC opened: " + shown);
        }

        void OpenBuiltIn(string target, double startSec, double stopSec, string title, bool isUrl, string fileName, bool episode)
        {
            PlayRequest r = new PlayRequest();
            r.Target = target;
            if (isUrl && !target.StartsWith("http://127.0.0.1:", StringComparison.Ordinal))   // not a torrent served here
            {
                // Through the relay: helper connections when one is slow (see Relay).
                try { r.Target = Relay.Get().Wrap(target); }
                catch (Exception ex) { Paths.Log("relay unavailable, playing the link directly: " + ex.Message); }
            }
            r.StartSec = startSec;
            r.StopSec = stopSec;
            r.Accent = Accent;
            r.Sky = Sky;
            // a stream's file name comes from the page (the link itself says nothing useful)
            string named = isUrl ? (string.IsNullOrEmpty(fileName) ? null : fileName) : Path.GetFileName(target);
            string file = named == null ? null : System.Text.RegularExpressions.Regex.Replace(named, @"\.[A-Za-z0-9]{2,4}$", "");
            r.Title = !string.IsNullOrEmpty(title) ? title : file ?? "Stream";
            r.Subtitle = !string.IsNullOrEmpty(title) && file != null && file != title ? file : null;
            r.SkipIntro = store.SkipIntro;
            r.Room = roomPlay;
            r.StartPaused = roomPlay;
            if (roomPlay && !isUrl)
            {
                // a room starts as soon as the start is in, so it keeps a smaller lead (everyone waits for whoever falls behind)
                long size = 0;
                try { size = new FileInfo(target).Length; } catch { }
                r.GuardMargin = Math.Max(12L << 20, size / 100);
                r.ResumeExtra = Math.Max(16L << 20, size / 50);
                // a jump to a part still on its way waits for it (the room waits too), instead of landing short
                r.HaveFrom = b =>
                {
                    Transfer t = FindTransfer(target);
                    if (t == null || t.State == "complete") return long.MaxValue;
                    List<long[]> pieces = t.Pieces;
                    if (pieces != null) foreach (long[] x in pieces) if (x[0] <= b && b < x[1]) return x[1];
                    return b;
                };
            }
            r.FileName = named;
            r.Episode = episode;
            string skips = isUrl ? Skips(target) : null;
            string label = isUrl ? Label(target) : null;
            string subs = isUrl ? SubsFor(target) : null;
            if (!isUrl)
            {
                LocalEntry e = store.ByPath(target);
                if (e != null)
                {
                    string fresh = Skips(e.Link);
                    if (fresh != null && fresh != e.Skips) { e.Skips = fresh; store.Save(); }
                    skips = e.Skips;
                    string lbl = Label(e.Link);
                    if (lbl != null && lbl != e.Label) { e.Label = lbl; store.Save(); }
                    label = e.Label;
                    string fs = SubsFor(e.Link);
                    if (fs != null && fs != e.Subs) { e.Subs = fs; store.Save(); }
                    subs = e.Subs;
                    r.Link = e.Link;
                    r.ResumeSec = e.ResumeSec;
                    r.SavePosition = (sec, len) =>
                    {
                        if (sec <= 30 && e.ResumeSec > 0) return;   // opened and closed again: the place it had stays
                        double keep = sec > 30 && sec < Fmt.WatchedFrom(len) ? sec : 0;
                        if (Math.Abs(keep - e.ResumeSec) < 1) return;
                        e.ResumeSec = keep;
                        store.Save();
                    };
                }
                string path = target;
                Action<double, double> save = r.SavePosition;
                r.SavePosition = (sec, len) =>
                {
                    playPath = path; playSec = sec; playLen = len; playSeen = DateTime.UtcNow;
                    if (save != null) save(sec, len);
                };
                long lastHave = 0;
                r.Progress = () =>
                {
                    // {bytes here, bytes in all, 1 = arriving, 2 = stopped part way (paused or failed), 0 = not held}
                    Transfer t = FindTransfer(path);
                    if (t == null)
                    {
                        LocalEntry le = store.ByPath(path);
                        if (le == null || le.Complete || le.Wanted != null || le.Bytes <= 0) return null;   // all of it is here
                        long kept = lastHave > 0 ? lastHave : le.Done;
                        return kept >= le.Bytes ? null : new long[] { kept, le.Bytes, 2 };
                    }
                    if (t.Span != null || t.Total <= 0) return null;
                    long have = t.Done;
                    // aria2 fills the file in 16 MB stretches side by side: what counts is the stretch the video is in
                    List<long[]> pieces = t.Pieces;
                    Player p = Window != null ? Window.Player : null;
                    if (t.State == "active" && pieces != null && pieces.Count > 0 && p != null && !p.IsClosed && p.Target == path)
                    {
                        long at = p.WantedByte(t.Total);
                        long run = at;
                        foreach (long[] x in pieces) if (x[0] <= at && at < x[1]) { run = x[1]; break; }
                        have = Math.Min(have, run);
                    }
                    lastHave = have;
                    return new long[] { have, t.Total, t.State == "active" ? 1 : t.State == "done" || have >= t.Total ? 0 : 2 };
                };
            }
            // where Stremio says you stopped, when there's nothing on this PC
            double hint = Resume(isUrl ? target : r.Link);
            if (r.ResumeSec <= 0 && hint > 0) r.ResumeSec = hint;
            LocalEntry played = isUrl ? null : store.ByPath(target);
            string playedLink = isUrl ? target : r.Link, playedName = isUrl ? null : Path.GetFileName(target), playedPath = played != null ? played.FilePath : null;
            r.Done = (sec, len, watched) =>
            {
                if (Window != null) Window.Played(playedLink, playedName, sec, len, watched);
                if (watched && playedPath != null && store.AutoDelete) DeleteWatched(playedPath);
            };
            // an episode: "S1 · E8 · The Name" under the show's title, in place of the file's name
            if (!string.IsNullOrEmpty(label)) { r.Subtitle = label; r.Episode = true; }
            string testSkips = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_TEST_SKIPS") : null;
            if (!string.IsNullOrEmpty(testSkips)) skips = testSkips;
            ReadSkips(skips, r);
            r.OnlineSubs = OnlineSub.Parse(subs);
            Window.Play(r);
            Paths.Log("built-in player: " + (isUrl ? "<stream link>" : target) + (startSec >= 1 ? " from " + Fmt.Clock(startSec) : ""));
        }

        static void ReadSkips(string json, PlayRequest r)
        {
            if (string.IsNullOrEmpty(json)) return;
            try
            {
                object o = Json.Parse(json);
                r.Intro = Range(Json.Get(o, "intro"));
                r.Recap = Range(Json.Get(o, "recap"));
            }
            catch (Exception ex) { Paths.Log("skip times: " + ex.Message); }
        }

        static double[] Range(object v)
        {
            object[] a = v == null ? null : Json.Arr(v);
            if (a == null || a.Length != 2) return null;
            double from = Json.ToDouble(a[0]), to = Json.ToDouble(a[1]);
            return to > from ? new double[] { from, to } : null;
        }

        // ------------------------------------------------------------------ downloads in progress

        async void Tick(object sender, EventArgs e)
        {
            if (polling || closing) return;
            polling = true;
            bool changed = false;
            try
            {
                foreach (Transfer t in transfers.ToList())
                {
                    if (t.State != "active") continue;
                    object st;
                    try
                    {
                        st = await aria.Status(t.Gid);
                    }
                    catch (Exception ex)
                    {
                        if (!aria.Running)
                        {
                            Paths.Log("aria2 gone: " + ex.Message);
                            t.State = "error";
                            t.Message = "the downloader stopped unexpectedly";
                            SaveProgress(t);
                            changed = true;
                        }
                        continue;
                    }
                    if (t.State != "active") continue;   // stopped while we were asking

                    string state = Json.S(st, "status");
                    long total = Json.L(st, "totalLength");
                    if (total > 0) t.Total = total;
                    t.Done = Json.L(st, "completedLength");
                    t.Speed = Json.L(st, "downloadSpeed");
                    t.Pieces = PieceRanges(Json.S(st, "bitfield"), Json.L(st, "pieceLength"), t.Total);
                    t.Prefix = t.Pieces.Count > 0 && t.Pieces[0][0] == 0 ? t.Pieces[0][1] : 0;
                    changed = true;
                    if (state == "active") await Pace(t);

                    if (state == "complete")
                    {
                        t.State = "done";
                        t.Done = t.Total;
                        t.Prefix = t.Total;
                        t.Pieces = new List<long[]> { new long[] { 0, t.Total } };
                        t.Speed = 0;
                        SaveProgress(t);
                        transfers.Remove(t);
                        Paths.Log("download finished: " + t.Name + (t.Span == null ? "" : " (" + t.Span + ")"));
                        bool play = t.AutoPlay && !t.Opened;
                        if (!play || Window == null || !Window.IsPlaying) Notify(t.Name + " finished downloading.", false);
                        if (play)
                        {
                            t.Opened = true;
                            TryOpen(t);
                        }
                    }
                    else if (state == "error")
                    {
                        string msg = Json.S(st, "errorMessage") ?? "";
                        Paths.Log("download error " + Json.S(st, "errorCode") + ": " + t.Name);
                        if (!await RetryWithFreshLink(t))
                        {
                            t.State = "error";
                            t.Message = ShortError(msg);
                            SaveProgress(t);
                            Notify("Couldn't download " + t.Name + ": " + t.Message + ".", true);
                        }
                    }
                    else if (state == "removed")
                    {
                        t.State = "stopped";
                        SaveProgress(t);
                        transfers.Remove(t);
                    }
                    else if (t.AutoPlay && !t.Opened && BufferReady(t))
                    {
                        t.Opened = true;
                        TryOpen(t);
                    }
                }
                if (changed) Touch();
                ticks++;
            }
            catch (Exception ex)
            {
                Paths.Log("tick: " + ex);
            }
            finally
            {
                polling = false;
            }
        }

        void TryOpen(Transfer t)
        {
            try { OpenPlayer(t.FilePath, t.StartSec, t.StopSec, EntryTitle(t.FilePath)); }
            catch (Exception ex) { Notify(Friendly(ex), true); }
        }

        /// <summary>Links expire and connections drop; retry a few times with a new link from Real-Debrid.</summary>
        async Task<bool> RetryWithFreshLink(Transfer t)
        {
            if (t.Retries >= 3 || string.IsNullOrEmpty(t.Link)) return false;
            t.Retries++;
            try
            {
                await Task.Delay(2000 * t.Retries);
                object u = await Rd.Unrestrict(t.Link);
                string url = Json.S(u, "download");
                if (!IsHttpUrl(url)) return false;
                string proxy = await Task.Run(() => SystemProxy.For(url));
                t.Gid = await aria.AddUri(url, Path.GetDirectoryName(t.FilePath), Path.GetFileName(t.FilePath), proxy, t.ForRoom ? "4M" : null);
                t.Cap = 0;
                Paths.Log("retrying with a fresh link (" + t.Retries + ", " + SystemProxy.Describe(proxy) + "): " + t.Name);
                return true;
            }
            catch (Exception ex)
            {
                Paths.Log("retry failed: " + ex.Message);
                return false;
            }
        }

        static string ShortError(string msg)
        {
            msg = System.Text.RegularExpressions.Regex.Replace(msg ?? "", @"https?://\S+", "the link").Trim().TrimEnd('.');
            if (msg.Length > 140) msg = msg.Substring(0, 140) + "…";
            return msg.Length == 0 ? "the download failed" : msg;
        }

        void SaveProgress(Transfer t)
        {
            LocalEntry e = store.ByPath(t.FilePath);
            if (e == null) return;
            if (t.Total > 0) e.Bytes = t.Total;
            e.Done = t.Done;
            e.Complete = t.State == "done";
            store.Save();
        }

        /// <summary>The window is closing: downloads pause and the downloader saves its place.</summary>
        public void Shutdown()
        {
            if (closing) return;
            closing = true;
            timer.Stop();
            foreach (Transfer t in transfers.Where(x => x.State == "active"))
            {
                LocalEntry le = store.ByPath(t.FilePath);
                if (le != null) le.Done = t.Done;
            }
            store.Save();
            aria.Stop();
        }

        // ------------------------------------------------------------------ automated checks (developer use)

        public async Task RunAuto(string script)
        {
            foreach (string raw in script.Split(';'))
            {
                string cmd = raw.Trim();
                if (cmd.Length == 0) continue;
                string arg = "";
                int eq = cmd.IndexOf('=');
                if (eq > 0)
                {
                    arg = cmd.Substring(eq + 1);
                    cmd = cmd.Substring(0, eq);
                }
                Paths.Log("AUTO " + cmd + (cmd == "token" ? "" : " " + arg));
                try
                {
                    switch (cmd)
                    {
                        case "wait": await Task.Delay(int.Parse(arg, CultureInfo.InvariantCulture)); break;
                        case "token": await SignInToken(arg); break;
                        case "fetch":
                            {
                                // fetch=link|name|size|play(0/1)|from|to
                                string[] p = arg.Split('|');
                                string msg = await Fetch(p[0], p.Length > 1 ? p[1] : "", null, p.Length > 2 ? long.Parse(p[2], CultureInfo.InvariantCulture) : 0,
                                    p.Length > 3 && p[3] == "1", p.Length > 4 ? p[4] : null, p.Length > 5 ? p[5] : null);
                                Paths.Log("AUTO fetch: " + msg);
                                break;
                            }
                        case "waitidle":
                            for (int n = 0; n < 1200 && HasActive; n++) await Task.Delay(500);
                            break;
                        case "downloads": Paths.Log("DOWNLOADS " + Json.Write(Downloads())); break;
                        case "playfile": OpenPlayer(arg, 0, 0, null); break;
                        case "pstate":
                            Paths.Log("PLAYER " + (Window == null || Window.Player == null ? "none" : Window.Player.Describe()));
                            break;
                        case "pspeed": case "pspeedby": case "padelay": case "psleep": case "pdetails": case "pmore": case "ppick": case "pseek": case "presume": case "ptoggle": case "paudio": case "psubs": case "pmenu": case "pfull": case "pshow": case "psnap": case "puisnap": case "pskip": case "paspect": case "pvol": case "pnext": case "psetsub": case "psetaudio": case "pdraw": case "ptalk": case "pscale": case "pcrop": case "ponline": case "pdelay": case "pvopen": case "pvset": case "pauto": case "phud": case "pstick":
                            if (Window != null && Window.Player != null) Window.Player.TestCommand(cmd, arg);
                            break;
                        case "pclose":
                            if (Window != null && Window.Player != null) Window.Player.Close();
                            break;
                        case "wsnap": if (Window != null) await Window.Snapshot(arg); break;
                        case "exit": if (Window != null) { Window.Quit(); } return;
                    }
                }
                catch (Exception ex)
                {
                    Paths.Log("AUTO " + cmd + " failed: " + Friendly(ex));
                }
            }
        }
    }
}
