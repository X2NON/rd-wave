using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

namespace RdPlayer
{
    /// <summary>
    /// Posters and artwork for RD Wave (/img?u=…), kept on this PC once fetched. Some networks block
    /// the servers Cinemeta's artwork comes from (metahub.space, TMDB's image server); when one can't
    /// be reached (no proxy or VPN on), a poster comes from IMDb's image server instead.
    /// </summary>
    public class Artwork
    {
        static readonly Regex Metahub = new Regex(@"^https://images\.metahub\.space/(poster|background|logo)/(small|medium|large)/(tt\d+)/img$");
        static readonly TimeSpan BlockedFor = TimeSpan.FromMinutes(10);

        readonly HttpClient http;
        readonly string dir;
        readonly Dictionary<string, DateTime> down = new Dictionary<string, DateTime>();
        readonly HashSet<string> up = new HashSet<string>();
        readonly Dictionary<string, SemaphoreSlim> gates = new Dictionary<string, SemaphoreSlim>();
        readonly Dictionary<string, string> imdb = new Dictionary<string, string>();

        public Artwork(string dir)
        {
            this.dir = dir;
            HttpClientHandler h = new HttpClientHandler();
            h.AllowAutoRedirect = false;   // followed by hand, to know which server didn't answer
            h.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            http = new HttpClient(h);      // follows the Windows proxy, like the rest of the app
            http.Timeout = TimeSpan.FromSeconds(12);
            http.DefaultRequestHeaders.UserAgent.ParseAdd("RDWave/1.0");
            Task.Run(() => Trim());
            // Test copies only: act as if these servers were blocked here, to exercise the fallback.
            string block = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_TEST_BLOCK") : null;
            if (!string.IsNullOrEmpty(block))
                foreach (string host in block.Split(','))
                    down[host.Trim()] = DateTime.MaxValue;
        }

        public static bool Allowed(string host)
        {
            return host == "images.metahub.space" || host == "episodes.metahub.space" || host == "image.tmdb.org";
        }

        /// <summary>The image, or null if there isn't one (the page then shows the title instead).</summary>
        public async Task<byte[]> Get(string url)
        {
            Uri u;
            if (!Uri.TryCreate(url ?? "", UriKind.Absolute, out u) || u.Scheme != "https" || !Allowed(u.Host)) return null;
            string file = Path.Combine(dir, Sha1(url));
            try
            {
                if (File.Exists(file)) return File.ReadAllBytes(file);
            }
            catch (IOException) { }
            byte[] data = await Fetch(url);
            if (data == null) data = await Fallback(url);
            if (data == null) return null;
            try
            {
                Directory.CreateDirectory(dir);
                string tmp = file + "." + Guid.NewGuid().ToString("N") + ".tmp";
                File.WriteAllBytes(tmp, data);
                if (File.Exists(file)) File.Delete(tmp);
                else File.Move(tmp, file);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            return data;
        }

        public static string TypeOf(byte[] d)
        {
            if (d.Length > 8 && d[0] == 0x89 && d[1] == 0x50) return "image/png";
            if (d.Length > 12 && d[0] == 'R' && d[1] == 'I' && d[8] == 'W' && d[9] == 'E') return "image/webp";
            if (d.Length > 4 && d[0] == 'G' && d[1] == 'I') return "image/gif";
            return "image/jpeg";
        }

        bool Down(string host)
        {
            lock (down)
            {
                DateTime until;
                return down.TryGetValue(host, out until) && until > DateTime.UtcNow;
            }
        }

        void MarkDown(string host)
        {
            lock (down)
            {
                down[host] = DateTime.UtcNow + BlockedFor;
                up.Remove(host);
            }
        }

        /// <summary>Whether this network reaches the host; the first request finds out, the rest wait for its answer.</summary>
        async Task<bool> Reachable(string host)
        {
            if (Down(host)) return false;
            lock (down) if (up.Contains(host)) return true;
            SemaphoreSlim gate;
            lock (gates)
            {
                if (!gates.TryGetValue(host, out gate)) gates[host] = gate = new SemaphoreSlim(1);
            }
            await gate.WaitAsync();
            try
            {
                if (Down(host)) return false;
                lock (down) if (up.Contains(host)) return true;
                try
                {
                    using (CancellationTokenSource cts = new CancellationTokenSource(8000))
                    using (HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Head, "https://" + host + "/"))
                    using (await http.SendAsync(req, cts.Token)) { }   // any answer at all means it's reachable
                    lock (down) up.Add(host);
                    return true;
                }
                catch (Exception)
                {
                    MarkDown(host);
                    Paths.Log("artwork: " + host + " can't be reached from here; posters come from IMDb for now");
                    return false;
                }
            }
            finally
            {
                gate.Release();
            }
        }

