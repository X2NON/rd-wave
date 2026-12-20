using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading.Tasks;

namespace RdPlayer
{
    /// <summary>
    /// A guest's copy of the host's video in a watch-together room: the page receives the bytes from the host
    /// over a direct (WebRTC) connection and writes them here; the player plays the file as it fills, like a
    /// download. Pieces can arrive out of order (when the host jumps ahead), so it keeps which ranges it has.
    /// </summary>
    public class RoomFile : IDisposable
    {
        public readonly string FilePath, Name;
        public readonly long Size;
        readonly RangeSet have = new RangeSet();
        readonly object gate = new object();
        FileStream fs;
        long received;

        public RoomFile(string dir, string name, long size)
        {
            Directory.CreateDirectory(dir);
            Name = name;
            Size = size;
            FilePath = Path.Combine(dir, name);
            fs = new FileStream(FilePath, FileMode.Create, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
            // sparse: pieces from far ahead (after a jump) don't make Windows fill everything before them with zeros first
            uint ret;
            try { DeviceIoControl(fs.SafeFileHandle, 0x000900C4, IntPtr.Zero, 0, IntPtr.Zero, 0, out ret, IntPtr.Zero); } catch { }
            fs.SetLength(size);
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool DeviceIoControl(Microsoft.Win32.SafeHandles.SafeFileHandle h, uint code, IntPtr inBuf, uint inSize, IntPtr outBuf, uint outSize, out uint returned, IntPtr overlapped);

        public void Write(long off, byte[] b, int n)
        {
            if (off < 0 || n <= 0 || off + n > Size) throw new Problem("That piece doesn't fit the video.");
            lock (gate)
            {
                if (fs == null) return;
                fs.Position = off;
                fs.Write(b, 0, n);
                fs.Flush();
                have.Add(off, off + n);
                received += n;
            }
        }

        public long Have { get { lock (gate) return have.Total; } }
        public long Received { get { lock (gate) return received; } }

        /// <summary>Where the run of bytes that includes pos ends (pos itself when pos hasn't arrived).</summary>
        public long ContiguousFrom(long pos)
        {
            lock (gate)
            {
                foreach (long[] x in have.Items) if (x[0] <= pos && pos < x[1]) return x[1];
                return pos;
            }
        }

        public List<long[]> Ranges { get { lock (gate) return have.Items.Select(x => new long[] { x[0], x[1] }).ToList(); } }

        public void Dispose()
        {
            lock (gate)
            {
                if (fs != null) { try { fs.Dispose(); } catch { } fs = null; }
            }
            try { File.Delete(FilePath); } catch { }
        }
    }

    /// <summary>Watch together: what the page's room needs from this PC (see room.js).</summary>
    public partial class Engine
    {
        RoomFile room;
        /// <summary>The room's coming episodes, filling ahead of time (name|size -> copy); one becomes the room's copy when the room moves on to it.</summary>
        readonly Dictionary<string, RoomFile> roomPre = new Dictionary<string, RoomFile>();
        bool roomPlay;
        bool roomFetch;  // the next download is a room's: the start of the file fills at full speed   // the next built-in player opens for a room: paused, and reporting what you do to the page

        static string SafeFileName(string name)
        {
            string n = Path.GetFileName(name ?? "") ?? "";
            foreach (char c in Path.GetInvalidFileNameChars()) n = n.Replace(c, '_');
            n = n.Trim().TrimStart('.');
            return n.Length == 0 ? "video.mkv" : n.Length > 180 ? n.Substring(n.Length - 180) : n;
        }

        /// <summary>The host's side: what of a download can be sent on (the run of finished pieces from the start).</summary>
        /// <summary>The room's film as it plays here, for the host's pop quiz.</summary>
        public object RoomSnap(int width)
        {
            Player p = Window != null ? Window.Player : null;
            if (p == null || p.IsClosed) { Dictionary<string, object> no = new Dictionary<string, object>(); no["ok"] = false; return no; }
            return p.Snap(width);
        }

        public object RoomAvail(string path)
        {
            LocalEntry e = store.ByPath(path);
            if (e == null) throw new Problem("That isn't one of RD Wave's downloads.");
            Transfer t = FindTransfer(e.FilePath);
            bool active = t != null && t.State == "active";
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["size"] = e.Bytes;
            d["avail"] = e.Complete ? e.Bytes : active ? t.Prefix : 0;
            List<long[]> pieces = e.Complete ? new List<long[]> { new long[] { 0, e.Bytes } } : active ? t.Pieces : new List<long[]>();
            d["ranges"] = pieces.Select(x => (object)new object[] { x[0], x[1] }).ToArray();
            d["have"] = e.Complete ? e.Bytes : active ? Math.Max(e.RealDone, t.Done - (e.Bytes - e.WantedBytes)) : e.RealDone;
            d["speed"] = active ? t.Speed : 0;
            d["state"] = e.Complete ? "done" : active ? "downloading" : "paused";
            return d;
        }

        /// <summary>How long a video on this PC runs, in seconds (0 when VLC can't tell yet, e.g. an MP4 whose index is at the end).</summary>
        public async Task<object> RoomDuration(string path)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["duration"] = 0.0;
            string vlc = FindVlc();
            if (string.IsNullOrEmpty(path) || !File.Exists(path) || vlc == null || !LibVlc.Load(Path.GetDirectoryName(vlc))) return d;
            IntPtr md = LibVlc.libvlc_media_new_path(LibVlc.Instance, LibVlc.U8(path));
            if (md == IntPtr.Zero) return d;
            try
            {
                LibVlc.libvlc_media_parse_with_options(md, 0, 4000);
                for (int i = 0; i < 50 && LibVlc.libvlc_media_get_parsed_status(md) < 2; i++) await Task.Delay(100);
                long ms = LibVlc.libvlc_media_get_duration(md);
                if (ms > 0) d["duration"] = ms / 1000.0;
            }
            finally { LibVlc.libvlc_media_release(md); }
            return d;
        }

        /// <summary>Reads up to len bytes at off of a download, only from what has finished downloading.</summary>
        public async Task<byte[]> RoomRead(string path, long off, int len)
        {
            long end = await OnUi<long>(() =>
            {
                RoomFile rf = room;   // a guest's copy: sent on to someone slower in the room
                if (rf != null && string.Equals(rf.FilePath, path, StringComparison.OrdinalIgnoreCase))
                {
                    foreach (long[] x in rf.Ranges) if (x[0] <= off && off < x[1]) return x[1];
                    return 0L;
                }
                LocalEntry e = store.ByPath(path);
                if (e == null) return 0L;
                if (e.Complete) return e.Bytes;
                Transfer t = FindTransfer(e.FilePath);
                if (t == null || t.State != "active") return 0L;
                foreach (long[] x in t.Pieces) if (x[0] <= off && off < x[1]) return x[1];
                return 0L;
            });
            string file = path;
            if (off < 0 || off >= end || len <= 0) return new byte[0];
            int n = (int)Math.Min(Math.Min(len, 4 << 20), end - off);
            byte[] buf = new byte[n];
            int got = 0;
            using (FileStream f = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                f.Position = off;
                while (got < n)
                {
                    int r = f.Read(buf, got, n - got);
                    if (r <= 0) break;
                    got += r;
                }
            }
            if (got < n) Array.Resize(ref buf, got);
            return buf;
        }

        /// <summary>
        /// Gets a room's video onto this PC (the host, or a guest with their own Real-Debrid): a Real-Debrid file
        /// link, or a source's own link (Torrentio's has Real-Debrid fetch the torrent and then sends you on to the
        /// file). Says where it is going; "pending" when Real-Debrid hasn't got the file yet.
        /// </summary>
        public async Task<object> RoomFetch(string link, string url, string name, string title)
        {
            PlaySource src = new PlaySource();
            src.Name = string.IsNullOrEmpty(name) ? "video" : name;
            src.Title = title;
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (!string.IsNullOrEmpty(url))
            {
                if (!IsHttpUrl(url)) throw new Problem("That isn't a link that can be downloaded.");
                string final = null, fn = null;
                long size = -1;
                using (HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, url))
                {
                    req.Headers.Range = new System.Net.Http.Headers.RangeHeaderValue(0, 0);
                    using (HttpResponseMessage resp = await plain.SendAsync(req, HttpCompletionOption.ResponseHeadersRead))
                    {
                        final = resp.RequestMessage.RequestUri.AbsoluteUri;
                        if (!resp.IsSuccessStatusCode) throw new Problem("The source answered " + (int)resp.StatusCode + ".");
                        if (resp.Content.Headers.ContentRange != null && resp.Content.Headers.ContentRange.Length.HasValue) size = resp.Content.Headers.ContentRange.Length.Value;
                        else if (resp.Content.Headers.ContentLength.HasValue) size = resp.Content.Headers.ContentLength.Value;
                        if (resp.Content.Headers.ContentDisposition != null) fn = (resp.Content.Headers.ContentDisposition.FileNameStar ?? resp.Content.Headers.ContentDisposition.FileName ?? "").Trim('"');
                    }
                }
                Uri fu = new Uri(final);
                // Torrentio answers with a short "downloading" clip of its own until Real-Debrid has the file
                if (fu.Host.IndexOf("torrentio", StringComparison.OrdinalIgnoreCase) >= 0 || (size > 0 && size < (30L << 20)))
                {
                    d["pending"] = true;
                    return d;
                }
                if (string.IsNullOrEmpty(fn)) fn = Uri.UnescapeDataString(fu.Segments.Length > 0 ? fu.Segments[fu.Segments.Length - 1] : "");
                if (!string.IsNullOrEmpty(fn) && Fmt.IsMedia(fn)) src.Name = fn;
                if (size > 0) src.Bytes = size;
                src.DirectUrl = final;
                // Real-Debrid's file links are https://real-debrid.com/d/<id>, and its downloads .../d/<id>/<name>
                System.Text.RegularExpressions.Match m = System.Text.RegularExpressions.Regex.Match(final, @"^https://[^/]*real-debrid\.com/d/([A-Za-z0-9]+)/");
                src.Link = m.Success ? "https://real-debrid.com/d/" + m.Groups[1].Value : final;
            }
            else if (!string.IsNullOrEmpty(link)) src.Link = link;
            else throw new Problem("There's no link to download.");
            Paths.Log("room: getting " + src.Name);
            string msg;
            roomFetch = true;
            try { msg = await Get(src, null, false); }
            finally { roomFetch = false; }
            LocalEntry e = store.ByLink(src.Link);
            if (e == null) throw new Problem(msg ?? "The download didn't start.");
            d["path"] = e.FilePath;
            d["name"] = e.Name;
            d["size"] = e.Bytes;
            d["message"] = msg;
            return d;
        }

