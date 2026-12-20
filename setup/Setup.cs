// RD Wave's setup: one file to copy to another PC. It carries the app, the WebView2 libraries, aria2 and a
// 32-bit VLC (the app is 32-bit, and VLC's own download is 64-bit on most PCs), installs them for the current
// Windows account (no admin), and adds shortcuts and an entry under Settings > Apps. Built without the payload
// it is the uninstaller that goes along.
//
//   RDWave-Setup.exe [/auto] [/dir=<folder>] [/test] [/log=<file>]     /test: no shortcuts, Apps entry or start
//   uninstall.exe /uninstall
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;
using Microsoft.Win32;
using Path = System.Windows.Shapes.Path;

namespace RDWaveSetup
{
    public static class Program
    {
        [STAThread]
        public static int Main(string[] args)
        {
            Options o = Options.Parse(args);
            Application app = new Application();
            app.ShutdownMode = ShutdownMode.OnMainWindowClose;
            return app.Run(new SetupWindow(o));
        }
    }

    class Options
    {
        public bool Uninstall, Auto, Test;
        public string Dir, Log;

        public static Options Parse(string[] args)
        {
            Options o = new Options();
            o.Dir = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Programs\RD Wave");
            foreach (string a in args)
            {
                string k = a.TrimStart('/', '-'), v = null;
                int eq = k.IndexOf('=');
                if (eq > 0) { v = k.Substring(eq + 1).Trim('"'); k = k.Substring(0, eq); }
                switch (k.ToLowerInvariant())
                {
                    case "uninstall": o.Uninstall = true; break;
                    case "auto": o.Auto = true; break;
                    case "test": o.Test = true; break;
                    case "dir": if (!string.IsNullOrEmpty(v)) o.Dir = System.IO.Path.GetFullPath(v); break;
                    case "log": o.Log = v; break;
                }
            }
            // the uninstaller has no payload; it removes the copy it sits in
            if (!Installer.HasPayload)
            {
                o.Uninstall = true;
                string here = System.IO.Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                if (File.Exists(System.IO.Path.Combine(here, "RDWave.exe"))) o.Dir = here;
            }
            return o;
        }
    }

    // ------------------------------------------------------------------ the work

    static class Installer
    {
        public const string AppName = "RD Wave";
        const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\RD Wave";

        public static bool HasPayload
        {
            get { return Assembly.GetExecutingAssembly().GetManifestResourceInfo("payload.zip") != null; }
        }

        public static string DataDir
        {
            get { return System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "RD Wave"); }
        }

        static string Root(string dir) { return System.IO.Path.GetFullPath(dir).TrimEnd('\\') + "\\"; }

        // --- what's running from the install folder

        [DllImport("kernel32.dll", SetLastError = true)]
        static extern IntPtr OpenProcess(int access, bool inherit, int pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder name, ref int size);
        [DllImport("kernel32.dll")]
        static extern bool CloseHandle(IntPtr h);

        static string PathOf(Process p)
        {
            IntPtr h = OpenProcess(0x1000, false, p.Id);   // PROCESS_QUERY_LIMITED_INFORMATION: works across 32/64-bit
            if (h == IntPtr.Zero) return null;
            try
            {
                StringBuilder sb = new StringBuilder(1024);
                int n = sb.Capacity;
                return QueryFullProcessImageName(h, 0, sb, ref n) ? sb.ToString(0, n) : null;
            }
            finally { CloseHandle(h); }
        }

        /// <summary>The app and its helpers (aria2, VLC) running from dir.</summary>
        public static List<Process> Running(string dir, bool appOnly)
        {
            List<Process> list = new List<Process>();
            string root = Root(dir);
            foreach (string n in appOnly ? new[] { "RDWave" } : new[] { "RDWave", "aria2c", "vlc", "vlc-cache-gen" })
                foreach (Process p in Process.GetProcessesByName(n))
                {
                    string path = PathOf(p);
                    if (path != null && path.StartsWith(root, StringComparison.OrdinalIgnoreCase)) list.Add(p);
                }
            return list;
        }

        /// <summary>Closes the app (asking its window first) and then its helpers.</summary>
        public static void CloseRunning(string dir)
        {
            foreach (Process p in Running(dir, true))
            {
                try { p.CloseMainWindow(); } catch { }
            }
            for (int i = 0; i < 40 && Running(dir, true).Count > 0; i++) Thread.Sleep(200);
            foreach (Process p in Running(dir, false))
            {
                try { p.Kill(); p.WaitForExit(5000); } catch { }
            }
        }

        // --- install

        /// <summary>Test builds only: called at each step, so a test can break things there.</summary>
        internal static Action<string, string> Step;
        static void At(string step, string path) { Action<string, string> s = Step; if (s != null) s(step, path); }

        /// <summary>One file to put in place: where it goes, the new one (checked, waiting), and where the old one is kept meanwhile.</summary>
        class Item { public string Name, To, New, Old; public long Size; public bool Had; }

