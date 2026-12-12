using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;

namespace RdPlayer
{
    /// <summary>
    /// Runs aria2c as a hidden helper and drives it over its local JSON-RPC port.
    /// The options are the ones that make "watch while it downloads" work:
    /// 8 connections, pieces fetched in order from the start of the file.
    /// </summary>
    public class Aria2
    {
        readonly HttpClient http;
        Process proc;
        int port;
        string secret;
        string lastLine = "";

        public string ExePath;
        public string LastError = "";

        public Aria2()
        {
            HttpClientHandler handler = new HttpClientHandler();
            handler.UseProxy = false;   // always loopback
            http = new HttpClient(handler);
            http.Timeout = TimeSpan.FromSeconds(10);
        }

        public bool Running
        {
            get
            {
                try { return proc != null && !proc.HasExited; }
                catch { return false; }
            }
        }

        static string Find()
        {
            string local = Path.Combine(Paths.AppDir, "aria2c.exe");
            if (File.Exists(local)) return local;
            try
            {
                string packages = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\WinGet\Packages");
                if (Directory.Exists(packages))
                    foreach (string dir in Directory.GetDirectories(packages, "aria2.aria2*"))
                        foreach (string f in Directory.GetFiles(dir, "aria2c.exe", SearchOption.AllDirectories))
                            return f;
            }
            catch { }
            foreach (string p in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try
                {
                    if (p.Trim().Length == 0) continue;
                    string f = Path.Combine(p.Trim(), "aria2c.exe");
                    if (File.Exists(f)) return f;
                }
                catch { }
            }
            return null;
        }

        static int FreePort()
        {
            TcpListener l = new TcpListener(IPAddress.Loopback, 0);
            l.Start();
            int p = ((IPEndPoint)l.LocalEndpoint).Port;
            l.Stop();
            return p;
        }

        public async Task<bool> Start()
        {
            try
            {
                if (Running) return true;
                ExePath = Find();
                if (ExePath == null)
                {
                    LastError = "aria2 isn't installed. Install it with: winget install aria2.aria2";
                    return false;
                }
                port = FreePort();
                secret = Guid.NewGuid().ToString("N");
                string args = string.Join(" ", new string[]
                {
                    "--no-conf=true",
                    "--enable-rpc=true",
                    "--rpc-listen-all=false",
                    "--rpc-listen-port=" + port,
                    "--rpc-secret=" + secret,
                    "--stop-with-process=" + Process.GetCurrentProcess().Id,
                    "--max-connection-per-server=16",   // aria2's maximum: some routes cap each connection, so more connections = more speed
                    "--split=16",
                    "--min-split-size=16M",
                    "--piece-length=1M",   // must match ControlFile.PieceLength
                    "--stream-piece-selector=inorder",
                    "--file-allocation=trunc",
                    "--continue=true",
                    "--auto-file-renaming=false",
                    "--allow-overwrite=false",
                    "--max-tries=0",
                    "--retry-wait=5",
                    "--max-file-not-found=5",
                    "--auto-save-interval=10",
                    "--max-concurrent-downloads=3",
                    "--console-log-level=warn",
                    "--summary-interval=0",
                    "--show-console-readout=false"
                });
                // Networks whose IPv6 leads nowhere (some in mainland China): aria2 would wait on it first.
                if (!await Ipv6.Works())
                {
                    args += " --disable-ipv6=true";
                    Paths.Log("aria2: IPv6 doesn't get through here, so IPv4 only");
                }

                ProcessStartInfo psi = new ProcessStartInfo(ExePath, args);
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                proc = new Process();
                proc.StartInfo = psi;
                proc.OutputDataReceived += OnLine;
                proc.ErrorDataReceived += OnLine;
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();

                for (int i = 0; i < 50; i++)
                {
                    if (proc.HasExited)
                    {
                        LastError = "aria2 closed right after starting. " + lastLine;
                        return false;
                    }
                    bool up = false;
                    try
                    {
                        await Call("aria2.getVersion").ConfigureAwait(false);
                        up = true;
                    }
                    catch { }
                    if (up) return true;
                    await Task.Delay(150).ConfigureAwait(false);
                }
                LastError = "aria2 started but didn't respond.";
                return false;
            }
            catch (Exception ex)
            {
                LastError = ex.Message;
                return false;
            }
        }

