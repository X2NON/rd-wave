using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace RdPlayer
{
    /// <summary>
    /// Game mode: notices when a game is running, so downloads can slow down and leave the internet line to it.
    /// A game is a window from a program installed by Steam, Epic, GOG, EA, Ubisoft, Battle.net or the Xbox app,
    /// or any other program whose window fills the whole screen in front. Looked at every 5 seconds, off the UI thread.
    /// </summary>
    public static class GameWatch
    {
        static volatile string current;
        static int busy;
        static DateTime lastLook = DateTime.MinValue;
        static string said;

        /// <summary>The game's name while one runs, else null (as of the last look, at most a few seconds old).</summary>
        public static string Current
        {
            get
            {
                if ((DateTime.UtcNow - lastLook).TotalSeconds >= 5 && Interlocked.CompareExchange(ref busy, 1, 0) == 0)
                {
                    lastLook = DateTime.UtcNow;
                    Task.Run(() =>
                    {
                        try
                        {
                            string g = Look();
                            current = g;
                            if (g != said) { Paths.Log(g != null ? "game mode: " + g + " is running" : "game mode: no game running now"); said = g; }
                        }
                        catch { }
                        finally { busy = 0; }
                    });
                }
                return current;
            }
        }

        // where launchers put games (folder after the marker = the game's name)
        static readonly string[] Stores = { @"\steamapps\common\", @"\epic games\", @"\gog galaxy\games\", @"\gog games\", @"\ea games\",
            @"\ubisoft game launcher\games\", @"\xboxgames\", @"\windowsapps\" };
        // programs in those folders that aren't games
        static readonly string[] NotGames = { "wallpaper_engine", "wallpaper32", "wallpaper64", "steamvr", "vrmonitor", "launcher.exe", "battle.net.exe",
            "epicgameslauncher", "galaxyclient", "eadesktop", "upc.exe", "crashreport", "unitycrashhandler", "easyanticheat", "steamwebhelper",
            "\\windowsapps\\microsoft.", "\\windowsapps\\microsoftwindows", "\\windowsapps\\microsoftcorporation", "\\windowsapps\\claude",
            "\\claude.exe" };

        /// <summary>Apps that fill the screen without being games (a browser in full screen, video players, the Claude app).</summary>
        static readonly string[] NotFullScreenGames = { "chrome.exe", "msedge.exe", "firefox.exe", "opera.exe", "brave.exe", "vivaldi.exe",
            "claude.exe", "code.exe", "explorer.exe", "rdwave.exe", "vlc.exe", "mpc-hc64.exe", "mpv.exe", "potplayermini64.exe", "applicationframehost.exe",
            "parsecd.exe", "obs64.exe", "discord.exe", "steamwebhelper.exe", "teams.exe", "ms-teams.exe", "zoom.exe" };

        static string Look()
        {
            uint own = (uint)Process.GetCurrentProcess().Id;
            IntPtr fg = GetForegroundWindow();
            uint fgPid = 0;
            if (fg != IntPtr.Zero) GetWindowThreadProcessId(fg, out fgPid);
            HashSet<uint> pids = new HashSet<uint>();
            EnumWindows((h, l) =>
            {
                if (!IsWindowVisible(h) || GetWindowTextLength(h) == 0) return true;
                uint pid;
                GetWindowThreadProcessId(h, out pid);
                if (pid != own) pids.Add(pid);
                return true;
            }, IntPtr.Zero);
            foreach (uint pid in pids)
            {
                string path = PathOf(pid);
                if (path == null) continue;
                string low = path.ToLowerInvariant();
                bool skip = false;
                foreach (string n in NotGames) if (low.Contains(n)) { skip = true; break; }
                if (skip) continue;
                foreach (string s in Stores)
                {
                    int i = low.IndexOf(s, StringComparison.Ordinal);
                    if (i < 0) continue;
                    if (s == @"\windowsapps\" && !low.Contains("\\xboxgames\\")) { if (pid != fgPid || !FillsScreen(fg)) break; }   // store apps only when full screen
                    string rest = path.Substring(i + s.Length);
                    int j = rest.IndexOf('\\');
                    string name = j > 0 ? rest.Substring(0, j) : Path.GetFileNameWithoutExtension(path);
                    if (s == @"\windowsapps\") name = Path.GetFileNameWithoutExtension(path);
                    return name;
                }
            }
            // anything else that fills the screen in front (not the desktop, not RD Wave, not Explorer)
            if (fg != IntPtr.Zero && fgPid != own && FillsScreen(fg))
            {
                StringBuilder cls = new StringBuilder(64);
                GetClassName(fg, cls, cls.Capacity);
                string c = cls.ToString();
                if (c != "Progman" && c != "WorkerW" && c != "Shell_TrayWnd")
                {
                    string path = PathOf(fgPid);
                    string exe = path == null ? "" : Path.GetFileName(path).ToLowerInvariant();
                    if (exe != "" && Array.IndexOf(NotFullScreenGames, exe) < 0)
                    {
                        try { string pn = FileVersionInfo.GetVersionInfo(path).ProductName; if (!string.IsNullOrWhiteSpace(pn)) return pn.Trim() + " (full screen)"; } catch { }
                        return Path.GetFileNameWithoutExtension(path) + " (full screen)";
                    }
                }
            }
            return null;
        }

        /// <summary>A borderless window covering its whole screen, the way games run full screen. A maximized window,
        /// or one with a title bar, is an ordinary app (a maximized window also reaches past the screen's edges).</summary>
        static bool FillsScreen(IntPtr h)
        {
            if (IsZoomed(h)) return false;
            long style = GetWindowLong(h, -16).ToInt64();   // GWL_STYLE
            if ((style & 0x00C00000L) == 0x00C00000L) return false;   // WS_CAPTION
            RECT r;
            if (!GetWindowRect(h, out r)) return false;
            IntPtr mon = MonitorFromWindow(h, 2);
            MONITORINFO mi = new MONITORINFO();
            mi.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (mon == IntPtr.Zero || !GetMonitorInfo(mon, ref mi)) return false;
            return r.Left <= mi.rcMonitor.Left && r.Top <= mi.rcMonitor.Top && r.Right >= mi.rcMonitor.Right && r.Bottom >= mi.rcMonitor.Bottom;
        }

        static string PathOf(uint pid)
        {
            IntPtr p = OpenProcess(0x1000, false, pid);   // PROCESS_QUERY_LIMITED_INFORMATION
            if (p == IntPtr.Zero) return null;
            try
            {
                StringBuilder sb = new StringBuilder(1024);
                int n = sb.Capacity;
                return QueryFullProcessImageName(p, 0, sb, ref n) ? sb.ToString(0, n) : null;
            }
            finally { CloseHandle(p); }
        }

        delegate bool EnumProc(IntPtr h, IntPtr l);
        [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] struct MONITORINFO { public int cbSize; public RECT rcMonitor, rcWork; public uint dwFlags; }
        [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
        [DllImport("user32.dll", EntryPoint = "GetWindowLong")] static extern IntPtr GetWindowLong(IntPtr h, int i);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint flags);
        [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO mi);
        [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr p, int flags, StringBuilder s, ref int n);
    }
}