        /// <summary>The guest's side: a new file for the host's video (any earlier one is let go).</summary>
        public object RoomOpen(string name, long size)
        {
            if (size <= 0 || size > (512L << 30)) throw new Problem("The host's video has no size.");
            RoomLeave(true);
            string dir = Path.Combine(Paths.DataDir, "room");
            try { foreach (string f in Directory.Exists(dir) ? Directory.GetFiles(dir) : new string[0]) File.Delete(f); } catch { }
            RoomFile pre;
            string key = SafeFileName(name) + "|" + size;
            bool had;
            lock (roomPre) { had = roomPre.TryGetValue(key, out pre); if (had) roomPre.Remove(key); }
            if (had)
            {
                // already here, or partly: filled while the episode before it played
                room = pre;
                Paths.Log("room: receiving " + room.Name + " (" + Fmt.Size(size) + "), " + Fmt.Size(pre.Have) + " of it already here");
            }
            else
            {
                room = new RoomFile(dir, SafeFileName(name), size);
                Paths.Log("room: receiving " + room.Name + " (" + Fmt.Size(size) + ")");
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["path"] = room.FilePath;
            return d;
        }

        /// <summary>Writes into the room's copy open now, and only that one: a torrent filling it stops when the video changes.</summary>
        public Action<long, byte[], int> RoomSink()
        {
            RoomFile r = room;
            if (r == null) throw new Problem("Not in a room.");
            return (off, b, n) =>
            {
                if (room != r) throw new Problem("The room's video changed.");
                r.Write(off, b, n);
            };
        }

