using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

namespace RdPlayer
{
    /// <summary>
    /// While the built-in player plays, RD Wave asks Windows to put it ahead of other programs: on the processor, on
    /// the graphics card, and out of Windows' power saving for programs that aren't in front. Without this, a game in
    /// front (Risk of Rain 2 beside a room's film) took the frames' turn and the video stuttered whenever RD Wave
    /// wasn't the window in focus. The video itself needs very little, so the game hardly notices.
    /// It also writes down dropped frames, to show whether this is enough.
    /// </summary>
    public static class PlayBoost
    {
        static bool on;

        public static void Start()
        {
            if (on) return;
            on = true;
            string gpu = "normal";
            lastAt = DateTime.UtcNow; lastShown = -1; lastLost = 0; lateFront = lateBack = 0;
            if (Paths.TestMode && Environment.GetEnvironmentVariable("RDPLAYER_TEST_NOBOOST") == "1") { Paths.Log("player: priority left alone (test)"); return; }
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.AboveNormal; } catch { }
            try { Throttle(false); } catch { }
            try
            {
                IntPtr me = Process.GetCurrentProcess().Handle;
                if (D3DKMTSetProcessSchedulingPriorityClass(me, 4) == 0) gpu = "high";            // HIGH
                else if (D3DKMTSetProcessSchedulingPriorityClass(me, 3) == 0) gpu = "above normal"; // ABOVE_NORMAL
            }
            catch { }
            Paths.Log("player: ahead of other programs while playing (graphics card priority " + gpu + ")");
            lastAt = DateTime.UtcNow; lastShown = -1; lastLost = 0; lateFront = lateBack = 0;
        }

        public static void Stop()
        {
            if (!on) return;
            on = false;
            if (Paths.TestMode && Environment.GetEnvironmentVariable("RDPLAYER_TEST_NOBOOST") == "1") return;
            try { Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.Normal; } catch { }
            try { Throttle(true); } catch { }
            try { D3DKMTSetProcessSchedulingPriorityClass(Process.GetCurrentProcess().Handle, 2); } catch { }   // NORMAL
        }

        // ------------------------------------------------------------------ dropped frames, every minute

        static DateTime lastAt;
        static int lastShown = -1, lastLost;
        static int lateFront, lateBack;

        /// <summary>Called by the player a few times a second while it plays.</summary>
        public static void Frames(IntPtr mp)
        {
            if (!on || mp == IntPtr.Zero) return;
            if ((DateTime.UtcNow - lastAt).TotalSeconds < 15) return;
            lastAt = DateTime.UtcNow;
            IntPtr md = IntPtr.Zero;
            try
            {
                md = LibVlc.libvlc_media_player_get_media(mp);
                LibVlc.Stats s;
                if (md == IntPtr.Zero || LibVlc.libvlc_media_get_stats(md, out s) == 0) return;
                if (lastShown >= 0 && s.i_lost_pictures >= lastLost)
                {
                    int lost = s.i_lost_pictures - lastLost;
                    if (InFront()) lateFront += lost; else lateBack += lost;
                }
                lastShown = s.i_displayed_pictures; lastLost = s.i_lost_pictures;
                if (lateFront + lateBack > 0 && DateTime.UtcNow.Minute != said)
                {
                    said = DateTime.UtcNow.Minute;
                    string g = GameWatch.Current;
                    Paths.Log("player: frames dropped lately: " + lateFront + " with RD Wave in front, " + lateBack + " behind" + (g != null ? " (" + g + " running)" : ""));
                    lateFront = lateBack = 0;
                }
            }
            catch { }
            finally { if (md != IntPtr.Zero) try { LibVlc.libvlc_media_release(md); } catch { } }
        }
        static int said = -1;

        static bool InFront()
        {
            IntPtr h = GetForegroundWindow();
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            return pid == (uint)Process.GetCurrentProcess().Id;
        }

        /// <summary>Windows' power throttling for programs that aren't in front: false = never for RD Wave, true = Windows decides again.</summary>
        static void Throttle(bool allow)
        {
            PowerThrottling p = new PowerThrottling();
            p.Version = 1;
            p.ControlMask = allow ? 0u : (1u | 4u);   // EXECUTION_SPEED | IGNORE_TIMER_RESOLUTION
            p.StateMask = 0;
            SetProcessInformation(Process.GetCurrentProcess().Handle, 4, ref p, Marshal.SizeOf(typeof(PowerThrottling)));   // ProcessPowerThrottling
        }

        [StructLayout(LayoutKind.Sequential)] struct PowerThrottling { public uint Version, ControlMask, StateMask; }
        [DllImport("kernel32.dll")] static extern bool SetProcessInformation(IntPtr p, int cls, ref PowerThrottling info, int size);
        [DllImport("gdi32.dll")] static extern int D3DKMTSetProcessSchedulingPriorityClass(IntPtr p, int prio);
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    }
}
