using System;
using System.Collections.Generic;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Shapes;
using System.Windows.Threading;

namespace RdPlayer
{
    /// <summary>Voice chat in a room, over the video: who's in voice in the top left corner (whoever's speaking
    /// lights up), push-to-talk on the room's key or a mouse side button, and a mic button on the rail.
    /// The voices themselves play in the page (voice.js).</summary>
    public partial class Player
    {
        /// <summary>The push-to-talk key (a Windows virtual-key code; -4 and -5 are the mouse back and forward
        /// buttons), whether it's an open mic instead, and who's in voice (one line each: name, colour, talking,
        /// muted, you; tabs between). The page says, and they outlive one player.</summary>
        public static int TalkVk = 81;
        public static bool TalkOpen;
        public static string VoiceList = "";
        /// <summary>The list over the video: shown or not (O, its button, or Settings). The mic button stays either way.</summary>
        public static bool VoiceHudOn = true;
        Border hudBtn;
        const string PeopleIcon = "M9,11 A3.5,3.5 0 1 0 9,4 A3.5,3.5 0 1 0 9,11 Z M2.5,19.5 C2.5,15.8 5.4,13.8 9,13.8 C12.6,13.8 15.5,15.8 15.5,19.5 M15.5,4.4 A3.5,3.5 0 0 1 15.5,10.6 M18,14.3 C20.3,15.2 21.5,17 21.5,19.5";
        const string PeopleOffIcon = PeopleIcon + " M3,3 L21,21";

        bool talkHeld;
        StackPanel voiceHud;
        TranslateTransform voiceT;
        Border micBtn;
        readonly Dictionary<string, VoiceRow> voiceRows = new Dictionary<string, VoiceRow>();
        static readonly Brush TalkGreen = Frozen(Color.FromRgb(0x43, 0xD1, 0x7A), 1);
        static readonly Brush NamePill = Frozen(Color.FromRgb(0x12, 0x14, 0x1C), .72);
        const string MicIcon = "M9,6.5 A3,3 0 0 1 15,6.5 V11.5 A3,3 0 0 1 9,11.5 Z M5.5,11.5 A6.5,6.5 0 0 0 18.5,11.5 M12,18 V20.5";
        const string MicOffIcon = "M9,6.5 A3,3 0 0 1 15,6.5 V11.5 A3,3 0 0 1 9,11.5 Z M5.5,11.5 A6.5,6.5 0 0 0 18.5,11.5 M12,18 V20.5 M4,4 L20,20";

        class VoiceRow
        {
            public Grid El;
            public Ellipse Ring;
            public Border Muted;
            public TextBlock Name;
            public bool Talking, Shown;
            public string Id = "";   // the person (from the page); "" for older pages
            public int Vol = 100;    // how loud they are for you, 0-100
            public bool Off, Me;     // you muted them; it's you
        }

        const string SpeakerIcon = "M4,9.5 H7.5 L12,5.5 V18.5 L7.5,14.5 H4 Z M15.5,9 A4,4 0 0 1 15.5,15 M18,6.5 A7.5,7.5 0 0 1 18,17.5";
        const string SpeakerOffIcon = "M4,9.5 H7.5 L12,5.5 V18.5 L7.5,14.5 H4 Z M16,9.5 L21,14.5 M21,9.5 L16,14.5";

        static System.Windows.Shapes.Path Glyph(string data, double size, Brush stroke, double thick)
        {
            return new System.Windows.Shapes.Path
            {
                Data = Geometry.Parse(data), Width = size, Height = size, Stretch = Stretch.Uniform, Stroke = stroke, StrokeThickness = thick,
                StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, StrokeLineJoin = PenLineJoin.Round, IsHitTestVisible = false
            };
        }