        public void RoomWrite(long off, byte[] b, int n, string pre)
        {
            RoomFile r = room;
            if (!string.IsNullOrEmpty(pre))
            {
                lock (roomPre) roomPre.TryGetValue(pre, out r);
                if (r == null) throw new Problem("That episode isn't being filled ahead any more.");
            }
            if (r == null) throw new Problem("Not in a room.");
            r.Write(off, b, n);
        }

        /// <summary>A coming episode, filled ahead of time: opened (or the one already filling), with what it has.
        /// keep: the room's whole list of coming episodes (name|size, comma-separated); the others are let go.</summary>
        public object RoomPre(string name, long size, string keep)
        {
            if (size <= 0 || size > (512L << 30)) throw new Problem("That episode has no size.");
            string key = SafeFileName(name) + "|" + size;
            HashSet<string> wanted = new HashSet<string>();
            foreach (string k in (keep ?? "").Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                int bar = k.LastIndexOf('|');
                if (bar > 0) wanted.Add(SafeFileName(k.Substring(0, bar)) + k.Substring(bar));
            }
            wanted.Add(key);
            RoomFile r;
            lock (roomPre)
            {
                foreach (string k in roomPre.Keys.ToList())
                    if (!wanted.Contains(k)) { RoomFile old = roomPre[k]; roomPre.Remove(k); old.Dispose(); }
                if (!roomPre.TryGetValue(key, out r))
                {
                    string dir = Path.Combine(Paths.DataDir, "room", "pre");
                    r = new RoomFile(dir, SafeFileName(name), size);
                    roomPre[key] = r;
                    Paths.Log("room: filling ahead " + r.Name + " (" + Fmt.Size(size) + ")");
                }
            }
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["key"] = key;
            d["size"] = r.Size;
            d["have"] = r.Have;
            d["ranges"] = r.Ranges.Select(x => (object)new object[] { x[0], x[1] }).ToArray();
            return d;
        }

