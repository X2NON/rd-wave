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
    /// lights up), push-to-talk on the room's key or a mouse side button, a mic button on the rail, and the film
    /// playing quieter while someone talks. The voices themselves play in the page (voice.js).</summary>
    public partial class Player
    {
        /// <summary>The push-to-talk key (a Windows virtual-key code; -4 and -5 are the mouse back and forward
        /// buttons), whether it's an open mic instead, and who's in voice (one line each: name, colour, talking,
        /// muted, you; tabs between). The page says, and they outlive one player.</summary>
        public static int TalkVk = 81;
        public static bool TalkOpen;
        public static string VoiceList = "";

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
        }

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
            voiceHud = new StackPanel { HorizontalAlignment = HorizontalAlignment.Left, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(26, 24, 0, 0), IsHitTestVisible = false, RenderTransform = voiceT };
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
                voiceHud.Children.Remove(voiceRows[key].El);
                voiceRows.Remove(key);
            }
            bool was = voiceHud.Visibility == Visibility.Visible;
            voiceHud.Visibility = voiceHud.Children.Count > 0 ? Visibility.Visible : Visibility.Collapsed;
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

            r.El = new Grid { Margin = new Thickness(0, 0, 0, 8) };
            r.El.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            r.El.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
            Grid.SetColumn(pill, 1);
            r.El.Children.Add(av);
            r.El.Children.Add(pill);
            r.El.Effect = new DropShadowEffect { Color = Colors.Black, BlurRadius = 8, ShadowDepth = 0, Opacity = .55 };
            return r;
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

        // ------------------------------------------------------------------ the film quieter while someone talks

        double duck = 1, duckTo = 1;
        int duckBase = -1;
        DispatcherTimer duckTimer;

        /// <summary>Each tick: VLC has the volume meant (it starts its sound afresh after waiting or seeking).</summary>
        void KeepDuck()
        {
            if (duckBase < 0 || vlc == null || (duckTimer != null && duckTimer.IsEnabled)) return;
            int want = (int)Math.Round(duckBase * duck), now = LibVlc.libvlc_audio_get_volume(vlc.Mp);
            if (now >= 0 && now != want) LibVlc.libvlc_audio_set_volume(vlc.Mp, want);
        }

        /// <summary>From the room: f of the volume (1 = all of it), reached gradually (down quickly, back up gently).</summary>
        public void Duck(double f)
        {
            if (vlc == null || closed) return;
            f = Math.Max(.05, Math.Min(1, f));
            if (duckBase < 0 && f < 1)
            {
                // from now on this player keeps your volume itself (VLC can forget a lowered one when its sound restarts)
                int v = LibVlc.libvlc_audio_get_volume(vlc.Mp);
                duckBase = v >= 0 ? v : PlayerPrefs.Volume > 0 ? Math.Min(150, PlayerPrefs.Volume) : 100;
            }
            duckTo = f;
            if (duckTimer == null)
            {
                duckTimer = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(30) };
                duckTimer.Tick += delegate
                {
                    if (vlc == null || closed) { duckTimer.Stop(); return; }
                    duck = duckTo < duck ? Math.Max(duckTo, duck - .07) : Math.Min(duckTo, duck + .035);
                    if (duckBase >= 0) LibVlc.libvlc_audio_set_volume(vlc.Mp, (int)Math.Round(duckBase * duck));
                    if (duck == duckTo) duckTimer.Stop();
                };
            }
            duckTimer.Start();
        }
    }
}
