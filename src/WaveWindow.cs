using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace RdPlayer
{
    /// <summary>
    /// RD Wave's window: the interface (WebView2, served by WaveServer) and, while something
    /// plays, the video in the same window with the player's controls over it.
    /// </summary>
    public class WaveWindow : Window
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);
        [DllImport("user32.dll")]
        static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
        static readonly uint ownPid = (uint)Process.GetCurrentProcess().Id;
        int focusSent = 1;                     // what the page was last told: 1 in front (how it starts), 0 behind
        int frontSent = -1;                    // and the plain truth it was last told, for the controller: -1 nothing yet

        readonly Engine engine;
        readonly WaveServer server;
        readonly string auto;
        readonly Grid root = new Grid();
        readonly WebView2 web = new WebView2();
        readonly Grid stage = new Grid();
        bool quitting, full, fullForPlayer, pageReady, started, replacing;
        string pageStore;                      // the page's latest saved settings, waiting to be written
        DispatcherTimer storeTimer;
        WindowState preState;
        WindowStyle preStyle;
        ResizeMode preResize;

        public Player Player { get; private set; }

        public WaveWindow(Engine engine, WaveServer server, string auto)
        {
            this.engine = engine;
            this.server = server;
            this.auto = auto;
            Title = "RD Wave";
            Width = 1360;
            Height = 860;
            MinWidth = 720;
            MinHeight = 460;
            WindowStartupLocation = WindowStartupLocation.CenterScreen;
            Background = new SolidColorBrush(Hex(engine.Sky[2]));
            try
            {
                using (Stream ico = Assembly.GetExecutingAssembly().GetManifestResourceStream("wave.ico"))
                    if (ico != null) Icon = BitmapFrame.Create(ico, BitmapCreateOptions.None, BitmapCacheOption.OnLoad);
            }
            catch (Exception ex) { Paths.Log("icon: " + ex.Message); }

            stage.Background = Brushes.Black;
            stage.Visibility = Visibility.Collapsed;
            stage.Focusable = true;
            web.DefaultBackgroundColor = System.Drawing.Color.FromArgb(255, 2, 6, 15);
            root.Children.Add(web);
            root.Children.Add(stage);
            Content = root;
            RestorePlace();

            string test = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_TEST_WINDOW") : null;
            if (test != null && test.StartsWith("offscreen:"))
            {
                // automated checks at a set size (offscreen:1500x1000), off the screen so nobody's desktop is covered
                string[] wh = test.Substring(10).Split('x');
                WindowStartupLocation = WindowStartupLocation.Manual;
                WindowState = WindowState.Normal;
                Width = double.Parse(wh[0], System.Globalization.CultureInfo.InvariantCulture);
                Height = double.Parse(wh[1], System.Globalization.CultureInfo.InvariantCulture);
                Left = -20000;
                Top = 0;
                ShowInTaskbar = false;
                ShowActivated = false;
            }
            else if (test == "offscreen")
            {
                WindowStartupLocation = WindowStartupLocation.Manual;
                Left = -20000;
                Top = 0;
                ShowInTaskbar = false;
                ShowActivated = false;
            }
            else if (test == "corner")
            {
                // automated checks: small, in a corner, without taking focus
                WindowStartupLocation = WindowStartupLocation.Manual;
                WindowState = WindowState.Normal;
                Width = 960;
                Height = 600;
                Left = SystemParameters.WorkArea.Right - Width - 8;
                Top = SystemParameters.WorkArea.Bottom - Height - 8;
                ShowActivated = false;
            }

            SourceInitialized += delegate { ThemeChanged(); };
            Loaded += delegate { if (!started) { started = true; InitWeb(); } };
            Closing += OnClosing;
            Closed += delegate { WriteStore(); engine.Shutdown(); };
            PreviewKeyDown += OnKey;
            PreviewKeyUp += (s2, e) => { if (Player != null && !(panelOn && web.IsKeyboardFocusWithin)) Player.OnKeyUp(s2, e); };
            LocationChanged += delegate { if (Player != null) Player.Sync(); };
            SizeChanged += delegate { if (panelOn) LayoutPanel(); if (Player != null) Player.Sync(); };
            StateChanged += delegate { if (Player != null) Player.Sync(); };
            Activated += delegate { if (Player != null) Player.Sync(); FocusMoved(); };
            Deactivated += delegate { FocusMoved(); };

            engine.Notice += (text, bad) => Dispatcher.BeginInvoke(new Action(() => Toast(text, bad)));
            engine.Changed += () => Post(Msg("downloads"));
        }

        static Color Hex(string hex)
        {
            try { return (Color)ColorConverter.ConvertFromString(hex); }
            catch { return Color.FromRgb(2, 6, 15); }
        }

        AppAudioMeter meter;

        /// <summary>The waves behind the page move with what RD Wave plays, while the page wants that.</summary>
        void Viz(bool on)
        {
            if (meter == null) meter = new AppAudioMeter(b =>
            {
                Dictionary<string, object> v = Msg("viz");
                v["b"] = b;
                Post(v);
            });
            if (on) meter.Start(); else meter.Stop();
        }

        static Dictionary<string, object> Msg(string type)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["type"] = type;
            return d;
        }

        // ------------------------------------------------------------------ the page

        async void InitWeb()
        {
            StartEngine();   // the downloader starts while the window opens
            try
            {
                // WebRtcHideLocalIpsWithMdns: watch-together connections need this PC's real addresses (IPv6 lets two homes connect directly)
                string args = "--autoplay-policy=no-user-gesture-required --disable-features=msSmartScreenProtection,ElasticOverscroll,WebRtcHideLocalIpsWithMdns,IntensiveWakeUpThrottling" +
                              " --disable-background-timer-throttling";   // a room keeps time while the player covers the page
                string cdp = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_TEST_CDP") : null;
                if (!string.IsNullOrEmpty(cdp)) args += " --remote-debugging-port=" + cdp;
                // test copies: a made-up microphone (a beeping tone), never the real one
                if (Paths.TestMode && Environment.GetEnvironmentVariable("RDPLAYER_TEST_FAKEMIC") == "1") args += " --use-fake-device-for-media-stream";
                CoreWebView2EnvironmentOptions o = new CoreWebView2EnvironmentOptions(args);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(Paths.DataDir, "WebView"), o);
                await web.EnsureCoreWebView2Async(env);
            }
            catch (WebView2RuntimeNotFoundException)
            {
                Paths.Log("WebView2 runtime not found");
                MessageBox.Show(this, "RD Wave needs the Microsoft Edge WebView2 Runtime, which comes with Windows 11. Install it from Microsoft, then open RD Wave again.",
                    "RD Wave", MessageBoxButton.OK, MessageBoxImage.Error);
                Quit();
                return;
            }
            catch (Exception ex)
            {
                Paths.Log("WebView2: " + ex);
                MessageBox.Show(this, "RD Wave couldn't start its window: " + ex.Message, "RD Wave", MessageBoxButton.OK, MessageBoxImage.Error);
                Quit();
                return;
            }

            CoreWebView2 cw = web.CoreWebView2;
            if (Paths.TestMode) try { cw.IsMuted = true; } catch (Exception) { /* an older WebView2 */ }   // test copies stay silent
            CoreWebView2Settings s = cw.Settings;
            s.AreDevToolsEnabled = Paths.TestMode;
            s.AreBrowserAcceleratorKeysEnabled = false;
            s.IsStatusBarEnabled = false;
            s.IsZoomControlEnabled = false;
            s.IsPasswordAutosaveEnabled = false;
            s.IsGeneralAutofillEnabled = false;
            s.IsSwipeNavigationEnabled = false;
            s.IsPinchZoomEnabled = false;
            cw.ContextMenuRequested += (o2, e) => { if (!e.ContextMenuTarget.IsEditable) e.Handled = true; };
            cw.NewWindowRequested += (o2, e) => { e.Handled = true; OpenOutside(e.Uri); };
            cw.NavigationStarting += (o2, e) =>
            {
                if (!e.Uri.StartsWith("http://127.0.0.1:" + server.Port + "/", StringComparison.Ordinal))
                {
                    e.Cancel = true;
                    OpenOutside(e.Uri);
                }
            };
            // only the microphone, only for RD Wave's own page (voice chat in rooms); nothing else
            cw.PermissionRequested += (o2, e) =>
            {
                bool mine = e.Uri != null && e.Uri.StartsWith("http://127.0.0.1:" + server.Port + "/", StringComparison.Ordinal);
                e.State = mine && e.PermissionKind == CoreWebView2PermissionKind.Microphone ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
                if (e.PermissionKind == CoreWebView2PermissionKind.Microphone) Paths.Log("voice: microphone " + (mine ? "allowed" : "refused") + " for the page");
            };
            // a room's music: YouTube's player plays most songs only for a page at a web address, not 127.0.0.1, so it
            // lives in RD Wave's yt.html served at https://app.rdwave/ (made up, never on the internet: answered here)
            cw.AddWebResourceRequestedFilter("https://app.rdwave/*", CoreWebView2WebResourceContext.All);
            cw.WebResourceRequested += (o2, e) =>
            {
                string u = e.Request.Uri;
                if (!u.StartsWith("https://app.rdwave/", StringComparison.Ordinal)) return;
                byte[] page = u.StartsWith("https://app.rdwave/yt.html", StringComparison.Ordinal) ? server.PageFile("/yt.html") : null;
                e.Response = page == null
                    ? cw.Environment.CreateWebResourceResponse(null, 404, "Not found", "")
                    : cw.Environment.CreateWebResourceResponse(new MemoryStream(page), 200, "OK", "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store");
            };
            cw.ContainsFullScreenElementChanged += delegate { SetFull(cw.ContainsFullScreenElement, false); };
            cw.WebMessageReceived += OnMessage;
            cw.ProcessFailed += (o2, e) =>
            {
                Paths.Log("page process failed: " + e.ProcessFailedKind);
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)
                    Dispatcher.BeginInvoke(new Action(() => { try { web.Reload(); } catch { } }));
            };
            cw.NavigationCompleted += delegate { if (auto != null && !pageReady) { pageReady = true; RunAuto(); } };
            string testConfig = Paths.TestMode ? Environment.GetEnvironmentVariable("RDPLAYER_TEST_CONFIG") : null;   // e.g. pretend services
            if (!string.IsNullOrEmpty(testConfig))
                try { await cw.AddScriptToExecuteOnDocumentCreatedAsync("window.WAVE_CONFIG=" + Json.Write(Json.Parse(testConfig)) + ";"); }
                catch (Exception ex) { Paths.Log("test config: " + ex.Message); }
            // the page's About and update check need this app's version
            try { await cw.AddScriptToExecuteOnDocumentCreatedAsync("window.WAVE_CONFIG=Object.assign({version:'" + App.Version + "'},window.WAVE_CONFIG||{});"); }
            catch (Exception ex) { Paths.Log("version script: " + ex.Message); }
            try
            {
                string restore = RestoreScript();
                if (restore != null) await cw.AddScriptToExecuteOnDocumentCreatedAsync(restore);
            }
            catch (Exception ex) { Paths.Log("page settings: " + ex.Message); }
            web.Source = new Uri(server.Url);
            Report.WebView = cw.Environment.BrowserVersionString;
            Paths.Log("RD Wave window ready (WebView2 " + cw.Environment.BrowserVersionString + ")");
        }

        async void StartEngine()
        {
            try { await engine.Start(); }
            catch (Exception ex) { Paths.Log("engine start: " + ex); }
        }

        async void RunAuto()
        {
            try { await engine.RunAuto(auto); }
            catch (Exception ex) { Paths.Log("AUTO failed: " + ex); }
        }

        static void OpenOutside(string uri)
        {
            Uri u;
            if (!Uri.TryCreate(uri ?? "", UriKind.Absolute, out u) || (u.Scheme != "http" && u.Scheme != "https")) return;
            try { Process.Start(new ProcessStartInfo(u.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception ex) { Paths.Log("open link: " + ex.Message); }
        }

        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            object m;
            try { m = Json.Parse(e.WebMessageAsJson); }
            catch { return; }
            string type = Json.S(m, "type");
            if (type == "ready")
            {
                pageReady = true;
                focusSent = 1;   // it always starts with sound; only a switch away quiets it
                frontSent = -1;
                SendFront(InFront() ? 1 : 0);    // whether it is in front right now, for the controller
                Dictionary<string, object> fs = Msg("fullscreen");   // for the full screen button's look
                fs["on"] = full;
                Post(fs);
            }
            else if (type == "fullscreen") SetFull(!full, false);
            else if (type == "viz") Viz(Json.S(m, "on") == "True" || Json.S(m, "on") == "true" || Json.S(m, "on") == "1");
            else if (type == "quit") Quit();
            else if (type == "store") SaveStore(Json.S(m, "data"));
            else if (type == "emoji")
            {
                Dictionary<string, object> md = m as Dictionary<string, object>;
                object items;
                if (md != null && md.TryGetValue("items", out items) && items is Dictionary<string, object>) Player.SetEmoji((Dictionary<string, object>)items);
            }
        }

        // ------------------------------------------------------------------ the page's saved settings

        /* The page saves its settings in its own storage, which belongs to its address: http://127.0.0.1 and
           a port. When the port changes from one run to the next, the page would start with nothing. So the
           page sends a copy of everything it saved, kept here in page.json, and on the next run it is put back
           before any of the page's scripts run, if it is newer than what the page's storage has. */

        string StoreFile { get { return Path.Combine(Paths.DataDir, "page.json"); } }

        static Dictionary<string, object> StoreItems(string json)
        {
            Dictionary<string, object> d = Json.Parse(json) as Dictionary<string, object>;
            if (d == null) return null;
            Dictionary<string, object> clean = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> kv in d)
                if (kv.Value is string) clean[kv.Key] = kv.Value;
            return clean;
        }

        string RestoreScript()
        {
            if (!File.Exists(StoreFile)) return null;
            Dictionary<string, object> items = StoreItems(File.ReadAllText(StoreFile));
            if (items == null || items.Count == 0) return null;
            string origin = Json.Write("http://127.0.0.1:" + server.Port);
            // only in the app's own page, never in a frame from somewhere else
            return "(function(){try{if(window.top!==window||location.origin!==" + origin + ")return;" +
                "var s=" + Json.Write(items) + ",ls=localStorage;" +
                "var at=+(s['wave.savedAt']||0),have=+(ls.getItem('wave.savedAt')||0);" +
                "if(at>have){ls.clear();for(var k in s)if(Object.prototype.hasOwnProperty.call(s,k))ls.setItem(k,s[k]);}" +
                "}catch(e){}})();";
        }

        void SaveStore(string data)
        {
            if (string.IsNullOrEmpty(data)) return;
            try { if (StoreItems(data) == null) return; }
            catch { return; }
            pageStore = data;
            if (storeTimer == null)
            {
                storeTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(300) };
                storeTimer.Tick += delegate { storeTimer.Stop(); WriteStore(); };
            }
            storeTimer.Stop();
            storeTimer.Start();
        }

        void WriteStore()
        {
            string data = pageStore;
            pageStore = null;
            if (storeTimer != null) storeTimer.Stop();
            if (data == null) return;
            try
            {
                string tmp = StoreFile + ".tmp";
                File.WriteAllText(tmp, data);
                if (File.Exists(StoreFile)) File.Replace(tmp, StoreFile, null);
                else File.Move(tmp, StoreFile);
            }
            catch (Exception ex) { Paths.Log("page settings: " + ex.Message); }
        }

        // ------------------------------------------------------------------ in front or not

        /* The page goes quiet once another program's window comes in front, and has sound again when this one
           is back. It is never quiet from the start, even when the window opened behind. Activated/Deactivated also fire
           when focus only moves between this app's own windows (the player's controls, a folder dialog),
           so once things settle it asks Windows which window is in front and whose it is. */
        void FocusMoved()
        {
            Dispatcher.BeginInvoke(DispatcherPriority.Background, new Action(SendFocus));
        }

        bool InFront()
        {
            IntPtr h = GetForegroundWindow();
            if (h == IntPtr.Zero) return IsActive;
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            return pid == ownPid;
        }

        void SendFocus()
        {
            if (!pageReady) return;
            int now = InFront() ? 1 : 0;
            SendFront(now);
            if (now == focusSent) return;
            focusSent = now;
            Dictionary<string, object> m = Msg("focus");
            m["on"] = now == 1;
            Post(m);
        }

        /// <summary>A game controller reports to every program at once: the page only listens to it while this window
        /// really is the one in front. (The sound's rule is kinder: it starts with sound even when opened behind.)</summary>
        void SendFront(int now)
        {
            if (!pageReady || now == frontSent) return;
            frontSent = now;
            Dictionary<string, object> f = Msg("front");
            f["on"] = now == 1;
            Post(f);
        }

        /// <summary>Sends a message to the page (any thread).</summary>
        public void Post(object msg)
        {
            string json = Json.Write(msg);
            Dispatcher.BeginInvoke(new Action(() =>
            {
                try { if (web.CoreWebView2 != null) web.CoreWebView2.PostWebMessageAsJson(json); }
                catch { }
            }));
        }

        /// <summary>The player closed: where it got to, so the page can save it to the Stremio account.</summary>
        public void Played(string link, string file, double sec, double len, bool watched)
        {
            Dictionary<string, object> d = Msg("played");
            d["link"] = link;
            d["file"] = file;
            d["sec"] = sec;
            d["len"] = len;
            d["watched"] = watched;
            Post(d);
        }

        /// <summary>Watch together: what you did in the player (play, pause, seek, ready, waiting, closed), for the room.</summary>
        public void PlayerEvent(string ev, double t, double len, bool on)
        {
            Dictionary<string, object> d = Msg("player");
            d["ev"] = ev;
            d["t"] = t;
            d["len"] = len;
            d["on"] = on;
            Post(d);
        }

        /// <summary>The player's Next episode button: the page finds the episode and plays it, which replaces the player.</summary>
        public void RequestNext(int id, string file, string title, string link)
        {
            Dictionary<string, object> d = Msg("next");
            d["id"] = id;
            d["file"] = file;
            d["title"] = title;
            d["link"] = link;
            Post(d);
        }

        public void Toast(string text, bool bad)
        {
            Dictionary<string, object> d = Msg("toast");
            d["text"] = text;
            d["bad"] = bad;
            Post(d);
        }

        /// <summary>The page's theme changed: the title bar and the player follow it.</summary>
        public void ThemeChanged()
        {
            Color top = Hex(engine.Sky[0]);
            Background = new SolidColorBrush(Hex(engine.Sky[2]));
            IntPtr h = new WindowInteropHelper(this).Handle;
            if (h == IntPtr.Zero) return;
            try
            {
                int on = 1;
                DwmSetWindowAttribute(h, 20, ref on, 4);                     // dark title bar
                int c = top.R | (top.G << 8) | (top.B << 16);
                DwmSetWindowAttribute(h, 35, ref c, 4);                      // title bar colour (Windows 11)
                DwmSetWindowAttribute(h, 34, ref c, 4);                      // border colour
                int t = 0xF4 | (0xF8 << 8) | (0xFF << 16);
                DwmSetWindowAttribute(h, 36, ref t, 4);                      // title text
            }
            catch { }
        }

        // ------------------------------------------------------------------ the player, in this window

        public bool IsPlaying { get { return Player != null; } }

        public void Play(PlayRequest r)
        {
            // one video making way for the next: full screen and a room's side panel stay as they are
            if (Player != null) { replacing = true; try { Player.Close(); } finally { replacing = false; } }
            if (panelOn && !r.Room) SetPanel(false, null, null, false);
            Dictionary<string, object> d = Msg("cinema");
            d["on"] = true;
            Post(d);
            Player p = new Player(this, stage, r);
            Player = p;
            p.Closed += delegate { OnPlayerClosed(p); };
            if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
            if (Environment.GetEnvironmentVariable("RDPLAYER_TEST_WINDOW") == null) Activate();
            // The page fades to black first, then the video takes its place.
            DispatcherTimer t = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(260) };
            t.Tick += delegate
            {
                t.Stop();
                if (Player != p || p.IsClosed) return;
                stage.Visibility = Visibility.Visible;
                web.Visibility = Visibility.Hidden;
                p.Start();
                stage.Focus();
                Keyboard.Focus(stage);
            };
            t.Start();
        }

        void OnPlayerClosed(Player p)
        {
            if (Player != p) return;
            Player = null;
            if (panelOn && !replacing) SetPanel(false, null, null, false);
            stage.Visibility = Visibility.Collapsed;
            web.Visibility = Visibility.Visible;
            if (fullForPlayer && !replacing) SetFull(false, false);
            web.Focus();
            Dictionary<string, object> d = Msg("cinema");
            d["on"] = false;
            Post(d);
            Post(Msg("downloads"));
        }

        // ------------------------------------------------------------------ the panel beside the player (rooms)

        bool panelOn, panelWide;
        string panelTab = "chat";

        [System.Runtime.InteropServices.DllImport("user32.dll")]
        static extern IntPtr SetFocus(IntPtr h);

        /// <summary>Chat and games next to the video: the page, squeezed to a column at the right, draws them.</summary>
        public void SetPanel(bool on, string tab, bool? wide, bool focus)
        {
            if (on && (Player == null || Player.IsClosed || !Player.IsRoom)) on = false;
            if (wide.HasValue) panelWide = wide.Value;
            if (!string.IsNullOrEmpty(tab)) panelTab = tab;
            bool was = panelOn;
            panelOn = on;
            LayoutPanel();
            Dictionary<string, object> d = Msg("panel");
            d["on"] = on;
            d["tab"] = panelTab;
            d["wide"] = panelWide;
            d["focus"] = focus;
            Post(d);
            if (on && focus) Dispatcher.BeginInvoke(new Action(() => { if (panelOn) web.Focus(); }), System.Windows.Threading.DispatcherPriority.Input);
            else if (!on && was) FocusPlayer();
        }

        void LayoutPanel()
        {
            if (panelOn)
            {
                double cw = ((FrameworkElement)Content).ActualWidth;
                double pw = panelWide ? Math.Max(440, cw * .46) : 390;
                pw = Math.Max(300, Math.Min(pw, cw - 380));
                web.HorizontalAlignment = HorizontalAlignment.Right;
                web.Width = pw;
                web.Visibility = Visibility.Visible;
                stage.Margin = new Thickness(0, 0, pw, 0);
            }
            else
            {
                web.HorizontalAlignment = HorizontalAlignment.Stretch;
                web.Width = double.NaN;
                stage.Margin = new Thickness(0);
                web.Visibility = Player != null ? Visibility.Hidden : Visibility.Visible;
            }
            Dispatcher.BeginInvoke(new Action(() => { if (Player != null) Player.Sync(); }), System.Windows.Threading.DispatcherPriority.Loaded);
        }

        /// <summary>The keys go back to the player (Esc in the panel, or a click on the picture).</summary>
        public void FocusPlayer()
        {
            if (Player == null) return;
            try { SetFocus(new System.Windows.Interop.WindowInteropHelper(this).Handle); } catch { }
            stage.Focus();
            Keyboard.Focus(stage);
        }

        /// <summary>A file is about to be deleted: stop playing it first.</summary>
        public void ClosePlayerFor(string path)
        {
            if (Player != null && string.Equals(Player.Target, path, StringComparison.OrdinalIgnoreCase)) Player.Close();
        }

        public void ToggleFullFromPlayer()
        {
            SetFull(!full, true);
        }

        public bool IsFull { get { return full; } }

        void SetFull(bool on, bool fromPlayer)
        {
            if (on == full) return;
            if (on)
            {
                preState = WindowState;
                preStyle = WindowStyle;
                preResize = ResizeMode;
                WindowStyle = WindowStyle.None;
                ResizeMode = ResizeMode.NoResize;
                if (WindowState == WindowState.Maximized) WindowState = WindowState.Normal;   // re-maximize so it covers the taskbar
                WindowState = WindowState.Maximized;
                full = true;
                fullForPlayer = fromPlayer;
            }
            else
            {
                WindowStyle = preStyle;
                ResizeMode = preResize;
                WindowState = preState == WindowState.Minimized ? WindowState.Normal : preState;
                full = false;
                fullForPlayer = false;
            }
            Dictionary<string, object> d = Msg("fullscreen");
            d["on"] = full;
            Post(d);
            if (Player != null) Player.Sync();
        }

        void OnKey(object sender, KeyEventArgs e)
        {
            if (Player != null)
            {
                if (panelOn && web.IsKeyboardFocusWithin) return;   // typing in the chat or playing a game
                Player.OnKey(sender, e);
                return;
            }
            if (e.Key == Key.F11)
            {
                SetFull(!full, false);
                e.Handled = true;
            }
        }

        // ------------------------------------------------------------------ closing, and where the window was

        void OnClosing(object sender, CancelEventArgs e)
        {
            if (!quitting && engine.HasActive)
            {
                e.Cancel = true;
                if (pageReady && web.CoreWebView2 != null && Player == null)
                {
                    Post(Msg("quit"));   // the page asks, in its own style
                    if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal;
                    return;
                }
                if (MessageBox.Show(this, "A download is still running.\n\nClose RD Wave and pause it? It picks up where it left off next time.", "RD Wave",
                        MessageBoxButton.YesNo, MessageBoxImage.Question) != MessageBoxResult.Yes) return;
                quitting = true;
                Dispatcher.BeginInvoke(new Action(Close));
                return;
            }
            if (Player != null) Player.Close();
            SavePlace();
        }

        public void Quit()
        {
            quitting = true;
            Close();
        }

        string PlaceFile { get { return Path.Combine(Paths.DataDir, "window.json"); } }

        void RestorePlace()
        {
            try
            {
                if (Paths.TestMode || !File.Exists(PlaceFile)) return;
                object o = Json.Parse(File.ReadAllText(PlaceFile));
                double l = Json.ToDouble(Json.Get(o, "left")), t = Json.ToDouble(Json.Get(o, "top"));
                double w = Json.ToDouble(Json.Get(o, "width")), h = Json.ToDouble(Json.Get(o, "height"));
                Rect screen = new Rect(SystemParameters.VirtualScreenLeft, SystemParameters.VirtualScreenTop, SystemParameters.VirtualScreenWidth, SystemParameters.VirtualScreenHeight);
                if (w >= MinWidth && h >= MinHeight && screen.IntersectsWith(new Rect(l + 40, t + 10, Math.Max(1, w - 80), 40)))
                {
                    WindowStartupLocation = WindowStartupLocation.Manual;
                    Left = l;
                    Top = t;
                    Width = w;
                    Height = h;
                }
                if (Json.B(o, "maximized")) WindowState = WindowState.Maximized;
            }
            catch { }
        }

        void SavePlace()
        {
            try
            {
                if (Paths.TestMode) return;
                Rect r = full ? new Rect(Left, Top, Width, Height) : RestoreBounds;
                if (r.IsEmpty) return;
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["left"] = r.Left;
                d["top"] = r.Top;
                d["width"] = r.Width;
                d["height"] = r.Height;
                d["maximized"] = !full && WindowState == WindowState.Maximized;
                File.WriteAllText(PlaceFile, Json.Write(d));
            }
            catch { }
        }

        // ------------------------------------------------------------------ for automated checks

        public async Task Snapshot(string path)
        {
            if (web.CoreWebView2 == null) return;
            using (FileStream fs = File.Create(path))
                await web.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, fs);
        }
    }
}