        /// <summary>Whether the room's player shows Next (the page knows whether the room's video is an episode).</summary>
        public void RoomHasNext(bool on, bool host) { Player.RoomNext = on; Player.RoomHost = host; }

        /// <summary>The guest's copy: how much has come, and where the player needs it next.</summary>
        /// <summary>Whether game mode holds this PC back right now (a game runs and the setting is on): it then sends nobody else's pieces.</summary>
        public object RoomBusy()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["gaming"] = store.GameMode && GameWatch.Current != null;
            return d;
        }

        public object RoomState()
        {
            RoomFile r = room;
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (r == null) { d["open"] = false; return d; }
            long pos = 0;
            Player p = Window != null ? Window.Player : null;
            if (p != null && !p.IsClosed && p.Target == r.FilePath) pos = p.WantedByte(r.Size);
            d["open"] = true;
            d["size"] = r.Size;
            d["have"] = r.Have;
            d["received"] = r.Received;
            d["pos"] = pos;
            d["next"] = r.ContiguousFrom(pos);
            d["ranges"] = r.Ranges.Select(x => (object)new object[] { x[0], x[1] }).ToArray();
            return d;
        }

        /// <summary>Opens the player on the guest's copy, paused: the room starts everyone together.</summary>
        public void RoomPlay(string title, string label)
        {
            RoomFile r = room;
            if (r == null) throw new Problem("Not in a room.");
            if (Window == null || !LibVlc.Load(Path.GetDirectoryName(FindVlc() ?? "")))
                throw new Problem("Watching together needs RD Wave's own player, which needs VLC installed.");
            PlayRequest q = new PlayRequest();
            q.Target = r.FilePath;
            q.Title = string.IsNullOrEmpty(title) ? Path.GetFileNameWithoutExtension(r.Name) : title;
            q.Subtitle = label;
            q.Accent = Accent;
            q.Sky = Sky;
            q.SkipIntro = store.SkipIntro;
            q.Room = true;
            q.Guest = true;
            q.StartPaused = true;
            // play only what has arrived, a little ahead of where the video is (it comes from the host as it plays)
            q.GuardMargin = Math.Max(12L << 20, r.Size / 100);
            q.ResumeExtra = Math.Max(16L << 20, r.Size / 50);
            q.Progress = () =>
            {
                RoomFile f = room;
                if (f != r) return null;
                Player p = Window != null ? Window.Player : null;
                long pos = p != null && p.Target == f.FilePath ? p.WantedByte(f.Size) : 0;
                bool done = f.Have >= f.Size;
                return new long[] { done ? f.Size : f.ContiguousFrom(pos), f.Size, done ? 0 : 1 };
            };
            q.HaveFrom = b => { RoomFile f = room; return f == r ? f.ContiguousFrom(b) : 0; };
            Window.Play(q);
            Paths.Log("room: playing the host's video");
        }

