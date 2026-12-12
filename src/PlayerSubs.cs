// Subtitles from the internet (OpenSubtitles, through Stremio's free OpenSubtitles v3 service): RD Wave's page looks
// them up by the film's or episode's IMDb id and ranks them by how closely their release matches the video's own file.
// The player lists them under the file's own tracks; picking one downloads it (through the Windows proxy, like the
// downloads) and adds it to the video. When you always watch with, say, English subtitles and this file has none in
// English, the best English one is added by itself.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using System.Windows.Threading;
using System.Windows.Media;
using System.Windows.Input;
using System.Windows.Controls;
using System.Windows;
using System.Globalization;

namespace RdPlayer
{
    public class OnlineSub
    {
        public string Lang;       // "English"
        public string Code;       // "eng"
        public string Url;        // the .srt (UTF-8)
        public string Release;    // the release it was timed for

        public static List<OnlineSub> Parse(string json)
        {
            List<OnlineSub> list = new List<OnlineSub>();
            if (string.IsNullOrEmpty(json)) return list;
            try
            {
                object o = Json.Parse(json);
                System.Collections.IEnumerable arr = o as System.Collections.IEnumerable;
                if (arr == null || o is string) return list;
                foreach (object x in arr)
                {
                    OnlineSub s = new OnlineSub { Lang = Json.S(x, "l"), Code = Json.S(x, "c"), Url = Json.S(x, "u"), Release = Json.S(x, "r") };
                    if (!string.IsNullOrEmpty(s.Lang) && s.Url != null && (s.Url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) || (Paths.TestMode && s.Url.StartsWith("http://127.0.0.1:", StringComparison.Ordinal)))) list.Add(s);
                    if (list.Count >= 80) break;
                }
            }
            catch (Exception ex) { Paths.Log("online subtitles: " + ex.Message); }
            return list;
        }
    }

    public partial class Player
    {
        const int OnlineKey = -1000;              // menu rows for online subtitles: OnlineKey - index into req.OnlineSubs
        readonly Dictionary<int, string> trackNames = new Dictionary<int, string>();    // VLC's track id -> our name for an added one
        readonly Dictionary<int, int> onlineTrack = new Dictionary<int, int>();         // index into req.OnlineSubs -> VLC's track id
        bool onlineBusy, onlineAutoTried;
        DateTime startedAt;

        static string OnlineName(OnlineSub s) { return s.Lang + " · online"; }

        /// <summary>The online subtitles to show in the menu, not yet added: your language first, then English, then
        /// the rest (one each), in the page's order (best match to this video first).</summary>
        List<KeyValuePair<int, string>> OnlineRows()
        {
            List<KeyValuePair<int, string>> rows = new List<KeyValuePair<int, string>>();
            List<OnlineSub> all = req.OnlineSubs;
            if (all == null || all.Count == 0) return rows;
            string mine = PlayerPrefs.SubLang;
            Func<OnlineSub, int> rank = s => { string l = PlayerPrefs.Lang(s.Lang); return l != null && l == mine ? 0 : l == "english" ? 1 : 2; };
            Dictionary<string, int> perLang = new Dictionary<string, int>();
            foreach (int i in Enumerable.Range(0, all.Count).OrderBy(i => rank(all[i])).ThenBy(i => rank(all[i]) == 2 ? all[i].Lang : "").ThenBy(i => i))
            {
                if (onlineTrack.ContainsKey(i)) continue;
                OnlineSub s = all[i];
                int n; perLang.TryGetValue(s.Lang, out n);
                if (n >= (rank(s) < 2 ? 3 : 1)) continue;
                perLang[s.Lang] = n + 1;
                rows.Add(new KeyValuePair<int, string>(OnlineKey - i, s.Lang + (string.IsNullOrEmpty(s.Release) ? "" : "  ·  " + s.Release)));
            }
            return rows;
        }

        /// <summary>Downloads an online subtitle and adds it to the video; user: you picked it (remembered like any track).</summary>
        async void AddOnline(int i, bool user)
        {
            List<OnlineSub> all = req.OnlineSubs;
            if (vlc == null || all == null || i < 0 || i >= all.Count) return;
            int have;
            if (onlineTrack.TryGetValue(i, out have)) { if (user) SetTrack(true, have, OnlineName(all[i])); return; }
            if (onlineBusy) return;
            onlineBusy = true;
            OnlineSub s = all[i];
            PlayRequest forReq = req;
            if (user) Osd("Getting " + s.Lang + " subtitles…", -1);
            try
            {
                string path = await FetchSub(s.Url);
                if (vlc == null || req != forReq) return;
                HashSet<int> before = new HashSet<int>(LibVlc.Tracks(LibVlc.libvlc_video_get_spu_description(vlc.Mp)).Select(x => x.Key));
                int r = LibVlc.libvlc_media_player_add_slave(vlc.Mp, 0, LibVlc.U8(new Uri(path).AbsoluteUri), true);
                if (r != 0) throw new Exception("VLC couldn't add it");
                // the new track turns up a moment later
                int id = -1;
                for (int t = 0; t < 40 && id < 0; t++)
                {
                    await Task.Delay(100);
                    if (vlc == null || req != forReq) return;
                    foreach (KeyValuePair<int, string> x in LibVlc.Tracks(LibVlc.libvlc_video_get_spu_description(vlc.Mp)))
                        if (x.Key >= 0 && !before.Contains(x.Key)) { id = x.Key; break; }
                }
                if (id < 0) throw new Exception("the subtitles didn't show up in the video");
                trackNames[id] = OnlineName(s);
                onlineTrack[i] = id;
                LibVlc.libvlc_video_set_spu(vlc.Mp, id);
                subsSet = id;
                if (user) { Remember(true, id, OnlineName(s)); Osd("Subtitles · " + OnlineName(s), -1); }
                else { userSubs = true; Osd("Subtitles · " + OnlineName(s) + " (this video has none in " + s.Lang + ")", 4000); }
                Paths.Log("player: online subtitles " + s.Lang + (user ? "" : " (added by itself)") + " for " + (s.Release ?? "?") + " (track " + id + ")");
            }
            catch (Exception ex)
            {
                Paths.Log("player: online subtitles failed: " + ex.Message);
                if (user) Osd("Couldn't get those subtitles. Try another.", -1);
            }
            finally { onlineBusy = false; }
        }

        static readonly object subLock = new object();

        /// <summary>The subtitle file on this PC (kept in the data folder's subs\, by link).</summary>
        static async Task<string> FetchSub(string url)
        {
            string dir = System.IO.Path.Combine(Paths.DataDir, "subs");
            Directory.CreateDirectory(dir);
            string name;
            using (System.Security.Cryptography.SHA1 sha = System.Security.Cryptography.SHA1.Create())
                name = BitConverter.ToString(sha.ComputeHash(System.Text.Encoding.UTF8.GetBytes(url))).Replace("-", "").Substring(0, 20).ToLowerInvariant() + ".srt";
            string path = System.IO.Path.Combine(dir, name);
            if (File.Exists(path) && new FileInfo(path).Length > 0) return path;
            string proxy = await Task.Run(() => SystemProxy.For(url));
            HttpClientHandler h = new HttpClientHandler { AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate };
            if (proxy != null) { h.Proxy = new WebProxy(proxy); h.UseProxy = true; } else h.UseProxy = false;
            using (HttpClient http = new HttpClient(h) { Timeout = TimeSpan.FromSeconds(20) })
            {
                byte[] b = await http.GetByteArrayAsync(url);
                if (b.Length < 10) throw new Exception("empty subtitle file");
                string tmp = path + ".tmp";
                File.WriteAllBytes(tmp, b);
                lock (subLock) { if (File.Exists(path)) File.Delete(path); File.Move(tmp, path); }
            }
            return path;
        }

        /// <summary>A few seconds in, once the file's own tracks are known: if you watch with subtitles in a language
        /// this file doesn't have, the best online one in that language.</summary>
        void AutoOnline()
        {
            if (onlineAutoTried || userSubs || vlc == null || req.OnlineSubs == null || req.OnlineSubs.Count == 0) return;
            if ((DateTime.Now - startedAt).TotalSeconds < 4) return;
            onlineAutoTried = true;
            if (PlayerPrefs.SubsOn != true || PlayerPrefs.SubLang == null) return;
            List<KeyValuePair<int, string>> list = TrackList(true);
            if (PlayerPrefs.Best(list, PlayerPrefs.SubLang, PlayerPrefs.SubName) >= 0) return;   // the file has it
            int i = req.OnlineSubs.FindIndex(s => PlayerPrefs.Lang(s.Lang) == PlayerPrefs.SubLang);
            if (i >= 0) AddOnline(i, false);
        }

        // ------------------------------------------------------------------ subtitle delay

        long subDelayMs;                   // + later, - earlier; this video only
        TextBlock delayText;

        static string DelayLabel(long ms)
        {
            if (ms == 0) return "In sync";
            return (ms > 0 ? "+" : "−") + (Math.Abs(ms) / 1000.0).ToString("0.0", CultureInfo.InvariantCulture) + " s  ·  " + (ms > 0 ? "later" : "earlier");
        }

        /// <summary>Moves the subtitles earlier (-) or later (+); 0 puts them back.</summary>
        void SubDelayBy(long ms)
        {
            if (vlc == null) return;
            subDelayMs = ms == 0 ? 0 : Math.Max(-60000, Math.Min(60000, subDelayMs + ms));
            LibVlc.libvlc_video_set_spu_delay(vlc.Mp, subDelayMs * 1000);
            if (delayText != null) delayText.Text = DelayLabel(subDelayMs);
            Osd("Subtitles " + (subDelayMs == 0 ? "in sync" : DelayLabel(subDelayMs).Replace("  ·  ", " ")), -1);
            Paths.Log("player: subtitle delay " + subDelayMs + " ms");
        }

        /// <summary>The Subtitles menu's delay line: − and + (a tenth of a second; Shift-click a whole one), the value resets it.</summary>
        FrameworkElement DelayRow()
        {
            Func<string, long, Border> btn = (glyph, step) =>
            {
                Border b = new Border
                {
                    Width = 34, Height = 34, CornerRadius = new CornerRadius(17), Cursor = Cursors.Hand, Background = Frozen(Colors.White, .07),
                    Child = new TextBlock { Text = glyph, FontSize = 19, Foreground = text, HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, -2, 0, 0) },
                    ToolTip = step < 0 ? "Earlier (G) · Shift-click: 1 s" : "Later (H) · Shift-click: 1 s"
                };
                b.MouseEnter += delegate { b.Background = Frozen(Colors.White, .14); };
                b.MouseLeave += delegate { b.Background = Frozen(Colors.White, .07); };
                b.MouseLeftButtonUp += (s, e) => { e.Handled = true; SubDelayBy((Keyboard.Modifiers & ModifierKeys.Shift) != 0 ? step * 10 : step); };
                return b;
            };
            delayText = new TextBlock { Text = DelayLabel(subDelayMs), FontSize = 15, FontWeight = FontWeights.Light, Foreground = text, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(12, 0, 12, 0), Cursor = Cursors.Hand, ToolTip = "Click to put them back in sync" };
            delayText.MouseLeftButtonUp += (s, e) => { e.Handled = true; SubDelayBy(0); };
            StackPanel line = new StackPanel { Orientation = Orientation.Horizontal };
            line.Children.Add(btn("−", -100));
            line.Children.Add(delayText);
            line.Children.Add(btn("+", 100));
            StackPanel box = new StackPanel { Margin = new Thickness(18, 0, 18, 12) };
            box.Children.Add(new TextBlock { Text = Spaced("Delay"), FontSize = 11, Foreground = dim, Margin = new Thickness(0, 0, 0, 8) });
            box.Children.Add(line);
            return box;
        }
    }
}

