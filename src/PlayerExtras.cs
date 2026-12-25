// The player's extras, reached from the "More" button (or P): playing faster or slower with the pitch kept,
// a sleep timer that carries over to the next episode, moving the sound earlier or later (Bluetooth speakers
// and headphones play late), and a panel of details about the video (Tab).
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;

namespace RdPlayer
{
    public partial class Player
    {
        /// <summary>One row of a menu of choices. Do returns true to leave the menu open (the row is pressed again and again).</summary>
        class Opt
        {
            public string Label;
            public bool On;
            public Func<bool> Do;
            public Opt(string label, bool on, Func<bool> act) { Label = label; On = on; Do = act; }
        }
        List<Opt> menuOpts;        // a menu of choices is open, not the audio or subtitle tracks
        string menuKind = "";      // which one: pressing its key again closes it
        Action menuRedraw;         // draws the open menu again after a row that keeps it open

        // ---- speed: kept from one video to the next while RD Wave runs, back to normal when it starts ----
        static readonly double[] Speeds = { 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2 };
        static double speed = 1;
        bool speedApplied;

        // ---- sleep timer: carries over to the next episode ----
        static DateTime sleepAt;       // default: off
        static bool sleepAtEnd;        // pause when this video ends (no next episode)
        static bool sleepWarned;

        // ---- sound timing ----
        bool audioDelayApplied;

        // ---- details ----
        Border details;
        TextBlock detailsText;
        bool detailsOn;
        int detailsTick;
        int lastRead; DateTime lastReadAt;
        double nowMbps;

        static string SpeedLabel(double s) { return s.ToString("0.##", CultureInfo.InvariantCulture) + "×"; }

        /// <summary>Faster or slower. libVLC stretches the sound in time, so voices keep their pitch (see Vlc.Instance).</summary>
        void SetSpeed(double s, bool show)
        {
            if (vlc == null) return;
            if (req.Room) { Osd("In a room everyone plays at the same speed", -1, 2200); return; }
            s = Math.Max(0.5, Math.Min(2, s));
            speed = s;
            LibVlc.libvlc_media_player_set_rate(vlc.Mp, (float)s);
            if (show) Osd(s == 1 ? "Normal speed" : "Speed " + SpeedLabel(s), -1, 1600);
            Paths.Log("player: speed " + SpeedLabel(s));
        }

        void SpeedBy(int step)
        {
            int i = Array.IndexOf(Speeds, speed);
            if (i < 0) i = Array.IndexOf(Speeds, 1.0);
            SetSpeed(Speeds[Math.Max(0, Math.Min(Speeds.Length - 1, i + step))], true);
        }

        /// <summary>Moves the sound earlier (-) or later (+) against the picture; 0 puts it back. Remembered for next time.</summary>
        void AudioDelayBy(long ms)
        {
            if (vlc == null) return;
            long v = ms == 0 ? 0 : Math.Max(-3000, Math.Min(3000, PlayerPrefs.AudioDelayMs + ms));
            PlayerPrefs.AudioDelayMs = v;
            LibVlc.libvlc_audio_set_delay(vlc.Mp, v * 1000);
            PlayerPrefs.Save();
            Osd(v == 0 ? "Sound in sync" : "Sound " + Math.Abs(v) + " ms " + (v < 0 ? "earlier" : "later"), -1, 1600);
            Paths.Log("player: audio delay " + v + " ms");
        }

        static string DelayWords(long v) { return v == 0 ? "in sync" : Math.Abs(v) + " ms " + (v < 0 ? "earlier" : "later"); }

        void SetSleep(int minutes, bool atEnd)
        {
            sleepAtEnd = atEnd;
            sleepAt = minutes > 0 ? DateTime.Now.AddMinutes(minutes) : default(DateTime);
            sleepWarned = false;
            Osd(atEnd ? "Pausing when this video ends" : minutes > 0 ? "Pausing in " + minutes + " minutes" : "Sleep timer off", -1, 2200);
            Paths.Log("player: sleep timer " + (atEnd ? "at the end" : minutes > 0 ? minutes + " min" : "off"));
        }

        static string SleepWords()
        {
            if (sleepAtEnd) return "when this ends";
            if (sleepAt == default(DateTime)) return "off";
            double left = (sleepAt - DateTime.Now).TotalMinutes;
            return left <= 1 ? "under a minute" : (int)Math.Ceiling(left) + " min left";
        }

