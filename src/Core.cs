using System;
using System.Collections;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace RdPlayer
{
    /// <summary>Where the app keeps its own data, plus a small log.</summary>
    public static class Paths
    {
        public static readonly bool TestMode;
        public static readonly string DataDir;
        static readonly object logLock = new object();

        static Paths()
        {
            string env = Environment.GetEnvironmentVariable("RDPLAYER_DATA_DIR");
            TestMode = !string.IsNullOrEmpty(env);
            // AppData\Local, not Roaming: the sign-in is encrypted for this PC, the library
            // points at files on this PC, and packaged apps (the Claude desktop app, for one)
            // silently redirect Roaming for every program they start.
            DataDir = TestMode ? env : Path.Combine(LocalAppData, "RD Wave");
            if (!TestMode) TakeOverOldData();
            Directory.CreateDirectory(DataDir);
        }

        /// <summary>
        /// RD Player became RD Wave (2.0): its folder (sign-in, downloads list, settings) moves over once.
        /// If it can't be moved (something still has a file open), the parts that matter are copied.
        /// </summary>
        static void TakeOverOldData()
        {
            string old = Path.Combine(LocalAppData, "RD Player");
            if (Directory.Exists(DataDir) || !Directory.Exists(old)) return;
            try
            {
                Directory.Move(old, DataDir);
                Log("moved RD Player's data to RD Wave's folder");
            }
            catch (Exception ex)
            {
                try
                {
                    Directory.CreateDirectory(DataDir);
                    foreach (string f in new string[] { "auth.bin", "store.json", "migrated.txt" })
                        if (File.Exists(Path.Combine(old, f))) File.Copy(Path.Combine(old, f), Path.Combine(DataDir, f), false);
                    Log("copied RD Player's sign-in and downloads list (" + ex.GetType().Name + " moving the folder)");
                }
                catch (Exception ex2) { Log("taking over RD Player's data: " + ex2.Message); }
            }
        }

        public static string LocalAppData
        {
            get { return Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData); }
        }

        static string Roaming
        {
            get { return Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData); }
        }

        public static string AppDir
        {
            get { return AppDomain.CurrentDomain.BaseDirectory; }
        }

        public static string ExePath
        {
            get { return typeof(Paths).Assembly.Location; }
        }

        static readonly Regex secretNamed = new Regex(@"\b(realdebrid|alldebrid|premiumize|debridlink|torbox|offcloud|putio|easydebrid|token|apikey|api_key|auth_token|access_token|refresh_token|authKey|password)=[^\s|/&""']{6,}", RegexOptions.IgnoreCase);
        static readonly Regex secretBearer = new Regex(@"\bBearer\s+[A-Za-z0-9._\-]{8,}", RegexOptions.IgnoreCase);
        static readonly Regex secretQuery = new Regex(@"(https?://[^\s?#""']+)\?[^\s""']*");
        static readonly Regex secretLink = new Regex(@"(https?://[^\s/""']*real-debrid\.com/d/)[^\s/""']+", RegexOptions.IgnoreCase);
        static readonly Regex secretKeyed = new Regex(@"(\b(?:access_token|refresh_token|auth_token|api_key|apikey|authKey|token|password|secret)""?\s*[:=]\s*""?)[^\s""',;&|]{6,}", RegexOptions.IgnoreCase);
        static readonly Regex secretUrl = new Regex(@"(https?://[^\s/""']+)(/[^\s""']*)");
        static readonly Regex secretSeg = new Regex(@"(?<=/)[^/]{48,}(?=/)");

        /// <summary>The log goes into problem reports: whatever a caller passes, keys and the private parts of addresses
        /// (an addon's settings in its path, anything after a ?) never reach the file.</summary>
        public static string Scrub(string s)
        {
            if (string.IsNullOrEmpty(s) || (s.IndexOf('=') < 0 && s.IndexOf(':') < 0 && s.IndexOf("earer", StringComparison.Ordinal) < 0)) return s;
            try
            {
                s = secretNamed.Replace(s, "$1=…");
                s = secretBearer.Replace(s, "Bearer …");
                s = secretQuery.Replace(s, "$1");
                s = secretLink.Replace(s, "$1…");
                s = secretKeyed.Replace(s, "$1…");   // "access_token":"…", token: …, and what a value kept after a /
                // any long piece of an address's path (an addon's settings, wherever in the path they sit); the file name at its end stays
                s = secretUrl.Replace(s, m => m.Groups[1].Value + secretSeg.Replace(m.Groups[2].Value, "…"));
            }
            catch { }
            return s;
        }

        /// <summary>Never pass tokens or direct download links here (Scrub is the second line of defence, not the first).</summary>
        public static void Log(string msg)
        {
            try
            {
                msg = Scrub(msg);
                lock (logLock)
                {
                    string f = Path.Combine(DataDir, "log.txt");
                    // past half a megabyte the newer half stays (it used to start empty, losing what a report needs)
                    if (File.Exists(f) && new FileInfo(f).Length > 512 * 1024)
                    {
                        try
                        {
                            byte[] all = File.ReadAllBytes(f);
                            int from = all.Length - 256 * 1024;
                            while (from < all.Length && all[from] != (byte)'\n') from++;
                            from = Math.Min(all.Length, from + 1);
                            byte[] keep = new byte[all.Length - from];
                            Buffer.BlockCopy(all, from, keep, 0, keep.Length);
                            File.WriteAllBytes(f, keep);
                        }
                        catch { File.Delete(f); }
                    }
                    File.AppendAllText(f, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ", CultureInfo.InvariantCulture) + msg + Environment.NewLine);
                }
            }
            catch { }
        }

        /// <summary>
        /// True when this process sees a redirected AppData\Roaming, which is what happens
        /// to programs started from inside a packaged app. Writes a throwaway file to Roaming
        /// and looks for it in the packages' private copies.
        /// </summary>
        public static bool InSandbox()
        {
            string name = "rdplayer-sandbox-check-" + Guid.NewGuid().ToString("N") + ".tmp";
            string probe = Path.Combine(Roaming, name);
            try
            {
                File.WriteAllText(probe, "");
                string packages = Path.Combine(LocalAppData, "Packages");
                if (!Directory.Exists(packages)) return false;
                foreach (string pkg in Directory.GetDirectories(packages))
                    if (File.Exists(Path.Combine(pkg, "LocalCache", "Roaming", name))) return true;
                return false;
            }
            catch
            {
                return false;
            }
            finally
            {
                try { File.Delete(probe); }
                catch { }
            }
        }

        static string RelaunchStamp
        {
            get { return Path.Combine(DataDir, "relaunch.stamp"); }
        }

        /// <summary>Starts this exe again through Explorer, which runs it outside the sandbox.</summary>
        public static bool RelaunchOutside()
        {
            try
            {
                // Only once: if the copy Explorer starts still looks sandboxed, run there instead of looping.
                if (File.Exists(RelaunchStamp) && (DateTime.UtcNow - File.GetLastWriteTimeUtc(RelaunchStamp)).TotalSeconds < 20)
                {
                    File.Delete(RelaunchStamp);
                    Log("still sandboxed after relaunching; running here");
                    return false;
                }
                File.WriteAllText(RelaunchStamp, "");
                ProcessStartInfo psi = new ProcessStartInfo("explorer.exe", "\"" + ExePath + "\"");
                psi.UseShellExecute = false;
                Process.Start(psi);
                Log("started from inside an app sandbox; relaunched through Explorer");
                return true;
            }
            catch (Exception ex)
            {
                Log("relaunch failed: " + ex.Message);
                return false;
            }
        }

        public static void ClearRelaunchStamp()
        {
            try { if (File.Exists(RelaunchStamp)) File.Delete(RelaunchStamp); }
            catch { }
        }

        /// <summary>
        /// One-time move from where version 1.0 kept its data (AppData\Roaming) and from any
        /// sandboxed copy of that folder, so the sign-in and the "On this PC" list carry over.
        /// </summary>
        public static void Migrate()
        {
            string oldDir, packages;
            if (TestMode)
            {
                oldDir = Environment.GetEnvironmentVariable("RDPLAYER_TEST_OLD_DIR");
                packages = Environment.GetEnvironmentVariable("RDPLAYER_TEST_PACKAGES");
                if (string.IsNullOrEmpty(oldDir) && string.IsNullOrEmpty(packages)) return;
            }
            else
            {
                oldDir = Path.Combine(Roaming, "RD Player");
                packages = Path.Combine(LocalAppData, "Packages");
            }
            string marker = Path.Combine(DataDir, "migrated.txt");
            if (File.Exists(marker)) return;
            try
            {
                List<string> sources = new List<string>();
                if (!string.IsNullOrEmpty(oldDir) && Directory.Exists(oldDir)) sources.Add(oldDir);
                if (!string.IsNullOrEmpty(packages) && Directory.Exists(packages))
                    foreach (string pkg in Directory.GetDirectories(packages))
                    {
                        string d = Path.Combine(pkg, "LocalCache", "Roaming", "RD Player");
                        if (Directory.Exists(d)) sources.Add(d);
                    }
                int added = 0;
                bool gotAuth = false;
                foreach (string src in sources)
                {
                    string auth = Path.Combine(src, "auth.bin");
                    string mine = Path.Combine(DataDir, "auth.bin");
                    if (File.Exists(auth) && !File.Exists(mine))
                    {
                        File.Copy(auth, mine);
                        gotAuth = true;
                    }
                    string st = Path.Combine(src, "store.json");
                    if (File.Exists(st)) added += Store.Import(st);
                }
                File.WriteAllText(marker, DateTime.Now.ToString("o", CultureInfo.InvariantCulture));
                if (sources.Count > 0)
                    Log("carried over data from " + sources.Count + " older folder(s): sign-in " + (gotAuth ? "copied" : "not copied") +
                        ", " + added + " file(s) added to On this PC");
            }
            catch (Exception ex)
            {
                Log("migrate: " + ex.Message);
            }
        }

        /// <summary>The installer renames a running exe out of the way; tidy it up once it's free.</summary>
        public static void CleanOldExe()
        {
            try
            {
                foreach (string name in new string[] { "RDWave.old.exe", "RDPlayer.old.exe" })
                {
                    string old = Path.Combine(AppDir, name);
                    if (File.Exists(old)) File.Delete(old);
                }
            }
            catch { }
        }
    }

    /// <summary>
    /// The Windows proxy setting (the one VPN and proxy apps switch on).
    /// The app's own web requests already follow it; aria2 doesn't read it, so it's passed on.
    /// </summary>
    public static class SystemProxy
    {
        /// <summary>http://host:port for downloading this URL, or null to connect directly.</summary>
        public static string For(string url)
        {
            try
            {
                Uri target = new Uri(url);
                string forced = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_TEST_PROXY") : null;
                if (target.IsLoopback && string.IsNullOrEmpty(forced)) return null;
                string server;
                if (!string.IsNullOrEmpty(forced)) server = forced;
                else
                {
                    using (Microsoft.Win32.RegistryKey k = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(
                        @"Software\Microsoft\Windows\CurrentVersion\Internet Settings"))
                    {
                        if (k == null || Convert.ToInt32(k.GetValue("ProxyEnable", 0)) != 1) return null;
                        server = Convert.ToString(k.GetValue("ProxyServer", ""));
                        string bypass = Convert.ToString(k.GetValue("ProxyOverride", ""));
                        if (Bypassed(target.Host, bypass)) return null;
                    }
                }
                string hostPort = Pick(server, target.Scheme);
                if (hostPort == null) return null;
                Uri p = new Uri("http://" + hostPort);
                // A proxy app that was closed can leave the setting on; don't send downloads into nothing.
                using (System.Net.Sockets.TcpClient c = new System.Net.Sockets.TcpClient())
                {
                    if (!c.ConnectAsync(p.Host, p.Port).Wait(800) || !c.Connected) return null;
                }
                return "http://" + p.Host + ":" + p.Port;
            }
            catch
            {
                return null;
            }
        }

        /// <summary>"host:port", or "http=host:port;https=host:port;socks=…" (aria2 can't use SOCKS).</summary>
        static string Pick(string server, string scheme)
        {
            if (string.IsNullOrWhiteSpace(server)) return null;
            server = server.Trim();
            if (server.IndexOf('=') < 0) return Strip(server);
            string http = null, https = null;
            foreach (string part in server.Split(';'))
            {
                int eq = part.IndexOf('=');
                if (eq <= 0) continue;
                string k = part.Substring(0, eq).Trim().ToLowerInvariant();
                string v = Strip(part.Substring(eq + 1));
                if (k == "https") https = v;
                else if (k == "http") http = v;
            }
            return scheme == "https" ? (https ?? http) : (http ?? https);
        }

        static string Strip(string s)
        {
            s = s.Trim();
            int i = s.IndexOf("://", StringComparison.Ordinal);
            if (i >= 0) s = s.Substring(i + 3);
            s = s.TrimEnd('/');
            return s.Length == 0 ? null : s;
        }

        static bool Bypassed(string host, string list)
        {
            foreach (string raw in (list ?? "").Split(';'))
            {
                string e = raw.Trim();
                if (e.Length == 0) continue;
                if (e == "<local>")
                {
                    if (host.IndexOf('.') < 0) return true;
                    continue;
                }
                string pattern = "^" + Regex.Escape(e).Replace(@"\*", ".*") + "$";
                if (Regex.IsMatch(host, pattern, RegexOptions.IgnoreCase)) return true;
            }
            return false;
        }

        public static string Describe(string proxy)
        {
            return proxy == null ? "direct" : "through the Windows proxy " + proxy.Replace("http://", "");
        }
    }

    public static class Json
    {
        static JavaScriptSerializer New()
        {
            JavaScriptSerializer s = new JavaScriptSerializer();
            s.MaxJsonLength = int.MaxValue;
            return s;
        }

        /// <summary>Text that isn't JSON fails with a message that has none of the text in it: the serializer's own
        /// message quotes what it was given (settings, an answer with links in it), and messages end up in the log.</summary>
        public static object Parse(string text)
        {
            try { return New().DeserializeObject(text); }
            catch (ArgumentException) { throw new FormatException("not valid JSON (" + (text == null ? 0 : text.Length) + " characters)"); }
            catch (InvalidOperationException) { throw new FormatException("not valid JSON (" + (text == null ? 0 : text.Length) + " characters)"); }
        }
        public static string Write(object o) { return New().Serialize(o); }

        public static object Get(object o, string key)
        {
            Dictionary<string, object> d = o as Dictionary<string, object>;
            object v;
            if (d != null && d.TryGetValue(key, out v)) return v;
            return null;
        }

        public static string S(object o, string key)
        {
            object v = Get(o, key);
            return v == null ? null : Convert.ToString(v, CultureInfo.InvariantCulture);
        }

        public static long ToLong(object v)
        {
            if (v == null) return 0;
            try { return Convert.ToInt64(v, CultureInfo.InvariantCulture); }
            catch { }
            double dv;
            if (double.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), NumberStyles.Any, CultureInfo.InvariantCulture, out dv)) return (long)dv;
            return 0;
        }

        public static double ToDouble(object v)
        {
            if (v == null) return 0;
            try { return Convert.ToDouble(v, CultureInfo.InvariantCulture); }
            catch { return 0; }
        }

        public static long L(object o, string key) { return ToLong(Get(o, key)); }

        public static bool B(object o, string key)
        {
            object v = Get(o, key);
            return v is bool && (bool)v;
        }

        public static object[] A(object o, string key) { return Arr(Get(o, key)); }

        public static object[] Arr(object v)
        {
            object[] a = v as object[];
            if (a != null) return a;
            IList l = v as IList;
            if (l != null)
            {
                object[] copy = new object[l.Count];
                l.CopyTo(copy, 0);
                return copy;
            }
            return new object[0];
        }
    }

    public static class Fmt
    {
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;

        static readonly HashSet<string> Media = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".mkv", ".mp4", ".avi", ".mov", ".m4v", ".ts", ".m2ts", ".mts", ".wmv", ".webm", ".mpg", ".mpeg",
            ".flv", ".vob", ".iso", ".mp3", ".flac", ".m4a", ".ogg", ".opus", ".wav"
        };

        /// <summary>From where a video counts as watched (seconds): its last 3 minutes for an episode of 24 minutes or more,
        /// its last eighth for anything shorter (an 11-minute cartoon isn't "watched" at 8:00), its last 8% for a long film.</summary>
        public static double WatchedFrom(double len)
        {
            if (len <= 0) return 0;
            double tail = len < 1440 ? Math.Min(180, len * .125) : Math.Max(180, len * .08);
            return len - tail;
        }

        public static string Size(long b)
        {
            if (b <= 0) return "";
            double gb = b / 1073741824.0;
            if (gb >= 1) return gb.ToString(gb >= 100 ? "0" : "0.0", Inv) + " GB";
            double mb = b / 1048576.0;
            if (mb >= 1) return mb.ToString("0", Inv) + " MB";
            return Math.Max(1, b / 1024).ToString(Inv) + " KB";
        }

        public static string Speed(long bytesPerSec)
        {
            double mb = Math.Max(0, bytesPerSec) / 1048576.0;
            return mb.ToString(mb >= 10 ? "0" : "0.0", Inv) + " MB/s";
        }

        public static string Eta(long seconds)
        {
            if (seconds < 60) return "under a minute left";
            long min = (seconds + 30) / 60;
            if (min < 60) return min.ToString(Inv) + " min left";
            return (min / 60).ToString(Inv) + " h " + (min % 60).ToString(Inv) + " min left";
        }

        /// <summary>1:12:00</summary>
        public static string Clock(double sec)
        {
            long s = (long)Math.Round(Math.Max(0, sec));
            return (s / 3600).ToString(Inv) + ":" + (s / 60 % 60).ToString("00", Inv) + ":" + (s % 60).ToString("00", Inv);
        }

        /// <summary>1:12 when the seconds are zero, else 1:12:30.</summary>
        public static string ShortClock(double sec)
        {
            long s = (long)Math.Round(Math.Max(0, sec));
            if (s % 60 != 0) return Clock(sec);
            return (s / 3600).ToString(Inv) + ":" + (s / 60 % 60).ToString("00", Inv);
        }

        /// <summary>
        /// Reads a time the way people type it: 1:12:00, 1:12 (hours:minutes, or minutes:seconds
        /// for something shorter than an hour), 72 (minutes), or 1h12m / 72m / 90s.
        /// </summary>
        public static bool TryParseClock(string text, double length, out double sec)
        {
            sec = 0;
            string s = (text ?? "").Trim().ToLowerInvariant().Replace(" ", "");
            if (s.Length == 0) return false;
            Match m = Regex.Match(s, @"^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m(?:in)?)?(?:(\d+(?:\.\d+)?)s)?$");
            if (m.Success && (m.Groups[1].Success || m.Groups[2].Success || m.Groups[3].Success))
            {
                sec = Num(m.Groups[1]) * 3600 + Num(m.Groups[2]) * 60 + Num(m.Groups[3]);
                return true;
            }
            string[] parts = s.Split(':');
            if (parts.Length > 3) return false;
            double[] v = new double[parts.Length];
            for (int i = 0; i < parts.Length; i++)
                if (!double.TryParse(parts[i], NumberStyles.AllowDecimalPoint, Inv, out v[i])) return false;
            if (parts.Length == 3) sec = v[0] * 3600 + v[1] * 60 + v[2];
            else if (parts.Length == 2) sec = length > 0 && length < 3600 ? v[0] * 60 + v[1] : v[0] * 3600 + v[1] * 60;
            else sec = v[0] * 60;
            return true;
        }

        static double Num(Group g)
        {
            return g.Success ? double.Parse(g.Value, Inv) : 0;
        }

        /// <summary>Last path segment, without tripping over characters System.IO.Path rejects.</summary>
        public static string BaseName(string path)
        {
            if (string.IsNullOrEmpty(path)) return "";
            int i = Math.Max(path.LastIndexOf('/'), path.LastIndexOf('\\'));
            return i >= 0 ? path.Substring(i + 1) : path;
        }

        public static string Extension(string name)
        {
            string b = BaseName(name);
            int i = b.LastIndexOf('.');
            return i > 0 ? b.Substring(i) : "";
        }

        public static bool IsMedia(string name)
        {
            return Media.Contains(Extension(name));
        }

        public static string SafeFileName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) name = "download";
            char[] bad = Path.GetInvalidFileNameChars();
            StringBuilder sb = new StringBuilder(name.Length);
            foreach (char c in name) sb.Append(c < 32 || Array.IndexOf(bad, c) >= 0 ? '_' : c);
            string s = sb.ToString().Trim().TrimEnd('.');
            if (s.Length > 180)
            {
                string ext = Extension(s);
                if (ext.Length > 12) ext = "";
                s = s.Substring(0, 180 - ext.Length) + ext;
            }
            if (s.Length == 0) s = "download";
            string stem = s.Split('.')[0].ToUpperInvariant();
            string[] reserved = { "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "LPT1", "LPT2", "LPT3" };
            if (Array.IndexOf(reserved, stem) >= 0) s = "_" + s;
            return s;
        }

        public static DateTime Date(string s)
        {
            DateTime d;
            if (!string.IsNullOrEmpty(s) &&
                DateTime.TryParse(s, Inv, DateTimeStyles.AdjustToUniversal | DateTimeStyles.AssumeUniversal, out d))
                return d.ToLocalTime();
            return DateTime.MinValue;
        }

        public static string Day(DateTime d)
        {
            return d == DateTime.MinValue ? "" : d.ToString("d MMM yyyy", Inv);
        }
    }

    public class Notifier : INotifyPropertyChanged
    {
        public event PropertyChangedEventHandler PropertyChanged;

        protected void Raise(string name)
        {
            PropertyChangedEventHandler h = PropertyChanged;
            if (h != null) h(this, new PropertyChangedEventArgs(name));
        }
    }

    /// <summary>A row in the main list: a torrent, a download-history entry, or a file on this PC.</summary>
    public class Item : Notifier
    {
        public string Kind;          // "torrent", "download", "local"
        public string Id;
        public string Status;        // torrents only
        public int Progress;         // torrents only
        public List<string> Links = new List<string>();
        public string Link;          // downloads: the original link, can be unrestricted again
        public string DirectUrl;     // downloads: the generated link
        public List<FileEntry> Files;
        public LocalEntry Local;
        public DateTime Added;
        public long Bytes;

        public string Name { get; set; }
        public string SizeText { get { return Fmt.Size(Bytes); } }
        public string DateText { get { return Fmt.Day(Added); } }

        string badge = "";
        public string Badge
        {
            get { return badge; }
            set { if (badge != value) { badge = value; Raise("Badge"); } }
        }

        bool ready;
        public bool Ready
        {
            get { return ready; }
            set { if (ready != value) { ready = value; Raise("Ready"); } }
        }
    }

    /// <summary>One playable file inside a torrent.</summary>
    public class FileEntry
    {
        public string Link;
        public long Bytes;
        public string Name { get; set; }
        public string SizeText { get { return Fmt.Size(Bytes); } }
    }

    /// <summary>A download in progress (or just finished) in the bottom panel.</summary>
    public class Transfer : Notifier
    {
        public string Gid;
        public string FilePath;
        public string Link;
        public bool AutoPlay;
        public bool Opened;
        public int Retries;
        public long Total;
        public long Done;
        public long Speed;
        public long Prefix;        // finished without a gap from the start of the file
        public List<long[]> Pieces = new List<long[]>();
        public string Game;        // game mode is holding it back for this game
        public string CapWhy;      // "game" or "ahead" while capped
        public long Cap;           // the speed cap now on it (0 = full speed): gentler once it's far ahead of what plays
        public bool ForRoom;       // fetched for watching together: smaller stretches per connection, so the start comes first   // the finished stretches of the file, [from, to) (what a room can pass on)
        public string State = "active";   // active, done, error, stopped
        public string Message;

        public long Base;          // bytes aria2 already counted as done when this fetch began (skipped or on disk)
        public long ReadyAt;       // completed bytes at which VLC opens (0 = the first 200 MB)
        public double StartSec;    // where VLC starts
        public double StopSec;     // where VLC stops (0 = the end)
        public string Span;        // "1:12:00–2:05:00" when only part of the file is fetched

        public string Name { get; set; }

        long Want { get { return Total - Base; } }
        long Got { get { return Math.Max(0, Done - Base); } }

        public double Percent
        {
            get { return Want > 0 ? Math.Min(100.0, Got * 100.0 / Want) : 0; }
        }

        public string Detail
        {
            get
            {
                string what = Span == null ? "" : Span + "  ·  ";
                if (State == "done")
                    return Span == null
                        ? "Finished. The whole file is on this PC (" + Fmt.Size(Total) + ")."
                        : "Finished. " + Span + " is on this PC.";
                if (State == "error") return "Stopped: " + (string.IsNullOrEmpty(Message) ? "the download failed" : Message) + ". Press Play on the file to try again.";
                if (State == "stopped") return what + "Stopped at " + Percent.ToString("0", CultureInfo.InvariantCulture) + "%. Resume it from the On this PC tab.";
                if (Total <= 0 || (Speed == 0 && Got == 0)) return what + "Starting…";
                string s = what + Fmt.Size(Got) + " of " + Fmt.Size(Want) + "  ·  " + Fmt.Speed(Speed);
                if (Speed > 0) s += "  ·  " + Fmt.Eta((Total - Done) / Speed);
                if (AutoPlay && !Opened) s += "  ·  VLC opens once the start has buffered";
                return s;
            }
        }

        public string ActionText
        {
            get { return State == "active" ? "Stop" : "Dismiss"; }
        }

        public void Changed()
        {
            Raise("Percent");
            Raise("Detail");
            Raise("ActionText");
        }
    }

    /// <summary>A file this app downloaded (or started downloading) to this PC.</summary>
    public class LocalEntry
    {
        public string FilePath;
        public string Name;
        public string Title;        // what RD Wave called it ("The Office · S08E01"), shown by the player
        public string Label;        // an episode's line under the title ("S8 · E1 · The List"), from RD Wave
        public string Subs;         // subtitles from the internet for it (JSON, from RD Wave; see OnlineSub)
        public string Link;
        public long Bytes;
        public long Done;           // what aria2 counts as done, including skipped parts
        public bool Complete;       // everything asked for is here
        public DateTime Added;
        public double ResumeSec;    // where the built-in player stopped last time
        public string Skips;        // intro/recap times from RD Wave, as JSON: {"intro":[from,to],"recap":[from,to]} in seconds
        public RangeSet Wanted;     // byte ranges asked for; null = the whole file
        public readonly List<double[]> Parts = new List<double[]>();   // {from, to} seconds asked for

        /// <summary>Bytes of real data on disk.</summary>
        public long RealDone
        {
            get { return Wanted == null ? Done : Math.Max(0, Done - (Bytes - Wanted.Total)); }
        }

        public long WantedBytes
        {
            get { return Wanted == null ? Bytes : Wanted.Total; }
        }

        public double FirstStart
        {
            get { return Parts.Count == 0 ? 0 : Parts.Min(p => p[0]); }
        }

        public string PartsText(bool longForm)
        {
            List<string> s = new List<string>();
            foreach (double[] p in Parts.OrderBy(p => p[0]))
                s.Add(longForm ? Fmt.Clock(p[0]) + "–" + Fmt.Clock(p[1]) : Fmt.ShortClock(p[0]) + "–" + Fmt.ShortClock(p[1]));
            return s.Count == 0 ? "part" : string.Join(", ", s);
        }

        public bool PartsCover(double from, double to)
        {
            foreach (double[] p in Parts)
                if (p[0] <= from + 1 && p[1] >= to - 1) return true;
            return false;
        }
    }

    /// <summary>Settings and the list of local files, kept in store.json.</summary>
    public class Store
    {
        public string DownloadDir;
        public string VlcPath;
        public string Player = "builtin";   // "builtin" or "vlc"
        public bool SkipIntro = true;       // the built-in player offers "Skip Intro"
        public bool GameMode = true;        // while a game runs, downloads slow down so the game doesn't lag
        public bool Gentle = true;          // a download that's far ahead of what's playing slows down, leaving the line to games and calls
        public bool AutoDelete;             // delete a download once it has been watched in the built-in player
        public readonly List<LocalEntry> Library = new List<LocalEntry>();

        static string FileName
        {
            get { return Path.Combine(Paths.DataDir, "store.json"); }
        }

        public void Load()
        {
            DownloadDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
            // a save that was cut short leaves only the new file beside where the list should be
            try { if (!File.Exists(FileName) && File.Exists(FileName + ".tmp")) File.Move(FileName + ".tmp", FileName); }
            catch (Exception ex) { Paths.Log("store: " + ex.Message); }
            LoadFrom(FileName);
        }

        void LoadFrom(string file)
        {
            try
            {
                if (!File.Exists(file)) return;
                object o = Json.Parse(File.ReadAllText(file, Encoding.UTF8));
                string dir = Json.S(o, "downloadDir");
                if (!string.IsNullOrEmpty(dir)) DownloadDir = dir;
                VlcPath = Json.S(o, "vlcPath");
                if (Json.S(o, "player") == "vlc") Player = "vlc";
                object si = Json.Get(o, "skipIntro");
                if (si is bool) SkipIntro = (bool)si;
                object gm = Json.Get(o, "gameMode");
                if (gm is bool) GameMode = (bool)gm;
                object gd = Json.Get(o, "gentle");
                if (gd is bool) Gentle = (bool)gd;
                object ad = Json.Get(o, "autoDelete");
                if (ad is bool) AutoDelete = (bool)ad;
                foreach (object x in Json.A(o, "library"))
                {
                    LocalEntry e = new LocalEntry();
                    e.FilePath = Json.S(x, "path");
                    e.Name = Json.S(x, "name");
                    e.Title = Json.S(x, "title");
                    e.Link = Json.S(x, "link");
                    e.Bytes = Json.L(x, "bytes");
                    e.Done = Json.L(x, "done");
                    e.Complete = Json.B(x, "complete");
                    e.Added = new DateTime(Json.L(x, "added"));
                    e.Wanted = RangeSet.FromJson(Json.Get(x, "wanted"));
                    e.ResumeSec = Json.ToDouble(Json.Get(x, "resume"));
                    e.Skips = Json.S(x, "skips");
                    e.Label = Json.S(x, "label");
                    e.Subs = Json.S(x, "subs");
                    foreach (object p in Json.A(x, "parts"))
                    {
                        object[] pp = Json.Arr(p);
                        if (pp.Length == 2) e.Parts.Add(new double[] { Json.ToDouble(pp[0]), Json.ToDouble(pp[1]) });
                    }
                    if (!string.IsNullOrEmpty(e.FilePath)) Library.Add(e);
                }
            }
            catch (Exception ex)
            {
                Paths.Log("store load: " + ex.Message);
                // a list that can't be read is kept aside, not written over by the next save
                try { File.Copy(file, Path.Combine(Path.GetDirectoryName(file), "store.bad.json"), true); }
                catch { }
            }
        }

        public void Save()
        {
            try
            {
                List<object> lib = new List<object>();
                foreach (LocalEntry e in Library)
                {
                    Dictionary<string, object> d = new Dictionary<string, object>();
                    d["path"] = e.FilePath;
                    d["name"] = e.Name;
                    if (!string.IsNullOrEmpty(e.Title)) d["title"] = e.Title;
                    d["link"] = e.Link;
                    d["bytes"] = e.Bytes;
                    d["done"] = e.Done;
                    d["complete"] = e.Complete;
                    d["added"] = e.Added.Ticks;
                    d["wanted"] = e.Wanted == null ? null : e.Wanted.ToJson();
                    d["resume"] = e.ResumeSec;
                    if (!string.IsNullOrEmpty(e.Skips)) d["skips"] = e.Skips;
                    if (!string.IsNullOrEmpty(e.Label)) d["label"] = e.Label;
                    if (!string.IsNullOrEmpty(e.Subs)) d["subs"] = e.Subs;
                    d["parts"] = e.Parts.Select(p => (object)new object[] { p[0], p[1] }).ToArray();
                    lib.Add(d);
                }
                Dictionary<string, object> root = new Dictionary<string, object>();
                root["downloadDir"] = DownloadDir;
                root["vlcPath"] = VlcPath;
                root["player"] = Player;
                root["skipIntro"] = SkipIntro;
                root["autoDelete"] = AutoDelete;
                root["gentle"] = Gentle;
                root["gameMode"] = GameMode;
                root["library"] = lib;
                string tmp = FileName + ".tmp";
                File.WriteAllText(tmp, Json.Write(root), Encoding.UTF8);
                if (File.Exists(FileName)) File.Replace(tmp, FileName, null);
                else File.Move(tmp, FileName);
            }
            catch (Exception ex)
            {
                Paths.Log("store save: " + ex.Message);
            }
        }

        /// <summary>Adds another store's entries (for files that still exist) to this one.</summary>
        public static int Import(string file)
        {
            bool fresh = !File.Exists(FileName);
            Store mine = new Store();
            mine.Load();
            Store other = new Store();
            other.LoadFrom(file);
            if (fresh)
            {
                if (!string.IsNullOrEmpty(other.DownloadDir)) mine.DownloadDir = other.DownloadDir;
                mine.VlcPath = other.VlcPath;
            }
            int added = 0;
            foreach (LocalEntry e in other.Library)
            {
                bool exists;
                try { exists = File.Exists(e.FilePath); }
                catch { exists = false; }
                if (exists && mine.ByPath(e.FilePath) == null)
                {
                    mine.Library.Add(e);
                    added++;
                }
            }
            mine.Save();
            return added;
        }

        public LocalEntry ByPath(string path)
        {
            foreach (LocalEntry e in Library)
                if (string.Equals(e.FilePath, path, StringComparison.OrdinalIgnoreCase)) return e;
            return null;
        }

        public LocalEntry ByLink(string link)
        {
            if (string.IsNullOrEmpty(link)) return null;
            foreach (LocalEntry e in Library)
                if (e.Link == link) return e;
            return null;
        }
    }
}
