using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32;

namespace RdPlayer
{
    /// <summary>
    /// "Report a problem": the newest part of RD Wave's log and a line about this PC. The page takes out anything
    /// private and shows the user all of it before anything leaves; saving puts it in the Downloads folder.
    /// </summary>
    static class Report
    {
        public static string WebView = "";

        public static Dictionary<string, object> Info()
        {
            Dictionary<string, object> o = new Dictionary<string, object>();
            o["system"] = Machine();
            o["log"] = Recent(256 * 1024);
            return o;
        }

        static string Recent(int bytes)
        {
            try
            {
                string f = Path.Combine(Paths.DataDir, "log.txt");
                if (!File.Exists(f)) return "";
                using (FileStream s = new FileStream(f, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                {
                    long from = Math.Max(0, s.Length - bytes);
                    s.Seek(from, SeekOrigin.Begin);
                    byte[] b = new byte[s.Length - from];
                    int got = 0, n;
                    while (got < b.Length && (n = s.Read(b, got, b.Length - got)) > 0) got += n;
                    string t = Encoding.UTF8.GetString(b, 0, got);
                    int nl = t.IndexOf('\n');
                    return from > 0 && nl >= 0 ? t.Substring(nl + 1) : t;
                }
            }
            catch (Exception ex) { return "(couldn't read the log: " + ex.Message + ")"; }
        }

        [StructLayout(LayoutKind.Sequential)]
        class MemoryStatus
        {
            public uint Length = (uint)Marshal.SizeOf(typeof(MemoryStatus));
            public uint Load;
            public ulong Total, Free, PageTotal, PageFree, VirtualTotal, VirtualFree, ExtendedFree;
        }

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GlobalMemoryStatusEx([In, Out] MemoryStatus m);

        [DllImport("shell32.dll")]
        static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr path);

        static string Reg(string key, string name)
        {
            try { using (RegistryKey k = Registry.LocalMachine.OpenSubKey(key)) { object v = k == null ? null : k.GetValue(name); return v == null ? "" : v.ToString().Trim(); } }
            catch { return ""; }
        }

        static string Machine()
        {
            List<string> p = new List<string>();
            p.Add("RD Wave " + App.Version + " for Windows");
            string nt = @"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
            string name = Reg(nt, "ProductName"), build = Reg(nt, "CurrentBuildNumber"), ubr = Reg(nt, "UBR"), disp = Reg(nt, "DisplayVersion");
            int b;
            if (int.TryParse(build, out b) && b >= 22000) name = name.Replace("Windows 10", "Windows 11");
            p.Add((name.Length > 0 ? name : "Windows") + (disp.Length > 0 ? " " + disp : "") + " (build " + build + (ubr.Length > 0 ? "." + ubr : "") + ")" + (Environment.Is64BitOperatingSystem ? " 64-bit" : " 32-bit"));
            string cpu = Reg(@"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString");
            if (cpu.Length > 0) p.Add(cpu + " × " + Environment.ProcessorCount);
            try
            {
                MemoryStatus m = new MemoryStatus();
                if (GlobalMemoryStatusEx(m)) p.Add("RAM " + Math.Round(m.Total / 1073741824.0) + " GB (" + Math.Round(m.Free / 1048576.0) + " MB free)");
            }
            catch { }
            try
            {
                global::System.Drawing.Rectangle s = global::System.Windows.Forms.Screen.PrimaryScreen.Bounds;
                p.Add("screen " + s.Width + "×" + s.Height);
            }
            catch { }
            if (WebView.Length > 0) p.Add("WebView2 " + WebView);
            try { p.Add("RD Wave uses " + Math.Round(Process.GetCurrentProcess().PrivateMemorySize64 / 1048576.0) + " MB"); } catch { }
            return string.Join(" · ", p.ToArray());
        }

        static string Downloads()
        {
            string test = Environment.GetEnvironmentVariable("RDPLAYER_TEST_DIR");
            if (!string.IsNullOrEmpty(test)) return test;   // test copies keep out of the real Downloads folder
            try
            {
                IntPtr ptr;
                if (SHGetKnownFolderPath(new Guid("374DE290-123F-4565-9164-39C4925E467B"), 0, IntPtr.Zero, out ptr) == 0)
                {
                    string d = Marshal.PtrToStringUni(ptr);
                    Marshal.FreeCoTaskMem(ptr);
                    if (!string.IsNullOrEmpty(d) && Directory.Exists(d)) return d;
                }
            }
            catch { }
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
        }

        /// <summary>Saves the report the user read into Downloads and shows it in File Explorer.</summary>
        public static string Save(byte[] text, bool show)
        {
            string dir = Downloads();
            Directory.CreateDirectory(dir);
            string f = Path.Combine(dir, "RD Wave report " + DateTime.Now.ToString("yyyy-MM-dd HHmm", global::System.Globalization.CultureInfo.InvariantCulture) + ".txt");
            File.WriteAllBytes(f, text);
            Paths.Log("report: saved one to the Downloads folder (" + text.Length / 1024 + " KB)");
            if (show && string.IsNullOrEmpty(Environment.GetEnvironmentVariable("RDPLAYER_TEST_DIR"))) try { Process.Start("explorer.exe", "/select,\"" + f + "\""); } catch { }
            return f;
        }
    }
}