        void OnLine(object sender, DataReceivedEventArgs e)
        {
            if (string.IsNullOrWhiteSpace(e.Data)) return;
            // Direct links work without a login, so keep them out of the log.
            lastLine = Regex.Replace(e.Data, @"https?://\S+", "<link>");
            Paths.Log("aria2: " + lastLine);
        }

        public async Task<object> Call(string method, params object[] args)
        {
            List<object> p = new List<object>();
            p.Add("token:" + secret);
            p.AddRange(args);
            Dictionary<string, object> req = new Dictionary<string, object>();
            req["jsonrpc"] = "2.0";
            req["id"] = "rdplayer";
            req["method"] = method;
            req["params"] = p;

            StringContent content = new StringContent(Json.Write(req), Encoding.UTF8, "application/json");
            string body;
            using (HttpResponseMessage resp = await http.PostAsync("http://127.0.0.1:" + port + "/jsonrpc", content).ConfigureAwait(false))
                body = await resp.Content.ReadAsStringAsync().ConfigureAwait(false);

            object o = Json.Parse(body);
            object err = Json.Get(o, "error");
            if (err != null) throw new Exception(Json.S(err, "message") ?? "aria2 refused the request");
            return Json.Get(o, "result");
        }

        /// <param name="proxy">http://host:port to download through, or null for a direct connection.</param>
        /// <param name="minSplit">smaller stretches per connection than usual (e.g. "4M"), so the start fills at full speed</param>
        public async Task<string> AddUri(string url, string dir, string fileName, string proxy, string minSplit = null)
        {
            Dictionary<string, object> opts = new Dictionary<string, object>();
            opts["dir"] = dir;
            opts["out"] = fileName;
            if (!string.IsNullOrEmpty(minSplit)) opts["min-split-size"] = minSplit;
            if (!string.IsNullOrEmpty(proxy))
            {
                // The specific ones too: aria2 lets http_proxy/https_proxy environment variables override all-proxy.
                opts["all-proxy"] = proxy;
                opts["http-proxy"] = proxy;
                opts["https-proxy"] = proxy;
            }
            object gid = await Call("aria2.addUri", new object[] { url }, opts).ConfigureAwait(false);
            return Convert.ToString(gid);
        }

        /// <summary>A speed cap for one download, in bytes a second (0 = none).</summary>
        public Task<object> Limit(string gid, long bytesPerSec)
        {
            Dictionary<string, object> o = new Dictionary<string, object>();
            o["max-download-limit"] = bytesPerSec > 0 ? bytesPerSec.ToString() : "0";
            return Call("aria2.changeOption", gid, o);
        }

        public Task<object> Status(string gid)
        {
            return Call("aria2.tellStatus", gid,
                new object[] { "status", "totalLength", "completedLength", "downloadSpeed", "errorCode", "errorMessage", "bitfield", "pieceLength" });
        }

        public Task<object> Remove(string gid)
        {
            return Call("aria2.forceRemove", gid);
        }

        /// <summary>
        /// Asks aria2 to save its resume records and exit. aria2 takes a few seconds to wind
        /// down after acknowledging, so this doesn't wait for it; --stop-with-process is the
        /// backstop, and it is only killed if it didn't even acknowledge.
        /// </summary>
        public void Stop()
        {
            try
            {
                if (proc == null || proc.HasExited) return;
                bool acknowledged = false;
                try { acknowledged = Call("aria2.forceShutdown").Wait(2000); }
                catch { }
                if (!acknowledged && !proc.WaitForExit(3000))
                {
                    try { proc.Kill(); }
                    catch { }
                }
            }
            catch { }
        }
    }
}