        /// <summary>
        /// All or nothing. Every new file is first unpacked next to the installed ones and checked, with the installed
        /// version untouched and still running. Then the files that differ are swapped in, RDWave.exe last, each old one
        /// kept until the end. If anything goes wrong (a file in use, a full disk, an antivirus taking a file away) the
        /// old files go back, so a failed update leaves the version that was there.
        /// </summary>
        public static void Install(Options o, Action<double, string> report, Action<string> log)
        {
            using (Mutex one = new Mutex(false, "RDWaveSetup"))
            {
                bool mine;
                try { mine = one.WaitOne(0); } catch (AbandonedMutexException) { mine = true; }
                if (!mine) throw new IOException("Another RD Wave setup is already running. Let it finish first.");
                try { InstallOnce(o, report, log); }
                finally { one.ReleaseMutex(); }
            }
        }

        static void InstallOnce(Options o, Action<double, string> report, Action<string> log)
        {
            string dst = o.Dir, root = Root(dst);
            // inside the folder: the same disk, so putting a file in place is a rename, not a copy
            string work = System.IO.Path.Combine(dst, ".update"), fresh = System.IO.Path.Combine(work, "new"), kept = System.IO.Path.Combine(work, "old");
            Directory.CreateDirectory(dst);
            report(0, "Getting ready…");
            Restore(dst, kept, log);   // an update that was cut off (the power went): what it had set aside goes back first
            Wipe(work);
            Directory.CreateDirectory(fresh);

            long total = 0, done = 0;
            int count = 0;
            List<Item> items = new List<Item>();
            try
            {
                using (Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
                using (ZipArchive zip = new ZipArchive(s, ZipArchiveMode.Read))
                {
                    foreach (ZipArchiveEntry e in zip.Entries) total += e.Length;
                    foreach (ZipArchiveEntry e in zip.Entries)
                    {
                        string name = e.FullName.Replace('/', '\\');
                        if (name.EndsWith("\\") || e.Name.Length == 0) continue;
                        string to = System.IO.Path.GetFullPath(System.IO.Path.Combine(dst, name));
                        if (!to.StartsWith(root, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("A file in the setup points outside the folder: " + name);
                        count++;
                        if (!Same(e, to))   // most of the video player never changes: left alone
                        {
                            Item it = new Item { Name = name, To = to, New = System.IO.Path.Combine(fresh, name), Old = System.IO.Path.Combine(kept, name), Size = e.Length };
                            Extract(e, it.New);
                            items.Add(it);
                            At("unpacked", it.New);
                        }
                        done += e.Length;
                        report(0.85 * done / Math.Max(1, total), name.StartsWith("vlc\\", StringComparison.OrdinalIgnoreCase) ? "Getting the video player ready…" : "Getting RD Wave ready…");
                    }
                }
                // a moment for an antivirus to have its say about the new files, while the old version is still whole
                if (items.Count > 0 && !o.Test) Thread.Sleep(1500);
                At("checking", fresh);
                foreach (Item it in items) Present(it.New, it);
            }
            catch { Wipe(work); throw; }

            report(0.87, "Closing RD Wave…");
            CloseRunning(dst);
            report(0.89, "Putting the new files in place…");
            // the program itself last: until then the old one is still there to open
            items.Sort((x, y) => IsApp(x.Name) != IsApp(y.Name) ? (IsApp(x.Name) ? 1 : -1) : string.CompareOrdinal(x.Name, y.Name));
            List<Item> tried = new List<Item>();
            try
            {
                foreach (Item it in items)
                {
                    Directory.CreateDirectory(System.IO.Path.GetDirectoryName(it.To));
                    Directory.CreateDirectory(System.IO.Path.GetDirectoryName(it.Old));
                    it.Had = File.Exists(it.To);
                    tried.Add(it);
                    At("swapping", it.To);
                    Retry(() => Swap(it));
                }
                At("swapped", dst);
                if (items.Count > 0 && !o.Test) Thread.Sleep(1500);
                foreach (Item it in items) Present(it.To, it);
            }
            catch (Exception ex)
            {
                log("failed, putting the old files back: " + ex.Message);
                tried.Reverse();
                int left = 0;
                foreach (Item it in tried)
                    try { Retry(() => PutBack(it)); } catch (Exception e2) { left++; log("put back " + it.Name + ": " + e2.Message); }
                if (left == 0) Wipe(work);   // else the old files stay in .update\old, and the next setup puts them back
                throw;
            }
            log("copied " + items.Count + " of " + count + " files (the others were the same already) to " + dst);
            Wipe(work);
            foreach (string old in Directory.GetFiles(dst, "*.old", SearchOption.AllDirectories)) { try { File.Delete(old); } catch { } }   // from setups before 3.43

            // VLC lists its plugins once, so the first video opens quickly
            report(0.94, "Setting up the video player…");
            string cacheGen = System.IO.Path.Combine(dst, @"vlc\vlc-cache-gen.exe");
            if (File.Exists(cacheGen))
            {
                try
                {
                    ProcessStartInfo si = new ProcessStartInfo(cacheGen, "\"" + System.IO.Path.Combine(dst, @"vlc\plugins") + "\"");
                    si.UseShellExecute = false;
                    si.CreateNoWindow = true;
                    using (Process p = Process.Start(si))
                    {
                        if (!p.WaitForExit(60000)) { try { p.Kill(); } catch { } }
                        log("vlc-cache-gen exit " + (p.HasExited ? p.ExitCode.ToString() : "timeout"));
                    }
                }
                catch (Exception ex) { log("vlc-cache-gen: " + ex.Message); }
            }

            if (!o.Test)
            {
                report(0.97, "Adding shortcuts…");
                string exe = System.IO.Path.Combine(dst, "RDWave.exe");
                foreach (string folder in new[] { Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Environment.GetFolderPath(Environment.SpecialFolder.Programs) })
                {
                    try
                    {
                        string lnk = System.IO.Path.Combine(folder, AppName + ".lnk");
                        Shortcut(lnk, exe, dst, "Browse, download and play your Real-Debrid files");
                        log("shortcut " + lnk);
                    }
                    catch (Exception ex) { log("shortcut in " + folder + ": " + ex.Message); }
                }
                using (RegistryKey k = Registry.CurrentUser.CreateSubKey(UninstallKey))
                {
                    k.SetValue("DisplayName", AppName);
                    k.SetValue("DisplayVersion", Ver.V);
                    k.SetValue("Publisher", AppName);
                    k.SetValue("DisplayIcon", exe + ",0");
                    k.SetValue("InstallLocation", dst);
                    k.SetValue("UninstallString", "\"" + System.IO.Path.Combine(dst, "uninstall.exe") + "\" /uninstall");
                    k.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    k.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                    k.SetValue("EstimatedSize", (int)(total / 1024), RegistryValueKind.DWord);
                }
            }
            report(1, "Done");
        }

        static bool IsApp(string name) { return string.Equals(name, "RDWave.exe", StringComparison.OrdinalIgnoreCase); }

        /// <summary>Puts the new file in place and keeps the old one. A file in use can still be renamed (Windows allows that for a running exe or a loaded library).</summary>
        static void Swap(Item it)
        {
            if (!File.Exists(it.New)) { if (File.Exists(it.To) && File.Exists(it.Old)) return; throw Gone(it); }
            if (File.Exists(it.To))
            {
                File.SetAttributes(it.To, FileAttributes.Normal);
                try { File.Replace(it.New, it.To, it.Old, true); return; }   // in one go: there's never a moment without the file
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
                if (File.Exists(it.To)) { if (File.Exists(it.Old)) File.Delete(it.Old); File.Move(it.To, it.Old); }
            }
            File.Move(it.New, it.To);
        }

        static void PutBack(Item it)
        {
            if (File.Exists(it.Old)) { if (File.Exists(it.To)) File.Delete(it.To); File.Move(it.Old, it.To); }
            else if (!it.Had && File.Exists(it.To)) File.Delete(it.To);   // there was none before
        }

        /// <summary>What a cut-off update had set aside goes back where it was.</summary>
        static void Restore(string dst, string kept, Action<string> log)
        {
            if (!Directory.Exists(kept)) return;
            string from = Root(kept);
            foreach (string f in Directory.GetFiles(kept, "*", SearchOption.AllDirectories))
            {
                string to = System.IO.Path.Combine(dst, f.Substring(from.Length));
                try { if (!File.Exists(to)) { Directory.CreateDirectory(System.IO.Path.GetDirectoryName(to)); File.Move(f, to); log("put back " + to); } }
                catch (Exception ex) { log("put back " + to + ": " + ex.Message); }
            }
        }

        static void Wipe(string dir)
        {
            for (int i = 0; i < 4 && Directory.Exists(dir); i++)
            {
                try { Directory.Delete(dir, true); } catch { Thread.Sleep(150); }
            }
        }

        /// <summary>Tries again for a second and a half: antivirus programs hold a new file for a moment.</summary>
        static void Retry(Action a)
        {
            for (int i = 0; ; i++)
            {
                try { a(); return; }
                catch (IOException) { if (i >= 5) throw; }
                catch (UnauthorizedAccessException) { if (i >= 5) throw; }
                Thread.Sleep(300);
            }
        }

        static Exception Gone(Item it)
        {
            return new IOException(it.Name + " was taken away while it was being installed. That's most likely this PC's antivirus: look for RD Wave in its history or quarantine.");
        }

        /// <summary>The file is there, whole, and can be read.</summary>
        static void Present(string path, Item it)
        {
            if (!File.Exists(path)) throw Gone(it);
            Retry(() =>
            {
                if (!File.Exists(path)) throw Gone(it);
                using (FileStream f = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    if (f.Length != it.Size) throw new IOException(it.Name + " didn't come out whole. Is the disk full?");
            });
        }

        static int Fill(Stream s, byte[] b)
        {
            int at = 0, n;
            while (at < b.Length && (n = s.Read(b, at, b.Length - at)) > 0) at += n;
            return at;
        }

        /// <summary>Whether the installed file is already this one, byte for byte.</summary>
        static bool Same(ZipArchiveEntry e, string path)
        {
            try
            {
                if (!File.Exists(path) || new FileInfo(path).Length != e.Length) return false;
                using (Stream a = e.Open())
                using (FileStream b = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                    return Matches(a, b);
            }
            catch (IOException) { return false; }
            catch (UnauthorizedAccessException) { return false; }
        }

        static bool Matches(Stream a, Stream b)
        {
            byte[] x = new byte[1 << 16], y = new byte[1 << 16];
            for (; ; )
            {
                int n = Fill(a, x), m = Fill(b, y);
                if (n != m) return false;
                if (n == 0) return true;
                for (int i = 0; i < n; i++) if (x[i] != y[i]) return false;
            }
        }

        static void Extract(ZipArchiveEntry e, string to)
        {
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(to));
            using (Stream i = e.Open())
            using (FileStream f = new FileStream(to, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                i.CopyTo(f, 1 << 16);
                f.Flush(true);   // really on the disk, in case the power goes
            }
            try { File.SetLastWriteTimeUtc(to, e.LastWriteTime.UtcDateTime); } catch { }
        }

        static void Shortcut(string lnkPath, string target, string dir, string desc)
        {
            Type t = Type.GetTypeFromProgID("WScript.Shell");
            object sh = Activator.CreateInstance(t);
            try
            {
                object lnk = t.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, sh, new object[] { lnkPath });
                Type lt = lnk.GetType();
                lt.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { target });
                lt.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { dir });
                lt.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { target + ",0" });
                lt.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { desc });
                lt.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);
                Marshal.ReleaseComObject(lnk);
            }
            finally { Marshal.ReleaseComObject(sh); }
        }

        // --- uninstall

        public static void Uninstall(Options o, bool data, Action<double, string> report, Action<string> log)
        {
            string dst = o.Dir;
            report(0.1, "Closing RD Wave…");
            CloseRunning(dst);
            report(0.3, "Removing shortcuts…");
            if (!o.Test) foreach (string folder in new[] { Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Environment.GetFolderPath(Environment.SpecialFolder.Programs) })
            {
                string lnk = System.IO.Path.Combine(folder, AppName + ".lnk");
                try { if (File.Exists(lnk)) File.Delete(lnk); } catch (Exception ex) { log("shortcut: " + ex.Message); }
            }
            if (!o.Test) try { Registry.CurrentUser.DeleteSubKeyTree(UninstallKey, false); } catch (Exception ex) { log("apps entry: " + ex.Message); }

            report(0.5, "Removing files…");
            string self = Assembly.GetExecutingAssembly().Location;
            if (Directory.Exists(dst))
                foreach (string f in Directory.GetFiles(dst, "*", SearchOption.AllDirectories))
                {
                    if (string.Equals(f, self, StringComparison.OrdinalIgnoreCase)) continue;
                    try { File.SetAttributes(f, FileAttributes.Normal); File.Delete(f); } catch (Exception ex) { log("delete " + f + ": " + ex.Message); }
                }
            if (data && !o.Test && Directory.Exists(DataDir))
            {
                report(0.8, "Removing your settings…");
                try { Directory.Delete(DataDir, true); } catch (Exception ex) { log("data: " + ex.Message); }
            }
            report(1, "Done");
        }

        /// <summary>The folder (with this uninstaller in it) goes once this process has ended.</summary>
        public static void RemoveFolderLater(string dir)
        {
            ProcessStartInfo si = new ProcessStartInfo("cmd.exe", "/c ping 127.0.0.1 -n 3 >nul & rmdir /s /q \"" + dir + "\"");
            si.UseShellExecute = false;
            si.CreateNoWindow = true;
            si.WorkingDirectory = System.IO.Path.GetTempPath();
            Process.Start(si);
        }

        public static bool HasWebView2()
        {
            const string id = "{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
            foreach (RegistryHive hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
                foreach (RegistryView view in new[] { RegistryView.Registry32, RegistryView.Registry64 })
                {
                    try
                    {
                        using (RegistryKey b = RegistryKey.OpenBaseKey(hive, view))
                        using (RegistryKey k = b.OpenSubKey(@"SOFTWARE\Microsoft\EdgeUpdate\Clients\" + id) ?? b.OpenSubKey(@"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\" + id))
                        {
                            string pv = k == null ? null : k.GetValue("pv") as string;
                            if (!string.IsNullOrEmpty(pv) && pv != "0.0.0.0") return true;
                        }
                    }
                    catch { }
                }
            return false;
        }
    }

    // ------------------------------------------------------------------ the window

    class Pill : Border
    {
        public event Action Click;
        readonly TextBlock text;

        public Pill(string label, bool primary)
        {
            CornerRadius = new CornerRadius(23);
            Padding = new Thickness(28, 11, 28, 12);
            Margin = new Thickness(0, 0, 12, 0);
            Cursor = Cursors.Hand;
            Focusable = true;
            Background = primary ? (Brush)Brushes.White : new SolidColorBrush(Color.FromArgb(0x1A, 255, 255, 255));
            BorderBrush = primary ? Brushes.Transparent : new SolidColorBrush(Color.FromArgb(0x38, 255, 255, 255));
            BorderThickness = new Thickness(1);
            text = new TextBlock
            {
                Text = label, FontSize = 15, FontWeight = FontWeights.SemiBold,
                Foreground = primary ? new SolidColorBrush(Color.FromRgb(0x15, 0x19, 0x3D)) : Brushes.White
            };
            Child = text;
            MouseEnter += delegate { Fade(this, 0.86, 120); };
            MouseLeave += delegate { Fade(this, 1, 160); };
            MouseLeftButtonDown += (s, e) => { e.Handled = true; Focus(); };   // not a window drag
            MouseLeftButtonUp += delegate { Fire(); };
            KeyDown += (s, e) => { if (e.Key == Key.Enter || e.Key == Key.Space) { Fire(); e.Handled = true; } };
        }

        public string Label { set { text.Text = value; } }

        public void Fire()
        {
            if (IsEnabled && Visibility == Visibility.Visible && Click != null) Click();
        }

        static void Fade(UIElement el, double to, int ms)
        {
            el.BeginAnimation(OpacityProperty, new DoubleAnimation(to, TimeSpan.FromMilliseconds(ms)));
        }
    }

    class SetupWindow : Window
    {
        readonly Options o;
        readonly TextBlock title, body, note, status;
        readonly Grid progress;
        readonly Border fill;
        readonly StackPanel buttons;
        readonly Pill primary, secondary;
        readonly CheckBox wipe;
        readonly Grid badge;
        double frac;
        bool busy;
        Action onPrimary, onSecondary;

        static readonly Brush Soft = new SolidColorBrush(Color.FromRgb(0xC9, 0xCE, 0xF0));
        static readonly Brush Muted = new SolidColorBrush(Color.FromRgb(0x8C, 0x93, 0xC4));

        public SetupWindow(Options o)
        {
            this.o = o;
            Title = o.Uninstall ? "Remove RD Wave" : "RD Wave setup";
            Width = 640; Height = 420;
            WindowStyle = WindowStyle.None;
            AllowsTransparency = true;
            Background = Brushes.Transparent;
            ResizeMode = ResizeMode.NoResize;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            FontFamily = new FontFamily("Segoe UI Variable Display, Segoe UI");
            TextOptions.SetTextFormattingMode(this, TextFormattingMode.Ideal);
            BitmapSource ico = Icon16();
            if (ico != null) Icon = ico;

            // the card: deep blue, a soft glow, a few faint waves (like the app)
            Border card = new Border
            {
                Margin = new Thickness(20), CornerRadius = new CornerRadius(22),
                Background = new LinearGradientBrush(new GradientStopCollection
                {
                    new GradientStop(Color.FromRgb(0x0C, 0x10, 0x30), 0),
                    new GradientStop(Color.FromRgb(0x17, 0x1C, 0x4A), 0.55),
                    new GradientStop(Color.FromRgb(0x24, 0x22, 0x5E), 1)
                }, new Point(0, 0), new Point(1, 1)),
                BorderBrush = new SolidColorBrush(Color.FromArgb(0x30, 255, 255, 255)), BorderThickness = new Thickness(1),
                Effect = new DropShadowEffect { BlurRadius = 28, ShadowDepth = 6, Opacity = 0.45, Color = Colors.Black }
            };
            Content = card;
            Grid layers = new Grid();
            card.Child = layers;
            layers.SizeChanged += (s, e) => layers.Clip = new RectangleGeometry(new Rect(e.NewSize), 21, 21);

            layers.Children.Add(Glow(Color.FromRgb(0x5A, 0x6B, 0xFF), 420, 300, HorizontalAlignment.Right, VerticalAlignment.Top, new Thickness(0, -140, -120, 0), 0.38));
            layers.Children.Add(Glow(Color.FromRgb(0x8A, 0x4D, 0xFF), 380, 260, HorizontalAlignment.Left, VerticalAlignment.Bottom, new Thickness(-140, 0, 0, -150), 0.30));
            Canvas waves = new Canvas { IsHitTestVisible = false };
            string[] ds = { "M -20,300 C 120,230 250,360 380,280 S 560,210 640,250", "M -20,318 C 140,262 260,372 400,300 S 570,238 640,276", "M -20,338 C 150,290 280,382 420,322 S 580,268 640,300" };
            double[] ops = { 0.34, 0.2, 0.12 };
            for (int i = 0; i < ds.Length; i++)
                waves.Children.Add(new Path
                {
                    Data = Geometry.Parse(ds[i]), StrokeThickness = i == 0 ? 1.6 : 1.1, Opacity = ops[i],
                    Stroke = new LinearGradientBrush(Color.FromArgb(0, 255, 255, 255), Color.FromArgb(0xFF, 0xD8, 0xDC, 0xFF), 0)
                });
            layers.Children.Add(waves);

            // close
            TextBlock x = new TextBlock
            {
                Text = "", FontFamily = new FontFamily("Segoe Fluent Icons, Segoe MDL2 Assets"), FontSize = 12, Foreground = Muted,
                HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 20, 22, 0),
                Cursor = Cursors.Hand, Padding = new Thickness(6)
            };
            x.MouseLeftButtonDown += (s, e) => e.Handled = true;
            x.MouseLeftButtonUp += delegate { if (!busy) Close(); };
            x.MouseEnter += delegate { x.Foreground = Brushes.White; };
            x.MouseLeave += delegate { x.Foreground = Muted; };

            Grid main = new Grid { Margin = new Thickness(44, 38, 44, 36) };
            main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            main.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
            main.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
            layers.Children.Add(main);
            layers.Children.Add(x);
            layers.MouseLeftButtonDown += (s, e) => { if (e.ButtonState == MouseButtonState.Pressed) try { DragMove(); } catch { } };

            // header
            StackPanel head = new StackPanel { Orientation = Orientation.Horizontal };
            BitmapSource big = IconBig();
            if (big != null) head.Children.Add(new Image { Source = big, Width = 54, Height = 54, Margin = new Thickness(0, 0, 18, 0) });
            StackPanel names = new StackPanel { VerticalAlignment = VerticalAlignment.Center };
            names.Children.Add(new TextBlock { Text = "R D   W A V E", FontSize = 21, FontWeight = FontWeights.Light, Foreground = Brushes.White });
            names.Children.Add(new TextBlock { Text = "Version " + Ver.V + "  ·  Real-Debrid player", FontSize = 13, Foreground = Muted, Margin = new Thickness(1, 4, 0, 0) });
            head.Children.Add(names);
            main.Children.Add(head);

            // body
            StackPanel mid = new StackPanel { VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 10, 0, 10) };
            Grid.SetRow(mid, 1);
            main.Children.Add(mid);
            Grid titleRow = new Grid();
            titleRow.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            titleRow.ColumnDefinitions.Add(new ColumnDefinition());
            badge = Check();
            badge.Visibility = Visibility.Collapsed;
            titleRow.Children.Add(badge);
            title = new TextBlock { FontSize = 24, FontWeight = FontWeights.SemiBold, Foreground = Brushes.White, VerticalAlignment = VerticalAlignment.Center, TextWrapping = TextWrapping.Wrap };
            Grid.SetColumn(title, 1);
            titleRow.Children.Add(title);
            mid.Children.Add(titleRow);
            body = new TextBlock { FontSize = 15, Foreground = Soft, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 10, 0, 0), LineHeight = 22 };
            mid.Children.Add(body);
            wipe = new CheckBox
            {
                Content = new TextBlock { Text = "Also remove my sign-in, settings and watch history", Foreground = Soft, FontSize = 14 },
                Margin = new Thickness(0, 16, 0, 0), Visibility = Visibility.Collapsed, Cursor = Cursors.Hand
            };
            mid.Children.Add(wipe);
            progress = new Grid { Height = 6, Margin = new Thickness(0, 22, 0, 0), Visibility = Visibility.Collapsed };
            progress.Children.Add(new Border { CornerRadius = new CornerRadius(3), Background = new SolidColorBrush(Color.FromArgb(0x26, 255, 255, 255)) });
            fill = new Border
            {
                CornerRadius = new CornerRadius(3), HorizontalAlignment = HorizontalAlignment.Left, Width = 0,
                Background = new LinearGradientBrush(Color.FromRgb(0x8E, 0xA2, 0xFF), Color.FromRgb(0x6F, 0xE3, 0xB5), 0)
            };
            progress.Children.Add(fill);
            progress.SizeChanged += delegate { fill.Width = progress.ActualWidth * frac; };
            mid.Children.Add(progress);
            status = new TextBlock { FontSize = 13, Foreground = Muted, Margin = new Thickness(0, 10, 0, 0), Visibility = Visibility.Collapsed };
            mid.Children.Add(status);
            note = new TextBlock { FontSize = 13, Foreground = Muted, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(0, 14, 0, 0) };
            mid.Children.Add(note);

            // buttons
            buttons = new StackPanel { Orientation = Orientation.Horizontal };
            Grid.SetRow(buttons, 2);
            main.Children.Add(buttons);
            primary = new Pill("", true);
            secondary = new Pill("", false);
            primary.Click += () => { if (onPrimary != null) onPrimary(); };
            secondary.Click += () => { if (onSecondary != null) onSecondary(); };
            buttons.Children.Add(primary);
            buttons.Children.Add(secondary);
            KeyDown += (s, e) =>
            {
                if (e.Key == Key.Enter && !(Keyboard.FocusedElement is Pill)) primary.Fire();
                if (e.Key == Key.Escape && !busy) Close();
            };
            Closing += (s, e) => { if (busy) e.Cancel = true; };

            if (o.Uninstall) ShowRemove(); else ShowWelcome();
            Loaded += delegate
            {
                Opacity = 0;
                BeginAnimation(OpacityProperty, new DoubleAnimation(1, TimeSpan.FromMilliseconds(220)));
                if (o.Auto) primary.Fire();
            };
        }

        // --- states

        void ShowWelcome()
        {
            bool update = File.Exists(System.IO.Path.Combine(o.Dir, "RDWave.exe"));
            title.Text = update ? "Update RD Wave" : "Install RD Wave";
            body.Text = "Installs for your Windows account only, so no admin password is needed. It comes with its own video player and downloader: there's nothing else to get.";
            note.Text = "Goes to " + Friendly(o.Dir);
            bool open = Installer.Running(o.Dir, true).Count > 0;
            Buttons(open ? "Close RD Wave and install" : update ? "Update" : "Install", DoInstall, "Cancel", Close);
        }

        void DoInstall()
        {
            Working(File.Exists(System.IO.Path.Combine(o.Dir, "RDWave.exe")) ? "Updating RD Wave" : "Installing RD Wave");
            Run(() => Installer.Install(o, Report, Log), ShowInstalled);
        }

        void ShowInstalled()
        {
            Done("RD Wave is installed");
            bool wv = Installer.HasWebView2();
            body.Text = o.Test ? "Installed to " + Friendly(o.Dir) + "." : "You'll find it on your desktop and in the Start menu. Sign in with Real-Debrid there, or join a friend's room without an account.";
            note.Text = wv ? "" : "One more thing: this PC needs Microsoft's free WebView2 Runtime, which RD Wave draws its screens with.";
            if (!wv) Buttons("Get WebView2", () => Open("https://go.microsoft.com/fwlink/p/?LinkId=2124703"), "Close", Close);
            else if (o.Test) Buttons("Close", Close, null, null);
            else Buttons("Open RD Wave", () => { Launch(); Close(); }, "Close", Close);
            Log("installed");
            if (o.Auto && wv && !o.Test)
            {
                Launch();
                Later(1500, Close);
            }
        }

        void ShowRemove()
        {
            title.Text = "Remove RD Wave";
            body.Text = "Takes RD Wave off this PC: the app, its video player and its shortcuts. Videos you downloaded stay where they are.";
            note.Text = Friendly(o.Dir);
            wipe.Visibility = Visibility.Visible;
            Buttons("Remove", DoRemove, "Cancel", Close);
        }

        void DoRemove()
        {
            bool data = wipe.IsChecked == true;
            wipe.Visibility = Visibility.Collapsed;
            Working("Removing RD Wave");
            Run(() => Installer.Uninstall(o, data, Report, Log), () =>
            {
                Done("RD Wave was removed");
                body.Text = data ? "Your settings went too." : "Your sign-in and settings are kept, in case you install it again.";
                note.Text = "";
                Buttons("Close", Close, null, null);
                string self = System.IO.Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                Closed += delegate
                {
                    if (string.Equals(self.TrimEnd('\\'), o.Dir.TrimEnd('\\'), StringComparison.OrdinalIgnoreCase)) Installer.RemoveFolderLater(o.Dir);
                    else try { Directory.Delete(o.Dir, true); } catch { }
                };
            });
        }

        void Working(string what)
        {
            busy = true;
            title.Text = what;
            body.Text = "This takes a moment.";
            note.Text = "";
            progress.Visibility = Visibility.Visible;
            status.Visibility = Visibility.Visible;
            buttons.Visibility = Visibility.Hidden;
            Report(0, "Getting ready…");
        }

        void Done(string what)
        {
            busy = false;
            progress.Visibility = Visibility.Collapsed;
            status.Visibility = Visibility.Collapsed;
            buttons.Visibility = Visibility.Visible;
            badge.Visibility = Visibility.Visible;
            badge.BeginAnimation(OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(260)));
            title.Text = what;
        }

        void Failed(Exception ex)
        {
            busy = false;
            progress.Visibility = Visibility.Collapsed;
            status.Visibility = Visibility.Collapsed;
            buttons.Visibility = Visibility.Visible;
            title.Text = "That didn't work";
            body.Text = ex.Message;
            body.Foreground = new SolidColorBrush(Color.FromRgb(0xFF, 0x9A, 0x9A));
            bool still = !o.Uninstall && File.Exists(System.IO.Path.Combine(o.Dir, "RDWave.exe"));
            note.Text = o.Uninstall ? "Close RD Wave if it's open and try again." : still ? "The RD Wave you had is still here and works as before." : "Nothing was installed.";
            Action again = () => { body.Foreground = Soft; frac = 0; if (o.Uninstall) DoRemove(); else DoInstall(); };
            if (still && !o.Test) Buttons("Open RD Wave", () => { Launch(); Close(); }, "Try again", again);
            else Buttons("Try again", again, "Close", Close);
            Log("FAILED: " + ex);
        }

        // --- helpers

        void Buttons(string a, Action fa, string b, Action fb)
        {
            primary.Label = a;
            onPrimary = fa;
            secondary.Visibility = b == null ? Visibility.Collapsed : Visibility.Visible;
            if (b != null) secondary.Label = b;
            onSecondary = fb;
            primary.Focus();
        }

        void Run(Action work, Action then)
        {
            Task.Run(work).ContinueWith(t => Dispatcher.BeginInvoke(new Action(() =>
            {
                if (t.Exception != null) Failed(t.Exception.InnerException ?? t.Exception);
                else then();
            })));
        }

        DateTime lastReport;
        void Report(double f, string text)
        {
            if (f < 1 && f > 0 && (DateTime.Now - lastReport).TotalMilliseconds < 60) return;
            lastReport = DateTime.Now;
            Dispatcher.BeginInvoke(new Action(() =>
            {
                frac = Math.Max(frac, Math.Min(1, f));
                fill.BeginAnimation(WidthProperty, new DoubleAnimation(progress.ActualWidth * frac, TimeSpan.FromMilliseconds(180)));
                status.Text = text;
            }));
        }

        void Log(string s)
        {
            if (string.IsNullOrEmpty(o.Log)) return;
            try { File.AppendAllText(o.Log, DateTime.Now.ToString("HH:mm:ss ") + s + Environment.NewLine); } catch { }
        }

        void Launch()
        {
            try
            {
                string exe = System.IO.Path.Combine(o.Dir, "RDWave.exe");
                Process.Start(new ProcessStartInfo(exe) { WorkingDirectory = o.Dir, UseShellExecute = true });
                Log("started " + exe);
            }
            catch (Exception ex) { Log("start: " + ex.Message); }
        }

        static void Open(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        }

        void Later(int ms, Action a)
        {
            System.Windows.Threading.DispatcherTimer t = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(ms) };
            t.Tick += delegate { t.Stop(); a(); };
            t.Start();
        }

        static string Friendly(string dir)
        {
            string home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile).TrimEnd('\\');
            return dir.StartsWith(home + "\\", StringComparison.OrdinalIgnoreCase) ? dir.Substring(home.Length + 1) : dir;
        }

        static Grid Check()
        {
            Grid g = new Grid { Width = 34, Height = 34, Margin = new Thickness(0, 0, 14, 0), VerticalAlignment = VerticalAlignment.Center };
            Color green = Color.FromRgb(0x6F, 0xE3, 0xB5);
            g.Children.Add(new Ellipse { Stroke = new SolidColorBrush(green), StrokeThickness = 2.5, Effect = new DropShadowEffect { Color = green, BlurRadius = 14, ShadowDepth = 0, Opacity = 0.6 } });
            g.Children.Add(new Path
            {
                Data = Geometry.Parse("M 10,17.5 L 15,22.5 L 24.5,12.5"), Stroke = new SolidColorBrush(green), StrokeThickness = 2.6,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round
            });
            return g;
        }

        static Ellipse Glow(Color c, double w, double h, HorizontalAlignment ha, VerticalAlignment va, Thickness m, double op)
        {
            RadialGradientBrush b = new RadialGradientBrush();
            b.GradientStops.Add(new GradientStop(Color.FromArgb(0xFF, c.R, c.G, c.B), 0));
            b.GradientStops.Add(new GradientStop(Color.FromArgb(0, c.R, c.G, c.B), 1));
            return new Ellipse { Width = w, Height = h, Fill = b, Opacity = op, HorizontalAlignment = ha, VerticalAlignment = va, Margin = m, IsHitTestVisible = false };
        }

        static BitmapFrame[] Frames()
        {
            try
            {
                Stream s = Assembly.GetExecutingAssembly().GetManifestResourceStream("wave.ico");
                if (s == null) return null;
                IconBitmapDecoder d = new IconBitmapDecoder(s, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
                BitmapFrame[] f = new BitmapFrame[d.Frames.Count];
                d.Frames.CopyTo(f, 0);
                return f;
            }
            catch { return null; }
        }

        static BitmapSource IconBig()
        {
            BitmapFrame[] f = Frames();
            if (f == null || f.Length == 0) return null;
            BitmapFrame best = f[0];
            foreach (BitmapFrame x in f) if (x.PixelWidth > best.PixelWidth) best = x;
            return best;
        }

        static BitmapSource Icon16()
        {
            BitmapFrame[] f = Frames();
            if (f == null || f.Length == 0) return null;
            BitmapFrame best = f[0];
            foreach (BitmapFrame x in f) if (Math.Abs(x.PixelWidth - 32) < Math.Abs(best.PixelWidth - 32)) best = x;
            return best;
        }
    }
}