        /// <summary>Only in a room: the corner list and the rail's mic button.</summary>
        void BuildVoice()
        {
            voiceT = new TranslateTransform();
            // clickable: a click on someone opens their volume (only the rows themselves take clicks)
            voiceHud = new StackPanel { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(26, 24, 0, 0), RenderTransform = voiceT };
            Panel.SetZIndex(voiceHud, 45);
            root.Children.Add(voiceHud);
            DrawVoice();

            if (reactRail != null)
            {
                micBtn = RailButton(Glyph(MicIcon, 22, text, 1.8), MicTip(), delegate { if (TalkOpen) PostVoice("mute", false); });
                micBtn.PreviewMouseLeftButtonDown += (s, e) =>
                {
                    if (TalkOpen) return;
                    e.Handled = true;
                    lastMove = DateTime.Now;
                    micBtn.CaptureMouse();
                    Talk(true);
                };
                micBtn.PreviewMouseLeftButtonUp += (s, e) => { if (TalkOpen) return; e.Handled = true; micBtn.ReleaseMouseCapture(); Talk(false); };
                micBtn.LostMouseCapture += delegate { if (!TalkOpen) Talk(false); };
                reactRail.Children.Add(micBtn);
                hudBtn = RailButton(Glyph(PeopleIcon, 22, text, 1.6), "", delegate { PostVoice("hud", true); });
                reactRail.Children.Add(hudBtn);
            }
            ov.PreviewMouseDown += (s, e) => { int vk = SideVk(e.ChangedButton); if (vk != 0 && vk == TalkVk && req.Room && !TalkOpen) { e.Handled = true; Talk(true); } };
            ov.PreviewMouseUp += (s, e) => { int vk = SideVk(e.ChangedButton); if (vk != 0 && vk == TalkVk && talkHeld) { e.Handled = true; Talk(false); } };
            ov.Deactivated += delegate { if (talkHeld) Talk(false); };
            win.Deactivated += delegate { if (talkHeld && !closed) Talk(false); };
        }

        static int SideVk(MouseButton b) { return b == MouseButton.XButton1 ? -4 : b == MouseButton.XButton2 ? -5 : 0; }

        string MicTip()
        {
            if (TalkOpen) return "Mute or unmute your mic";
            string k = TalkVk == -4 ? "mouse back button" : TalkVk == -5 ? "mouse forward button" : KeyInterop.KeyFromVirtualKey(TalkVk).ToString();
            return "Hold to talk (or hold " + k + ")";
        }

        /// <summary>The push-to-talk key, from OnKey: true when it was the key (and so is used up).</summary>
        bool TalkKey(Key k, bool down, bool repeat)
        {
            if (!req.Room || TalkOpen || TalkVk <= 0 || KeyInterop.VirtualKeyFromKey(k) != TalkVk) return false;
            if (!repeat) Talk(down);
            return true;
        }

        public void OnKeyUp(object sender, KeyEventArgs e)
        {
            Key k = e.Key == Key.System ? e.SystemKey : e.Key;
            if (talkHeld && TalkKey(k, false, false)) e.Handled = true;
        }

        void Talk(bool on)
        {
            if (on == talkHeld) return;
            talkHeld = on;
            PostVoice("talk", on);
            if (micBtn != null)
            {
                micBtn.Background = on ? TalkGreen : panel;
                micBtn.BorderBrush = on ? TalkGreen : line;
            }
        }

        void PostVoice(string kind, bool on)
        {
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["type"] = "social-send";
            d["kind"] = kind;
            d["on"] = on;
            win.Post(d);
        }

        /// <summary>The page changed the mode (push-to-talk or open mic): the mic button's tip.</summary>
        public void VoiceMode()
        {
            if (talkHeld && TalkOpen) Talk(false);
            if (micBtn != null) micBtn.ToolTip = MicTip();
        }