namespace RdPlayer
{
    /// <summary>Settings' subtitle style as VLC options (its FreeType text renderer). Text subtitles only: ASS/SSA keep their own styles.</summary>
    public static class SubStyleArgs
    {
        public static string[] From(string json)
        {
            List<string> a = new List<string>();
            if (string.IsNullOrEmpty(json)) return a.ToArray();
            try
            {
                object o = Json.Parse(json);
                Func<string, string, int> rgb = (k, d) =>
                {
                    string v = Json.S(o, k) ?? d;
                    int n;
                    return v.Length == 7 && v[0] == '#' && int.TryParse(v.Substring(1), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out n) ? n : Convert.ToInt32(d.Substring(1), 16);
                };
                Func<string, int, int, int, int> num = (k, lo, hi, d) =>
                {
                    object v = Json.Get(o, k);
                    double x;
                    if (v == null || !double.TryParse(Convert.ToString(v, CultureInfo.InvariantCulture), NumberStyles.Float, CultureInfo.InvariantCulture, out x)) return d;
                    return Math.Max(lo, Math.Min(hi, (int)Math.Round(x)));
                };
                Func<string, bool, bool> flag = (k, d) => { object v = Json.Get(o, k); return v is bool ? (bool)v : d; };
                Func<int, int> alpha = pct => (int)Math.Round(pct * 255 / 100.0);
                string outline = Json.S(o, "outline") ?? "normal";
                int thick = outline == "none" ? 0 : outline == "thin" ? 2 : outline == "thick" ? 6 : 4;
                a.Add("--freetype-color=" + rgb("color", "#ffffff"));
                a.Add("--freetype-opacity=" + alpha(num("opacity", 10, 100, 100)));
                a.Add(flag("bold", false) ? "--freetype-bold" : "--no-freetype-bold");
                a.Add("--freetype-outline-thickness=" + thick);
                a.Add("--freetype-outline-color=" + rgb("outlineColor", "#000000"));
                a.Add("--freetype-outline-opacity=" + alpha(num("outlineOpacity", 0, 100, 100)));
                a.Add("--freetype-shadow-opacity=" + (flag("shadow", true) ? 128 : 0));
                a.Add("--freetype-background-opacity=" + alpha(num("box", 0, 100, 0)));
                a.Add("--freetype-background-color=" + rgb("boxColor", "#000000"));
                a.Add("--sub-text-scale=" + num("size", 50, 250, 100));
            }
            catch (Exception ex) { Paths.Log("subtitle style: " + ex.Message); a.Clear(); }
            return a.ToArray();
        }
    }
}
