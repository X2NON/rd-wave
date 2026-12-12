using System;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows;
using System.Windows.Threading;

[assembly: AssemblyTitle("RD Wave")]
[assembly: AssemblyProduct("RD Wave")]
[assembly: AssemblyDescription("Browse, download and play your Real-Debrid files")]
[assembly: AssemblyVersion("2.0.0.0")]
[assembly: System.Runtime.Versioning.TargetFramework(".NETFramework,Version=v4.8", FrameworkDisplayName = ".NET Framework 4.8")]

namespace RdPlayer
{
    public static class App
    {
        public const string Version = "3.15";

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string cls, string title);
        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr h);

        [STAThread]
        public static int Main(string[] args)
        {
            if (args.Length > 0 && args[0] == "--sandbox-check")
            {
                File.WriteAllText(Path.Combine(Paths.DataDir, "sandbox-check.txt"), Paths.InSandbox() ? "inside" : "outside");
                return 0;
            }

            // Started from inside another app's sandbox (as happens when the Claude app starts it)?
            // Then its settings, and VLC's, would land in that app's private copy of AppData.
            if (!Paths.TestMode)
            {
                if (Paths.InSandbox())
                {
                    if (Paths.RelaunchOutside()) return 0;
                }
                else Paths.ClearRelaunchStamp();
            }

            if (ServicePointManager.SecurityProtocol != 0)
                ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            ServicePointManager.DefaultConnectionLimit = 16;

            string auto = null;
            for (int i = 0; i < args.Length; i++)
                if (args[i] == "--auto" && i + 1 < args.Length) auto = args[i + 1];

            bool created;
            using (Mutex m = new Mutex(true, Paths.TestMode ? "RDWave.Test." + Paths.DataDir.ToLowerInvariant().GetHashCode().ToString("x") : "RDWave.Instance", out created))
            {
                if (!created)
                {
                    // Two copies would fight over the same files; bring the first one forward instead.
                    IntPtr h = FindWindow(null, "RD Wave");
                    if (h != IntPtr.Zero)
                    {
                        if (IsIconic(h)) ShowWindow(h, 9);
                        SetForegroundWindow(h);
                    }
                    return 0;
                }

                Paths.Migrate();
                Paths.CleanOldExe();

                Application app = new Application();
                app.ShutdownMode = ShutdownMode.OnMainWindowClose;
                Engine engine = null;
                WaveWindow win = null;
                app.DispatcherUnhandledException += delegate(object s, DispatcherUnhandledExceptionEventArgs e)
                {
                    e.Handled = true;
                    Paths.Log("error: " + e.Exception);
                    if (win != null) win.Toast(Engine.Friendly(e.Exception), true);
                };
                engine = new Engine();
                WaveServer server = new WaveServer(engine);
                if (!server.Start())
                {
                    MessageBox.Show("RD Wave couldn't start: no free port on this PC.", "RD Wave", MessageBoxButton.OK, MessageBoxImage.Error);
                    return 1;
                }
                win = new WaveWindow(engine, server, auto);
                engine.Window = win;
                int code = app.Run(win);
                GC.KeepAlive(m);
                return code;
            }
        }
    }
}