        /// <summary>True while the sleep timer says this video's end is where the evening stops (no next episode).</summary>
        bool SleepHoldsEnd { get { return sleepAtEnd || (sleepAt != default(DateTime) && sleepAt <= DateTime.Now.AddSeconds(20)); } }

        /// <summary>Runs with every tick of the player once the video has started.</summary>
        void ExtrasTick(int st)
        {
            if (vlc == null || !started) return;
            if (!speedApplied)
            {
                speedApplied = true;
                // a timer that ran out while nothing played is over; "when this ends" was for the video before
                if (sleepAt != default(DateTime) && sleepAt <= DateTime.Now) sleepAt = default(DateTime);
                if (!req.Room && speed != 1)
                {
                    LibVlc.libvlc_media_player_set_rate(vlc.Mp, (float)speed);
                    Osd("Speed " + SpeedLabel(speed), -1, 2600);
                }
            }
            // the sound's timing can only be set once the sound is playing
            if (!audioDelayApplied && st == VlcPlayback.Playing && LibVlc.libvlc_media_player_get_time(vlc.Mp) > 300)
            {
                audioDelayApplied = true;
                if (PlayerPrefs.AudioDelayMs != 0) LibVlc.libvlc_audio_set_delay(vlc.Mp, PlayerPrefs.AudioDelayMs * 1000);
            }
            if (restartAt > 0 && st == VlcPlayback.Playing)
            {
                LibVlc.libvlc_media_player_set_time(vlc.Mp, restartAt);
                Paths.Log("player: carried on at " + Fmt.Clock(restartAt / 1000.0) + " after the stream broke off");
                settleAt = restartAt;
                settleUntil = DateTime.Now.AddSeconds(30);
                restartAt = 0;
            }
            // nothing heard about the next episode for ten minutes: the wait is over
            if (nextNote != null && nextSpin && (DateTime.Now - nextSaidAt).TotalMinutes > 10) { nextNote = null; nextSpin = false; Status(null, false); }
            if (sleepAt != default(DateTime) && !req.Room && !away)   // while the connection is gone, AwayTick minds it
            {
                double left = (sleepAt - DateTime.Now).TotalSeconds;
                if (left <= 0)
                {
                    sleepAt = default(DateTime);
                    sleepWarned = false;
                    if (!userPaused && st == VlcPlayback.Playing) Toggle();
                    SavePos();
                    Osd("Sleep timer: paused", -1, 6000);
                    Paths.Log("player: sleep timer paused the video");
                }
                else if (left <= 60 && !sleepWarned) { sleepWarned = true; Osd("Pausing in a minute", -1, 3000); }
            }
            if (detailsOn && ++detailsTick % 5 == 0) DrawDetails();
        }

        // ------------------------------------------------------------------ menus of choices

        void ShowOptions(string kind, string title, List<Opt> opts, FrameworkElement extra)
        {
            menuOpts = opts;
            menuKind = kind;
            menuItems.Clear();
            for (int i = 0; i < opts.Count; i++) menuItems.Add(new KeyValuePair<int, string>(i, opts[i].Label));
            menuList.Children.Clear();
            menuRows.Clear();
            menuList.Children.Add(new TextBlock { Text = Spaced(title), FontSize = 11.5, Foreground = accentBrush, Margin = new Thickness(18, 0, 18, 12), Opacity = .9 });
            if (extra != null) menuList.Children.Add(extra);
            menuIndex = Math.Max(0, opts.FindIndex(o => o.On));
            for (int i = 0; i < opts.Count; i++)
            {
                int idx = i;
                bool on = opts[i].On;
                Ellipse dot = new Ellipse { Width = 6, Height = 6, Fill = accentBrush, Margin = new Thickness(0, 0, 12, 0), VerticalAlignment = VerticalAlignment.Center, Opacity = on ? 1 : 0 };
                dot.Effect = new DropShadowEffect { Color = accent, BlurRadius = 10, ShadowDepth = 0, Opacity = .9 };
                TextBlock tb = new TextBlock { Text = opts[i].Label, FontSize = 17, FontWeight = FontWeights.Light, Foreground = on ? accentBrush : text, TextTrimming = TextTrimming.CharacterEllipsis, VerticalAlignment = VerticalAlignment.Center };
                DockPanel dp = new DockPanel();
                DockPanel.SetDock(dot, Dock.Left);
                dp.Children.Add(dot);
                dp.Children.Add(tb);
                Border row = new Border { Child = dp, Padding = new Thickness(18, 10, 18, 10), CornerRadius = new CornerRadius(14), Cursor = Cursors.Hand, Background = Brushes.Transparent };
                row.MouseEnter += delegate { MenuHighlight(idx); };
                row.MouseLeftButtonUp += (s, e) => { e.Handled = true; MenuPick(idx); };
                menuList.Children.Add(row);
                menuRows.Add(row);
            }
            MenuHighlight(menuIndex);
            menu.MaxHeight = Math.Max(160, root.ActualHeight - 300);
            if (!menuOpen)
            {
                menu.Visibility = Visibility.Visible;
                menuOpen = true;
                menu.BeginAnimation(UIElement.OpacityProperty, new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(220)) { EasingFunction = Out });
                menuT.BeginAnimation(TranslateTransform.XProperty, new DoubleAnimation(36, 0, TimeSpan.FromMilliseconds(320)) { EasingFunction = Out });
            }
        }