        /// <summary>Who's in voice, from the page: rows appear, light up, and go, without redrawing the rest.</summary>
        public void DrawVoice()
        {
            if (voiceHud == null || closed) return;
            HashSet<string> seen = new HashSet<string>();
            int at = 0;
            bool myMuted = false, inVoice = false;
            foreach (string ln in (VoiceList ?? "").Split('\n'))
            {
                string[] f = ln.Split('\t');
                if (f.Length < 5 || f[0].Length == 0) continue;
                string name = f[0], color = f[1];
                bool talking = f[2] == "1", muted = f[3] == "1", me = f[4] == "1";
                string pid = f.Length >= 8 ? f[5] : "";
                int vol;
                if (f.Length < 8 || !int.TryParse(f[6], out vol)) vol = 100;
                bool off = f.Length >= 8 && f[7] == "1";
                if (me) { inVoice = true; myMuted = muted; }
                string key = name + "\u0001" + color;
                if (!seen.Add(key)) continue;
                VoiceRow r;
                if (!voiceRows.TryGetValue(key, out r))
                {
                    r = NewVoiceRow(name, color);
                    voiceRows[key] = r;
                    r.El.Opacity = 0;
                }
                int i = voiceHud.Children.IndexOf(r.El);
                if (i != at) { if (i >= 0) voiceHud.Children.RemoveAt(i); voiceHud.Children.Insert(at, r.El); }
                at++;
                r.Id = pid; r.Me = me;
                if (pvRow != r || !pvDrag) { r.Vol = Math.Max(0, Math.Min(100, vol)); r.Off = off; }
                r.El.Cursor = !me && pid.Length > 0 ? Cursors.Hand : null;
                r.El.ToolTip = !me && pid.Length > 0 ? (off ? name + " is muted for you. Click to change" : "Click to turn " + name + " up, down or off, just for you") : null;
                if (pvRow == r) ShowVolume();
                r.Muted.Visibility = muted ? Visibility.Visible : Visibility.Collapsed;
                if (!r.Shown || r.Talking != talking)
                {
                    r.Shown = true;
                    r.Talking = talking;
                    Anim(r.El, UIElement.OpacityProperty, talking ? 1 : .62, talking ? 90 : 260, Out);
                    Anim(r.Ring, UIElement.OpacityProperty, talking ? 1 : 0, talking ? 80 : 300, Out);
                    r.Name.Foreground = talking ? Brushes.White : DimName;
                }
            }
            foreach (string key in new List<string>(voiceRows.Keys))
            {
                if (seen.Contains(key)) continue;
                if (pvRow == voiceRows[key]) CloseVolume();
                voiceHud.Children.Remove(voiceRows[key].El);
                voiceRows.Remove(key);
            }
            bool was = voiceHud.Visibility == Visibility.Visible;
            voiceHud.Visibility = VoiceHudOn && voiceHud.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
            if (!VoiceHudOn && pvBox != null) CloseVolume();
            if (hudBtn != null)
            {
                hudBtn.Visibility = voiceHud.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
                hudBtn.Child = Glyph(VoiceHudOn ? PeopleIcon : PeopleOffIcon, 22, VoiceHudOn ? text : dim, 1.6);
                hudBtn.ToolTip = VoiceHudOn ? "Hide who's in voice (O)" : "Show who's in voice (O)";
            }
            if (!was && voiceHud.Visibility == Visibility.Visible)   // just appeared: below the title if the controls show
                root.Dispatcher.BeginInvoke(new Action(() => VoiceMove(shown, 0)), DispatcherPriority.Loaded);
            if (micBtn != null)
            {
                micBtn.Visibility = inVoice ? Visibility.Visible : Visibility.Collapsed;
                micBtn.Child = Glyph(TalkOpen && myMuted ? MicOffIcon : MicIcon, 22, TalkOpen && myMuted ? MutedRed : text, 1.8);
                micBtn.ToolTip = MicTip();
            }
        }

        static readonly Brush DimName = Frozen(Color.FromRgb(0xDC, 0xDE, 0xE4), 1);
        static readonly Brush MutedRed = Frozen(Color.FromRgb(0xFF, 0x6B, 0x6B), 1);

        VoiceRow NewVoiceRow(string name, string color)
        {
            VoiceRow r = new VoiceRow();
            const double A = 34;
            Grid av = new Grid { Width = A, Height = A, VerticalAlignment = VerticalAlignment.Center };
            av.Children.Add(new Ellipse { Fill = ColorBrush(color, accentBrush), Width = A, Height = A });
            av.Children.Add(new TextBlock
            {
                Text = name.Trim().Length > 0 ? name.Trim().Substring(0, 1).ToUpperInvariant() : "?", FontFamily = Font, FontSize = 15, FontWeight = FontWeights.SemiBold,
                Foreground = Frozen(Color.FromRgb(0x06, 0x10, 0x26), 1), HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center
            });
            // speaking: a green ring round the picture
            r.Ring = new Ellipse { Width = A + 6, Height = A + 6, Margin = new Thickness(-3), Stroke = TalkGreen, StrokeThickness = 2.6, Opacity = 0 };
            r.Ring.Effect = new DropShadowEffect { Color = Color.FromRgb(0x43, 0xD1, 0x7A), BlurRadius = 10, ShadowDepth = 0, Opacity = .8 };
            av.Children.Add(r.Ring);
            r.Muted = new Border
            {
                Width = 16, Height = 16, CornerRadius = new CornerRadius(8), Background = Frozen(Color.FromRgb(0x12, 0x14, 0x1C), 1),
                HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Bottom, Margin = new Thickness(0, 0, -3, -3),
                Child = Glyph(MicOffIcon, 10, MutedRed, 2), Visibility = Visibility.Collapsed
            };
            av.Children.Add(r.Muted);

            r.Name = new TextBlock { Text = name, FontFamily = Font, FontSize = 14, FontWeight = FontWeights.SemiBold, Foreground = DimName, TextTrimming = TextTrimming.CharacterEllipsis, MaxWidth = 220 };
            Border pill = new Border { Background = NamePill, CornerRadius = new CornerRadius(4), Padding = new Thickness(8, 3, 9, 4), Margin = new Thickness(9, 0, 0, 0), VerticalAlignment = VerticalAlignment.Center, Child = r.Name };

            r.El = new Grid { Margin = new Thickness(0, 0, 0, 8), Background = Brushes.Transparent };
            r.El.PreviewMouseLeftButtonDown += (s, e) =>
            {
                if (r.Me || r.Id.Length == 0) return;
                e.Handled = true;   // not a click on the video (that would pause it)
                if (pvRow == r) CloseVolume(); else OpenVolume(r);
            };
            r.El.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            r.El.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(pill, 1);
            r.El.Children.Add(av);
            r.El.Children.Add(pill);
            r.El.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 8, ShadowDepth = 0, Opacity = .55 };
            return r;
        }