        async Task<byte[]> Fetch(string url)
        {
            string target = url;
            for (int hop = 0; hop < 5; hop++)
            {
                Uri u = new Uri(target);
                if (!await Reachable(u.Host)) return null;
                try
                {
                    using (HttpResponseMessage r = await http.GetAsync(u))
                    {
                        int code = (int)r.StatusCode;
                        if (code >= 300 && code < 400 && r.Headers.Location != null)
                        {
                            target = new Uri(u, r.Headers.Location).ToString();
                            continue;
                        }
                        if (code != 200) return null;
                        MediaTypeHeaderValue t = r.Content.Headers.ContentType;
                        if (t != null && !t.MediaType.StartsWith("image/", StringComparison.OrdinalIgnoreCase)) return null;
                        return await r.Content.ReadAsByteArrayAsync();
                    }
                }
                catch (Exception)
                {
                    MarkDown(u.Host);
                    return null;
                }
            }
            return null;
        }

        /// <summary>IMDb's own poster for a metahub poster (or background) address.</summary>
        async Task<byte[]> Fallback(string url)
        {
            Match m = Metahub.Match(url);
            if (!m.Success || m.Groups[1].Value == "logo") return null;
            string img = await ImdbImage(m.Groups[3].Value);
            if (img == null) return null;
            int w = m.Groups[1].Value == "background" ? 1280 : m.Groups[2].Value == "large" ? 900 : m.Groups[2].Value == "medium" ? 600 : 400;
            int at = img.LastIndexOf("._V1_", StringComparison.Ordinal);
            if (at > 0) img = img.Substring(0, at) + "._V1_QL80_UX" + w + "_.jpg";
            return await Fetch(img);
        }

        async Task<string> ImdbImage(string tt)
        {
            lock (imdb)
            {
                string known;
                if (imdb.TryGetValue(tt, out known)) return known.Length > 0 ? known : null;
            }
            try
            {
                string json = await http.GetStringAsync("https://v3.sg.media-imdb.com/suggestion/x/" + tt + ".json");
                string found = "";
                System.Collections.IEnumerable d = Json.Get(Json.Parse(json), "d") as System.Collections.IEnumerable;
                if (d != null)
                    foreach (object e in d)
                    {
                        if (Json.S(e, "id") != tt) continue;
                        found = Json.S(Json.Get(e, "i"), "imageUrl") ?? "";
                        break;
                    }
                lock (imdb) imdb[tt] = found;
                return found.Length > 0 ? found : null;
            }
            catch (Exception)
            {
                return null;
            }
        }

        /// <summary>Keeps the folder under about 300 MB, dropping the least recently fetched.</summary>
        void Trim()
        {
            try
            {
                if (!Directory.Exists(dir)) return;
                List<FileInfo> files = new List<FileInfo>(new DirectoryInfo(dir).GetFiles());
                long total = 0;
                foreach (FileInfo f in files) total += f.Length;
                if (total < 300L << 20) return;
                files.Sort((a, b) => a.LastWriteTimeUtc.CompareTo(b.LastWriteTimeUtc));
                foreach (FileInfo f in files)
                {
                    if (total < 200L << 20) break;
                    total -= f.Length;
                    try { f.Delete(); } catch (IOException) { }
                }
            }
            catch (Exception ex)
            {
                Paths.Log("artwork cache: " + ex.Message);
            }
        }

        static string Sha1(string s)
        {
            using (SHA1 h = SHA1.Create())
            {
                StringBuilder sb = new StringBuilder();
                foreach (byte b in h.ComputeHash(Encoding.UTF8.GetBytes(s))) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }
    }

