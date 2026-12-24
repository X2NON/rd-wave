using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace RdPlayer
{
    /// <summary>
    /// Serves the RD Wave interface on 127.0.0.1 and does the requests a web page can't:
    /// /x forwards any http(s) request (the page is bound by CORS, this isn't), /rd calls
    /// Real-Debrid with the sign-in kept on this PC, /pc/* reaches the engine (downloads, files, player).
    /// Everything except the static files and artwork needs the per-run key the page is opened with.
    /// </summary>
    public class WaveServer
    {
        readonly Engine engine;
        readonly RdClient rd;
        readonly HttpClient web;
        readonly Artwork artwork = new Artwork(Path.Combine(Paths.DataDir, "artwork"));
        TcpListener listener;

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool SetHandleInformation(IntPtr handle, int mask, int flags);
        const int HANDLE_FLAG_INHERIT = 1;

        public int Port;
        public string Key;

        public WaveServer(Engine engine)
        {
            this.engine = engine;
            rd = engine.Rd;
            HttpClientHandler handler = new HttpClientHandler();
            handler.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;
            web = new HttpClient(handler);   // follows the Windows proxy, like the rest of the app
            web.Timeout = TimeSpan.FromSeconds(60);
            web.DefaultRequestHeaders.UserAgent.ParseAdd("RDWave/1.0");
        }

        public string Url
        {
            get { return "http://127.0.0.1:" + Port + "/#k=" + Key; }
        }

        public bool Start()
        {
            int first = 47213;
            string env = Environment.GetEnvironmentVariable("RDPLAYER_WAVE_PORT");
            int p;
            if (!string.IsNullOrEmpty(env) && int.TryParse(env, out p)) first = p;
            // The page keeps its settings per address, so use the same port as last time whenever it can be had
            // (page.json covers the times it can't). The last run may still be letting it go: wait a moment for it.
            int last = first;
            try
            {
                string info = Path.Combine(Paths.DataDir, "wave.json");
                if (File.Exists(info))
                {
                    int was = (int)Json.ToDouble(Json.Get(Json.Parse(File.ReadAllText(info)), "port"));
                    if (was >= first && was < first + 20) last = was;
                }
            }
            catch { }
            List<int> order = new List<int>();
            order.Add(last);
            for (int port = first; port < first + 20; port++) if (port != last) order.Add(port);
            foreach (int port in order)
            {
                int tries = port == last ? 12 : 1;
                for (int i = 0; i < tries && listener == null; i++)
                {
                    try
                    {
                        TcpListener l = new TcpListener(IPAddress.Loopback, port);
                        l.Start();
                        listener = l;
                        Port = port;
                    }
                    catch (SocketException)
                    {
                        if (i + 1 < tries) Thread.Sleep(250);
                    }
                }
                if (listener != null) break;
            }
            // Programs this app starts (the downloader) must not inherit the listening socket, or they would
            // hold the port after RD Wave closes and the next run would have to take another one.
            if (listener != null)
                try { SetHandleInformation(listener.Server.Handle, HANDLE_FLAG_INHERIT, 0); }
                catch (Exception ex) { Paths.Log("listener handle: " + ex.Message); }
            if (listener == null) return false;
            byte[] k = new byte[16];
            using (RandomNumberGenerator rng = RandomNumberGenerator.Create()) rng.GetBytes(k);
            Key = BitConverter.ToString(k).Replace("-", "").ToLowerInvariant();
            try
            {
                Dictionary<string, object> info = new Dictionary<string, object>();
                info["port"] = Port;
                info["key"] = Key;
                info["pid"] = Process.GetCurrentProcess().Id;
                File.WriteAllText(Path.Combine(Paths.DataDir, "wave.json"), Json.Write(info));
            }
            catch { }
            Task.Run(new Func<Task>(AcceptLoop));
            Paths.Log("RD Wave served on port " + Port + (Paths.TestMode ? " (" + Url + ")" : ""));
            return true;
        }

        async Task AcceptLoop()
        {
            while (true)
            {
                TcpClient c;
                try { c = await listener.AcceptTcpClientAsync(); }
                catch { return; }
                TcpClient client = c;
                Task.Run(() => Handle(client));
            }
        }

        // ------------------------------------------------------------------ HTTP plumbing

        class Reply
        {
            public int Status = 200;
            public string Type = "application/json; charset=utf-8";
            public byte[] Body = new byte[0];
            public bool Static;          // a file of the interface: served in ranges (the menu music streams)
            public bool Cache;           // sounds don't change, so the browser may keep them
            public string Headers = "";  // extra response headers, each ending in \r\n

            public static Reply Text(int status, string type, string text)
            {
                Reply r = new Reply();
                r.Status = status;
                r.Type = type;
                r.Body = Encoding.UTF8.GetBytes(text ?? "");
                return r;
            }

            public static Reply Ok(object o) { return Text(200, "application/json; charset=utf-8", Json.Write(o)); }

            public static Reply Error(int status, string msg)
            {
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["ok"] = false;
                d["error"] = msg;
                return Text(status, "application/json; charset=utf-8", Json.Write(d));
            }
        }

        async Task Handle(TcpClient client)
        {
            using (client)
            {
                try
                {
                    client.ReceiveTimeout = 15000;
                    NetworkStream ns = client.GetStream();
                    string head = ReadHead(ns);
                    if (head == null) return;
                    string first = head.Substring(0, Math.Max(0, head.IndexOf("\r\n", StringComparison.Ordinal)));
                    string[] parts = first.Split(' ');
                    if (parts.Length < 2) return;
                    string target = parts[1];
                    int q = target.IndexOf('?');
                    string path = q >= 0 ? target.Substring(0, q) : target;
                    Dictionary<string, string> query = ParseQuery(q >= 0 ? target.Substring(q + 1) : "");

                    Reply r;
                    try
                    {
                        if (parts[0] == "POST" && path == "/pc/room/write") r = await RoomWrite(ns, head, query);
                        else if (parts[0] == "POST" && path == "/pc/report/save") r = await ReportSave(ns, head, query);
                        else if (parts[0] != "GET" && parts[0] != "HEAD") r = Reply.Error(405, "Only GET is used here.");
                        // pictures are fetched (and kept) for RD Wave's own page, not for some other site open in a browser
                        else if (path == "/img" && string.Equals(HeaderValue(head, "Sec-Fetch-Site"), "cross-site", StringComparison.OrdinalIgnoreCase)) r = Reply.Error(403, "Not from RD Wave.");
                        else r = await Route(path, query);
                    }
                    catch (Exception ex)
                    {
                        Paths.Log("wave " + path + ": " + ex.GetType().Name + " " + ex.Message);
                        r = Reply.Error(502, ex is TaskCanceledException ? "The request timed out." : ex.Message);
                    }

                    byte[] body = r.Body;
                    string extra = "";
                    if (r.Static)
                    {
                        extra += "Accept-Ranges: bytes\r\n";
                        long from, to;
                        if (r.Status == 200 && ParseRange(HeaderValue(head, "Range"), body.Length, out from, out to))
                        {
                            byte[] part = new byte[to - from + 1];
                            Buffer.BlockCopy(body, (int)from, part, 0, part.Length);
                            extra += "Content-Range: bytes " + from + "-" + to + "/" + body.Length + "\r\n";
                            body = part;
                            r.Status = 206;
                        }
                    }
                    StringBuilder sb = new StringBuilder();
                    sb.Append("HTTP/1.1 ").Append(r.Status).Append(' ').Append(Reason(r.Status)).Append("\r\n");
                    sb.Append("Content-Type: ").Append(r.Type).Append("\r\n");
                    sb.Append("Content-Length: ").Append(parts[0] == "HEAD" ? 0 : body.Length).Append("\r\n");
                    sb.Append(r.Cache ? "Cache-Control: max-age=86400\r\n" : "Cache-Control: no-store\r\n");
                    sb.Append(extra);
                    sb.Append(r.Headers);
                    sb.Append("X-Content-Type-Options: nosniff\r\n");
                    sb.Append("Connection: close\r\n\r\n");
                    byte[] h = Encoding.ASCII.GetBytes(sb.ToString());
                    await ns.WriteAsync(h, 0, h.Length);
                    if (parts[0] != "HEAD") await ns.WriteAsync(body, 0, body.Length);
                    await ns.FlushAsync();
                }
                catch (Exception ex)
                {
                    if (!(ex is IOException) && !(ex is ObjectDisposedException)) Paths.Log("wave connection: " + ex.Message);
                }
            }
        }

        static string ReadHead(NetworkStream ns)
        {
            MemoryStream ms = new MemoryStream();
            byte[] one = new byte[1];
            int a = 0, b = 0, c = 0, d = 0;
            while (ms.Length < 256 * 1024)
            {
                int n = ns.Read(one, 0, 1);
                if (n <= 0) return null;
                ms.WriteByte(one[0]);
                a = b; b = c; c = d; d = one[0];
                if (a == '\r' && b == '\n' && c == '\r' && d == '\n') return Encoding.UTF8.GetString(ms.ToArray());
            }
            return null;
        }

        static string HeaderValue(string head, string name)
        {
            foreach (string line in head.Split(new string[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries))
            {
                int c = line.IndexOf(':');
                if (c > 0 && line.Substring(0, c).Trim().Equals(name, StringComparison.OrdinalIgnoreCase)) return line.Substring(c + 1).Trim();
            }
            return null;
        }

        /// <summary>A single "bytes=a-b" range (or "a-", or "-n") within a body of the given length.</summary>
        static bool ParseRange(string h, long length, out long from, out long to)
        {
            from = 0; to = length - 1;
            if (string.IsNullOrEmpty(h) || length == 0 || !h.StartsWith("bytes=", StringComparison.OrdinalIgnoreCase) || h.IndexOf(',') >= 0) return false;
            string[] ab = h.Substring(6).Split('-');
            if (ab.Length != 2) return false;
            long a, b;
            bool hasA = long.TryParse(ab[0].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out a);
            bool hasB = long.TryParse(ab[1].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out b);
            if (hasA) { from = a; to = hasB ? Math.Min(b, length - 1) : length - 1; }
            else if (hasB) { from = Math.Max(0, length - b); to = length - 1; }
            else return false;
            return from >= 0 && from <= to && from < length;
        }

        static Dictionary<string, string> ParseQuery(string q)
        {
            Dictionary<string, string> d = new Dictionary<string, string>();
            foreach (string pair in q.Split('&'))
            {
                if (pair.Length == 0) continue;
                int eq = pair.IndexOf('=');
                string k = Uri.UnescapeDataString((eq < 0 ? pair : pair.Substring(0, eq)).Replace('+', ' '));
                string v = eq < 0 ? "" : Uri.UnescapeDataString(pair.Substring(eq + 1).Replace('+', ' '));
                d[k] = v;
            }
            return d;
        }

        static string Get(Dictionary<string, string> q, string k)
        {
            string v;
            return q.TryGetValue(k, out v) ? v : null;
        }

        static string Reason(int s)
        {
            switch (s)
            {
                case 200: return "OK";
                case 206: return "Partial Content";
                case 204: return "No Content";
                case 400: return "Bad Request";
                case 401: return "Unauthorized";
                case 403: return "Forbidden";
                case 404: return "Not Found";
                case 405: return "Method Not Allowed";
                case 502: return "Bad Gateway";
                default: return "Status";
            }
        }

        // ------------------------------------------------------------------ routes

        async Task<Reply> Route(string path, Dictionary<string, string> q)
        {
            if (path == "/x" || path == "/rd" || path.StartsWith("/pc/", StringComparison.Ordinal))
            {
                if (Get(q, "k") != Key) return Reply.Error(403, "This page wasn't opened by RD Wave.");
            }
            if (path == "/x") return await Forward(q);
            if (path == "/img")
            {
                byte[] img = await artwork.Get(Get(q, "u"));
                if (img == null) return Reply.Text(404, "text/plain; charset=utf-8", "No image");
                Reply r = new Reply();
                r.Body = img;
                r.Type = Artwork.TypeOf(img);
                r.Cache = true;
                return r;
            }
            if (path == "/rd") return await RealDebrid(q);
            if (path == "/pc/room/read")
            {
                // watch together, the host's side: raw bytes of a download, only from what has finished
                try
                {
                    byte[] b = await engine.RoomRead(Get(q, "path"), Long(q, "off"), (int)Math.Min(int.MaxValue, Long(q, "len")));
                    Reply rr = new Reply();
                    rr.Type = "application/octet-stream";
                    rr.Body = b;
                    return rr;
                }
                catch (Exception ex) { return Reply.Error(400, Engine.Friendly(ex)); }
            }
            if (path.StartsWith("/pc/bt/", StringComparison.Ordinal))
            {
                // torrents played directly (no Real-Debrid): see Torrent.cs
                try
                {
                    string cmd = path.Substring(7);
                    if (cmd == "feed")
                    {
                        // the room's copy fills from the torrent too
                        Torrent t = Torrents.Get(Get(q, "hash"));
                        if (t == null) throw new Problem("That torrent was closed. Open it again.");
                        t.Feed((int)Long(q, "file"), engine.RoomSink());
                        return Reply.Ok(t.Status());
                    }
                    return Reply.Ok(Torrents.Command(cmd, q));
                }
                catch (Exception ex) { return Reply.Error(400, Engine.Friendly(ex)); }
            }
            if (path.StartsWith("/pc/", StringComparison.Ordinal))
            {
                try
                {
                    return Reply.Ok(await Pc(path.Substring(4), q));
                }
                catch (Exception ex)
                {
                    if (!(ex is Problem)) Paths.Log("wave " + path + ": " + ex.GetType().Name + " " + ex.Message);
                    return Reply.Error(ex is RdException && ((RdException)ex).Status == 401 ? 401 : 400, Engine.Friendly(ex));
                }
            }
            return Static(path);
        }

        static Dictionary<string, object> Done(string message)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["ok"] = true;
            if (!string.IsNullOrEmpty(message)) d["message"] = message;
            return d;
        }

        static double Num(string s)
        {
            double v;
            return double.TryParse(s ?? "", NumberStyles.Float, CultureInfo.InvariantCulture, out v) && !double.IsNaN(v) && !double.IsInfinity(v) ? v : 0;
        }

        static long Long(Dictionary<string, string> q, string k)
        {
            long v;
            long.TryParse(Get(q, k) ?? "0", NumberStyles.Integer, CultureInfo.InvariantCulture, out v);
            return v;
        }

        /// <summary>Watch together, the guest's side: a piece of the host's video, as the request's body, written at off.</summary>
        async Task<Reply> RoomWrite(NetworkStream ns, string head, Dictionary<string, string> q)
        {
            if (Get(q, "k") != Key) return Reply.Error(403, "This page wasn't opened by RD Wave.");
            long len;
            if (!long.TryParse(HeaderValue(head, "Content-Length") ?? "", NumberStyles.Integer, CultureInfo.InvariantCulture, out len) || len < 0 || len > (16 << 20))
                return Reply.Error(400, "Bad piece.");
            byte[] body = new byte[len];
            int got = 0;
            while (got < len)
            {
                int n = await ns.ReadAsync(body, got, (int)len - got);
                if (n <= 0) break;
                got += n;
            }
            if (got < len) return Reply.Error(400, "The piece was cut short.");
            try { engine.RoomWrite(Long(q, "off"), body, got, Get(q, "pre")); }
            catch (Exception ex) { return Reply.Error(400, Engine.Friendly(ex)); }
            return Reply.Ok(Done(null));
        }

        /// <summary>"Report a problem": the report the user read, saved into Downloads.</summary>
        async Task<Reply> ReportSave(NetworkStream ns, string head, Dictionary<string, string> q)
        {
            if (Get(q, "k") != Key) return Reply.Error(403, "This page wasn't opened by RD Wave.");
            long len;
            if (!long.TryParse(HeaderValue(head, "Content-Length") ?? "", NumberStyles.Integer, CultureInfo.InvariantCulture, out len) || len < 0 || len > (4 << 20))
                return Reply.Error(400, "The report is too big.");
            byte[] body = new byte[len];
            int got = 0;
            while (got < len)
            {
                int n = await ns.ReadAsync(body, got, (int)len - got);
                if (n <= 0) break;
                got += n;
            }
            if (got < len) return Reply.Error(400, "The report was cut short.");
            string f = Report.Save(body, Get(q, "show") != "0");
            Dictionary<string, object> o = new Dictionary<string, object>();
            o["name"] = Path.GetFileName(f);
            return Reply.Ok(o);
        }

        /// <summary>What the page asks of this PC. Runs on the window's thread.</summary>
        Task<object> Pc(string what, Dictionary<string, string> q)
        {
            Engine e = engine;
            switch (what)
            {
                case "state": return e.OnUi<object>(() => e.State());
                case "update/state": return Task.FromResult<object>(Updater.State());
                case "update/start":
                    try { return Task.FromResult<object>(Updater.Start(Get(q, "url"), Get(q, "sha256"), Long(q, "size"), Get(q, "version"))); }
                    catch (Exception ex) { return Task.FromResult<object>(new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }); }
                case "prefs":
                    return e.OnUi<object>(() =>
                    {
                        string p = Get(q, "player");
                        if (p == "vlc" || p == "builtin") e.SetPlayer(p);
                        string si = Get(q, "skipIntro");
                        if (si == "1" || si == "0") e.SetSkipIntro(si == "1");
                        string gm = Get(q, "gameMode");
                        if (gm == "1" || gm == "0") e.SetGameMode(gm == "1");
                        string gd = Get(q, "gentle");
                        if (gd == "1" || gd == "0") e.SetGentle(gd == "1");
                        string ad = Get(q, "autoDelete");
                        if (ad == "1" || ad == "0") e.SetAutoDelete(ad == "1");
                        if (Get(q, "accent") != null || Get(q, "sky") != null) e.SetTheme(Get(q, "accent"), Get(q, "sky"));
                        string ss = Get(q, "subStyle");
                        if (!string.IsNullOrEmpty(ss) && ss != PlayerPrefs.SubStyle)
                        {
                            PlayerPrefs.Load();
                            PlayerPrefs.SubStyle = ss;
                            PlayerPrefs.Save();
                            LibVlc.SetSubStyle(ss);
                        }
                        Dictionary<string, object> d = Done(null);
                        d["player"] = e.PlayerChoice;
                        return d;
                    });
                case "signin/start": return e.OnUi<object>(() => e.SignInStart());
                case "signin/poll":
                    return e.OnUi<object>(async () =>
                    {
                        Dictionary<string, object> d = Done(null);
                        d["done"] = await e.SignInPoll();
                        return d;
                    });
                case "signin/token": return e.OnUi<object>(async () => { await e.SignInToken(Get(q, "t")); return Done(null); });
                case "signout": return e.OnUi<object>(() => { e.SignOut(); return Done(null); });
                case "play":
                case "download":
                    {
                        string skips = Get(q, "skips");
                        e.RememberSkips(Get(q, "link"), skips);
                        e.RememberResume(Get(q, "link"), Num(Get(q, "resume")));
                        e.RememberLabel(Get(q, "link"), Get(q, "label"));
                        e.RememberSubs(Get(q, "link"), Get(q, "subs"));
                        bool play = what == "play" || Get(q, "play") == "1";
                        return e.OnUi<object>(async () => Done(await e.Fetch(Get(q, "link"), Get(q, "name"), Get(q, "title"), Long(q, "size"), play, Get(q, "from"), Get(q, "to"))));
                    }
                case "probe": return e.OnUi<object>(() => e.Probe(Get(q, "link"), Get(q, "name"), Long(q, "size"), Get(q, "from"), Get(q, "to")));
                case "stream":
                    {
                        string url = Get(q, "url");
                        e.RememberSkips(url, Get(q, "skips"));
                        e.RememberResume(url, Num(Get(q, "resume")));
                        e.RememberLabel(url, Get(q, "label"));
                        e.RememberSubs(url, Get(q, "subs"));
                        return e.OnUi<object>(() => Done(e.Stream(url, Get(q, "title") ?? Get(q, "name"), Get(q, "file"), Get(q, "ep") == "1")));
                    }
                case "downloads": return e.OnUi<object>(() => e.Downloads());
                case "pause": return e.OnUi<object>(async () => Done(await e.Pause(Get(q, "path"))));
                case "resume": return e.OnUi<object>(async () => Done(await e.Resume(Get(q, "path"), Get(q, "play") == "1")));
                case "playlocal": return e.OnUi<object>(async () => Done(await e.PlayLocal(Get(q, "path"))));
                case "delete": return e.OnUi<object>(async () => Done(await e.Delete(Get(q, "path"))));
                case "reveal": return e.OnUi<object>(() => { e.Reveal(Get(q, "path")); return Done(null); });
                case "opendir": return e.OnUi<object>(() => { e.OpenDir(); return Done(null); });
                case "changedir":
                    return e.OnUi<object>(() =>
                    {
                        string dir = e.ChangeDir();
                        Dictionary<string, object> d = Done(null);
                        d["dir"] = dir;
                        return d;
                    });
                case "quit": return e.OnUi<object>(() => { if (e.Window != null) e.Window.Dispatcher.BeginInvoke(new Action(e.Window.Quit)); return Done(null); });
                case "next":
                    return e.OnUi<object>(() =>
                    {
                        if (e.Window != null && e.Window.Player != null) e.Window.Player.NextNote(Long(q, "id"), Get(q, "text"), Get(q, "failed") == "1");
                        return Done(null);
                    });
                // watch together (room.js)
                case "room/avail": return e.OnUi<object>(() => e.RoomAvail(Get(q, "path")));
                case "room/fetch": return e.OnUi<object>(() => e.RoomFetch(Get(q, "link"), Get(q, "url"), Get(q, "name"), Get(q, "title")));
                case "room/duration": return e.OnUi<object>(() => e.RoomDuration(Get(q, "path")));
                case "room/open": return e.OnUi<object>(() => e.RoomOpen(Get(q, "name"), Long(q, "size")));
                case "room/state": return e.OnUi<object>(() => e.RoomState());
                case "room/busy": return e.OnUi<object>(() => e.RoomBusy());
                case "room/pre": return e.OnUi<object>(() => e.RoomPre(Get(q, "name"), Long(q, "size"), Get(q, "keep")));
                case "room/hasnext": return e.OnUi<object>(() => { e.RoomHasNext(Get(q, "on") == "1", Get(q, "host") == "1"); return Done(null); });
                case "room/play": return e.OnUi<object>(() => { e.RoomPlay(Get(q, "title"), Get(q, "label")); return Done(null); });
                case "room/playlocal": return e.OnUi<object>(() => { e.RoomPlayLocal(Get(q, "path")); return Done(null); });
                case "room/leave": return e.OnUi<object>(() => { e.RoomLeave(); return Done(null); });
                case "room/social": return e.OnUi<object>(() => e.RoomSocial(Get(q, "kind"), Get(q, "name"), Get(q, "text"), Get(q, "what"), Get(q, "mine") == "1", Get(q, "color"), Get(q, "on")));
                case "room/panel": return e.OnUi<object>(() => e.RoomPanel(Get(q, "on"), Get(q, "tab"), Get(q, "wide"), Get(q, "focus")));
                case "room/snap": return e.OnUi<object>(() => e.RoomSnap((int)Num(Get(q, "w"))));
                case "report": return Task.FromResult<object>(Report.Info());
                // Play on TV (Cast.cs): look for TVs, play on one, work it, how it's going
                case "cast/find": return Task.Run<object>(() =>
                    {
                        Dictionary<string, object> d = Done(null);
                        d["tvs"] = System.Linq.Enumerable.ToArray(System.Linq.Enumerable.Select(Cast.Find(2600), t => (object)new Dictionary<string, object> { { "id", t.Id }, { "name", t.Name }, { "model", t.Model } }));
                        return d;
                    });
                case "cast/play": return Task.Run<object>(() => { Cast.Play(Get(q, "tv"), Get(q, "url"), Get(q, "path"), Get(q, "title"), Get(q, "name"), Num(Get(q, "start"))); return Done(null); });
                case "cast/cmd": return Task.Run<object>(() => { Cast.Command(Get(q, "cmd"), Num(Get(q, "t"))); return Done(null); });
                case "cast/state": return Task.Run<object>(() => { Dictionary<string, object> d = Cast.Status(); d["ok"] = true; return (object)d; });
                case "log": { string pt = Get(q, "text") ?? ""; Paths.Log("page: " + (pt.Length > 300 ? pt.Substring(0, 300) : pt)); return Task.FromResult<object>(Done(null)); }
                case "room/log": return e.OnUi<object>(() => { string lt = Get(q, "text") ?? ""; Paths.Log("room: " + (lt.Length > 300 ? lt.Substring(0, 300) : lt)); return Done(null); });
                case "room/cmd": return e.OnUi<object>(() => e.RoomCommand(Get(q, "cmd"), Num(Get(q, "t")), Get(q, "text")));
                case "auto":
                    if (!Paths.TestMode) break;   // test builds only: the same scripted checks as --auto, while running
                    return e.OnUi<object>(async () => { await e.RunAuto(Get(q, "s") ?? ""); return Done(null); });
            }
            throw new Problem("Unknown request.");
        }

        /// <summary>
        /// The menu sounds and music are the owner's own files, so published builds leave them out. A build that has
        /// them saves them to the data folder, where every later version (published ones included) finds them.
        /// </summary>
        public static void KeepSounds()
        {
            try
            {
                Assembly a = Assembly.GetExecutingAssembly();
                string dir = Path.Combine(Paths.DataDir, "sound");
                int n = 0;
                foreach (string res in a.GetManifestResourceNames())
                {
                    if (!res.StartsWith("wave/sound/", StringComparison.Ordinal)) continue;
                    string f = Path.Combine(dir, res.Substring(11));
                    if (File.Exists(f)) continue;
                    Directory.CreateDirectory(dir);
                    using (Stream s = a.GetManifestResourceStream(res))
                    using (FileStream o = File.Create(f)) s.CopyTo(o);
                    n++;
                }
                if (n > 0) Paths.Log("sounds: saved " + n + " to the data folder, for later versions");
            }
            catch (Exception ex) { Paths.Log("sounds: " + ex.Message); }
        }

        /// <summary>One of the page's own files (null: none), for the room's music page at https://app.rdwave/yt.html.</summary>
        public byte[] PageFile(string path)
        {
            Reply r = Static(path);
            return r != null && r.Static ? r.Body : null;
        }

        Reply Static(string path)
        {
            if (path == "/" || path == "") path = "/index.html";
            string name = "wave" + path;
            if (name.Contains("..")) return Reply.Error(404, "Not found");
            Stream s = null;
            string dev = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_WAVE_DIR") : null;
            if (!string.IsNullOrEmpty(dev))
            {
                string f = Path.Combine(dev, path.TrimStart('/'));
                if (File.Exists(f)) s = File.OpenRead(f);   // test builds: edit and reload without rebuilding
            }
            if (s == null && path.StartsWith("/sound/", StringComparison.Ordinal))
            {
                string f = Path.Combine(Paths.DataDir, "sound", Path.GetFileName(path));   // the owner's own sounds, kept across updates
                if (File.Exists(f)) s = File.OpenRead(f);
            }
            if (s == null) s = Assembly.GetExecutingAssembly().GetManifestResourceStream(name);
            if (s == null) return Reply.Text(404, "text/plain; charset=utf-8", "Not found");
            Reply r = new Reply();
            r.Static = true;
            r.Cache = path.StartsWith("/sound/", StringComparison.Ordinal);
            using (s)
            using (MemoryStream ms = new MemoryStream())
            {
                s.CopyTo(ms);
                r.Body = ms.ToArray();
            }
            string ext = Path.GetExtension(path).ToLowerInvariant();
            r.Type = ext == ".html" ? "text/html; charset=utf-8"
                : ext == ".js" ? "application/javascript; charset=utf-8"
                : ext == ".css" ? "text/css; charset=utf-8"
                : ext == ".svg" ? "image/svg+xml"
                : ext == ".png" ? "image/png"
                : ext == ".flac" ? "audio/flac"
                : ext == ".ico" ? "image/x-icon"
                : ext == ".json" ? "application/json; charset=utf-8"
                : "application/octet-stream";
            return r;
        }

        /// <summary>Forwards a request for the page and returns the answer as it came.</summary>
        async Task<Reply> Forward(Dictionary<string, string> q)
        {
            Uri u;
            if (!Uri.TryCreate(Get(q, "u") ?? "", UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https"))
                return Reply.Error(400, "Only web addresses can be fetched.");
            string method = (Get(q, "m") ?? "GET").ToUpperInvariant();
            HttpRequestMessage req = new HttpRequestMessage(new HttpMethod(method), u);
            string contentType = null;
            string hs = Get(q, "h");
            if (!string.IsNullOrEmpty(hs))
            {
                Dictionary<string, object> headers = Json.Parse(hs) as Dictionary<string, object>;
                if (headers != null)
                    foreach (KeyValuePair<string, object> kv in headers)
                    {
                        string v = Convert.ToString(kv.Value, CultureInfo.InvariantCulture);
                        if (kv.Key.Equals("Content-Type", StringComparison.OrdinalIgnoreCase)) contentType = v;
                        else req.Headers.TryAddWithoutValidation(kv.Key, v);
                    }
            }
            string body = Get(q, "b");
            if (body != null)
            {
                req.Content = new StringContent(body, Encoding.UTF8);
                req.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType ?? "application/x-www-form-urlencoded");
            }
            using (HttpResponseMessage resp = await web.SendAsync(req))
            {
                Reply r = new Reply();
                r.Status = (int)resp.StatusCode;
                r.Body = await resp.Content.ReadAsByteArrayAsync();
                r.Type = resp.Content.Headers.ContentType != null ? resp.Content.Headers.ContentType.ToString() : "application/octet-stream";
                return r;
            }
        }

        async Task<Reply> RealDebrid(Dictionary<string, string> q)
        {
            string method = (Get(q, "m") ?? "GET").ToUpperInvariant();
            string path = Get(q, "p") ?? "";
            if (!path.StartsWith("/", StringComparison.Ordinal) || path.Contains("..") || path.Contains("://"))
                return Reply.Error(400, "Bad path.");
            if (method != "GET" && method != "POST" && method != "PUT" && method != "DELETE") return Reply.Error(400, "Bad method.");
            KeyValuePair<int, string> res = await rd.Raw(method, path, Get(q, "b"));
            return Reply.Text(res.Key, "application/json; charset=utf-8", res.Value);
        }
    }
}
