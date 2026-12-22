using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Xml;

namespace RdPlayer
{
    /// <summary>
    /// Play on TV: Samsung, LG, Sony, Philips and most other smart TVs play a video another device on the same
    /// Wi-Fi hands them (DLNA / UPnP "media renderer"). This finds them (SSDP), serves them the video from this PC
    /// (a file here, or a link this PC fetches for them: plain http works on every TV, and a TV in mainland China
    /// can't reach Real-Debrid itself), and works their play, pause, jump and stop (SOAP).
    /// </summary>
    public static class Cast
    {
        public class Tv
        {
            public string Id, Name, Model, Control, Rendering, Address;
            public IPAddress Local;   // this PC's address on the TV's network
        }

        static readonly Dictionary<string, Tv> tvs = new Dictionary<string, Tv>();
        static readonly object gate = new object();

        // ------------------------------------------------------------------ finding them

        /// <summary>Asks the network for media renderers and waits a few seconds for answers.</summary>
        public static List<Tv> Find(int ms)
        {
            List<string> seen = new List<string>();
            List<Task> asks = new List<Task>();
            foreach (IPAddress local in LocalAddresses())
            {
                IPAddress me = local;
                asks.Add(Task.Run(() => Search(me, ms, seen)));
            }
            Task.WaitAll(asks.ToArray(), ms + 3000);
            lock (gate) return tvs.Values.OrderBy(t => t.Name).ToList();
        }

        static IEnumerable<IPAddress> LocalAddresses()
        {
            List<IPAddress> list = new List<IPAddress>();
            foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up || ni.NetworkInterfaceType == NetworkInterfaceType.Loopback || ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                if (!ni.SupportsMulticast) continue;
                foreach (UnicastIPAddressInformation a in ni.GetIPProperties().UnicastAddresses)
                    if (a.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(a.Address)) list.Add(a.Address);
            }
            return list;
        }

        static void Search(IPAddress local, int ms, List<string> seen)
        {
            try
            {
                using (UdpClient u = new UdpClient(new IPEndPoint(local, 0)))
                {
                    u.Client.SetSocketOption(SocketOptionLevel.IP, SocketOptionName.MulticastTimeToLive, 4);
                    IPEndPoint group = new IPEndPoint(IPAddress.Parse("239.255.255.250"), 1900);
                    foreach (string st in new[] { "urn:schemas-upnp-org:device:MediaRenderer:1", "urn:schemas-upnp-org:service:AVTransport:1" })
                    {
                        byte[] ask = Encoding.ASCII.GetBytes("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: " + st + "\r\nUSER-AGENT: Windows/10 UPnP/1.1 RDWave/" + App.Version + "\r\n\r\n");
                        u.Send(ask, ask.Length, group);
                        u.Send(ask, ask.Length, group);   // UDP: once more, in case
                    }
                    DateTime end = DateTime.UtcNow.AddMilliseconds(ms);
                    while (DateTime.UtcNow < end)
                    {
                        u.Client.ReceiveTimeout = Math.Max(50, (int)(end - DateTime.UtcNow).TotalMilliseconds);
                        IPEndPoint from = null;
                        byte[] got;
                        try { got = u.Receive(ref from); }
                        catch (SocketException) { break; }
                        Match m = Regex.Match(Encoding.ASCII.GetString(got), @"(?im)^LOCATION:\s*(\S+)");
                        if (!m.Success) continue;
                        string loc = m.Groups[1].Value;
                        lock (seen) { if (seen.Contains(loc)) continue; seen.Add(loc); }
                        IPAddress me = local;
                        Task.Run(() => Describe(loc, me));
                    }
                }
            }
            catch (Exception ex) { Paths.Log("cast: searching from " + local + ": " + ex.Message); }
        }