    /// <summary>
    /// The built-in player opens links through this: libVLC asks 127.0.0.1, and this fetches the file on
    /// one connection, adding helper connections when that one is slow. Some routes
    /// give each connection to Real-Debrid only so much speed, and libVLC uses one connection.
    /// Follows the Windows proxy like the rest of the app.
    /// </summary>
    public class Relay
    {
        const long BoostBelow = 2500 << 10;   // bytes/s: slower than this, add helper connections
        const int Helpers = 4;
        const int Seg = 4 << 20;
        const int StallMs = 8000;

        static Relay instance;
        readonly TcpListener listener;
        readonly HttpClient http;
        readonly Dictionary<string, Source> sources = new Dictionary<string, Source>();
        public readonly int Port;

        public static Relay Get()
        {
            lock (typeof(Relay))
            {
                if (instance == null) instance = new Relay();
                return instance;
            }
        }

        Relay()
        {
            HttpClientHandler h = new HttpClientHandler();
            h.AutomaticDecompression = DecompressionMethods.None;
            http = new HttpClient(h);
            http.Timeout = TimeSpan.FromSeconds(30);
            http.DefaultRequestHeaders.UserAgent.ParseAdd("RDPlayer/1.4");
            listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            Port = ((IPEndPoint)listener.LocalEndpoint).Port;
            Task.Run(() => Accept());
        }

        /// <summary>The address the player should open instead of this link.</summary>
        public string Wrap(string url)
        {
            string id = Guid.NewGuid().ToString("N");
            lock (sources) sources[id] = new Source(url);
            string name = "video";
            try { name = Uri.EscapeDataString(Uri.UnescapeDataString(new Uri(url).Segments[new Uri(url).Segments.Length - 1].TrimEnd('/'))); } catch (Exception) { }
            if (name.Length == 0) name = "video";
            return "http://127.0.0.1:" + Port + "/v/" + id + "/" + name;
        }

        async Task Accept()
        {
            while (true)
            {
                TcpClient c;
                try { c = await listener.AcceptTcpClientAsync(); }
                catch (Exception ex) { Paths.Log("relay: " + ex.Message); return; }
                Task t = Serve(c);
            }
        }

        class Source
        {
            public readonly string Original;
            public string Url;
            public long Size = -1;
            public bool Ranges, Tails;
            public string Type;
            public readonly SemaphoreSlim Gate = new SemaphoreSlim(1);
            public volatile Trouble Fault;        // why the video last stopped coming (null: it comes)
            public Source(string u) { Original = u; }

            /// <summary>The file itself didn't answer. Even "gone" may only mean this way to it ran out, so a fresh one is asked for.</summary>
            public void Lost(Exception ex)
            {
                Trouble t = Explain(ex), was = Fault;
                if (Url != Original) t.Passing = true;
                if (was != null) t.Who = was.Who;
                Fault = t;
            }
        }

        // ------------------------------------------------------------------ a link that stops answering

        /// <summary>Why a video can't be fetched just now.</summary>
        public class Trouble
        {
            public bool Passing;     // the connection, or a busy server: worth trying again (else the link itself is gone)
            public int Code;         // what the server answered, 0 when nothing did
            public volatile string Who;       // the service that can't be reached, once known
        }

        class Answered : Exception
        {
            public readonly int Code;
            public Answered(int code) : base("The server answered " + code) { Code = code; }
        }

        static Trouble Explain(Exception ex)
        {
            Answered a = ex as Answered;
            if (a == null) return new Trouble { Passing = true };
            return new Trouble { Code = a.Code, Passing = a.Code >= 500 || a.Code == 408 || a.Code == 429 };
        }

        Source Find(string wrapped)
        {
            string at = "http://127.0.0.1:" + Port + "/v/";
            if (wrapped == null || !wrapped.StartsWith(at, StringComparison.Ordinal)) return null;
            string id = wrapped.Substring(at.Length);
            int slash = id.IndexOf('/');
            Source s;
            lock (sources) sources.TryGetValue(slash >= 0 ? id.Substring(0, slash) : id, out s);
            return s;
        }

        /// <summary>What is wrong with a link the player opened through here; null when nothing is known to be.</summary>
        public static Trouble TroubleWith(string wrapped)
        {
            Relay r;
            lock (typeof(Relay)) r = instance;
            Source s = r == null ? null : r.Find(wrapped);
            return s == null ? null : s.Fault;
        }

        /// <summary>Is this a link the player opened through here?</summary>
        public static bool Knows(string wrapped)
        {
            Relay r;
            lock (typeof(Relay)) r = instance;
            return r != null && r.Find(wrapped) != null;
        }