        /// <summary>A row of a menu of choices was picked. Returns false when the open menu is the tracks' own.</summary>
        bool PickOption(int i)
        {
            if (menuOpts == null) return false;
            if (i < 0 || i >= menuOpts.Count) { HideMenu(); return true; }
            int keep = i;
            Action redraw = menuRedraw;
            bool stay = false;
            try { stay = menuOpts[i].Do(); }
            catch (Exception ex) { Paths.Log("player menu: " + ex.Message); }
            if (!stay) { HideMenu(); return true; }
            if (redraw != null && menuOpen && menuOpts != null) { redraw(); MenuHighlight(Math.Min(keep, menuRows.Count - 1)); }
            return true;
        }

        void MoreMenu()
        {
            if (menuOpen && menuKind == "more") { HideMenu(); return; }
            menuRedraw = null;
            List<Opt> o = new List<Opt>();
            if (!req.Room) o.Add(new Opt("Speed  ·  " + SpeedLabel(speed), false, delegate { SpeedMenu(); return true; }));
            if (!req.Room) o.Add(new Opt("Sleep timer  ·  " + SleepWords(), false, delegate { SleepMenu(); return true; }));
            o.Add(new Opt("Sound timing  ·  " + DelayWords(PlayerPrefs.AudioDelayMs), false, delegate { TimingMenu(); return true; }));
            o.Add(new Opt(detailsOn ? "Hide the details" : "Details about this video", false, delegate { ToggleDetails(); return false; }));
            ShowOptions("more", "More", o, null);
            menuRedraw = null;
        }

        void SpeedMenu()
        {
            List<Opt> o = new List<Opt>();
            foreach (double s in Speeds)
            {
                double v = s;
                o.Add(new Opt(v == 1 ? "Normal" : SpeedLabel(v), v == speed, delegate { SetSpeed(v, true); return false; }));
            }
            ShowOptions("speed", "Speed", o, Hint("Voices keep their pitch. [ and ] change it without this menu."));
            menuRedraw = null;
        }

        void SleepMenu()
        {
            List<Opt> o = new List<Opt>();
            bool off = sleepAt == default(DateTime) && !sleepAtEnd;
            o.Add(new Opt("Off", off, delegate { SetSleep(0, false); return false; }));
            foreach (int m in new[] { 15, 30, 45, 60, 90 })
            {
                int v = m;
                o.Add(new Opt(v + " minutes", false, delegate { SetSleep(v, false); return false; }));
            }
            o.Add(new Opt("When this video ends", sleepAtEnd, delegate { SetSleep(0, true); return false; }));
            ShowOptions("sleep", "Sleep timer", o, Hint(off ? "Pauses the video, and keeps your place. It carries on into the next episode." : "Now: " + SleepWords() + "."));
            menuRedraw = null;
        }

