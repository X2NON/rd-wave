using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace RdPlayer
{
    /// <summary>
    /// Plays torrents directly, the way Stremio does, with no Real-Debrid: finds the people sharing a torrent
    /// (its trackers, the DHT, and the peers they pass on), gets the file list from them, fetches the pieces in
    /// the order the player reads them, checks each against the torrent's hashes and serves the file to the
    /// player at http://127.0.0.1:port/hash/file/name. Pieces are kept in a cache folder (a few GB at most;
    /// the oldest parts go first), and shared back with the peers it downloads from, as BitTorrent expects.
    /// </summary>
    public static class Torrents
    {
        static readonly Dictionary<string, Torrent> all = new Dictionary<string, Torrent>();
        static Dht dht;
        static readonly byte[] peerId = MakeId();

        public static string Root { get { return Path.Combine(Paths.DataDir, "torrents"); } }
        internal static byte[] PeerId { get { return peerId; } }

        static byte[] MakeId()
        {
            byte[] id = Encoding.ASCII.GetBytes("-RW0100-000000000000");
            byte[] r = new byte[12];
            using (RandomNumberGenerator g = RandomNumberGenerator.Create()) g.GetBytes(r);
            for (int i = 0; i < 12; i++) id[8 + i] = (byte)('0' + r[i] % 10);
            return id;
        }

        public static Torrent Open(string hex, IEnumerable<string> trackers)
        {
            hex = (hex ?? "").Trim().ToLowerInvariant();
            if (!Regex.IsMatch(hex, "^[0-9a-f]{40}$")) throw new Problem("That isn't a torrent RD Wave can open.");
            lock (all)
            {
                if (dht == null) dht = new Dht();
                Torrent t;
                if (!all.TryGetValue(hex, out t) || t.Stopped)
                {
                    t = new Torrent(hex, Path.Combine(Root, hex), trackers, dht);
                    all[hex] = t;
                    t.Start();
                }
                else t.AddTrackers(trackers);
                t.Touch();
                foreach (Torrent o in all.Values.ToList())
                    if (o != t && !o.Stopped && o.Idle(TimeSpan.FromMinutes(1))) o.Stop();
                Prune();
                return t;
            }
        }

        public static Torrent Get(string hex)
        {
            lock (all) { Torrent t; return all.TryGetValue((hex ?? "").Trim().ToLowerInvariant(), out t) && !t.Stopped ? t : null; }
        }

        /// <summary>The page's /pc/bt/… requests (feed is handled by the server, which knows the room).</summary>
        public static object Command(string cmd, Dictionary<string, string> q)
        {
            string hash; q.TryGetValue("hash", out hash);
            if (cmd == "open")
            {
                List<string> tr = new List<string>();
                string s;
                if (q.TryGetValue("tr", out s) && !string.IsNullOrEmpty(s))
                {
                    object[] list = Json.Parse(s) as object[];
                    if (list != null) foreach (object x in list) if (x is string) tr.Add((string)x);
                }
                return Open(hash, tr).Status();
            }
            Torrent t = Get(hash);
            if (t == null) throw new Problem("That torrent was closed. Open it again.");
            string v;
            if (cmd == "status") return t.Status();
            if (cmd == "select") return t.Select(q.TryGetValue("file", out v) ? int.Parse(v, CultureInfo.InvariantCulture) : -1);
            if (cmd == "focus")
            {
                long pos = q.TryGetValue("pos", out v) ? (long)double.Parse(v, CultureInfo.InvariantCulture) : 0;
                // what the room's copy has already (from the host): [[from, to], ...] in the file, not fetched again
                List<long[]> got = null;
                if (q.TryGetValue("have", out v) && !string.IsNullOrEmpty(v))
                {
                    got = new List<long[]>();
                    object[] arr = Json.Parse(v) as object[];
                    if (arr != null)
                        foreach (object o in arr)
                        {
                            object[] x = o as object[];
                            if (x != null && x.Length == 2) got.Add(new long[] { Convert.ToInt64(x[0], CultureInfo.InvariantCulture), Convert.ToInt64(x[1], CultureInfo.InvariantCulture) });
                        }
                }
                t.Focus(q.TryGetValue("file", out v) ? int.Parse(v, CultureInfo.InvariantCulture) : -1, pos, got);
                return t.Status();
            }
            if (cmd == "stop") { t.Stop(); return new Dictionary<string, object>(); }
            throw new Problem("Unknown torrent request.");
        }

        /// <summary>Keeps the caches of the two torrents used last; older ones go.</summary>
        static void Prune()
        {
            try
            {
                if (!Directory.Exists(Root)) return;
                HashSet<string> live = new HashSet<string>(all.Where(x => !x.Value.Stopped).Select(x => x.Key));
                List<DirectoryInfo> dirs = new DirectoryInfo(Root).GetDirectories().OrderByDescending(d => d.LastWriteTimeUtc).ToList();
                int kept = 0;
                foreach (DirectoryInfo d in dirs)
                {
                    if (live.Contains(d.Name)) continue;
                    if (kept++ < 1 && (DateTime.UtcNow - d.LastWriteTimeUtc).TotalDays < 3) continue;
                    try { d.Delete(true); } catch { }
                }
            }
            catch { }
        }

        internal static void Spawn(ThreadStart fn, string name)
        {
            Thread t = new Thread(fn);
            t.IsBackground = true;
            t.Name = name;
            t.Start();
        }
    }

    /// <summary>BitTorrent's data format.</summary>
    public static class Bencode
    {
        static readonly Encoding Latin = Encoding.GetEncoding(28591);

        public static object Decode(byte[] b) { int i = 0; return Decode(b, ref i, b.Length); }

        public static object Decode(byte[] b, ref int i, int end)
        {
            if (i >= end) throw new FormatException("bencoding ends early");
            byte c = b[i];
            if (c == (byte)'i')
            {
                int e = Array.IndexOf(b, (byte)'e', i, end - i);
                if (e < 0) throw new FormatException("bad number");
                long v = long.Parse(Encoding.ASCII.GetString(b, i + 1, e - i - 1), CultureInfo.InvariantCulture);
                i = e + 1;
                return v;
            }
            if (c == (byte)'l')
            {
                i++;
                List<object> l = new List<object>();
                while (i < end && b[i] != (byte)'e') l.Add(Decode(b, ref i, end));
                i++;
                return l;
            }
            if (c == (byte)'d')
            {
                i++;
                Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
                while (i < end && b[i] != (byte)'e')
                {
                    byte[] k = Decode(b, ref i, end) as byte[];
                    if (k == null) throw new FormatException("bad key");
                    d[Latin.GetString(k)] = Decode(b, ref i, end);
                }
                i++;
                return d;
            }
            if (c >= (byte)'0' && c <= (byte)'9')
            {
                int colon = Array.IndexOf(b, (byte)':', i, Math.Min(12, end - i));
                if (colon < 0) throw new FormatException("bad string");
                int n = int.Parse(Encoding.ASCII.GetString(b, i, colon - i), CultureInfo.InvariantCulture);
                if (n < 0 || colon + 1 + n > end) throw new FormatException("string runs past the end");
                byte[] s = new byte[n];
                Buffer.BlockCopy(b, colon + 1, s, 0, n);
                i = colon + 1 + n;
                return s;
            }
            throw new FormatException("bad bencoding");
        }

        public static byte[] Encode(object o)
        {
            MemoryStream m = new MemoryStream();
            Write(m, o);
            return m.ToArray();
        }

        static void Put(MemoryStream m, string s) { byte[] b = Encoding.ASCII.GetBytes(s); m.Write(b, 0, b.Length); }

        static void Write(MemoryStream m, object o)
        {
            if (o is int || o is long) { Put(m, "i" + Convert.ToInt64(o).ToString(CultureInfo.InvariantCulture) + "e"); return; }
            if (o is string) o = Encoding.UTF8.GetBytes((string)o);
            byte[] bs = o as byte[];
            if (bs != null) { Put(m, bs.Length.ToString(CultureInfo.InvariantCulture) + ":"); m.Write(bs, 0, bs.Length); return; }
            IDictionary<string, object> d = o as IDictionary<string, object>;
            if (d != null)
            {
                Put(m, "d");
                foreach (string k in d.Keys.OrderBy(x => x, StringComparer.Ordinal))
                {
                    byte[] kb = Latin.GetBytes(k);
                    Put(m, kb.Length.ToString(CultureInfo.InvariantCulture) + ":");
                    m.Write(kb, 0, kb.Length);
                    Write(m, d[k]);
                }
                Put(m, "e");
                return;
            }
            System.Collections.IEnumerable l = o as System.Collections.IEnumerable;
            if (l != null) { Put(m, "l"); foreach (object x in l) Write(m, x); Put(m, "e"); return; }
            throw new ArgumentException("can't bencode " + o);
        }

        public static Dictionary<string, object> Dict(object d, string k)
        {
            Dictionary<string, object> dd = d as Dictionary<string, object>;
            object v;
            return dd != null && dd.TryGetValue(k, out v) ? v as Dictionary<string, object> : null;
        }
        public static byte[] Bytes(object d, string k)
        {
            Dictionary<string, object> dd = d as Dictionary<string, object>;
            object v;
            return dd != null && dd.TryGetValue(k, out v) ? v as byte[] : null;
        }
        public static long Num(object d, string k)
        {
            Dictionary<string, object> dd = d as Dictionary<string, object>;
            object v;
            return dd != null && dd.TryGetValue(k, out v) && v is long ? (long)v : 0;
        }
        public static string Text(object d, string k)
        {
            byte[] b = Bytes(d, k);
            return b == null ? null : Encoding.UTF8.GetString(b);
        }
        public static List<object> List(object d, string k)
        {
            Dictionary<string, object> dd = d as Dictionary<string, object>;
            object v;
            return dd != null && dd.TryGetValue(k, out v) ? v as List<object> : null;
        }
    }

    public class TorrentFile
    {
        public int Index;
        public string Path;
        public long Length;
        public long Offset;
        public bool Pad;
    }

    /// <summary>A torrent's "info": its files and the hash of every piece.</summary>
    public class TorrentInfo
    {
        public string Name;
        public long PieceLength;
        public int PieceCount;
        public byte[] Hashes;
        public long Total;
        public readonly List<TorrentFile> Files = new List<TorrentFile>();

        public static TorrentInfo Parse(byte[] raw)
        {
            Dictionary<string, object> d = Bencode.Decode(raw) as Dictionary<string, object>;
            if (d == null) throw new FormatException("no info");
            TorrentInfo t = new TorrentInfo();
            t.Name = Bencode.Text(d, "name.utf-8") ?? Bencode.Text(d, "name") ?? "video";
            t.PieceLength = Bencode.Num(d, "piece length");
            t.Hashes = Bencode.Bytes(d, "pieces");
            if (t.PieceLength <= 0 || t.PieceLength > (64L << 20) || t.Hashes == null || t.Hashes.Length % 20 != 0) throw new FormatException("bad pieces");
            t.PieceCount = t.Hashes.Length / 20;
            List<object> files = Bencode.List(d, "files");
            long off = 0;
            if (files != null)
            {
                foreach (object fo in files)
                {
                    long len = Bencode.Num(fo, "length");
                    List<object> parts = Bencode.List(fo, "path.utf-8") ?? Bencode.List(fo, "path");
                    string path = parts == null ? "file" : string.Join("/", parts.Select(p => Encoding.UTF8.GetString(p as byte[] ?? new byte[0])));
                    string attr = Bencode.Text(fo, "attr") ?? "";
                    TorrentFile f = new TorrentFile();
                    f.Index = t.Files.Count; f.Path = path; f.Length = len; f.Offset = off; f.Pad = attr.IndexOf('p') >= 0 || path.Contains("_____padding_file");
                    t.Files.Add(f);
                    off += len;
                }
            }
            else
            {
                TorrentFile f = new TorrentFile();
                f.Path = t.Name; f.Length = Bencode.Num(d, "length"); f.Offset = 0;
                t.Files.Add(f);
                off = f.Length;
            }
            t.Total = off;
            if (t.Total <= 0 || (t.Total + t.PieceLength - 1) / t.PieceLength != t.PieceCount) throw new FormatException("pieces don't match the size");
            return t;
        }

        public int PieceSize(int i) { return i == PieceCount - 1 ? (int)(Total - PieceLength * (PieceCount - 1)) : (int)PieceLength; }
    }

    /// <summary>The pieces kept on disk, in files of about 32 MB, so parts far from the player can be let go.</summary>
    class PieceStore
    {
        readonly string dir;
        readonly long pieceLen;
        public readonly int PerChunk;
        readonly Dictionary<int, FileStream> open = new Dictionary<int, FileStream>();
        readonly List<int> lru = new List<int>();
        readonly Dictionary<int, long> sizes = new Dictionary<int, long>();
        bool closed;

        public PieceStore(string dir, long pieceLen)
        {
            this.dir = dir;
            this.pieceLen = pieceLen;
            PerChunk = (int)Math.Max(1, (32L << 20) / pieceLen);
            foreach (string f in Directory.GetFiles(dir, "c*.part"))
            {
                int c;
                if (int.TryParse(Path.GetFileNameWithoutExtension(f).Substring(1), NumberStyles.Integer, CultureInfo.InvariantCulture, out c)) sizes[c] = new FileInfo(f).Length;
            }
        }

        public int ChunkOf(int piece) { return piece / PerChunk; }
        string FileOf(int c) { return Path.Combine(dir, "c" + c.ToString(CultureInfo.InvariantCulture) + ".part"); }

        FileStream Get(int c, bool create)
        {
            FileStream fs;
            if (open.TryGetValue(c, out fs)) { lru.Remove(c); lru.Add(c); return fs; }
            string p = FileOf(c);
            if (!create && !File.Exists(p)) return null;
            fs = new FileStream(p, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete, 1 << 16);
            open[c] = fs;
            lru.Add(c);
            if (lru.Count > 12) { int old = lru[0]; lru.RemoveAt(0); open[old].Dispose(); open.Remove(old); }
            if (!sizes.ContainsKey(c)) sizes[c] = fs.Length;
            return fs;
        }

        public void Write(int piece, int begin, byte[] b, int o, int n)
        {
            lock (this)
            {
                if (closed) throw new IOException("closed");
                int c = ChunkOf(piece);
                FileStream fs = Get(c, true);
                long at = (long)(piece % PerChunk) * pieceLen + begin;
                fs.Position = at;
                fs.Write(b, o, n);
                long s;
                if (!sizes.TryGetValue(c, out s) || at + n > s) sizes[c] = at + n;
            }
        }

        public int Read(int piece, int begin, byte[] b, int o, int n)
        {
            lock (this)
            {
                if (closed) return 0;
                FileStream fs = Get(ChunkOf(piece), false);
                if (fs == null) return 0;
                long at = (long)(piece % PerChunk) * pieceLen + begin;
                if (at + n > fs.Length) return 0;
                fs.Position = at;
                int got = 0;
                while (got < n) { int k = fs.Read(b, o + got, n - got); if (k <= 0) break; got += k; }
                return got;
            }
        }

        public bool Has(int chunk) { lock (this) return sizes.ContainsKey(chunk); }
        public long Size() { lock (this) return sizes.Values.Sum(); }
        public List<int> Chunks() { lock (this) return sizes.Keys.ToList(); }

        public long Drop(int c)
        {
            lock (this)
            {
                FileStream fs;
                if (open.TryGetValue(c, out fs)) { fs.Dispose(); open.Remove(c); lru.Remove(c); }
                long s;
                sizes.TryGetValue(c, out s);
                sizes.Remove(c);
                try { File.Delete(FileOf(c)); } catch { }
                return s;
            }
        }

        public void Flush() { lock (this) foreach (FileStream fs in open.Values) { try { fs.Flush(); } catch { } } }
        public void Close() { lock (this) { closed = true; foreach (FileStream fs in open.Values) { try { fs.Dispose(); } catch { } } open.Clear(); lru.Clear(); } }
    }

    class Cand
    {
        public readonly IPEndPoint Ep;
        public int Fails;
        public DateTime Tried;
        public bool Busy;
        public Cand(IPEndPoint ep) { Ep = ep; }
    }

    class Peer
    {
        public readonly Cand Cand;
        public IPEndPoint Ep { get { return Cand.Ep; } }
        public TcpClient Tcp;
        public NetworkStream Net;
        public readonly BlockingCollection<byte[]> Out = new BlockingCollection<byte[]>();
        public int Queued;
        public bool Ext, Choking = true, Interested, AmChoking = true, HaveAll, Closed;
        public bool[] Bits;
        byte[] rawBits;
        readonly List<int> early = new List<int>();
        public int UtMeta, UtPex, Reqq = 250;
        public long MetaSize;
        public readonly Dictionary<long, DateTime> Mine = new Dictionary<long, DateTime>();   // our requests: piece<<32|block -> when
        public long Got, GotMark;
        public double Rate;
        public int Timeouts;
        public readonly DateTime Since = DateTime.UtcNow;

        public Peer(Cand c) { Cand = c; }

        public void Send(byte[] m)
        {
            if (Closed) return;
            try { Interlocked.Add(ref Queued, m.Length); Out.Add(m); } catch (InvalidOperationException) { }
        }

        public void Close()
        {
            if (Closed) return;
            Closed = true;
            try { Out.CompleteAdding(); } catch { }
            try { if (Tcp != null) Tcp.Close(); } catch { }
        }

        public bool Has(int i) { return HaveAll || (Bits != null && i >= 0 && i < Bits.Length && Bits[i]); }

        public void SetHave(int i, TorrentInfo info)
        {
            if (info == null) { if (early.Count < 100000) early.Add(i); return; }
            if (Bits == null) Bits = new bool[info.PieceCount];
            if (i >= 0 && i < Bits.Length) Bits[i] = true;
        }

        public void SetBitfield(byte[] raw, TorrentInfo info)
        {
            if (info == null) { rawBits = raw; return; }
            Bits = new bool[info.PieceCount];
            for (int i = 0; i < Bits.Length && (i >> 3) < raw.Length; i++) Bits[i] = ((raw[i >> 3] >> (7 - (i & 7))) & 1) != 0;
        }

        /// <summary>What it said it has before the file list was known.</summary>
        public void Apply(TorrentInfo info)
        {
            if (rawBits != null) SetBitfield(rawBits, info);
            foreach (int i in early) SetHave(i, info);
            rawBits = null;
            early.Clear();
        }

        public int Depth() { return Math.Max(8, Math.Min(Reqq, (int)(Rate * 3 / 16384) + 8)); }
    }

    class Piece
    {
        public readonly int Index, Size, Blocks;
        public readonly bool[] Got;
        public readonly List<Peer>[] Asked;
        public readonly DateTime[] At;
        public int Count, Free, Cursor;
        public bool Checking;

        public Piece(int index, int size)
        {
            Index = index; Size = size;
            Blocks = (size + 16383) / 16384;
            Got = new bool[Blocks];
            Asked = new List<Peer>[Blocks];
            At = new DateTime[Blocks];
            Free = Blocks;
        }

        public int BlockLen(int b) { return b == Blocks - 1 ? Size - b * 16384 : 16384; }
        bool Open(int b) { return !Got[b] && (Asked[b] == null || Asked[b].Count == 0); }

        public void Ask(int b, Peer p)
        {
            if (Asked[b] == null) Asked[b] = new List<Peer>(1);
            if (Open(b)) { Free--; At[b] = DateTime.UtcNow; }
            Asked[b].Add(p);
            while (Cursor < Blocks && !Open(Cursor)) Cursor++;
        }

        /// <summary>p's request for block b is gone (answered elsewhere, timed out, choked, closed).</summary>
        public void Unask(int b, Peer p)
        {
            if (Asked[b] == null || !Asked[b].Remove(p)) return;
            if (Open(b)) { Free++; if (b < Cursor) Cursor = b; }
        }

        public void Reset()
        {
            for (int b = 0; b < Blocks; b++) { Got[b] = false; if (Asked[b] != null) Asked[b].Clear(); }
            Count = 0; Free = Blocks; Cursor = 0; Checking = false;
        }
    }

    class Reader
    {
        public long Pos, End;
        public DateTime Touched = DateTime.UtcNow;
        public bool Virtual;
    }

    class Tracker
    {
        public string Url;
        public DateTime Next;
        public int Fails;
        public bool Busy, Started;
    }

    public class Torrent
    {
        const int Block = 16384;
        const int UtMetaId = 1, UtPexId = 2;
        static readonly string[] Extra = {
            "udp://tracker.opentrackr.org:1337/announce", "udp://open.demonii.com:1337/announce", "udp://open.stealth.si:80/announce",
            "udp://tracker.torrent.eu.org:451/announce", "udp://exodus.desync.com:6969/announce", "udp://explodie.org:6969/announce",
            "udp://tracker.openbittorrent.com:6969/announce", "udp://tracker.dler.org:6969/announce", "udp://opentracker.io:6969/announce",
            "udp://tracker.qu.ax:6969/announce", "http://tracker.opentrackr.org:1337/announce", "http://tracker.bt4g.com:2095/announce" };

        public readonly string Hex;
        readonly byte[] hash;
        readonly string dir;
        readonly Dht dht;
        readonly byte[] myId = Torrents.PeerId;
        readonly object gate = new object();
        const int MaxPeers = 60;
        long cacheLimit = 8L << 30;

        TorrentInfo info;
        byte[] infoRaw;
        byte[] metaBuf;
        bool[] metaGot;
        DateTime metaAsked;
        bool[] have;
        int haveCount;
        bool haveDirty;
        readonly Dictionary<int, Piece> active = new Dictionary<int, Piece>();
        PieceStore store;
        readonly Dictionary<string, Cand> pool = new Dictionary<string, Cand>();
        readonly List<Peer> peers = new List<Peer>();
        int connecting;
        readonly List<Reader> readers = new List<Reader>();
        readonly List<Tracker> trackers = new List<Tracker>();
        int selected = -1;
        long lastPos = -1;
        List<int> prio = new List<int>();
        HashSet<int> urgent = new HashSet<int>();
        bool prioDirty = true, moved;   // moved: something the player needs now is new (it jumped)
        int prioCore;                   // prio's first entries: near the players, the file's ends, ahead (not the room's rest)
        int called;                     // requests called off since the last log line about it
        DateTime calledAt;
        DateTime prioAt;
        long downBytes, upBytes, rateMark;
        double rate;
        DateTime lastUse = DateTime.UtcNow, lastReader = DateTime.UtcNow, dhtAt = DateTime.MinValue;
        volatile bool stopped;
        TcpListener http;
        int port;
        Reader focus;                       // the room's player, which reads its own copy (fed below)
        int sinkFile = -1;
        Action<long, byte[], int> sink;     // the room's copy: (offset in the file, bytes, count)
        DateTime sinkAt;
        HashSet<int> skip = new HashSet<int>();   // pieces the room's copy has already (from the host)

        public bool Stopped { get { return stopped; } }

        public Torrent(string hex, string dir, IEnumerable<string> tr, Dht dht)
        {
            Hex = hex;
            hash = new byte[20];
            for (int i = 0; i < 20; i++) hash[i] = byte.Parse(hex.Substring(i * 2, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            this.dir = dir;
            this.dht = dht;
            AddTrackers(tr);
            AddTrackers(Extra);
        }

        public void AddTrackers(IEnumerable<string> tr)
        {
            if (tr == null) return;
            lock (gate)
            {
                foreach (string u in tr)
                {
                    string url = (u ?? "").Trim();
                    if (!(url.StartsWith("udp://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || url.StartsWith("https://", StringComparison.OrdinalIgnoreCase))) continue;
                    if (trackers.Count >= 40 || trackers.Any(t => t.Url == url)) continue;
                    Tracker k = new Tracker();
                    k.Url = url;
                    trackers.Add(k);
                }
            }
        }

        public void Start()
        {
            Directory.CreateDirectory(dir);
            try { Directory.SetLastWriteTimeUtc(dir, DateTime.UtcNow); } catch { }
            try
            {
                long free = new DriveInfo(Path.GetPathRoot(Path.GetFullPath(dir))).AvailableFreeSpace;
                cacheLimit = Math.Max(1L << 30, Math.Min(8L << 30, free / 4));
            }
            catch { }
            try
            {
                string f = Path.Combine(dir, "info.bin");
                if (File.Exists(f)) { byte[] raw = File.ReadAllBytes(f); if (Same(Sha1(raw, raw.Length), 0, hash, 0, 20)) SetInfo(raw); }
            }
            catch { }
            http = new TcpListener(IPAddress.Loopback, 0);
            http.Start();
            port = ((IPEndPoint)http.LocalEndpoint).Port;
            Torrents.Spawn(ServeLoop, "bt-http");
            Torrents.Spawn(Tick, "bt-tick");
            Paths.Log("torrent: opening " + Hex + (info != null ? " (" + info.Name + ", from its cache)" : ""));
        }

        public void Touch() { lock (gate) lastUse = DateTime.UtcNow; }

        public bool Idle(TimeSpan span)
        {
            lock (gate)
            {
                DateTime now = DateTime.UtcNow;
                return readers.Count == 0 && sink == null && now - lastUse > span && now - lastReader > span;
            }
        }

        public void Stop()
        {
            if (stopped) return;
            stopped = true;
            try { http.Stop(); } catch { }
            List<Peer> ps;
            lock (gate) { ps = peers.ToList(); sink = null; Monitor.PulseAll(gate); }
            foreach (Peer p in ps) p.Close();
            SaveHave();
            if (store != null) store.Close();
            Paths.Log("torrent: closed " + (info != null ? info.Name : Hex) + " (" + Fmt.Size(downBytes) + " fetched, " + Fmt.Size(upBytes) + " shared)");
        }

        // ---------------------------------------------------------------- what the page asks

        public Dictionary<string, object> Status()
        {
            lock (gate)
            {
                lastUse = DateTime.UtcNow;
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["hash"] = Hex;
                d["peers"] = peers.Count;
                d["known"] = pool.Count;
                d["speed"] = (long)rate;
                d["meta"] = info != null;
                if (info != null)
                {
                    d["name"] = info.Name;
                    d["files"] = info.Files.Where(f => !f.Pad).Select(f =>
                    {
                        Dictionary<string, object> x = new Dictionary<string, object>();
                        x["i"] = f.Index; x["path"] = f.Path; x["size"] = f.Length;
                        return (object)x;
                    }).ToArray();
                    if (selected >= 0)
                    {
                        TorrentFile f = info.Files[selected];
                        d["file"] = selected;
                        d["size"] = f.Length;
                        d["ready"] = Contiguous(f, 0);
                        d["tail"] = f.Length == 0 || have[PieceOf(f.Offset + f.Length - 1)];
                        d["have"] = HaveIn(f);
                    }
                }
                return d;
            }
        }

        /// <summary>Which file will play: it's fetched first from its start and end, and served at the link returned.</summary>
        public Dictionary<string, object> Select(int file)
        {
            lock (gate)
            {
                if (info == null) throw new Problem("The torrent's file list hasn't come yet.");
                if (file < 0 || file >= info.Files.Count || info.Files[file].Pad) throw new Problem("That torrent has no such file.");
                selected = file;
                prioDirty = true;
                lastUse = DateTime.UtcNow;
                TorrentFile f = info.Files[file];
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["url"] = "http://127.0.0.1:" + port.ToString(CultureInfo.InvariantCulture) + "/" + Hex + "/" + file.ToString(CultureInfo.InvariantCulture) + "/" + Uri.EscapeDataString(BaseName(f.Path));
                d["name"] = BaseName(f.Path);
                d["size"] = f.Length;
                FillAll();
                return d;
            }
        }

        /// <summary>The room's player is at pos of the file: fetch from there (it reads the room's copy, not the link).</summary>
        public void Focus(int file, long pos, List<long[]> got = null)
        {
            lock (gate)
            {
                if (info == null || file < 0 || file >= info.Files.Count) return;
                TorrentFile f = info.Files[file];
                selected = file;
                if (got != null)
                {
                    // pieces whose part of the file the room's copy has in full: nothing to fetch there
                    HashSet<int> sk = new HashSet<int>();
                    foreach (long[] g in got)
                    {
                        long a = f.Offset + Math.Max(0, g[0]), b = f.Offset + Math.Min(f.Length, g[1]);
                        if (b <= a) continue;
                        for (int i = PieceOf(a); i <= PieceOf(b - 1); i++)
                        {
                            long ps = Math.Max((long)i * info.PieceLength, f.Offset), pe = Math.Min((long)i * info.PieceLength + info.PieceSize(i), f.Offset + f.Length);
                            if (ps >= a && pe <= b) sk.Add(i);
                        }
                    }
                    if (!sk.SetEquals(skip)) { skip = sk; prioDirty = true; }
                }
                if (focus == null) { focus = new Reader(); focus.Virtual = true; readers.Add(focus); }
                long p = f.Offset + Math.Max(0, Math.Min(f.Length - 1, pos));
                if (PieceOf(p) != PieceOf(focus.Pos)) prioDirty = true;
                focus.Pos = p;
                focus.End = f.Offset + f.Length;
                focus.Touched = DateTime.UtcNow;
                sinkAt = DateTime.UtcNow;
                lastUse = DateTime.UtcNow;
            }
            FillAll();
        }

        /// <summary>The room's copy of a file: every checked piece of it is written there as well (those here already, at once).</summary>
        public void Feed(int file, Action<long, byte[], int> write)
        {
            List<int> now = new List<int>();
            TorrentFile f;
            lock (gate)
            {
                if (info == null || file < 0 || file >= info.Files.Count) throw new Problem("The torrent's file list hasn't come yet.");
                f = info.Files[file];
                sinkFile = file;
                sink = write;
                sinkAt = DateTime.UtcNow;
                selected = file;
                prioDirty = true;
                if (f.Length > 0) for (int i = PieceOf(f.Offset); i <= PieceOf(f.Offset + f.Length - 1); i++) if (have[i]) now.Add(i);
            }
            Torrents.Spawn(() => { foreach (int i in now) { if (stopped) return; ToSink(i); } }, "bt-feed");
        }

        // ---------------------------------------------------------------- the housekeeping, twice a second

        void Tick()
        {
            int n = 0;
            while (!stopped)
            {
                Thread.Sleep(500);
                n++;
                try { Housekeep(n); }
                catch (Exception ex) { Paths.Log("torrent: " + ex.GetType().Name + " " + ex.Message); }
            }
        }

        void Housekeep(int n)
        {
            DateTime now = DateTime.UtcNow;
            lock (gate)
            {
                if (n % 2 == 0) Rates();
                Timeouts(now);
                if (focus != null && (now - focus.Touched).TotalSeconds > 15) { readers.Remove(focus); focus = null; prioDirty = true; }
                if (sink != null && (now - sinkAt).TotalSeconds > 120) { sink = null; prioDirty = true; }   // the room went quiet
                if (info == null && metaBuf != null && (now - metaAsked).TotalSeconds > 6) foreach (Peer p in peers) AskMeta(p);
            }
            FillAll();
            Connect();
            if (n % 20 == 0) Chokes();
            Announce(now);
            int count;
            lock (gate) count = peers.Count;
            if ((now - dhtAt).TotalSeconds > (count < 15 ? 45 : 300)) { dhtAt = now; dht.Lookup(hash, AddPeer, () => stopped); }
            if (n % 20 == 0) Evict();
            if (n % 60 == 0) SaveHave();
            if (n % 120 == 0 && info != null) Paths.Log("torrent: " + info.Name + " · " + count + " peers · " + Fmt.Size((long)rate) + "/s");
            if (Idle(TimeSpan.FromMinutes(10))) Stop();
        }

        void Rates()
        {
            foreach (Peer p in peers) { long d = p.Got - p.GotMark; p.GotMark = p.Got; p.Rate = p.Rate * 0.6 + d * 0.4; }
            long dd = downBytes - rateMark;
            rateMark = downBytes;
            rate = rate * 0.6 + dd * 0.4;
            if (rate < 1024) rate = dd;
        }

        void Timeouts(DateTime now)
        {
            foreach (Peer p in peers)
            {
                List<long> late = null;
                foreach (KeyValuePair<long, DateTime> r in p.Mine)
                {
                    int pi = (int)(r.Key >> 32);
                    double limit = urgent.Contains(pi) ? 8 : 30;
                    if ((now - r.Value).TotalSeconds > limit) { if (late == null) late = new List<long>(); late.Add(r.Key); }
                }
                if (late == null) continue;
                foreach (long k in late)
                {
                    int pi = (int)(k >> 32), bi = (int)(k & 0xffffffff);
                    Unrequest(p, pi, bi);
                    Piece pc;
                    if (active.TryGetValue(pi, out pc)) p.Send(Request(8, pi, bi * Block, pc.BlockLen(bi)));
                    p.Timeouts++;
                }
                if (p.Timeouts > 12 && p.Rate < 4096) p.Close();
            }
        }

        // ---------------------------------------------------------------- peers

        public void AddPeer(IPEndPoint ep)
        {
            if (ep == null || ep.Port <= 0 || ep.AddressFamily != AddressFamily.InterNetwork) return;
            byte[] a = ep.Address.GetAddressBytes();
            if (a[0] == 0 || a[0] >= 224) return;
            string k = ep.ToString();
            lock (gate) { if (pool.Count < 4000 && !pool.ContainsKey(k)) pool[k] = new Cand(ep); }
        }

        void Connect()
        {
            List<Cand> go = new List<Cand>();
            lock (gate)
            {
                int room = Math.Min(MaxPeers - peers.Count - connecting, 30 - connecting);
                if (room <= 0) return;
                DateTime now = DateTime.UtcNow;
                foreach (Cand c in pool.Values)
                {
                    if (go.Count >= room) break;
                    if (c.Busy || c.Fails >= 5) continue;
                    if (c.Fails > 0 && (now - c.Tried).TotalSeconds < 30 << c.Fails) continue;
                    if (c.Fails == 0 && c.Tried != DateTime.MinValue && (now - c.Tried).TotalSeconds < 60) continue;
                    c.Busy = true;
                    c.Tried = now;
                    connecting++;
                    go.Add(c);
                }
            }
            foreach (Cand c in go) { Cand cc = c; Torrents.Spawn(() => RunPeer(cc), "bt-peer"); }
        }

        void RunPeer(Cand c)
        {
            Peer p = new Peer(c);
            bool registered = false;
            try
            {
                TcpClient tcp = new TcpClient(AddressFamily.InterNetwork);
                p.Tcp = tcp;
                IAsyncResult ar = tcp.BeginConnect(c.Ep.Address, c.Ep.Port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(5000) || stopped) { tcp.Close(); return; }
                tcp.EndConnect(ar);
                tcp.NoDelay = true;
                tcp.ReceiveTimeout = 15000;
                tcp.SendTimeout = 30000;
                NetworkStream s = tcp.GetStream();
                byte[] hs = new byte[68];
                hs[0] = 19;
                Encoding.ASCII.GetBytes("BitTorrent protocol").CopyTo(hs, 1);
                hs[25] |= 0x10;   // the extension protocol: file lists and more peers
                Buffer.BlockCopy(hash, 0, hs, 28, 20);
                Buffer.BlockCopy(myId, 0, hs, 48, 20);
                s.Write(hs, 0, 68);
                byte[] th = new byte[68];
                ReadFully(s, th, 68);
                if (th[0] != 19 || Encoding.ASCII.GetString(th, 1, 19) != "BitTorrent protocol" || !Same(th, 28, hash, 0, 20) || Same(th, 48, myId, 0, 20)) return;
                p.Ext = (th[25] & 0x10) != 0;
                p.Net = s;
                Torrents.Spawn(() => Writer(p), "bt-out");
                lock (gate)
                {
                    if (stopped) return;
                    connecting--;
                    registered = true;
                    peers.Add(p);
                }
                if (p.Ext) SendExtHandshake(p);
                lock (gate) { if (info != null && haveCount > 0) p.Send(Bitfield()); }
                p.Send(Msg(2));   // interested
                tcp.ReceiveTimeout = 200000;
                Loop(p, s);
            }
            catch (Exception) { }
            finally
            {
                lock (gate)
                {
                    if (!registered) connecting--;
                    peers.Remove(p);
                    Release(p);
                    c.Busy = false;
                    if (p.Got == 0) c.Fails++; else c.Fails = 0;
                }
                p.Close();
            }
        }

        void Writer(Peer p)
        {
            try
            {
                foreach (byte[] m in p.Out.GetConsumingEnumerable())
                {
                    p.Net.Write(m, 0, m.Length);
                    Interlocked.Add(ref p.Queued, -m.Length);
                }
            }
            catch { }
            finally { p.Close(); }
        }

        void Loop(Peer p, NetworkStream s)
        {
            byte[] head = new byte[4];
            byte[] buf = new byte[Block + 64];
            while (!stopped && !p.Closed)
            {
                ReadFully(s, head, 4);
                int len = BE32(head, 0);
                if (len == 0) continue;
                if (len < 0 || len > (4 << 20)) throw new IOException("message too long");
                if (len > buf.Length) buf = new byte[len];
                ReadFully(s, buf, len);
                Handle(p, buf[0], buf, 1, len - 1);
            }
        }

        void Handle(Peer p, byte id, byte[] b, int o, int n)
        {
            switch (id)
            {
                case 0: lock (gate) { p.Choking = true; Release(p); } break;
                case 1: lock (gate) p.Choking = false; Fill(p); break;
                case 2:
                    lock (gate)
                    {
                        p.Interested = true;
                        if (p.AmChoking && peers.Count(x => !x.AmChoking) < 4) { p.AmChoking = false; p.Send(Msg(1)); }
                    }
                    break;
                case 3: lock (gate) p.Interested = false; break;
                case 4: if (n >= 4) { lock (gate) p.SetHave(BE32(b, o), info); Fill(p); } break;
                case 5:
                    {
                        byte[] raw = new byte[n];
                        Buffer.BlockCopy(b, o, raw, 0, n);
                        lock (gate) p.SetBitfield(raw, info);
                        Fill(p);
                        break;
                    }
                case 6: if (n >= 12) Upload(p, BE32(b, o), BE32(b, o + 4), BE32(b, o + 8)); break;
                case 7: if (n >= 8) Got(p, BE32(b, o), BE32(b, o + 4), b, o + 8, n - 8); break;
                case 9: if (n >= 2) dht.AddNode(new IPEndPoint(p.Ep.Address, (b[o] << 8) | b[o + 1])); break;
                case 14: lock (gate) p.HaveAll = true; Fill(p); break;
                case 16: if (n >= 12) lock (gate) Unrequest(p, BE32(b, o), BE32(b, o + 4) / Block); break;
                case 20: if (n >= 1) Extended(p, b[o], b, o + 1, n - 1); break;
            }
        }

        void SendExtHandshake(Peer p)
        {
            Dictionary<string, object> m = new Dictionary<string, object>();
            m["ut_metadata"] = (long)UtMetaId;
            m["ut_pex"] = (long)UtPexId;
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["m"] = m;
            d["v"] = "RD Wave";
            d["reqq"] = 500L;
            lock (gate) if (infoRaw != null) d["metadata_size"] = (long)infoRaw.Length;
            p.Send(Ext(0, d, null, 0, 0));
        }

        void Extended(Peer p, byte eid, byte[] b, int o, int n)
        {
            byte[] body = new byte[n];
            Buffer.BlockCopy(b, o, body, 0, n);
            int end = 0;
            Dictionary<string, object> d;
            try { d = Bencode.Decode(body, ref end, n) as Dictionary<string, object>; }
            catch { return; }
            if (d == null) return;
            if (eid == 0)
            {
                Dictionary<string, object> m = Bencode.Dict(d, "m");
                lock (gate)
                {
                    p.UtMeta = (int)Bencode.Num(m, "ut_metadata");
                    p.UtPex = (int)Bencode.Num(m, "ut_pex");
                    long reqq = Bencode.Num(d, "reqq");
                    if (reqq > 0) p.Reqq = (int)Math.Min(reqq, 500);
                    p.MetaSize = Bencode.Num(d, "metadata_size");
                    if (info == null && metaBuf == null && p.MetaSize > 0 && p.MetaSize < (16 << 20))
                    {
                        metaBuf = new byte[p.MetaSize];
                        metaGot = new bool[(p.MetaSize + 16383) / 16384];
                    }
                    if (info == null) AskMeta(p);
                }
                return;
            }
            if (eid == UtMetaId)
            {
                long type = Bencode.Num(d, "msg_type"), piece = Bencode.Num(d, "piece");
                if (type == 0)
                {
                    // they ask us for the file list
                    lock (gate)
                    {
                        if (p.UtMeta <= 0) return;
                        Dictionary<string, object> r = new Dictionary<string, object>();
                        r["piece"] = piece;
                        if (infoRaw == null || piece < 0 || piece * 16384 >= infoRaw.Length) { r["msg_type"] = 2L; p.Send(Ext(p.UtMeta, r, null, 0, 0)); return; }
                        r["msg_type"] = 1L;
                        r["total_size"] = (long)infoRaw.Length;
                        int at = (int)piece * 16384;
                        p.Send(Ext(p.UtMeta, r, infoRaw, at, Math.Min(16384, infoRaw.Length - at)));
                    }
                }
                else if (type == 1)
                {
                    byte[] whole = null;
                    lock (gate)
                    {
                        if (info != null || metaBuf == null || piece < 0 || piece >= metaGot.Length || metaGot[piece]) return;
                        int at = (int)piece * 16384;
                        int len = Math.Min(16384, metaBuf.Length - at);
                        if (n - end != len) return;
                        Buffer.BlockCopy(body, end, metaBuf, at, len);
                        metaGot[piece] = true;
                        if (metaGot.All(x => x)) whole = metaBuf;
                    }
                    if (whole != null)
                    {
                        if (Same(Sha1(whole, whole.Length), 0, hash, 0, 20))
                        {
                            try { SetInfo(whole); }
                            catch (Exception ex) { Paths.Log("torrent: its file list can't be read: " + ex.Message); lock (gate) { metaBuf = null; metaGot = null; } }
                        }
                        else lock (gate) { metaBuf = null; metaGot = null; }   // someone sent a wrong one: start over
                    }
                }
                return;
            }
            if (eid == UtPexId)
            {
                byte[] added = Bencode.Bytes(d, "added");
                if (added != null) foreach (IPEndPoint ep in Compact(added, 0, added.Length)) AddPeer(ep);
            }
        }

        /// <summary>Asks p for the parts of the file list still missing (under gate).</summary>
        void AskMeta(Peer p)
        {
            if (info != null || metaBuf == null || p.UtMeta <= 0 || p.MetaSize != metaBuf.Length) return;
            for (int i = 0; i < metaGot.Length; i++)
            {
                if (metaGot[i]) continue;
                Dictionary<string, object> r = new Dictionary<string, object>();
                r["msg_type"] = 0L;
                r["piece"] = (long)i;
                p.Send(Ext(p.UtMeta, r, null, 0, 0));
            }
            metaAsked = DateTime.UtcNow;
        }

        void SetInfo(byte[] raw)
        {
            TorrentInfo ti = TorrentInfo.Parse(raw);
            lock (gate)
            {
                if (info != null) return;
                info = ti;
                infoRaw = raw;
                metaBuf = null;
                metaGot = null;
                have = new bool[ti.PieceCount];
                store = new PieceStore(dir, ti.PieceLength);
                LoadHave();
                foreach (Peer p in peers) p.Apply(ti);
                prioDirty = true;
                Monitor.PulseAll(gate);
            }
            try { File.WriteAllBytes(Path.Combine(dir, "info.bin"), raw); } catch { }
            Paths.Log("torrent: " + ti.Name + " · " + ti.Files.Count(f => !f.Pad) + " file(s), " + Fmt.Size(ti.Total));
            FillAll();
        }

        void Chokes()
        {
            lock (gate)
            {
                List<Peer> keen = peers.Where(p => p.Interested).OrderByDescending(p => p.Rate).ToList();
                for (int i = 0; i < keen.Count; i++)
                {
                    bool unchoke = i < 4;
                    if (unchoke == !keen[i].AmChoking) continue;
                    keen[i].AmChoking = !unchoke;
                    keen[i].Send(Msg(unchoke ? (byte)1 : (byte)0));
                }
            }
        }

        // ---------------------------------------------------------------- pieces

        int PieceOf(long pos) { return (int)(pos / info.PieceLength); }

        void FillAll()
        {
            List<Peer> ps;
            lock (gate)
            {
                if (info != null) { Prio(); if (moved) { moved = false; Preempt(); } }
                ps = peers.ToList();
            }
            foreach (Peer p in ps) Fill(p);
        }

        /// <summary>The player jumped: what each peer was still asked for elsewhere is called off when it has a part the
        /// player now waits for, so that comes next (a peer sends what it was asked for in order).</summary>
        void Preempt()
        {
            // what's still wanted soon stays asked for (when the player only moved on, that's all of it)
            HashSet<int> soon = new HashSet<int>(prio.Take(prioCore));
            foreach (Peer p in peers)
            {
                if (p.Closed || p.Choking || p.Mine.Count == 0) continue;
                bool helps = false;
                foreach (int pi in urgent)
                {
                    if (have[pi] || !p.Has(pi)) continue;
                    Piece pc;
                    if (!active.TryGetValue(pi, out pc) || (pc.Free > 0 && !pc.Checking)) { helps = true; break; }
                }
                if (!helps) continue;
                int n = 0;
                foreach (long k in p.Mine.Keys.ToList())
                {
                    int pi = (int)(k >> 32), bi = (int)(k & 0xffffffff);
                    Piece pc;
                    if (soon.Contains(pi) || !active.TryGetValue(pi, out pc) || bi >= pc.Blocks) continue;
                    Unrequest(p, pi, bi);
                    p.Send(Request(8, pi, bi * Block, pc.BlockLen(bi)));
                    n++;
                }
                called += n;
                if (called > 0 && (DateTime.UtcNow - calledAt).TotalSeconds > 10)
                {
                    Paths.Log("torrent: called off " + called + " request(s) no longer needed (a jump, or the room's copy got them)");
                    called = 0;
                    calledAt = DateTime.UtcNow;
                }
            }
        }

        void Fill(Peer p)
        {
            lock (gate)
            {
                if (info == null || p.Choking || p.Closed || stopped) return;
                int max = p.Depth();
                while (p.Mine.Count < max)
                {
                    long k = Pick(p);
                    if (k < 0) break;
                    int pi = (int)(k >> 32), bi = (int)(k & 0xffffffff);
                    Piece pc = active[pi];
                    pc.Ask(bi, p);
                    p.Mine[k] = DateTime.UtcNow;
                    p.Send(Request(6, pi, bi * Block, pc.BlockLen(bi)));
                }
            }
        }

        static long Key(int pi, int bi) { return ((long)pi << 32) | (uint)bi; }

        /// <summary>The next block to ask p for: in the order the player needs them; a slow one again from a second peer when it's urgent.</summary>
        long Pick(Peer p)
        {
            Prio();
            DateTime now = DateTime.UtcNow;
            foreach (int pi in prio)
            {
                if (have[pi] || !p.Has(pi)) continue;
                Piece pc;
                if (!active.TryGetValue(pi, out pc)) { pc = new Piece(pi, info.PieceSize(pi)); active[pi] = pc; }
                if (pc.Checking) continue;
                if (pc.Free > 0)
                    for (int bi = pc.Cursor; bi < pc.Blocks; bi++)
                        if (!pc.Got[bi] && (pc.Asked[bi] == null || pc.Asked[bi].Count == 0)) return Key(pi, bi);
                if (!urgent.Contains(pi)) continue;
                for (int bi = 0; bi < pc.Blocks; bi++)
                {
                    List<Peer> a = pc.Asked[bi];
                    if (pc.Got[bi] || a == null || a.Count == 0 || a.Count >= 3 || a.Contains(p)) continue;
                    if ((now - pc.At[bi]).TotalMilliseconds > 2500) return Key(pi, bi);
                }
            }
            return -1;
        }

        long Ahead(long fileLen) { return Math.Min(Math.Min(2L << 30, cacheLimit / 2), Math.Max(300L << 20, fileLen / 6)); }

        /// <summary>Pieces in the order wanted: where each reader is (urgent), the file's start and end, then ahead of the readers.</summary>
        void Prio()
        {
            if (!prioDirty && (DateTime.UtcNow - prioAt).TotalMilliseconds < 1000) return;
            prioDirty = false;
            prioAt = DateTime.UtcNow;
            List<int> list = new List<int>();
            HashSet<int> seen = new HashSet<int>(), hot = new HashSet<int>();
            if (sink != null) seen.UnionWith(skip);   // the room's copy has those already
            long pl = info.PieceLength;
            List<Reader> rs = readers.OrderByDescending(r => r.Touched).ToList();
            int hotN = (int)Math.Max(2, (8L << 20) / pl);
            foreach (Reader r in rs)
            {
                if (r.End <= r.Pos) continue;
                int s = PieceOf(r.Pos), e = Math.Min(PieceOf(r.End - 1), s + hotN - 1);
                for (int i = s; i <= e; i++) if (seen.Add(i)) { list.Add(i); hot.Add(i); }
            }
            TorrentFile f = selected >= 0 ? info.Files[selected] : null;
            if (f != null && f.Length > 0)
            {
                int fs = PieceOf(f.Offset), fe = PieceOf(f.Offset + f.Length - 1);
                int headN = (int)Math.Max(1, (4L << 20) / pl), tailN = (int)Math.Max(1, (2L << 20) / pl);
                for (int i = fs; i <= Math.Min(fe, fs + headN - 1); i++) if (seen.Add(i)) { list.Add(i); if (rs.Count == 0) hot.Add(i); }
                for (int i = Math.Max(fs, fe - tailN + 1); i <= fe; i++) if (seen.Add(i)) { list.Add(i); if (rs.Count == 0) hot.Add(i); }
                long ahead = Ahead(f.Length);
                List<long> starts = rs.Count > 0 ? rs.Select(r => r.Pos).ToList() : new List<long> { lastPos >= 0 ? lastPos : f.Offset };
                foreach (long pos in starts)
                {
                    long from = Math.Max(pos, f.Offset), to = Math.Min(pos + ahead, f.Offset + f.Length);
                    if (to <= from) continue;
                    int s = PieceOf(from), e = Math.Min(fe, PieceOf(to - 1));
                    for (int i = s; i <= e; i++) if (seen.Add(i)) list.Add(i);
                }
                prioCore = list.Count;
                // the room's copy wants the whole file, a little at a time after what's ahead
                if (sink != null && sinkFile == selected) for (int i = fs; i <= fe; i++) if (seen.Add(i)) list.Add(i);
            }
            else prioCore = list.Count;
            // the player's spot changed (a jump, or its old connection closing after one): Preempt looks again
            if (!hot.SetEquals(urgent)) moved = true;
            prio = list;
            urgent = hot;
        }

        void Unrequest(Peer p, int pi, int bi)
        {
            long k = Key(pi, bi);
            if (!p.Mine.Remove(k)) return;
            Piece pc;
            if (active.TryGetValue(pi, out pc) && bi >= 0 && bi < pc.Blocks) pc.Unask(bi, p);
        }

        /// <summary>All of p's requests are off (choked, or gone).</summary>
        void Release(Peer p)
        {
            foreach (long k in p.Mine.Keys.ToList())
            {
                Piece pc;
                int pi = (int)(k >> 32), bi = (int)(k & 0xffffffff);
                if (active.TryGetValue(pi, out pc) && bi < pc.Blocks) pc.Unask(bi, p);
            }
            p.Mine.Clear();
        }

        void Got(Peer p, int pi, int begin, byte[] b, int o, int n)
        {
            Piece done = null;
            lock (gate)
            {
                p.Got += n;
                downBytes += n;
                if (info == null || pi < 0 || pi >= info.PieceCount || begin < 0 || begin % Block != 0) return;
                int bi = begin / Block;
                Unrequest(p, pi, bi);
                Piece pc;
                if (have[pi] || !active.TryGetValue(pi, out pc) || pc.Checking || bi >= pc.Blocks || n != pc.BlockLen(bi) || pc.Got[bi]) return;
                try { store.Write(pi, begin, b, o, n); }
                catch (IOException) { return; }
                bool wasOpen = pc.Asked[bi] == null || pc.Asked[bi].Count == 0;
                pc.Got[bi] = true;
                pc.Count++;
                if (wasOpen) pc.Free--;
                if (pc.Asked[bi] != null)
                {
                    foreach (Peer q in pc.Asked[bi])
                    {
                        // the same block was asked of another peer as well: not needed from it now
                        q.Mine.Remove(Key(pi, bi));
                        q.Send(Request(8, pi, begin, n));
                    }
                    pc.Asked[bi].Clear();
                }
                while (pc.Cursor < pc.Blocks && (pc.Got[pc.Cursor] || (pc.Asked[pc.Cursor] != null && pc.Asked[pc.Cursor].Count > 0))) pc.Cursor++;
                if (pc.Count == pc.Blocks) { pc.Checking = true; done = pc; }
            }
            if (done != null) Check(done);
            Fill(p);
        }

        void Check(Piece pc)
        {
            byte[] buf = new byte[pc.Size];
            bool ok = store.Read(pc.Index, 0, buf, 0, pc.Size) == pc.Size && Same(Sha1(buf, pc.Size), 0, info.Hashes, pc.Index * 20, 20);
            List<Peer> tell = null;
            lock (gate)
            {
                if (ok)
                {
                    if (!have[pc.Index]) haveCount++;
                    have[pc.Index] = true;
                    haveDirty = true;
                    active.Remove(pc.Index);
                    prioDirty = true;
                    tell = peers.ToList();
                    Monitor.PulseAll(gate);
                }
                else pc.Reset();
            }
            if (tell == null) return;
            byte[] m = new byte[9];
            BE32(m, 0, 5); m[4] = 4; BE32(m, 5, pc.Index);
            foreach (Peer p in tell) p.Send(m);
            if (sink != null) ToSink(pc.Index, buf);
        }

        /// <summary>The part of piece i inside the room's file, written to the room's copy.</summary>
        void ToSink(int i, byte[] data = null)
        {
            Action<long, byte[], int> w;
            TorrentFile f;
            lock (gate)
            {
                w = sink;
                if (w == null || info == null || sinkFile < 0) return;
                f = info.Files[sinkFile];
            }
            long ps = (long)i * info.PieceLength, pe = ps + info.PieceSize(i);
            long from = Math.Max(ps, f.Offset), to = Math.Min(pe, f.Offset + f.Length);
            if (to <= from) return;
            if (data == null)
            {
                data = new byte[info.PieceSize(i)];
                if (store.Read(i, 0, data, 0, data.Length) != data.Length) return;
            }
            int n = (int)(to - from);
            byte[] part = data;
            if (from != ps) { part = new byte[n]; Buffer.BlockCopy(data, (int)(from - ps), part, 0, n); }
            try { w(from - f.Offset, part, n); }
            catch (Exception ex) { lock (gate) { if (sink == w) sink = null; } Paths.Log("torrent: the room's copy stopped taking pieces: " + ex.Message); }
        }

        void Upload(Peer p, int pi, int begin, int len)
        {
            if (len <= 0 || len > 131072) return;
            lock (gate)
            {
                if (p.AmChoking || info == null || pi < 0 || pi >= info.PieceCount || !have[pi] || begin < 0 || begin + len > info.PieceSize(pi)) return;
                if (p.Queued > (2 << 20)) return;
            }
            byte[] m = new byte[13 + len];
            BE32(m, 0, 9 + len); m[4] = 7; BE32(m, 5, pi); BE32(m, 9, begin);
            if (store.Read(pi, begin, m, 13, len) != len) return;
            Interlocked.Add(ref upBytes, len);
            p.Send(m);
        }

        long Contiguous(TorrentFile f, long from)
        {
            if (f.Length == 0) return 0;
            long pos = f.Offset + from, end = f.Offset + f.Length;
            while (pos < end && have[PieceOf(pos)]) pos = (long)(PieceOf(pos) + 1) * info.PieceLength;
            return Math.Min(end, pos) - f.Offset - from;
        }

        long HaveIn(TorrentFile f)
        {
            if (f.Length == 0) return 0;
            long n = 0;
            for (int i = PieceOf(f.Offset); i <= PieceOf(f.Offset + f.Length - 1); i++)
                if (have[i]) n += Math.Min((long)(i + 1) * info.PieceLength, f.Offset + f.Length) - Math.Max((long)i * info.PieceLength, f.Offset);
            return n;
        }

        // ---------------------------------------------------------------- the cache

        /// <summary>Over the limit: the parts furthest behind the player go first, then those furthest ahead.</summary>
        void Evict()
        {
            lock (gate)
            {
                if (store == null) return;
                long size = store.Size();
                if (size <= cacheLimit) return;
                long pl = info.PieceLength;
                long min = readers.Count > 0 ? readers.Min(r => r.Pos) : lastPos >= 0 ? lastPos : 0;
                HashSet<int> keep = new HashSet<int>();
                foreach (Reader r in readers)
                    for (long at = Math.Max(0, r.Pos - (16L << 20)); at < Math.Min(info.Total, r.Pos + Ahead(info.Total)); at += pl) keep.Add(store.ChunkOf(PieceOf(at)));
                if (selected >= 0) { TorrentFile f = info.Files[selected]; keep.Add(store.ChunkOf(PieceOf(f.Offset))); if (f.Length > 0) keep.Add(store.ChunkOf(PieceOf(f.Offset + f.Length - 1))); }
                long minChunk = store.ChunkOf(PieceOf(min));
                foreach (int c in store.Chunks().OrderBy(c => c < minChunk ? c - minChunk : int.MaxValue / 2 - c))
                {
                    if (size <= cacheLimit * 9 / 10) break;
                    if (keep.Contains(c)) continue;
                    size -= store.Drop(c);
                    for (int i = c * store.PerChunk; i < Math.Min(info.PieceCount, (c + 1) * store.PerChunk); i++)
                    {
                        if (have[i]) { have[i] = false; haveCount--; haveDirty = true; }
                        Piece pc;
                        if (active.TryGetValue(i, out pc)) { foreach (Peer q in peers) for (int b = 0; b < pc.Blocks; b++) q.Mine.Remove(Key(i, b)); active.Remove(i); }
                    }
                    prioDirty = true;
                }
            }
        }

        void LoadHave()
        {
            try
            {
                string f = Path.Combine(dir, "have.bin");
                if (!File.Exists(f)) return;
                byte[] raw = File.ReadAllBytes(f);
                if (raw.Length != (info.PieceCount + 7) / 8) return;
                for (int i = 0; i < info.PieceCount; i++)
                    if (((raw[i >> 3] >> (7 - (i & 7))) & 1) != 0 && store.Has(store.ChunkOf(i))) { have[i] = true; haveCount++; }
            }
            catch { }
        }

        void SaveHave()
        {
            byte[] raw;
            lock (gate)
            {
                if (info == null || !haveDirty) return;
                haveDirty = false;
                raw = BitsOf(have);
            }
            try { store.Flush(); File.WriteAllBytes(Path.Combine(dir, "have.bin"), raw); } catch { }
        }

        // ---------------------------------------------------------------- the player's link

        void ServeLoop()
        {
            while (!stopped)
            {
                TcpClient c;
                try { c = http.AcceptTcpClient(); }
                catch { if (stopped) return; continue; }
                TcpClient cc = c;
                Torrents.Spawn(() => Serve(cc), "bt-serve");
            }
        }

        void Serve(TcpClient c)
        {
            Reader r = null;
            try
            {
                c.NoDelay = true;
                NetworkStream s = c.GetStream();
                string req = ReadHead(s);
                if (req == null) return;
                string[] lines = req.Split(new[] { "\r\n" }, StringSplitOptions.None);
                string[] first = lines[0].Split(' ');
                if (first.Length < 2) return;
                string method = first[0];
                if (method == "OPTIONS")
                {
                    WriteText(s, "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Allow-Private-Network: true\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    return;
                }
                string[] parts = first[1].Split('?')[0].Split('/');
                TorrentFile f = null;
                int idx = -1;
                lock (gate)
                {
                    if (info != null && parts.Length >= 3 && parts[1] == Hex && int.TryParse(parts[2], NumberStyles.Integer, CultureInfo.InvariantCulture, out idx) && idx >= 0 && idx < info.Files.Count) f = info.Files[idx];
                }
                if (f == null || (method != "GET" && method != "HEAD")) { WriteText(s, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return; }
                long size = f.Length, from = 0, to = size - 1;
                bool partial = false;
                foreach (string l in lines)
                {
                    if (!l.StartsWith("Range:", StringComparison.OrdinalIgnoreCase)) continue;
                    Match m = Regex.Match(l, @"bytes\s*=\s*(\d*)\s*-\s*(\d*)");
                    if (!m.Success) break;
                    partial = true;
                    if (m.Groups[1].Value.Length > 0)
                    {
                        from = long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
                        if (m.Groups[2].Value.Length > 0) to = Math.Min(size - 1, long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
                    }
                    else if (m.Groups[2].Value.Length > 0) from = Math.Max(0, size - long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
                }
                if (from >= size || from > to)
                {
                    WriteText(s, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    return;
                }
                WriteText(s, "HTTP/1.1 " + (partial ? "206 Partial Content" : "200 OK") + "\r\nContent-Type: " + Mime(f.Path) +
                    "\r\nContent-Length: " + (to - from + 1) + "\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\n" +
                    (partial ? "Content-Range: bytes " + from + "-" + to + "/" + size + "\r\n" : "") + "Connection: close\r\n\r\n");
                if (method == "HEAD") return;
                Paths.Log("torrent: the player reads from " + (from >> 20) + " MB");
                r = new Reader();
                r.Pos = f.Offset + from;
                r.End = f.Offset + to + 1;
                lock (gate) { readers.Add(r); selected = idx; prioDirty = true; lastUse = DateTime.UtcNow; }
                FillAll();
                byte[] buf = new byte[1 << 18];
                long pos = r.Pos;
                while (pos < r.End && !stopped)
                {
                    int pi = PieceOf(pos);
                    if (!Await(pi, r, c.Client)) break;
                    int inPiece = (int)(pos - (long)pi * info.PieceLength);
                    int n = (int)Math.Min(Math.Min(buf.Length, info.PieceSize(pi) - inPiece), r.End - pos);
                    if (store.Read(pi, inPiece, buf, 0, n) != n)
                    {
                        lock (gate) { if (have[pi]) { have[pi] = false; haveCount--; prioDirty = true; } }
                        continue;
                    }
                    s.Write(buf, 0, n);
                    pos += n;
                    lock (gate) { if (PieceOf(pos < r.End ? pos : r.End - 1) != pi) prioDirty = true; r.Pos = pos; r.Touched = DateTime.UtcNow; }
                }
            }
            catch { }
            finally
            {
                if (r != null) lock (gate) { readers.Remove(r); lastPos = r.Pos; lastReader = DateTime.UtcNow; prioDirty = true; }
                try { c.Close(); } catch { }
            }
        }

        /// <summary>Until piece pi is here (false: the player went away, or the torrent closed).</summary>
        bool Await(int pi, Reader r, Socket sock)
        {
            lock (gate)
            {
                bool kicked = false;
                while (!have[pi])
                {
                    if (stopped) return false;
                    r.Touched = DateTime.UtcNow;
                    if (!kicked)
                    {
                        kicked = true;
                        prioDirty = true;
                        Prio();
                        if (moved) { moved = false; Preempt(); }
                        foreach (Peer p in peers.ToList()) Fill(p);
                    }
                    Monitor.Wait(gate, 1000);
                    try { if (sock.Poll(0, SelectMode.SelectRead) && sock.Available == 0) return false; }
                    catch { return false; }
                }
                return true;
            }
        }

        static string ReadHead(NetworkStream s)
        {
            StringBuilder sb = new StringBuilder();
            int b, n = 0;
            while ((b = s.ReadByte()) >= 0 && n++ < 16384)
            {
                sb.Append((char)b);
                if (sb.Length >= 4 && sb[sb.Length - 1] == '\n' && sb[sb.Length - 2] == '\r' && sb[sb.Length - 3] == '\n' && sb[sb.Length - 4] == '\r') return sb.ToString();
            }
            return null;
        }

        static void WriteText(Stream s, string t) { byte[] b = Encoding.ASCII.GetBytes(t); s.Write(b, 0, b.Length); }

        /// <summary>The last part of a path inside the torrent (no Windows path rules: names can hold any character).</summary>
        static string BaseName(string p) { int i = p.LastIndexOf('/'); return i >= 0 ? p.Substring(i + 1) : p; }

        static string Mime(string path)
        {
            string b = BaseName(path);
            int dot = b.LastIndexOf('.');
            string e = dot >= 0 ? b.Substring(dot).ToLowerInvariant() : "";
            switch (e)
            {
                case ".mkv": return "video/x-matroska";
                case ".mp4": case ".m4v": return "video/mp4";
                case ".webm": return "video/webm";
                case ".avi": return "video/x-msvideo";
                case ".ts": case ".m2ts": return "video/mp2t";
                case ".mov": return "video/quicktime";
                default: return "application/octet-stream";
            }
        }

        // ---------------------------------------------------------------- trackers

        void Announce(DateTime now)
        {
            List<Tracker> due = new List<Tracker>();
            lock (gate) foreach (Tracker t in trackers) if (!t.Busy && now >= t.Next) { t.Busy = true; due.Add(t); }
            foreach (Tracker t in due) { Tracker tt = t; Torrents.Spawn(() => AnnounceOne(tt), "bt-tracker"); }
        }

        void AnnounceOne(Tracker t)
        {
            int interval = 0;
            try
            {
                long left;
                lock (gate) left = info != null ? Math.Max(0, info.Total - (long)haveCount * info.PieceLength) : 1L << 30;
                List<IPEndPoint> got = t.Url.StartsWith("udp://", StringComparison.OrdinalIgnoreCase) ? Udp(t.Url, left, !t.Started, out interval) : HttpAnnounce(t.Url, left, !t.Started, out interval);
                t.Started = true;
                t.Fails = 0;
                foreach (IPEndPoint ep in got) AddPeer(ep);
            }
            catch (Exception) { t.Fails++; }
            finally
            {
                lock (gate)
                {
                    int few = peers.Count < 15 ? 240 : 1800;
                    int wait = t.Fails > 0 ? Math.Min(3600, 60 << Math.Min(t.Fails, 6)) : Math.Max(120, Math.Min(interval > 0 ? interval : 1800, few));
                    t.Next = DateTime.UtcNow.AddSeconds(wait);
                    t.Busy = false;
                }
            }
        }

        List<IPEndPoint> Udp(string url, long left, bool started, out int interval)
        {
            interval = 0;
            Uri u = new Uri(url);
            IPAddress addr = Dns.GetHostAddresses(u.Host).FirstOrDefault(a => a.AddressFamily == AddressFamily.InterNetwork);
            if (addr == null) throw new IOException("no address");
            IPEndPoint ep = new IPEndPoint(addr, u.Port);
            using (UdpClient c = new UdpClient(AddressFamily.InterNetwork))
            {
                c.Client.ReceiveTimeout = 5000;
                byte[] conn = null;
                for (int attempt = 0; attempt < 2 && conn == null && !stopped; attempt++)
                {
                    int tid = Rand();
                    byte[] q = new byte[16];
                    BE64(q, 0, 0x41727101980L); BE32(q, 8, 0); BE32(q, 12, tid);
                    c.Send(q, q.Length, ep);
                    byte[] r = Receive(c);
                    if (r != null && r.Length >= 16 && BE32(r, 0) == 0 && BE32(r, 4) == tid) { conn = new byte[8]; Buffer.BlockCopy(r, 8, conn, 0, 8); }
                }
                if (conn == null) throw new IOException("no answer");
                for (int attempt = 0; attempt < 2 && !stopped; attempt++)
                {
                    int tid = Rand();
                    byte[] a = new byte[98];
                    Buffer.BlockCopy(conn, 0, a, 0, 8);
                    BE32(a, 8, 1); BE32(a, 12, tid);
                    Buffer.BlockCopy(hash, 0, a, 16, 20);
                    Buffer.BlockCopy(myId, 0, a, 36, 20);
                    BE64(a, 56, downBytes); BE64(a, 64, left); BE64(a, 72, upBytes);
                    BE32(a, 80, started ? 2 : 0); BE32(a, 84, 0); BE32(a, 88, Rand()); BE32(a, 92, 200);
                    a[96] = 0x1a; a[97] = 0xe1;   // 6881: nothing listens, but some trackers want a port
                    c.Send(a, a.Length, ep);
                    byte[] r = Receive(c);
                    if (r != null && r.Length >= 20 && BE32(r, 0) == 1 && BE32(r, 4) == tid) { interval = BE32(r, 8); return Compact(r, 20, r.Length - 20); }
                }
                throw new IOException("no answer");
            }
        }

        static byte[] Receive(UdpClient c)
        {
            try { IPEndPoint from = null; return c.Receive(ref from); }
            catch (SocketException) { return null; }
        }

        List<IPEndPoint> HttpAnnounce(string url, long left, bool started, out int interval)
        {
            interval = 0;
            string q = url + (url.Contains("?") ? "&" : "?") + "info_hash=" + Pct(hash) + "&peer_id=" + Pct(myId) +
                "&port=6881&uploaded=" + upBytes + "&downloaded=" + downBytes + "&left=" + left + "&compact=1&numwant=200" + (started ? "&event=started" : "");
            HttpWebRequest w = (HttpWebRequest)WebRequest.Create(q);
            w.Timeout = 12000;
            w.ReadWriteTimeout = 12000;
            w.UserAgent = "RDWave/1.0";
            using (WebResponse resp = w.GetResponse())
            using (Stream st = resp.GetResponseStream())
            {
                MemoryStream m = new MemoryStream();
                byte[] buf = new byte[16384];
                int k;
                while ((k = st.Read(buf, 0, buf.Length)) > 0 && m.Length < (1 << 20)) m.Write(buf, 0, k);
                Dictionary<string, object> d = Bencode.Decode(m.ToArray()) as Dictionary<string, object>;
                if (d == null) throw new IOException("bad answer");
                interval = (int)Bencode.Num(d, "interval");
                object ps;
                if (!d.TryGetValue("peers", out ps)) return new List<IPEndPoint>();
                byte[] compact = ps as byte[];
                if (compact != null) return Compact(compact, 0, compact.Length);
                List<IPEndPoint> list = new List<IPEndPoint>();
                List<object> l = ps as List<object>;
                if (l != null)
                    foreach (object x in l)
                    {
                        IPAddress ip;
                        string s = Bencode.Text(x, "ip");
                        if (s != null && IPAddress.TryParse(s, out ip)) list.Add(new IPEndPoint(ip, (int)Bencode.Num(x, "port")));
                    }
                return list;
            }
        }

        static string Pct(byte[] b)
        {
            StringBuilder sb = new StringBuilder();
            foreach (byte x in b)
            {
                char ch = (char)x;
                if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.' || ch == '~') sb.Append(ch);
                else sb.Append('%').Append(x.ToString("X2", CultureInfo.InvariantCulture));
            }
            return sb.ToString();
        }

        // ---------------------------------------------------------------- the wire

        internal static List<IPEndPoint> Compact(byte[] b, int o, int n)
        {
            List<IPEndPoint> list = new List<IPEndPoint>();
            for (int i = o; i + 6 <= o + n; i += 6)
            {
                byte[] a = new byte[4];
                Buffer.BlockCopy(b, i, a, 0, 4);
                list.Add(new IPEndPoint(new IPAddress(a), (b[i + 4] << 8) | b[i + 5]));
            }
            return list;
        }

        static byte[] Msg(byte id) { byte[] m = new byte[5]; BE32(m, 0, 1); m[4] = id; return m; }

        static byte[] Request(byte id, int pi, int begin, int len)
        {
            byte[] m = new byte[17];
            BE32(m, 0, 13); m[4] = id; BE32(m, 5, pi); BE32(m, 9, begin); BE32(m, 13, len);
            return m;
        }

        byte[] Bitfield()
        {
            byte[] bits = BitsOf(have);
            byte[] m = new byte[5 + bits.Length];
            BE32(m, 0, 1 + bits.Length); m[4] = 5;
            Buffer.BlockCopy(bits, 0, m, 5, bits.Length);
            return m;
        }

        static byte[] BitsOf(bool[] h)
        {
            byte[] raw = new byte[(h.Length + 7) / 8];
            for (int i = 0; i < h.Length; i++) if (h[i]) raw[i >> 3] |= (byte)(0x80 >> (i & 7));
            return raw;
        }

        static byte[] Ext(int eid, Dictionary<string, object> d, byte[] extra, int eo, int en)
        {
            byte[] body = Bencode.Encode(d);
            byte[] m = new byte[6 + body.Length + en];
            BE32(m, 0, 2 + body.Length + en); m[4] = 20; m[5] = (byte)eid;
            Buffer.BlockCopy(body, 0, m, 6, body.Length);
            if (en > 0) Buffer.BlockCopy(extra, eo, m, 6 + body.Length, en);
            return m;
        }

        static void ReadFully(Stream s, byte[] b, int n)
        {
            int got = 0;
            while (got < n) { int k = s.Read(b, got, n - got); if (k <= 0) throw new IOException("closed"); got += k; }
        }

        internal static int BE32(byte[] b, int o) { return (b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]; }
        internal static void BE32(byte[] b, int o, int v) { b[o] = (byte)(v >> 24); b[o + 1] = (byte)(v >> 16); b[o + 2] = (byte)(v >> 8); b[o + 3] = (byte)v; }
        static void BE64(byte[] b, int o, long v) { BE32(b, o, (int)(v >> 32)); BE32(b, o + 4, (int)v); }

        internal static bool Same(byte[] a, int ao, byte[] b, int bo, int n)
        {
            for (int i = 0; i < n; i++) if (a[ao + i] != b[bo + i]) return false;
            return true;
        }

        static byte[] Sha1(byte[] b, int n) { using (SHA1 h = SHA1.Create()) return h.ComputeHash(b, 0, n); }

        static int seed = Environment.TickCount;
        internal static int Rand() { return Interlocked.Increment(ref seed) * 1103515245 + 12345; }
    }

    /// <summary>
    /// The BitTorrent DHT, read-only: asks the network's nodes, ever closer to a torrent's hash, who shares it.
    /// </summary>
    public class Dht
    {
        static readonly string[] Boot = { "router.bittorrent.com:6881", "dht.transmissionbt.com:6881", "router.utorrent.com:6881", "dht.libtorrent.org:25401", "dht.aelitis.com:6881" };

        class Node { public byte[] Id; public IPEndPoint Ep; public int State; public DateTime Sent; public string Tid; }

        readonly UdpClient sock;
        readonly byte[] id = new byte[20];
        readonly Dictionary<string, Action<Dictionary<string, object>>> waiting = new Dictionary<string, Action<Dictionary<string, object>>>();
        readonly Dictionary<string, Node> good = new Dictionary<string, Node>();
        int tids;

        public Dht()
        {
            using (RandomNumberGenerator g = RandomNumberGenerator.Create()) g.GetBytes(id);
            sock = new UdpClient(0, AddressFamily.InterNetwork);
            try { sock.Client.IOControl(-1744830452, new byte[4], null); } catch { }   // SIO_UDP_CONNRESET off: an unreachable node mustn't break receiving
            Torrents.Spawn(Recv, "bt-dht");
        }

        void Recv()
        {
            while (true)
            {
                try
                {
                    IPEndPoint from = null;
                    byte[] b = sock.Receive(ref from);
                    Dictionary<string, object> d = Bencode.Decode(b) as Dictionary<string, object>;
                    if (d == null) continue;
                    string y = Bencode.Text(d, "y");
                    if (y != "r" && y != "e") continue;   // a read-only node answers no questions
                    byte[] t = Bencode.Bytes(d, "t");
                    if (t == null) continue;
                    string key = Convert.ToBase64String(t);
                    Action<Dictionary<string, object>> cb = null;
                    lock (waiting) { if (waiting.TryGetValue(key, out cb)) waiting.Remove(key); }
                    if (cb != null) cb(d);
                }
                catch (ObjectDisposedException) { return; }
                catch { }
            }
        }

        public void AddNode(IPEndPoint ep)
        {
            lock (good) { string k = ep.ToString(); if (!good.ContainsKey(k) && good.Count < 2000) { Node n = new Node(); n.Ep = ep; good[k] = n; } }
        }

        public void Lookup(byte[] target, Action<IPEndPoint> onPeer, Func<bool> stop)
        {
            Torrents.Spawn(() => { try { DoLookup(target, onPeer, stop); } catch (Exception ex) { Paths.Log("dht: " + ex.Message); } }, "bt-lookup");
        }

        static int Cmp(byte[] a, byte[] b, byte[] t)
        {
            if (a == null) return b == null ? 0 : -1;
            if (b == null) return 1;
            for (int i = 0; i < 20; i++) { int x = a[i] ^ t[i], y = b[i] ^ t[i]; if (x != y) return x < y ? -1 : 1; }
            return 0;
        }

        void DoLookup(byte[] target, Action<IPEndPoint> onPeer, Func<bool> stop)
        {
            object sync = new object();
            Dictionary<string, Node> all = new Dictionary<string, Node>();
            lock (good)
            {
                foreach (Node g in good.Values.Where(x => x.Id != null).OrderBy(x => x, Comparer<Node>.Create((x, y) => Cmp(x.Id, y.Id, target))).Take(40))
                {
                    Node n = new Node(); n.Id = g.Id; n.Ep = g.Ep; all[n.Ep.ToString()] = n;
                }
                foreach (Node g in good.Values.Where(x => x.Id == null).Take(10)) { Node n = new Node(); n.Ep = g.Ep; all[n.Ep.ToString()] = n; }
            }
            if (all.Count < 8)
                foreach (string b in Boot)
                {
                    try
                    {
                        string[] hp = b.Split(':');
                        IPAddress a = Dns.GetHostAddresses(hp[0]).FirstOrDefault(x => x.AddressFamily == AddressFamily.InterNetwork);
                        if (a == null) continue;
                        Node n = new Node(); n.Ep = new IPEndPoint(a, int.Parse(hp[1], CultureInfo.InvariantCulture));
                        all[n.Ep.ToString()] = n;
                    }
                    catch { }
                }
            DateTime until = DateTime.UtcNow.AddSeconds(30);
            int asked = 0, inflight = 0;
            List<string> mine = new List<string>();
            while (DateTime.UtcNow < until && !stop() && asked < 400)
            {
                List<Node> send = new List<Node>();
                lock (sync)
                {
                    DateTime now = DateTime.UtcNow;
                    foreach (Node n in all.Values)
                        if (n.State == 1 && (now - n.Sent).TotalSeconds > 3) { n.State = 3; inflight--; lock (waiting) waiting.Remove(n.Tid); }
                    int near = 0;
                    foreach (Node n in all.Values.Where(x => x.State != 3).OrderBy(x => x, Comparer<Node>.Create((x, y) => Cmp(x.Id, y.Id, target))))
                    {
                        if (near++ >= 16) break;
                        if (n.State == 0 && inflight + send.Count < 8) send.Add(n);
                    }
                    if (send.Count == 0 && inflight == 0) break;
                    foreach (Node n in send) { n.State = 1; n.Sent = now; inflight++; asked++; }
                }
                foreach (Node n in send)
                {
                    Node node = n;
                    byte[] t = new byte[2];
                    int k = Interlocked.Increment(ref tids);
                    t[0] = (byte)(k >> 8); t[1] = (byte)k;
                    node.Tid = Convert.ToBase64String(t);
                    lock (waiting) waiting[node.Tid] = d =>
                    {
                        Dictionary<string, object> r = Bencode.Dict(d, "r");
                        lock (sync)
                        {
                            if (node.State != 1) return;
                            node.State = r != null ? 2 : 3;
                            inflight--;
                            if (r != null)
                            {
                                byte[] nid = Bencode.Bytes(r, "id");
                                if (nid != null && nid.Length == 20) { node.Id = nid; lock (good) { Node g = new Node(); g.Id = nid; g.Ep = node.Ep; good[node.Ep.ToString()] = g; } }
                                byte[] nodes = Bencode.Bytes(r, "nodes");
                                if (nodes != null)
                                    for (int i = 0; i + 26 <= nodes.Length; i += 26)
                                    {
                                        byte[] ni = new byte[20];
                                        Buffer.BlockCopy(nodes, i, ni, 0, 20);
                                        List<IPEndPoint> ep = Torrent.Compact(nodes, i + 20, 6);
                                        if (ep.Count == 0 || ep[0].Port == 0) continue;
                                        string key = ep[0].ToString();
                                        if (!all.ContainsKey(key) && all.Count < 3000) { Node nn = new Node(); nn.Id = ni; nn.Ep = ep[0]; all[key] = nn; }
                                    }
                            }
                            Monitor.PulseAll(sync);
                        }
                        List<object> values = r != null ? Bencode.List(r, "values") : null;
                        if (values != null) foreach (object v in values) { byte[] vb = v as byte[]; if (vb != null && vb.Length == 6) foreach (IPEndPoint ep in Torrent.Compact(vb, 0, 6)) onPeer(ep); }
                    };
                    mine.Add(node.Tid);
                    Dictionary<string, object> a = new Dictionary<string, object>();
                    a["id"] = id;
                    a["info_hash"] = target;
                    Dictionary<string, object> q = new Dictionary<string, object>();
                    q["a"] = a; q["q"] = "get_peers"; q["t"] = t; q["y"] = "q"; q["ro"] = 1L;
                    byte[] msg = Bencode.Encode(q);
                    try { sock.Send(msg, msg.Length, node.Ep); } catch { }
                }
                lock (sync) Monitor.Wait(sync, 250);
            }
            lock (waiting) foreach (string t in mine) waiting.Remove(t);
        }
    }
}