        /// <summary>Asks for the video again: the file itself, or a fresh way to it from the link it came from.
        /// True once it answers; the player can open its address again then.</summary>
        public static async Task<bool> Again(string wrapped)
        {
            Relay r;
            lock (typeof(Relay)) r = instance;
            Source s = r == null ? null : r.Find(wrapped);
            if (s == null) return true;
            if (s.Url != null)
            {
                Source same = new Source(s.Url);
                try
                {
                    await r.Resolve(same, 10000);
                    if (same.Size == s.Size) { s.Fault = null; return true; }
                }
                catch (Exception) { }
            }
            Source fresh = new Source(s.Original);
            Exception failed = null;
            try { await r.Resolve(fresh, 15000); }
            catch (Exception ex) { failed = ex; }
            if (failed == null)
            {
                // Some services answer with a short clip saying it didn't work: another file isn't this video come back.
                if (s.Size > 0 && fresh.Size != s.Size) { s.Fault = new Trouble { Passing = true }; return false; }
                await s.Gate.WaitAsync();
                s.Size = fresh.Size; s.Ranges = fresh.Ranges; s.Type = fresh.Type; s.Url = fresh.Url;
                s.Fault = null;
                s.Gate.Release();
                return true;
            }
            Trouble t = Explain(failed), was = s.Fault;
            t.Who = was != null && was.Who != null ? was.Who : t.Code == 0 ? await r.WhoIsAway(s.Original) : null;
            s.Fault = t;
            return false;
        }

        /// <summary>The name of the service a link starts at, if that is what can't be reached (null: it is reached, or not known).</summary>
        async Task<string> WhoIsAway(string url)
        {
            Uri u = new Uri(url);
            try
            {
                using (CancellationTokenSource t = new CancellationTokenSource(6000))
                using (HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Head, u.GetLeftPart(UriPartial.Authority) + "/"))
                using (await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, t.Token)) return null;
            }
            catch (Exception) { }
            string h = u.Host.ToLowerInvariant();
            return h.Contains("torrentio") ? "Torrentio" : h == "real-debrid.com" || h.EndsWith(".real-debrid.com", StringComparison.Ordinal) ? "Real-Debrid" : null;
        }

        static readonly Regex RangeRx = new Regex(@"bytes=(\d*)-(\d*)");
        static readonly Regex ContentRangeRx = new Regex(@"bytes\s+(\d+)-\d+/(\d+)");