        void TimingMenu()
        {
            List<Opt> o = new List<Opt>();
            o.Add(new Opt("Sound earlier  (−50 ms)", false, delegate { AudioDelayBy(-50); return true; }));
            o.Add(new Opt("Sound later  (+50 ms)", false, delegate { AudioDelayBy(50); return true; }));
            o.Add(new Opt("Back in sync", PlayerPrefs.AudioDelayMs == 0, delegate { AudioDelayBy(0); return true; }));
            ShowOptions("timing", "Sound timing", o, Hint("Now: " + DelayWords(PlayerPrefs.AudioDelayMs) + ". Lips move before you hear them (Bluetooth)? Make the sound earlier. Kept for every video."));
            menuRedraw = TimingMenu;
        }

        FrameworkElement Hint(string s)
        {
            return new TextBlock { Text = s, FontSize = 12.5, Foreground = dim, TextWrapping = TextWrapping.Wrap, Margin = new Thickness(18, 0, 18, 10), LineHeight = 18 };
        }

        // ------------------------------------------------------------------ details about the video

        void BuildDetails()
        {
            detailsText = new TextBlock { FontSize = 12.5, Foreground = text, FontFamily = new FontFamily("Consolas, Segoe UI"), LineHeight = 19, TextWrapping = TextWrapping.NoWrap };
            details = new Border
            {
                Child = detailsText, Visibility = Visibility.Collapsed, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top,
                Margin = new Thickness(40, 112, 0, 0), Padding = new Thickness(18, 13, 20, 14), CornerRadius = new CornerRadius(16), MaxWidth = 620,
                Background = panelStrong, BorderBrush = line, BorderThickness = new Thickness(1), IsHitTestVisible = false
            };
            root.Children.Add(details);
        }

        void ToggleDetails()
        {
            if (details == null) return;
            detailsOn = !detailsOn;
            details.Visibility = detailsOn ? Visibility.Visible : Visibility.Collapsed;
            lastRead = 0;
            if (detailsOn) DrawDetails();
        }

        static string Fourcc(uint c)
        {
            char[] a = { (char)(c & 255), (char)((c >> 8) & 255), (char)((c >> 16) & 255), (char)((c >> 24) & 255) };
            string s = new string(a).Trim().ToLowerInvariant();
            switch (s)
            {
                case "h264": case "avc1": return "H.264";
                case "hevc": case "h265": case "hev1": case "hvc1": return "HEVC";
                case "av01": return "AV1";
                case "vp90": case "vp09": return "VP9";
                case "vp80": return "VP8";
                case "mp4v": return "MPEG-4";
                case "mpgv": return "MPEG-2";
                case "wvc1": case "vc-1": return "VC-1";
                case "mp4a": return "AAC";
                case "a52": return "Dolby Digital";
                case "eac3": return "Dolby Digital+";
                case "dts": return "DTS";
                case "trhd": case "mlp": return "Dolby TrueHD";
                case "mpga": case "mp3": return "MP3";
                case "opus": return "Opus";
                case "flac": return "FLAC";
                case "vorb": return "Vorbis";
                default: return s.Length > 0 ? s.ToUpperInvariant() : "?";
            }
        }

        /// <summary>What the video and the sound are, as libVLC read them from the file.</summary>
        void ReadTracks(out string video, out string audio)
        {
            video = null; audio = null;
            IntPtr md = LibVlc.libvlc_media_player_get_media(vlc.Mp);
            if (md == IntPtr.Zero) return;
            IntPtr list = IntPtr.Zero;
            uint n = 0;
            try
            {
                n = LibVlc.libvlc_media_tracks_get(md, out list);
                int curAudio = LibVlc.libvlc_audio_get_track(vlc.Mp);
                string firstAudio = null;
                for (int i = 0; i < n && list != IntPtr.Zero; i++)
                {
                    IntPtr t = Marshal.ReadIntPtr(list, i * IntPtr.Size);
                    if (t == IntPtr.Zero) continue;
                    uint codec = (uint)Marshal.ReadInt32(t, 0);
                    int id = Marshal.ReadInt32(t, 8), type = Marshal.ReadInt32(t, 12);
                    IntPtr sub = Marshal.ReadIntPtr(t, 24);
                    if (type == 1 && video == null && sub != IntPtr.Zero)
                    {
                        uint h = (uint)Marshal.ReadInt32(sub, 0), w = (uint)Marshal.ReadInt32(sub, 4);
                        uint fn = (uint)Marshal.ReadInt32(sub, 16), fd = (uint)Marshal.ReadInt32(sub, 20);
                        video = w + "×" + h + "  ·  " + Fourcc(codec) + (fn > 0 && fd > 0 ? "  ·  " + ((double)fn / fd).ToString("0.###", CultureInfo.InvariantCulture) + " fps" : "");
                    }
                    else if (type == 0 && sub != IntPtr.Zero)
                    {
                        uint ch = (uint)Marshal.ReadInt32(sub, 0), rate = (uint)Marshal.ReadInt32(sub, 4);
                        string a = Fourcc(codec) + "  ·  " + (ch == 1 ? "mono" : ch == 2 ? "stereo" : ch == 6 ? "5.1" : ch == 8 ? "7.1" : ch + " channels") + (rate > 0 ? "  ·  " + (rate / 1000.0).ToString("0.#", CultureInfo.InvariantCulture) + " kHz" : "");
                        if (firstAudio == null) firstAudio = a;
                        if (id == curAudio) audio = a;
                    }
                }
                if (audio == null) audio = firstAudio;
            }
            catch (Exception ex) { Paths.Log("player details: " + ex.Message); }
            finally
            {
                if (list != IntPtr.Zero) LibVlc.libvlc_media_tracks_release(list, n);
                LibVlc.libvlc_media_release(md);
            }
        }

