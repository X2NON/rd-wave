using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

namespace RdPlayer
{
    /// <summary>
    /// Updates from inside the app: the page finds the newest release on GitHub and asks for it here. This downloads
    /// the installer (through the Windows proxy, if one is on), checks it against the SHA-256 the release lists, and
    /// runs it. The installer closes RD Wave, puts the new files in place and opens it again.
    /// </summary>
    public static class Updater
    {
        // Only installers from RD Wave's own releases are ever run.
        public const string Releases = "https://github.com/X2NON/rd-wave/releases/download/";

        static readonly object gate = new object();
        static string state = "idle", error, version;
        static long got, total;

        public static Dictionary<string, object> State()
        {
            lock (gate)
            {
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["ok"] = true;
                d["state"] = state;
                d["got"] = got;
                d["total"] = total;
                if (version != null) d["version"] = version;
                if (error != null) d["error"] = error;
                return d;
            }
        }

        static bool Allowed(string url)
        {
            if (url == null) return false;
            if (url.StartsWith(Releases, StringComparison.Ordinal) && url.IndexOf("..", StringComparison.Ordinal) < 0) return true;
            // test copies: a stand-in release server on this PC
            return Paths.TestMode && (url.StartsWith("http://127.0.0.1:", StringComparison.Ordinal) || url.StartsWith("http://localhost:", StringComparison.Ordinal));
        }

        public static Dictionary<string, object> Start(string url, string sha256, long size, string ver)
        {
            sha256 = (sha256 ?? "").Trim().ToLowerInvariant();
            if (sha256.StartsWith("sha256:")) sha256 = sha256.Substring(7);
            if (!Allowed(url)) throw new InvalidOperationException("That isn't an RD Wave release.");
            if (sha256.Length != 64 || sha256.Trim("0123456789abcdef".ToCharArray()).Length != 0) throw new InvalidOperationException("The release doesn't say what the installer's checksum is, so it can't be checked.");
            lock (gate)
            {
                if (state == "downloading" || state == "verifying" || state == "starting") return State();
                state = "downloading"; error = null; got = 0; total = size > 0 ? size : 0; version = ver;
            }
            Paths.Log("update: downloading " + (ver ?? "?") + " (" + (size >> 20) + " MB)");
            Task.Run(() => Run(url, sha256, size, ver));
            return State();
        }

        static void Run(string url, string sha256, long size, string ver)
        {
            string dir = Path.Combine(Path.GetTempPath(), "RDWave-Update");
            string file = Path.Combine(dir, "RDWave-Setup-" + Safe(ver) + ".exe");
            try
            {
                Directory.CreateDirectory(dir);
                foreach (string old in Directory.GetFiles(dir, "RDWave-Setup-*")) { try { File.Delete(old); } catch { } }
                string part = file + ".part";
                using (SHA256 hash = SHA256.Create())
                {
                    HttpWebRequest w = (HttpWebRequest)WebRequest.Create(url);
                    w.UserAgent = "RDWave/" + RdPlayer.App.Version;
                    w.Timeout = 30000;
                    w.ReadWriteTimeout = 60000;
                    w.AllowAutoRedirect = true;   // GitHub sends release files from its download servers
                    using (WebResponse resp = w.GetResponse())
                    using (Stream st = resp.GetResponseStream())
                    using (FileStream fs = new FileStream(part, FileMode.Create, FileAccess.Write))
                    {
                        if (resp.ContentLength > 0) lock (gate) total = resp.ContentLength;
                        byte[] buf = new byte[1 << 16];
                        int n;
                        while ((n = st.Read(buf, 0, buf.Length)) > 0)
                        {
                            fs.Write(buf, 0, n);
                            hash.TransformBlock(buf, 0, n, null, 0);
                            lock (gate) got += n;
                            if (got > (512L << 20)) throw new IOException("The download is far bigger than an installer.");
                        }
                    }
                    lock (gate) state = "verifying";
                    hash.TransformFinalBlock(new byte[0], 0, 0);
                    string have = BitConverter.ToString(hash.Hash).Replace("-", "").ToLowerInvariant();
                    if (size > 0 && new FileInfo(part).Length != size) throw new IOException("The download came out the wrong size. Try again.");
                    if (have != sha256) throw new IOException("The download doesn't match the release's checksum, so it wasn't run. Try again.");
                }
                if (File.Exists(file)) File.Delete(file);
                File.Move(part, file);
                lock (gate) state = "starting";
                Paths.Log("update: " + (ver ?? "?") + " downloaded and checked; starting the installer");
                if (Paths.TestMode) { Paths.Log("update: test copy, the installer isn't run (" + file + ")"); lock (gate) state = "ready"; return; }
                // the installer closes this app, updates it and opens it again
                Process.Start(new ProcessStartInfo(file, "/auto") { UseShellExecute = true, WorkingDirectory = dir });
            }
            catch (Exception ex)
            {
                Paths.Log("update: failed, " + ex.Message);
                lock (gate)
                {
                    state = "error";
                    error = ex is WebException ? "Couldn't download the update (" + ex.Message + "). In mainland China, GitHub may need your proxy on." : ex.Message;
                }
            }
        }

        static string Safe(string v)
        {
            StringBuilder sb = new StringBuilder();
            foreach (char c in v ?? "") if (char.IsLetterOrDigit(c) || c == '.') sb.Append(c);
            return sb.Length > 0 ? sb.ToString() : "new";
        }
    }
}