        // ---------------------------------------------------------------- someone's volume, next to their name

        VoiceRow pvRow;
        Border pvBox, pvMute, pvTrack;
        Rectangle pvFill;
        Ellipse pvThumb;
        TextBlock pvText;
        bool pvDrag;
        DispatcherTimer pvTimer, pvFollow;
        const double PvW = 150;

        void OpenVolume(VoiceRow r)
        {
            CloseVolume();
            pvRow = r;
            pvMute = new Border { Width = 30, Height = 30, CornerRadius = new CornerRadius(15), Background = Brushes.Transparent, BorderBrush = line, BorderThickness = new Thickness(1), Cursor = Cursors.Hand, VerticalAlignment = VerticalAlignment.Center };
            pvMute.MouseLeftButtonDown += (s, e) => { e.Handled = true; r.Off = !r.Off; ShowVolume(); SendVolume(true); };
            Grid track = new Grid { Width = PvW, Height = 26, Margin = new Thickness(12, 0, 10, 0), Background = Brushes.Transparent, Cursor = Cursors.Hand, VerticalAlignment = VerticalAlignment.Center };
            track.Children.Add(new Border { Height = 4, CornerRadius = new CornerRadius(2), Background = Frozen(Colors.White, .22), VerticalAlignment = VerticalAlignment.Center });
            pvFill = new Rectangle { Height = 4, RadiusX = 2, RadiusY = 2, Fill = accentBrush, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center };
            track.Children.Add(pvFill);
            pvThumb = new Ellipse { Width = 14, Height = 14, Fill = Brushes.White, HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Center, IsHitTestVisible = false };
            pvThumb.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 6, ShadowDepth = 0, Opacity = .5 };
            track.Children.Add(pvThumb);
            Action<MouseEventArgs> setAt = e =>
            {
                double x = e.GetPosition(track).X;
                r.Vol = (int)Math.Round(Math.Max(0, Math.Min(1, x / PvW)) * 20) * 5;   // steps of 5 %
                r.Off = false;
                ShowVolume();
                SendVolume(false);
            };
            track.MouseLeftButtonDown += (s, e) => { e.Handled = true; pvDrag = true; track.CaptureMouse(); setAt(e); };
            track.MouseMove += (s, e) => { if (pvDrag) setAt(e); };
            track.MouseLeftButtonUp += (s, e) => { e.Handled = true; if (!pvDrag) return; pvDrag = false; track.ReleaseMouseCapture(); SendVolume(true); };
            track.LostMouseCapture += delegate { if (pvDrag) { pvDrag = false; SendVolume(true); } };
            track.MouseWheel += (s, e) => { e.Handled = true; r.Vol = Math.Max(0, Math.Min(100, r.Vol + (e.Delta > 0 ? 5 : -5))); r.Off = false; ShowVolume(); SendVolume(true); };
            pvTrack = new Border { Child = track };
            pvText = new TextBlock { FontFamily = Font, FontSize = 13, Foreground = text, Width = 48, VerticalAlignment = VerticalAlignment.Center };
            StackPanel row = new StackPanel { Orientation = Orientation.Horizontal };
            row.Children.Add(pvMute);
            row.Children.Add(pvTrack);
            row.Children.Add(pvText);
            pvBox = new Border
            {
                Background = NamePill, CornerRadius = new CornerRadius(20), Padding = new Thickness(6, 4, 8, 4), Child = row,
                HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Opacity = 0
            };
            pvBox.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 10, ShadowDepth = 0, Opacity = .55 };
            pvBox.PreviewMouseDown += (s, e) => { lastMove = DateTime.Now; KeepVolume(); };
            pvBox.MouseLeftButtonDown += (s, e) => e.Handled = true;
            Panel.SetZIndex(pvBox, 46);
            root.Children.Add(pvBox);
            PlaceVolume();
            ShowVolume();
            Anim(pvBox, UIElement.OpacityProperty, 1, 140, Out);
            KeepVolume();
            // the list slides down under the title and back up as the controls come and go: stay next to the name
            if (pvFollow == null) { pvFollow = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(50) }; pvFollow.Tick += delegate { PlaceVolume(); }; }
            pvFollow.Start();
        }

        void TestOpenVolume()
        {
            foreach (VoiceRow r in voiceRows.Values) if (!r.Me && r.Id.Length > 0) { OpenVolume(r); return; }
        }

        void TestSetVolume(string arg)
        {
            if (pvRow == null) return;
            if (arg == "off") pvRow.Off = !pvRow.Off;
            else { pvRow.Vol = Math.Max(0, Math.Min(100, int.Parse(arg, System.Globalization.CultureInfo.InvariantCulture))); pvRow.Off = false; }
            ShowVolume();
            SendVolume(true);
        }

        /// <summary>Next to the person's name; it follows the list when it moves.</summary>
        void PlaceVolume()
        {
            if (pvBox == null || pvRow == null) return;
            try
            {
                Point p = pvRow.El.TranslatePoint(new Point(pvRow.El.ActualWidth + 10, -2), root);
                pvBox.Margin = new Thickness(p.X, p.Y, 0, 0);
            }
            catch { }
        }

        void ShowVolume()
        {
            if (pvBox == null || pvRow == null) return;
            VoiceRow r = pvRow;
            bool quiet = r.Off || r.Vol == 0;
            pvMute.Child = Glyph(quiet ? SpeakerOffIcon : SpeakerIcon, 17, quiet ? MutedRed : text, 1.7);
            pvMute.BorderBrush = r.Off ? MutedRed : line;
            pvMute.ToolTip = r.Off ? "Unmute " + r.Name.Text : "Mute " + r.Name.Text + " (just for you)";
            double f = r.Off ? 0 : r.Vol / 100.0;
            pvFill.Width = Math.Max(0.1, f * PvW);
            pvThumb.Margin = new Thickness(f * PvW - 7, 0, 0, 0);
            pvTrack.Opacity = r.Off ? .4 : 1;
            pvText.Text = r.Off ? "Muted" : r.Vol + "%";
            PlaceVolume();
        }

        void SendVolume(bool save)
        {
            if (pvRow == null) return;
            KeepVolume();
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["type"] = "social-send";
            d["kind"] = "pvol";
            d["who"] = pvRow.Id;
            d["v"] = pvRow.Vol / 100.0;
            d["off"] = pvRow.Off;
            d["save"] = save;
            win.Post(d);
        }

        /// <summary>It closes by itself a few seconds after the last touch.</summary>
        void KeepVolume()
        {
            if (pvTimer == null)
            {
                pvTimer = new DispatcherTimer { Interval = TimeSpan.FromSeconds(5) };
                pvTimer.Tick += delegate { if (pvDrag || (pvBox != null && pvBox.IsMouseOver)) return; CloseVolume(); };
            }
            pvTimer.Stop();
            pvTimer.Start();
        }

        void CloseVolume()
        {
            if (pvTimer != null) pvTimer.Stop();
            if (pvFollow != null) pvFollow.Stop();
            pvRow = null;
            pvDrag = false;
            if (pvBox == null) return;
            Border b = pvBox;
            pvBox = null;
            Anim(b, UIElement.OpacityProperty, 0, 160, null);
            root.Dispatcher.BeginInvoke(new Action(() => root.Children.Remove(b)), DispatcherPriority.Background);
        }

        /// <summary>The corner list moves down out of the way while the title and clock show.</summary>
        void VoiceMove(bool show, int ms)
        {
            if (voiceT == null || topBar == null) return;
            double y = 0;
            if (show)
            {
                try { y = Math.Max(0, topBar.TranslatePoint(new Point(0, topBar.ActualHeight), root).Y - 14); } catch { y = 90; }
            }
            Anim(voiceT, TranslateTransform.YProperty, y, ms, show ? Out : InOut);
        }
    }
}