        /// <summary>Reads a renderer's description: its name and where its controls are.</summary>
        static void Describe(string location, IPAddress local)
        {
            try
            {
                string xml = Fetch(location, 4000);
                XmlDocument d = new XmlDocument();
                d.XmlResolver = null;
                d.LoadXml(xml);
                XmlNamespaceManager ns = new XmlNamespaceManager(d.NameTable);
                ns.AddNamespace("u", "urn:schemas-upnp-org:device-1-0");
                XmlNode dev = d.SelectSingleNode("//u:device[u:deviceType[contains(., 'MediaRenderer')]]", ns) ?? d.SelectSingleNode("//u:device", ns);
                if (dev == null) return;
                XmlNode av = d.SelectSingleNode("//u:service[u:serviceType[contains(., 'AVTransport')]]/u:controlURL", ns);
                if (av == null) return;
                XmlNode rc = d.SelectSingleNode("//u:service[u:serviceType[contains(., 'RenderingControl')]]/u:controlURL", ns);
                XmlNode baseNode = d.SelectSingleNode("//u:URLBase", ns);
                Uri b = new Uri(baseNode != null && baseNode.InnerText.Trim().Length > 0 ? baseNode.InnerText.Trim() : location);
                Func<string, string> text = n => { XmlNode x = dev.SelectSingleNode("u:" + n, ns); return x == null ? "" : x.InnerText.Trim(); };
                Tv t = new Tv
                {
                    Id = text("UDN").Length > 0 ? text("UDN") : location,
                    Name = text("friendlyName").Length > 0 ? text("friendlyName") : "TV at " + b.Host,
                    Model = (text("manufacturer") + " " + text("modelName")).Trim(),
                    Control = new Uri(b, av.InnerText.Trim()).ToString(),
                    Rendering = rc == null ? null : new Uri(b, rc.InnerText.Trim()).ToString(),
                    Address = b.Host,
                    Local = local
                };
                lock (gate) tvs[t.Id] = t;
            }
            catch (Exception ex) { Paths.Log("cast: reading " + Safe(location) + ": " + ex.Message); }
        }

        static string Safe(string url) { try { Uri u = new Uri(url); return u.Host + ":" + u.Port; } catch { return "?"; } }