        async Task Serve(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.NoDelay = true;
                    NetworkStream ns = client.GetStream();
                    string head = ReadHead(ns);
                    if (head == null) return;
                    string[] lines = head.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                    string[] parts = lines[0].Split(' ');
                    if (parts.Length < 2) return;
                    string method = parts[0], path = parts[1], range = null;
                    foreach (string l in lines)
                        if (l.StartsWith("Range:", StringComparison.OrdinalIgnoreCase)) range = l.Substring(6).Trim();
                    Source src = null;
                    if (path.StartsWith("/v/", StringComparison.Ordinal))
                    {
                        string rest = path.Substring(3);
                        int slash = rest.IndexOf('/');
                        lock (sources) sources.TryGetValue(slash >= 0 ? rest.Substring(0, slash) : rest, out src);
                    }
                    if (src == null || (method != "GET" && method != "HEAD")) { await Head(ns, 404, "Not Found", null, 0); return; }
                    Exception failed = null;
                    try { await Resolve(src, 30000); }
                    catch (Exception ex) { failed = ex; }
                    if (failed != null)
                    {
                        src.Fault = Explain(failed);
                        Paths.Log("relay: couldn't open the link: " + (failed is HttpRequestException && failed.InnerException != null ? failed.InnerException.Message : failed.Message));
                        await Head(ns, 502, "Bad Gateway", null, 0);
                        return;
                    }
                    if (!src.Ranges) { await PassThrough(src, method, range, ns); return; }
                    long from = 0, to = src.Size - 1;
                    bool partial = false;
                    Match m = range == null ? Match.Empty : RangeRx.Match(range);
                    if (m.Success && (m.Groups[1].Value.Length > 0 || m.Groups[2].Value.Length > 0))
                    {
                        partial = true;
                        if (m.Groups[1].Value.Length == 0) from = Math.Max(0, src.Size - long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
                        else
                        {
                            from = long.Parse(m.Groups[1].Value, CultureInfo.InvariantCulture);
                            if (m.Groups[2].Value.Length > 0) to = Math.Min(to, long.Parse(m.Groups[2].Value, CultureInfo.InvariantCulture));
                        }
                    }
                    if (from >= src.Size || from > to)
                    {
                        await Head(ns, 416, "Range Not Satisfiable", "Content-Range: bytes */" + src.Size + "\r\n", 0);
                        return;
                    }
                    string extra = "Accept-Ranges: bytes\r\n" + (partial ? "Content-Range: bytes " + from + "-" + to + "/" + src.Size + "\r\n" : "")
                        + (src.Type != null ? "Content-Type: " + src.Type + "\r\n" : "");
                    await Head(ns, partial ? 206 : 200, partial ? "Partial Content" : "OK", extra, to - from + 1);
                    if (method == "HEAD") return;
                    await new Fetch(this, src, from, to).Pipe(ns);
                }
                catch (IOException) { }               // the player closed the connection (a seek, or closing)
                catch (ObjectDisposedException) { }
                catch (Exception ex) { Paths.Log("relay: " + ex.GetType().Name + " " + ex.Message); }
            }
        }

        static async Task Head(Stream s, int code, string reason, string extra, long length)
        {
            string h = "HTTP/1.1 " + code + " " + reason + "\r\n" + (extra ?? "") + "Content-Length: " + length + "\r\nConnection: close\r\n\r\n";
            byte[] b = Encoding.ASCII.GetBytes(h);
            await s.WriteAsync(b, 0, b.Length);
            await s.FlushAsync();
        }

        static string ReadHead(NetworkStream ns)
        {
            ns.ReadTimeout = 15000;
            MemoryStream ms = new MemoryStream();
            int a = 0, b = 0, c = 0, d;
            while (ms.Length < 64 * 1024)
            {
                d = ns.ReadByte();
                if (d < 0) return null;
                ms.WriteByte((byte)d);
                if (a == '\r' && b == '\n' && c == '\r' && d == '\n') return Encoding.ASCII.GetString(ms.ToArray());
                a = b; b = c; c = d;
            }
            return null;
        }

        /// <summary>Follows redirects to the file itself and learns its size and whether it takes ranges.</summary>
        async Task Resolve(Source src, int ms)
        {
            await src.Gate.WaitAsync();
            try
            {
                if (src.Url != null) return;
                using (HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, src.Original))
                {
                    req.Headers.Range = new RangeHeaderValue(0, 0);
                    using (CancellationTokenSource limit = new CancellationTokenSource(ms))
                    using (HttpResponseMessage r = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, limit.Token))
                    {
                        int code = (int)r.StatusCode;
                        if (code == 206 && r.Content.Headers.ContentRange != null && r.Content.Headers.ContentRange.Length.HasValue)
                        {
                            src.Size = r.Content.Headers.ContentRange.Length.Value;
                            src.Ranges = src.Size > 0;
                        }
                        else if (code == 200)
                        {
                            src.Size = r.Content.Headers.ContentLength ?? -1;
                            src.Ranges = false;
                        }
                        else throw new Answered(code);
                        if (r.Content.Headers.ContentType != null) src.Type = r.Content.Headers.ContentType.ToString();
                        src.Url = r.RequestMessage.RequestUri.ToString();
                    }
                }
            }
            finally
            {
                src.Gate.Release();
            }
        }

        /// <summary>For servers that don't take ranges: one connection, passed on as it comes.</summary>
        async Task PassThrough(Source src, string method, string range, Stream ns)
        {
            using (HttpRequestMessage req = new HttpRequestMessage(method == "HEAD" ? HttpMethod.Head : HttpMethod.Get, src.Url))
            {
                if (range != null) req.Headers.TryAddWithoutValidation("Range", range);
                using (HttpResponseMessage r = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead))
                {
                    StringBuilder sb = new StringBuilder();
                    int code = (int)r.StatusCode;
                    if (r.Content.Headers.ContentType != null) sb.Append("Content-Type: ").Append(r.Content.Headers.ContentType).Append("\r\n");
                    if (r.Content.Headers.ContentRange != null) sb.Append("Content-Range: ").Append(r.Content.Headers.ContentRange).Append("\r\n");
                    long len = r.Content.Headers.ContentLength ?? 0;
                    string h = "HTTP/1.1 " + code + " " + r.ReasonPhrase + "\r\n" + sb + (r.Content.Headers.ContentLength.HasValue ? "Content-Length: " + len + "\r\n" : "") + "Connection: close\r\n\r\n";
                    byte[] hb = Encoding.ASCII.GetBytes(h);
                    await ns.WriteAsync(hb, 0, hb.Length);
                    if (method != "HEAD")
                        using (Stream body = await r.Content.ReadAsStreamAsync()) await body.CopyToAsync(ns, 65536);
                    await ns.FlushAsync();
                }
            }
        }

        // ------------------------------------------------------------------ one range: one connection, more if it's slow

        /// <summary>The stretches' buffers, used again and again. RD Wave is a 32-bit program (VLC is): a fresh 4-6 MB
        /// array for every few MB of a fast film breaks its memory into pieces until nothing large fits any more.</summary>
        static class Pool
        {
            public const int Size = 3 * Seg / 2;
            static readonly Stack<byte[]> free = new Stack<byte[]>();
            public static byte[] Take() { lock (free) if (free.Count > 0) return free.Pop(); return new byte[Size]; }
            public static void Give(byte[] b) { if (b == null || b.Length != Size) return; lock (free) if (free.Count < 16) free.Push(b); }
        }

        class Stretch
        {
            public readonly long Start;
            public readonly byte[] Buf;
            public readonly int Len;
            public volatile int Filled;
            public long Moved = DateTime.UtcNow.Ticks;    // when bytes last arrived
            public Exception Failed;
            public volatile HttpResponseMessage Current;
            public Stretch(long start, long end) { Start = start; Len = (int)(end - start + 1); Buf = Pool.Take(); }

            public void Kick()
            {
                HttpResponseMessage r = Current;
                if (r != null) r.Dispose();   // the helper then carries on from where it got to
                Interlocked.Exchange(ref Moved, DateTime.UtcNow.Ticks);
            }
        }

        class Fetch
        {
            readonly Relay relay;
            readonly Source src;
            readonly long from, to;
            readonly CancellationTokenSource stop = new CancellationTokenSource();
            readonly SemaphoreSlim slots = new SemaphoreSlim(Helpers);
            readonly List<KeyValuePair<Stretch, Task>> live = new List<KeyValuePair<Stretch, Task>>();   // fetched ahead, not yet sent
            HttpResponseMessage kept;
            Stream keptBody;

            public Fetch(Relay relay, Source src, long from, long to) { this.relay = relay; this.src = src; this.from = from; this.to = to; }

            HttpRequestMessage Ranged(long a, long b)
            {
                HttpRequestMessage req = new HttpRequestMessage(HttpMethod.Get, src.Url);
                req.Headers.Range = b == src.Size - 1 ? new RangeHeaderValue(a, null) : new RangeHeaderValue(a, b);
                return req;
            }

            static long StartOf(HttpResponseMessage r)
            {
                ContentRangeHeaderValue cr = r.Content.Headers.ContentRange;
                return (int)r.StatusCode == 206 && cr != null && cr.From.HasValue ? cr.From.Value : -1;
            }

            public async Task Pipe(Stream ns)
            {
                try
                {
                    long pos = await Head(ns);
                    if (pos <= to) await Helped(ns, pos);
                    await ns.FlushAsync();
                }
                finally
                {
                    stop.Cancel();
                    if (kept != null) kept.Dispose();
                    // the player went (closed, or jumped elsewhere): what was fetched ahead goes back once its connection lets go
                    lock (live)
                    {
                        foreach (KeyValuePair<Stretch, Task> x in live) { Stretch s = x.Key; x.Value.ContinueWith(_ => Pool.Give(s.Buf)); }
                        live.Clear();
                    }
                }
            }

            /// <summary>Streams on one connection; returns where it stopped, if helpers should take over from there.</summary>
            async Task<long> Head(Stream ns)
            {
                long pos = from;
                HttpResponseMessage r;
                Stream body;
                try
                {
                    using (CancellationTokenSource t = new CancellationTokenSource(15000))
                        r = await relay.http.SendAsync(Ranged(from, to), HttpCompletionOption.ResponseHeadersRead, t.Token);
                    if (StartOf(r) != from) { r.Dispose(); return pos; }
                    src.Fault = null;
                    body = await r.Content.ReadAsStreamAsync();
                }
                catch (Exception)
                {
                    return pos;
                }
                bool keep = false, stalled = false;
                long readTicks = 0, lastRead = DateTime.UtcNow.Ticks;
                byte[] buf = new byte[65536];
                CancellationTokenSource watching = new CancellationTokenSource();
                HttpResponseMessage watched = r;
                Task watchdog = Task.Run(async () =>
                {
                    // A connection that goes quiet: drop it, and helpers take over from where it got to.
                    while (!watching.IsCancellationRequested)
                    {
                        try { await Task.Delay(1000, watching.Token); } catch (TaskCanceledException) { return; }
                        if (DateTime.UtcNow.Ticks - Interlocked.Read(ref lastRead) > StallMs * TimeSpan.TicksPerMillisecond)
                        {
                            stalled = true;
                            watched.Dispose();
                            return;
                        }
                    }
                });
                try
                {
                    while (pos <= to)
                    {
                        int n;
                        long t0 = DateTime.UtcNow.Ticks;
                        try
                        {
                            n = await body.ReadAsync(buf, 0, (int)Math.Min(buf.Length, to - pos + 1));
                        }
                        catch (Exception ex)
                        {
                            Paths.Log("relay: the connection " + (stalled ? "stalled" : "broke (" + ex.Message + ")") + "; adding helpers");
                            break;
                        }
                        if (n <= 0) break;
                        Interlocked.Exchange(ref lastRead, DateTime.UtcNow.Ticks);
                        readTicks += DateTime.UtcNow.Ticks - t0;
                        await ns.WriteAsync(buf, 0, n);   // fails only when the player goes away: that ends everything
                        Interlocked.Exchange(ref lastRead, DateTime.UtcNow.Ticks);   // the player being slow to take it isn't a stall
                        pos += n;
                        long ms = readTicks / TimeSpan.TicksPerMillisecond;
                        // Time spent waiting on the server only: the player reading slowly (its buffer is full) isn't a slow link.
                        if (ms > 4000 && to - pos > 2L * Seg && (pos - from) * 1000 / ms < BoostBelow)
                        {
                            Paths.Log("relay: one connection gave " + ((pos - from) * 1000 / ms >> 10) + " KB/s; adding helpers");
                            watching.Cancel();
                            await watchdog;
                            if (!stalled)
                            {
                                kept = r;
                                keptBody = body;
                                keep = true;
                            }
                            return pos;
                        }
                    }
                }
                finally
                {
                    watching.Cancel();
                    if (!keep) r.Dispose();
                }
                return pos;
            }

            /// <summary>From pos on: several connections fetch ahead; the player gets the bytes in order as they arrive.</summary>
            async Task Helped(Stream ns, long pos)
            {
                Queue<Stretch> ahead = new Queue<Stretch>();
                long next = pos;
                while (true)
                {
                    while (ahead.Count < Helpers * 2 && next <= to)
                    {
                        Stretch s = new Stretch(next, Math.Min(to, next + (src.Tails ? 3L * Seg / 2 : Seg) - 1));
                        HttpResponseMessage hr = kept;
                        Stream hb = keptBody;
                        kept = null;
                        keptBody = null;
                        Task t = Fill(s, hr, hb);
                        ahead.Enqueue(s);
                        next += s.Len;
                        lock (live) live.Add(new KeyValuePair<Stretch, Task>(s, t));
                    }
                    if (ahead.Count == 0) return;
                    Stretch cur = ahead.Dequeue();
                    int w = 0;
                    while (w < cur.Len)
                    {
                        int f = cur.Filled;
                        if (f > w)
                        {
                            await ns.WriteAsync(cur.Buf, w, f - w);
                            await ns.FlushAsync();
                            w = f;
                            continue;
                        }
                        if (cur.Failed != null)
                        {
                            src.Lost(cur.Failed);
                            Paths.Log("relay: the link stopped answering: " + cur.Failed.Message);
                            throw new IOException("The link stopped answering");
                        }
                        if (DateTime.UtcNow.Ticks - Interlocked.Read(ref cur.Moved) > StallMs * TimeSpan.TicksPerMillisecond) cur.Kick();
                        await Task.Delay(15);
                    }
                    // all of it went to the player, and its connection is done with it: the buffer is free again
                    lock (live) live.RemoveAll(x => x.Key == cur);
                    Pool.Give(cur.Buf);
                }
            }

            /// <summary>Fills a stretch, picking up where it left off after a dropped connection. The first may carry on the first connection.</summary>
            async Task Fill(Stretch s, HttpResponseMessage carried, Stream carriedBody)
            {
                if (carried != null)
                {
                    s.Current = carried;
                    try { await ReadInto(s, carriedBody); }
                    catch (Exception) { }
                    finally { carried.Dispose(); }
                }
                await slots.WaitAsync();
                try
                {
                    Exception last = null;
                    for (int attempt = 0; attempt < 8 && !stop.IsCancellationRequested && s.Filled < s.Len; attempt++)
                    {
                        long a = s.Start + s.Filled, b = s.Start + s.Len - 1;
                        HttpResponseMessage r = null;
                        try
                        {
                            using (CancellationTokenSource t = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                            {
                                t.CancelAfter(20000);
                                r = await relay.http.SendAsync(Ranged(a, b), HttpCompletionOption.ResponseHeadersRead, t.Token);
                            }
                            int code = (int)r.StatusCode;
                            if (StartOf(r) != a)
                            {
                                last = new Answered(code);
                                if (code == 403 || code == 404 || code == 410) break;   // the link itself is gone
                            }
                            else
                            {
                                long? len = r.Content.Headers.ContentLength;
                                if (len.HasValue && len.Value > b - a + 1) src.Tails = true;
                                s.Current = r;
                                await ReadInto(s, await r.Content.ReadAsStreamAsync());
                            }
                        }
                        catch (Exception ex)
                        {
                            last = ex;
                        }
                        finally
                        {
                            if (r != null) r.Dispose();
                        }
                        if (s.Filled < s.Len && !stop.IsCancellationRequested)
                        {
                            if (attempt > 0 && last != null) src.Lost(last);
                            await Task.Delay(300 * (attempt + 1));
                        }
                    }
                    if (s.Filled < s.Len) s.Failed = last ?? new Exception("Stopped.");
                }
                finally
                {
                    slots.Release();
                }
            }

            async Task ReadInto(Stretch s, Stream body)
            {
                while (s.Filled < s.Len && !stop.IsCancellationRequested)
                {
                    int n = await body.ReadAsync(s.Buf, s.Filled, Math.Min(65536, s.Len - s.Filled));
                    if (n <= 0) throw new IOException("The connection ended early.");
                    if (src.Fault != null) src.Fault = null;
                    s.Filled += n;
                    Interlocked.Exchange(ref s.Moved, DateTime.UtcNow.Ticks);
                }
            }
        }
    }

    /// <summary>Whether IPv6 gets anywhere from here. Some networks hand out IPv6 that leads nowhere, and aria2 would wait on it.</summary>
    public static class Ipv6
    {
        static Task<bool> works;

        public static Task<bool> Works()
        {
            lock (typeof(Ipv6))
            {
                if (works == null) works = Task.Run(() => Probe());
                return works;
            }
        }

        static bool Probe()
        {
            if (!Socket.OSSupportsIPv6) return false;
            // Real-Debrid's own servers: what matters here (public DNS and Google addresses are blocked in some countries).
            List<IPAddress> targets = new List<IPAddress>();
            foreach (string host in new string[] { "api.real-debrid.com", "real-debrid.com" })
            {
                try
                {
                    foreach (IPAddress a in Dns.GetHostAddresses(host))
                        if (a.AddressFamily == AddressFamily.InterNetworkV6 && !targets.Contains(a)) targets.Add(a);
                }
                catch (Exception) { }
            }
            if (targets.Count == 0) return false;   // no IPv6 addresses to use anyway
            foreach (IPAddress addr in targets)
            {
                try
                {
                    using (Socket s = new Socket(AddressFamily.InterNetworkV6, SocketType.Stream, ProtocolType.Tcp))
                    {
                        IAsyncResult ar = s.BeginConnect(addr, 443, null, null);
                        if (ar.AsyncWaitHandle.WaitOne(3000) && s.Connected) { s.EndConnect(ar); return true; }
                    }
                }
                catch (Exception) { }
            }
            return false;
        }
    }
}