        void DrawDetails()
        {
            if (vlc == null || detailsText == null) return;
            string video, audio;
            ReadTracks(out video, out audio);
            LibVlc.Stats s = new LibVlc.Stats();
            IntPtr md = LibVlc.libvlc_media_player_get_media(vlc.Mp);
            bool ok = md != IntPtr.Zero && LibVlc.libvlc_media_get_stats(md, out s) != 0;
            if (md != IntPtr.Zero) LibVlc.libvlc_media_release(md);
            if (ok)
            {
                // how fast the file is being read right now, from one look to the next
                DateTime now = DateTime.Now;
                double secs = (now - lastReadAt).TotalSeconds;
                if (lastRead > 0 && secs > 0.5 && s.i_demux_read_bytes >= lastRead) nowMbps = (s.i_demux_read_bytes - lastRead) * 8 / secs / 1e6;
                lastRead = s.i_demux_read_bytes; lastReadAt = now;
            }
            List<string> rows = new List<string>();
            rows.Add("VIDEO    " + (video ?? "…"));
            rows.Add("SOUND    " + (audio ?? "…") + (PlayerPrefs.AudioDelayMs != 0 ? "  ·  " + DelayWords(PlayerPrefs.AudioDelayMs) : ""));
            rows.Add("SPEED    " + SpeedLabel(req.Room ? 1 : speed) + (ok && nowMbps > 0 ? "  ·  " + nowMbps.ToString("0.0", CultureInfo.InvariantCulture) + " Mb/s now" : ""));
            if (ok) rows.Add("FRAMES   " + s.i_displayed_pictures + " shown  ·  " + s.i_lost_pictures + " dropped");
            if (length > 0)
            {
                // when it will be over if it plays on as it is now (at the speed picked; a room plays at 1×)
                double pace = req.Room ? 1 : (speed > 0 ? speed : 1);
                double end = req.StopSec > 0 ? Math.Min(length, req.StopSec * 1000) : length;   // a clip ends where it was cut
                double left = Math.Max(0, end - TimeMs) / 1000.0 / pace;
                rows.Add("LENGTH   " + Fmt.Clock(length / 1000.0) + (left > 60 ? "  ·  ends at " + DateTime.Now.AddSeconds(left).ToString("t", CultureInfo.CurrentCulture) : ""));
            }
            long[] pr = req.Progress != null ? req.Progress() : null;
            if (pr != null && pr[1] > 0) rows.Add("FILE     " + (pr[0] >= pr[1] ? "all of it is here" : Math.Floor(100.0 * pr[0] / pr[1]) + "% downloaded") + "  ·  " + Fmt.Size(pr[1]));
            if (sleepAt != default(DateTime) || sleepAtEnd) rows.Add("SLEEP    " + SleepWords());
            string name = !string.IsNullOrEmpty(req.FileName) ? req.FileName : null;
            if (name != null) rows.Add("NAME     " + (name.Length > 62 ? name.Substring(0, 60) + "…" : name));
            detailsText.Text = string.Join("\n", rows);
        }
    }
}