        static string Fetch(string url, int timeout)
        {
            HttpWebRequest r = (HttpWebRequest)WebRequest.Create(url);
            r.Proxy = null;   // the TV is on this network: never through a proxy
            r.Timeout = r.ReadWriteTimeout = timeout;
            using (WebResponse resp = r.GetResponse())
            using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) return sr.ReadToEnd();
        }

        // ------------------------------------------------------------------ what's on the TV

        static Tv on;          // the TV playing now
        static string onTitle;
        static Item item;
        public static Tv Current { get { return on; } }

        /// <summary>Plays a link or a file on a TV, from startSec.</summary>
        public static void Play(string tvId, string url, string path, string title, string name, double startSec)
        {
            Tv t;
            lock (gate) tvs.TryGetValue(tvId ?? "", out t);
            if (t == null) throw new Problem("That TV isn't there any more. Look for TVs again.");
            if (string.IsNullOrEmpty(url) && (string.IsNullOrEmpty(path) || !File.Exists(path))) throw new Problem("There's nothing to play.");
            Serve();
            Item it = new Item { Url = url, Path = path, Name = string.IsNullOrEmpty(name) ? (path != null ? System.IO.Path.GetFileName(path) : "video.mkv") : name };
            it.Token = Guid.NewGuid().ToString("N");
            it.Type = Mime(it.Name);
            lock (gate) { items[it.Token] = it; while (items.Count > 4) items.Remove(items.Keys.First()); }
            string media = "http://" + t.Local + ":" + port + "/v/" + it.Token + "/" + Uri.EscapeDataString(Ascii(it.Name));
            string meta = Didl(title ?? it.Name, media, it.Type);
            try { Soap(t, "Stop", ""); } catch { }   // some TVs take a new video only when stopped
            Soap(t, "SetAVTransportURI", "<CurrentURI>" + SecurityElement.Escape(media) + "</CurrentURI><CurrentURIMetaData>" + SecurityElement.Escape(meta) + "</CurrentURIMetaData>");
            Soap(t, "Play", "<Speed>1</Speed>");
            on = t; onTitle = title; item = it;
            Paths.Log("cast: " + (url != null ? "a link" : "a file") + " (" + it.Type + ") to " + t.Name + " (" + t.Model + ")");
            if (startSec >= 5)
            {
                // the TV opens it first; a jump before it plays is ignored by many
                Task.Run(() =>
                {
                    for (int i = 0; i < 40 && on == t && item == it; i++)
                    {
                        Thread.Sleep(500);
                        try { if (State(t) == "PLAYING") { Thread.Sleep(800); Seek(startSec); return; } } catch { }
                    }
                });
            }
        }

        public static void Command(string cmd, double t)
        {
            Tv tv = on;
            if (tv == null) throw new Problem("Nothing is playing on a TV.");
            switch (cmd)
            {
                case "pause": Soap(tv, "Pause", ""); break;
                case "play": Soap(tv, "Play", "<Speed>1</Speed>"); break;
                case "seek": Seek(t); break;
                case "stop":
                    try { Soap(tv, "Stop", ""); } catch { }
                    on = null; item = null;
                    Paths.Log("cast: stopped");
                    break;
            }
        }

        static void Seek(double sec)
        {
            Tv tv = on;
            if (tv == null) return;
            Soap(tv, "Seek", "<Unit>REL_TIME</Unit><Target>" + Clock(Math.Max(0, sec)) + "</Target>");
        }

        /// <summary>Where the TV is: {on, tv, title, state (PLAYING, PAUSED_PLAYBACK, STOPPED, TRANSITIONING…), t, len}.</summary>
        public static Dictionary<string, object> Status()
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            Tv tv = on;
            d["on"] = tv != null;
            if (tv == null) return d;
            d["tv"] = tv.Name;
            d["id"] = tv.Id;
            d["title"] = onTitle ?? "";
            try
            {
                d["state"] = State(tv);
                string pos = Soap(tv, "GetPositionInfo", "");
                d["t"] = Seconds(Tag(pos, "RelTime"));
                d["len"] = Seconds(Tag(pos, "TrackDuration"));
            }
            catch (Exception ex) { d["state"] = "UNREACHABLE"; d["error"] = ex.Message; }
            return d;
        }

        static string State(Tv tv) { return Tag(Soap(tv, "GetTransportInfo", ""), "CurrentTransportState") ?? ""; }

        // ------------------------------------------------------------------ talking to the TV

        static string Soap(Tv tv, string action, string args)
        {
            string body = "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>" +
                          "<u:" + action + " xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\"><InstanceID>0</InstanceID>" + args + "</u:" + action + "></s:Body></s:Envelope>";
            HttpWebRequest r = (HttpWebRequest)WebRequest.Create(tv.Control);
            r.Proxy = null;
            r.Method = "POST";
            r.Timeout = r.ReadWriteTimeout = 6000;
            r.ContentType = "text/xml; charset=\"utf-8\"";
            r.Headers["SOAPACTION"] = "\"urn:schemas-upnp-org:service:AVTransport:1#" + action + "\"";
            r.UserAgent = "Windows/10 UPnP/1.1 RDWave/" + App.Version;
            byte[] b = Encoding.UTF8.GetBytes(body);
            r.ContentLength = b.Length;
            try
            {
                using (Stream s = r.GetRequestStream()) s.Write(b, 0, b.Length);
                using (WebResponse resp = r.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8)) return sr.ReadToEnd();
            }
            catch (WebException ex)
            {
                if (ex.Response == null) throw new Problem(tv.Name + " isn't answering. Check it's on (not asleep) and on the same Wi-Fi.");
                string why = null;
                if (ex.Response != null) try { using (StreamReader sr = new StreamReader(ex.Response.GetResponseStream())) why = Tag(sr.ReadToEnd(), "errorDescription"); } catch { }
                throw new Problem("The TV said no to " + action + (why != null ? " (" + why + ")" : ": " + ex.Message));
            }
        }

        static string Tag(string xml, string name)
        {
            Match m = Regex.Match(xml ?? "", "<(?:[a-zA-Z0-9]+:)?" + name + "[^>]*>([^<]*)<");
            return m.Success ? WebUtility.HtmlDecode(m.Groups[1].Value.Trim()) : null;
        }

        static double Seconds(string clock)
        {
            if (string.IsNullOrEmpty(clock) || clock.StartsWith("NOT")) return 0;
            double s = 0;
            foreach (string p in clock.Split('.')[0].Split(':')) { int n; int.TryParse(p, out n); s = s * 60 + n; }
            return s;
        }

        static string Clock(double sec)
        {
            long s = (long)sec;
            return (s / 3600).ToString(CultureInfo.InvariantCulture) + ":" + (s / 60 % 60).ToString("00", CultureInfo.InvariantCulture) + ":" + (s % 60).ToString("00", CultureInfo.InvariantCulture);
        }

        static string Ascii(string name)
        {
            StringBuilder b = new StringBuilder();
            foreach (char c in name) b.Append(c < 128 && c != '/' && c != '\\' ? c : '_');
            return b.ToString();
        }

        static string Mime(string name)
        {
            string e = System.IO.Path.GetExtension(name ?? "").ToLowerInvariant();
            switch (e)
            {
                case ".mp4": case ".m4v": return "video/mp4";
                case ".avi": return "video/x-msvideo";
                case ".ts": case ".m2ts": return "video/mp2t";
                case ".webm": return "video/webm";
                case ".mov": return "video/quicktime";
                default: return "video/x-matroska";
            }
        }

        const string DlnaFlags = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000";

        /// <summary>The video's description, as TVs want it with the link (Samsung and LG are particular about it).</summary>
        static string Didl(string title, string url, string type)
        {
            return "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\" xmlns:dlna=\"urn:schemas-dlna-org:metadata-1-0/\">" +
                   "<item id=\"1\" parentID=\"0\" restricted=\"1\"><dc:title>" + SecurityElement.Escape(title) + "</dc:title><upnp:class>object.item.videoItem.movie</upnp:class>" +
                   "<res protocolInfo=\"http-get:*:" + type + ":" + DlnaFlags + "\">" + SecurityElement.Escape(url) + "</res></item></DIDL-Lite>";
        }

        // ------------------------------------------------------------------ serving the video to the TV

        class Item { public string Token, Url, Path, Name, Type; }
        static readonly Dictionary<string, Item> items = new Dictionary<string, Item>();
        static TcpListener listener;
        static int port;

        /// <summary>A small web server on this PC's network addresses, only for the videos handed to a TV (each behind a random token).</summary>
        static void Serve()
        {
            lock (gate)
            {
                if (listener != null) return;
                listener = new TcpListener(IPAddress.Any, 0);
                listener.Start();
                port = ((IPEndPoint)listener.LocalEndpoint).Port;
                Paths.Log("cast: serving videos to TVs on port " + port);
            }
            Thread th = new Thread(() =>
            {
                for (; ; )
                {
                    TcpClient c;
                    try { c = listener.AcceptTcpClient(); } catch { return; }
                    Thread w = new Thread(() => Handle(c)) { IsBackground = true };
                    w.Start();
                }
            }) { IsBackground = true, Name = "cast server" };
            th.Start();
        }

        static void Handle(TcpClient c)
        {
            using (c)
            {
                try
                {
                    c.NoDelay = true;
                    NetworkStream ns = c.GetStream();
                    string head = ReadHead(ns);
                    if (head == null) return;
                    string[] first = head.Split('\n')[0].Trim().Split(' ');
                    if (first.Length < 2) return;
                    bool headOnly = first[0] == "HEAD";
                    Match pm = Regex.Match(first[1], "^/v/([0-9a-f]{32})/");
                    Item it = null;
                    if (pm.Success) lock (gate) items.TryGetValue(pm.Groups[1].Value, out it);
                    if (it == null) { Reply(ns, "404 Not Found", "text/plain", 0, null, null, true); return; }
                    long from = 0, to = -1;
                    Match rm = Regex.Match(head, @"(?im)^Range:\s*bytes=(\d*)-(\d*)");
                    bool ranged = rm.Success && rm.Groups[1].Value.Length > 0;
                    if (ranged) { from = long.Parse(rm.Groups[1].Value); if (rm.Groups[2].Value.Length > 0) to = long.Parse(rm.Groups[2].Value); }
                    if (it.Path != null) FromFile(ns, it, from, to, ranged, headOnly);
                    else FromLink(ns, it, from, to, ranged, headOnly);
                }
                catch (IOException) { }   // the TV hung up (it often reads a little, then asks again from elsewhere)
                catch (Exception ex) { Paths.Log("cast server: " + ex.Message); }
            }
        }

        static string ReadHead(NetworkStream ns)
        {
            StringBuilder sb = new StringBuilder();
            int b, n = 0;
            while ((b = ns.ReadByte()) >= 0 && n++ < 16384)
            {
                sb.Append((char)b);
                if (sb.Length >= 4 && sb[sb.Length - 1] == '\n' && sb[sb.Length - 3] == '\n') return sb.ToString();
            }
            return null;
        }

        static void Reply(NetworkStream ns, string status, string type, long length, string range, Item it, bool headOnly)
        {
            StringBuilder h = new StringBuilder();
            h.Append("HTTP/1.1 ").Append(status).Append("\r\n");
            h.Append("Content-Type: ").Append(type).Append("\r\n");
            h.Append("Content-Length: ").Append(length.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            if (range != null) h.Append("Content-Range: ").Append(range).Append("\r\n");
            h.Append("Accept-Ranges: bytes\r\n");
            if (it != null)
            {
                h.Append("transferMode.dlna.org: Streaming\r\n");
                h.Append("contentFeatures.dlna.org: ").Append(DlnaFlags).Append("\r\n");
            }
            h.Append("Connection: close\r\nServer: Windows/10 UPnP/1.1 RDWave/").Append(App.Version).Append("\r\n\r\n");
            byte[] b = Encoding.ASCII.GetBytes(h.ToString());
            ns.Write(b, 0, b.Length);
        }

        static void FromFile(NetworkStream ns, Item it, long from, long to, bool ranged, bool headOnly)
        {
            using (FileStream f = new FileStream(it.Path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                long size = f.Length;
                if (to < 0 || to >= size) to = size - 1;
                if (from >= size) { Reply(ns, "416 Range Not Satisfiable", it.Type, 0, "bytes */" + size, it, true); return; }
                long len = to - from + 1;
                Reply(ns, ranged ? "206 Partial Content" : "200 OK", it.Type, len, ranged ? "bytes " + from + "-" + to + "/" + size : null, it, headOnly);
                if (headOnly) return;
                f.Position = from;
                Copy(f, ns, len);
            }
        }

        /// <summary>A link (Real-Debrid, or this PC's own torrent player) fetched for the TV, the part it asks for.</summary>
        static void FromLink(NetworkStream ns, Item it, long from, long to, bool ranged, bool headOnly)
        {
            HttpWebRequest r = (HttpWebRequest)WebRequest.Create(it.Url);
            Uri u = new Uri(it.Url);
            if (u.IsLoopback) r.Proxy = null;   // this PC's torrent player; the internet goes the Windows way (a proxy if one is on)
            r.Timeout = 30000;
            r.ReadWriteTimeout = 60000;
            r.Method = headOnly ? "HEAD" : "GET";
            if (ranged || from > 0 || to >= 0) { if (to >= 0) r.AddRange(from, to); else r.AddRange(from); }   // "bytes=from-": to the end
            HttpWebResponse resp;
            try { resp = (HttpWebResponse)r.GetResponse(); }
            catch (WebException ex) { HttpWebResponse er = ex.Response as HttpWebResponse; Reply(ns, er != null ? (int)er.StatusCode + " Error" : "502 Bad Gateway", "text/plain", 0, null, null, true); return; }
            using (resp)
            {
                string cr = resp.Headers["Content-Range"];
                long len = resp.ContentLength;
                bool partial = resp.StatusCode == HttpStatusCode.PartialContent;
                Reply(ns, partial ? "206 Partial Content" : "200 OK", it.Type, Math.Max(0, len), partial ? cr : null, it, headOnly);
                if (headOnly) return;
                using (Stream s = resp.GetResponseStream()) Copy(s, ns, len);
            }
        }

        static void Copy(Stream from, Stream to, long len)
        {
            byte[] buf = new byte[1 << 16];
            long left = len < 0 ? long.MaxValue : len;
            while (left > 0)
            {
                int n = from.Read(buf, 0, (int)Math.Min(buf.Length, left));
                if (n <= 0) break;
                to.Write(buf, 0, n);
                left -= n;
            }
        }
    }
}