        /// <summary>Opens the player on one of this PC's downloads for a room (the host, or a guest with their own Real-Debrid).</summary>
        public void RoomPlayLocal(string path)
        {
            LocalEntry e = Entry(path);
            string vlc = FindVlc();
            if (Window == null || vlc == null || !LibVlc.Load(Path.GetDirectoryName(vlc)))
                throw new Problem("Watching together needs RD Wave's own player, which needs VLC installed.");
            roomPlay = true;   // the room's player is always the built-in one, whichever player is chosen in Settings
            try { OpenBuiltIn(e.FilePath, 0, 0, e.Title, false, null, false); }
            finally { roomPlay = false; }
        }

        public void RoomLeave() { RoomLeave(false); }

        /// <summary>switching: the room moves on to another video, so the episodes filling ahead stay.</summary>
        void RoomLeave(bool switching)
        {
            if (!switching)
            {
                List<RoomFile> pres;
                lock (roomPre) { pres = roomPre.Values.ToList(); roomPre.Clear(); }
                foreach (RoomFile p in pres) p.Dispose();
            }
            RoomFile r = room;
            room = null;
            if (r == null) return;
            if (Window != null && Window.Player != null && Window.Player.Target == r.FilePath) Window.Player.Close();
            // the player lets go of the file a moment after closing
            Task.Delay(1500).ContinueWith(_ => r.Dispose());
            Paths.Log("room: left");
        }

        /// <summary>The room tells the player what everyone is doing: play, pause, seek (seconds), rate, note, close.</summary>
        public object RoomCommand(string cmd, double t, string text)
        {
            Player p = Window != null ? Window.Player : null;
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (p == null || p.IsClosed || !p.IsRoom) { d["open"] = false; return d; }   // never another video's player
            if (cmd == "close") p.Close();
            else if (cmd == "note") p.RemoteNote(text);
            else if (!string.IsNullOrEmpty(cmd))
            {
                p.Remote(cmd, t);
                if (!string.IsNullOrEmpty(text)) p.RemoteNote(text);
            }
            return p.RoomState();
        }

        /// <summary>The room's chat and reactions, for the player (or whether comments fly over the video at all).</summary>
        public object RoomSocial(string kind, string name, string text, string what, bool mine, string color, string on)
        {
            Player p = Window != null ? Window.Player : null;
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (kind == "danmaku") Player.Danmaku = on != "0";
            if (kind == "me") { if (!string.IsNullOrEmpty(color)) Player.MyColor = color; Player.IAmHost = on == "1"; d["ok"] = true; return d; }
            if (kind == "voicehud") { Player.VoiceHudOn = on != "0"; if (p != null && !p.IsClosed && p.IsRoom) p.DrawVoice(); d["ok"] = true; return d; }
            if (kind == "quiet") { Player.Quiet = on == "1"; if (p != null && !p.IsClosed && p.IsRoom) p.ShowQuiet(); d["ok"] = true; return d; }
            // voice chat: the push-to-talk key, push-to-talk or an open mic, who's in voice (the player keeps them)
            if (kind == "talkkey") { int vk; if (int.TryParse(what, out vk)) Player.TalkVk = vk; d["ok"] = true; return d; }
            if (kind == "talkmode") { Player.TalkOpen = on == "1"; if (p != null && !p.IsClosed) p.VoiceMode(); d["ok"] = true; return d; }
            if (kind == "voice") { Player.VoiceList = text ?? ""; if (p != null && !p.IsClosed && p.IsRoom) p.DrawVoice(); d["ok"] = true; return d; }
            if (p == null || p.IsClosed || !p.IsRoom) { d["open"] = false; return d; }
            if (kind != "danmaku") p.Social(kind, name ?? "", text ?? "", what ?? "", mine, color ?? "");
            d["open"] = true;
            return d;
        }

        /// <summary>The page's panel beside the player: open or close it, wider or not, or give the keys back to the video.</summary>
        public object RoomPanel(string on, string tab, string wide, string focus)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            if (Window == null) return d;
            if (!string.IsNullOrEmpty(on)) Window.SetPanel(on == "1", tab, string.IsNullOrEmpty(wide) ? (bool?)null : wide == "1", false);
            if (focus == "1") Window.FocusPlayer();
            d["ok"] = true;
            return d;
        }
    }
}
