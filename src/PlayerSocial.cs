using System;
using System.Collections.Generic;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Media.Effects;
using System.Windows.Media.Imaging;
using System.Windows.Shapes;

namespace RdPlayer
{
    /// <summary>Watching together, over the video: the room's chat flying across the picture (like bilibili's
    /// comments), reactions everyone sees (confetti, thumbs up and down, crying laughing), and the buttons for
    /// them and for the panel beside the player (chat and games, which the page draws).</summary>
    public partial class Player
    {
        /// <summary>The page draws the emoji (this player can't draw colour emoji itself) and sends them once.</summary>
        public static readonly Dictionary<string, BitmapSource> EmojiArt = new Dictionary<string, BitmapSource>();
        public static bool Danmaku = true;
        static readonly string[] ReactKeys = { "party", "up", "down", "lol" };
        static readonly string[] ReactTips = { "Confetti for everyone", "Thumbs up", "Thumbs down", "Crying laughing" };
        static readonly string[] ReactText = { "\U0001F389", "\U0001F44D", "\U0001F44E", "\U0001F602" };

        public static void SetEmoji(Dictionary<string, object> items)
        {
            foreach (KeyValuePair<string, object> kv in items)
            {
                try
                {
                    BitmapImage b = new BitmapImage();
                    b.BeginInit();
                    b.StreamSource = new MemoryStream(Convert.FromBase64String((string)kv.Value));
                    b.CacheOption = BitmapCacheOption.OnLoad;
                    b.EndInit();
                    b.Freeze();
                    EmojiArt[kv.Key] = b;
                }
                catch { }
            }
        }

        Canvas dmLayer, fxLayer;
        StackPanel reactRail;
        readonly List<double> laneFree = new List<double>();
        readonly List<Bit> bits = new List<Bit>();
        readonly Random rnd = new Random();
        bool rendering;
        TimeSpan lastFrame;
        DateTime lastReact = DateTime.MinValue;

        class Bit
        {
            public FrameworkElement El;
            public TranslateTransform T;
            public RotateTransform R;
            public ScaleTransform S;
            public double X, Y, Vx, Vy, Rot, Vr, Age, Life, Size, Phase, X0;
            public int Kind;   // 0 confetti paper, 1 rising emoji, 2 label
        }

        FrameworkElement EmojiImage(string key, double size)
        {
            BitmapSource b;
            if (EmojiArt.TryGetValue(key, out b))
                return new Image { Source = b, Width = size, Height = size, IsHitTestVisible = false };
            int i = Array.IndexOf(ReactKeys, key);
            string t = i >= 0 ? ReactText[i] : key == "chat" ? "\U0001F4AC" : "\U0001F3AE";
            return new TextBlock { Text = t, FontFamily = new FontFamily("Segoe UI Emoji"), FontSize = size * .78, Width = size, Height = size, TextAlignment = TextAlignment.Center, IsHitTestVisible = false };
        }

        /// <summary>Only in a room: the layers over the video, and a column of buttons at the right edge.</summary>
        void BuildSocial()
        {
            dmLayer = new Canvas { IsHitTestVisible = false, ClipToBounds = true };
            root.Children.Insert(Math.Min(2, root.Children.Count), dmLayer);   // above the shades, under the controls
            fxLayer = new Canvas { IsHitTestVisible = false, ClipToBounds = true };
            Panel.SetZIndex(fxLayer, 50);
            root.Children.Add(fxLayer);

            reactRail = new StackPanel { HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 22, 40) };
            for (int i = 0; i < ReactKeys.Length; i++)
            {
                string k = ReactKeys[i];
                reactRail.Children.Add(RailButton(k, ReactTips[i], delegate { SendReact(k); }));
            }
            reactRail.Children.Add(new Border { Height = 1, Margin = new Thickness(10, 8, 10, 8), Background = line });
            System.Windows.Shapes.Path pen = new System.Windows.Shapes.Path { Data = Geometry.Parse(PenIcon), Width = 22, Height = 22, Stretch = Stretch.Uniform, Stroke = text, StrokeThickness = 1.7, StrokeLineJoin = PenLineJoin.Round, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, IsHitTestVisible = false };
            penBtn = RailButton(pen, "Draw on the video for everyone (D)", delegate { Pen(!penOn); });
            reactRail.Children.Add(penBtn);
            reactRail.Children.Add(RailButton("chat", "Chat (T)", delegate { win.SetPanel(true, "chat", null, true); }));
            reactRail.Children.Add(RailButton("games", "Games (G)", delegate { win.SetPanel(true, "games", null, true); }));
            Panel.SetZIndex(reactRail, 40);
            root.Children.Add(reactRail);

            // lines drawn over the picture: under the buttons, so the pen button still turns it off
            drawLayer = new Canvas { IsHitTestVisible = false, ClipToBounds = true, Cursor = Cursors.Pen };
            drawLayer.Effect = new DropShadowEffect { Color = Colors.Black, ShadowDepth = 0, BlurRadius = 7, Opacity = .6 };
            Panel.SetZIndex(drawLayer, 35);
            root.Children.Add(drawLayer);
            drawLayer.MouseLeftButtonDown += DrawDown;
            drawLayer.MouseMove += DrawMove;
            drawLayer.MouseLeftButtonUp += (s, e) => { e.Handled = true; EndMine(); };
            drawLayer.LostMouseCapture += delegate { EndMine(); };
            drawLayer.MouseRightButtonUp += (s, e) => { e.Handled = true; Pen(false); };
        }

        Border RailButton(string key, string tip, Action click) { return RailButton(EmojiImage(key, 26), tip, click); }

        Border RailButton(FrameworkElement img, string tip, Action click)
        {
            ScaleTransform sc = new ScaleTransform(1, 1);
            Border b = new Border
            {
                Width = 48, Height = 48, CornerRadius = new CornerRadius(24), Margin = new Thickness(0, 4, 0, 4), Cursor = Cursors.Hand,
                Background = panel, BorderBrush = line, BorderThickness = new Thickness(1), ToolTip = tip,
                RenderTransform = sc, RenderTransformOrigin = new Point(.5, .5), Child = img
            };
            img.HorizontalAlignment = HorizontalAlignment.Center;
            img.VerticalAlignment = VerticalAlignment.Center;
            b.MouseEnter += delegate { b.Background = panelStrong; if (b != penBtn || !penOn) b.BorderBrush = accentBrush; Anim(sc, ScaleTransform.ScaleXProperty, 1.12, 160, null); Anim(sc, ScaleTransform.ScaleYProperty, 1.12, 160, null); };
            b.MouseLeave += delegate { b.Background = b == penBtn && penOn ? accentBrush : panel; b.BorderBrush = b == penBtn && penOn ? accentBrush : line; Anim(sc, ScaleTransform.ScaleXProperty, 1, 200, null); Anim(sc, ScaleTransform.ScaleYProperty, 1, 200, null); };
            b.MouseLeftButtonDown += (s, e) => e.Handled = true;   // not a click on the picture (pause)
            b.MouseLeftButtonUp += (s, e) =>
            {
                e.Handled = true;
                lastMove = DateTime.Now;
                sc.BeginAnimation(ScaleTransform.ScaleXProperty, new DoubleAnimation(.86, 1.12, TimeSpan.FromMilliseconds(220)) { EasingFunction = new BackEase { EasingMode = EasingMode.EaseOut } });
                sc.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(.86, 1.12, TimeSpan.FromMilliseconds(220)) { EasingFunction = new BackEase { EasingMode = EasingMode.EaseOut } });
                click();
            };
            return b;
        }

        void SendReact(string what)
        {
            if ((DateTime.Now - lastReact).TotalMilliseconds < 350) return;
            lastReact = DateTime.Now;
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["type"] = "social-send";
            d["kind"] = "react";
            d["what"] = what;
            win.Post(d);
        }

        /// <summary>From the room (or you): a chat line flies across, a reaction plays.</summary>
        public void Social(string kind, string name, string text, string what, bool mine, string color)
        {
            if (fxLayer == null || closed) return;
            if (kind == "chat") { if (Danmaku) Fly(name, text, mine, color); }
            else if (kind == "react") React(what, name, color);
            else if (kind == "draw") DrawPart(what, name, text);
        }

        // ------------------------------------------------------------------ drawing over the picture, for everyone

        const string PenIcon = "M4,20 L5,15.5 L15.5,5 A2.1,2.1 0 0 1 19,8.5 L8.5,19 Z M13.5,7 L17,10.5 M4,20 L8.5,19";
        const string EraserIcon = "M8,20 H20 M4.6,14.4 L13,6 A2,2 0 0 1 15.8,6 L19,9.2 A2,2 0 0 1 19,12 L11,20 H8 L4.6,16.6 A1.5,1.5 0 0 1 4.6,14.4 Z M8.5,10.5 L14.5,16.5";
        const string UndoIcon = "M9,14 L4,9 L9,4 M4,9 H14.5 A5.5,5.5 0 0 1 14.5,20 H11";
        const string TrashIcon = "M4,7 H20 M9,7 V4.5 H15 V7 M6.5,7 L7.5,20 H16.5 L17.5,7 M10,11 V16 M14,11 V16";
        static readonly string[] PenColors = { "#ffffff", "#ff5a5a", "#ffa94d", "#ffe14d", "#4fd18b", "#8fd3ff", "#9d8bff", "#ff8fd0", "#111522" };
        /// <summary>Your colour in the room, and whether you're the host (the page says, as it joins).</summary>
        public static string MyColor = "#8fd3ff";
        public static bool IAmHost;
        Canvas drawLayer;
        Border penBtn, eraserBtn, clearBtn, undoBtn;
        StackPanel penTools;
        readonly List<Border> swatches = new List<Border>();
        Ellipse eraserRing;
        bool penOn, erasing;
        string penColor;

        class Stroke
        {
            public Polyline Line; public Border Tag; public Rect Pic; public string Owner, Key; public bool Done; public int Next;
            public readonly SortedDictionary<int, string[]> Wait = new SortedDictionary<int, string[]>();
        }
        readonly Dictionary<string, Stroke> strokes = new Dictionary<string, Stroke>();
        readonly List<Stroke> allStrokes = new List<Stroke>();
        Stroke mine;
        /// <summary>Your own lines, oldest first, for Ctrl+Z; and others' lines they took back (a late piece mustn't bring one back).</summary>
        readonly List<KeyValuePair<string, Stroke>> myLines = new List<KeyValuePair<string, Stroke>>();
        readonly HashSet<string> undone = new HashSet<string>();
        string mineId, mineMode;
        int minePart;
        readonly List<string> minePts = new List<string>();
        DateTime mineSent;
        Point mineLast;

        /// <summary>The colours, the eraser and (for the host) "erase everything", beside the buttons while the pen is on.</summary>
        void BuildPenTools()
        {
            penTools = new StackPanel { HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 84, 40), Visibility = Visibility.Collapsed };
            Border box = new Border { Background = panel, BorderBrush = line, BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(22), Padding = new Thickness(6, 8, 6, 8) };
            StackPanel col = new StackPanel();
            box.Child = col;
            penTools.Children.Add(box);
            foreach (string c in PenColors)
            {
                string cc = c;
                Ellipse dot = new Ellipse { Width = 20, Height = 20, Fill = ColorBrush(c, Brushes.White), Stroke = new SolidColorBrush(Color.FromArgb(90, 255, 255, 255)), StrokeThickness = 1 };
                Border sw = new Border { Width = 30, Height = 30, CornerRadius = new CornerRadius(15), Margin = new Thickness(0, 1, 0, 1), Cursor = Cursors.Hand, Background = Brushes.Transparent, BorderThickness = new Thickness(2), Child = dot, Tag = c, ToolTip = "Draw in this colour" };
                sw.MouseLeftButtonDown += (s, e) => e.Handled = true;
                sw.MouseLeftButtonUp += (s, e) => { e.Handled = true; SetPenColor(cc); };
                swatches.Add(sw);
                col.Children.Add(sw);
            }
            col.Children.Add(new Border { Height = 1, Margin = new Thickness(4, 6, 4, 6), Background = line });
            eraserBtn = ToolButton(EraserIcon, "Eraser: rub out your lines" , delegate { SetEraser(!erasing); });
            col.Children.Add(eraserBtn);
            undoBtn = ToolButton(UndoIcon, "Undo your last line, for everyone (Ctrl+Z)", UndoMine);
            col.Children.Add(undoBtn);
            clearBtn = ToolButton(TrashIcon, "Erase everything, for everyone (host)", ClearAll);
            col.Children.Add(clearBtn);
            Panel.SetZIndex(penTools, 41);
            root.Children.Add(penTools);
            eraserRing = new Ellipse { Stroke = Brushes.White, StrokeThickness = 1.5, StrokeDashArray = new DoubleCollection { 3, 2 }, Fill = new SolidColorBrush(Color.FromArgb(40, 255, 255, 255)), IsHitTestVisible = false, Visibility = Visibility.Collapsed };
            drawLayer.Children.Add(eraserRing);
            drawLayer.MouseLeave += delegate { eraserRing.Visibility = Visibility.Collapsed; };
        }

        Border ToolButton(string icon, string tip, Action click)
        {
            System.Windows.Shapes.Path p = new System.Windows.Shapes.Path { Data = Geometry.Parse(icon), Width = 18, Height = 18, Stretch = Stretch.Uniform, Stroke = text, StrokeThickness = 1.6, StrokeLineJoin = PenLineJoin.Round, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round };
            Border b = new Border { Width = 30, Height = 30, CornerRadius = new CornerRadius(15), Margin = new Thickness(0, 1, 0, 1), Cursor = Cursors.Hand, Background = Brushes.Transparent, Child = p, ToolTip = tip };
            b.MouseEnter += delegate { if (b != eraserBtn || !erasing) b.Background = panelStrong; };
            b.MouseLeave += delegate { if (b != eraserBtn || !erasing) b.Background = Brushes.Transparent; };
            b.MouseLeftButtonDown += (s, e) => e.Handled = true;
            b.MouseLeftButtonUp += (s, e) => { e.Handled = true; click(); };
            return b;
        }

        void SetPenColor(string c)
        {
            penColor = c;
            SetEraser(false);
            foreach (Border sw in swatches) sw.BorderBrush = string.Equals((string)sw.Tag, c, StringComparison.OrdinalIgnoreCase) ? Brushes.White : Brushes.Transparent;
        }

        void SetEraser(bool on)
        {
            EndMine();
            erasing = on;
            eraserBtn.Background = on ? accentBrush : Brushes.Transparent;
            ((System.Windows.Shapes.Path)eraserBtn.Child).Stroke = on ? new SolidColorBrush(deep) : text;
            drawLayer.Cursor = on ? Cursors.None : Cursors.Pen;
            if (!on) eraserRing.Visibility = Visibility.Collapsed;
            if (on) foreach (Border sw in swatches) sw.BorderBrush = Brushes.Transparent;
            else if (penColor != null) foreach (Border sw in swatches) sw.BorderBrush = string.Equals((string)sw.Tag, penColor, StringComparison.OrdinalIgnoreCase) ? Brushes.White : Brushes.Transparent;
        }

        /// <summary>The pen on or off: while it's on, the mouse draws instead of pausing the video.</summary>
        void Pen(bool on)
        {
            if (drawLayer == null) return;
            if (!on) EndMine();
            penOn = on;
            drawLayer.IsHitTestVisible = on;
            drawLayer.Background = on ? Brushes.Transparent : null;
            penBtn.Background = on ? accentBrush : panel;
            penBtn.BorderBrush = on ? accentBrush : line;
            System.Windows.Shapes.Path p = penBtn.Child as System.Windows.Shapes.Path;
            if (p != null) p.Stroke = on ? new SolidColorBrush(deep) : text;
            if (penTools == null) BuildPenTools();
            penTools.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
            clearBtn.Visibility = IAmHost ? Visibility.Visible : Visibility.Collapsed;
            eraserBtn.ToolTip = IAmHost ? "Eraser: rub out anyone's lines (you're the host)" : "Eraser: rub out your lines";
            if (on && penColor == null) SetPenColor(Array.Exists(PenColors, c => string.Equals(c, MyColor, StringComparison.OrdinalIgnoreCase)) ? MyColor : PenColors[5]);
            if (!on) SetEraser(false);
            if (on) Note("Pen on: draw on the picture, everyone sees it. Ctrl+Z undoes; right-click or D stops.");
        }

        void Note(string s) { try { RemoteNote(s); } catch { } }

        /// <summary>Where the picture is inside the window (lines stay on the same spot of the picture for everyone).</summary>
        Rect Picture()
        {
            double w = root.ActualWidth, h = root.ActualHeight;
            uint vw = 0, vh = 0;
            try { if (vlc != null) LibVlc.libvlc_video_get_size(vlc.Mp, 0, out vw, out vh); } catch { }
            if (vw == 0 || vh == 0 || w < 1 || h < 1) return new Rect(0, 0, Math.Max(1, w), Math.Max(1, h));
            double k = Math.Min(w / vw, h / vh);
            return new Rect((w - vw * k) / 2, (h - vh * k) / 2, vw * k, vh * k);
        }

        static Brush ColorBrush(string c, Brush fallback)
        {
            try { SolidColorBrush b = new SolidColorBrush((Color)ColorConverter.ConvertFromString(c)); b.Freeze(); return b; } catch { return fallback; }
        }

        Stroke NewStroke(string color, string owner, string key)
        {
            Rect pic = Picture();
            Stroke s = new Stroke { Pic = pic, Owner = owner, Key = key };
            s.Line = new Polyline
            {
                Stroke = ColorBrush(color, accentBrush), StrokeThickness = Math.Max(3.5, pic.Height / 170), IsHitTestVisible = false,
                StrokeLineJoin = PenLineJoin.Round, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round
            };
            drawLayer.Children.Insert(0, s.Line);
            allStrokes.Add(s);
            while (allStrokes.Count > 300) Remove(allStrokes[0]);
            return s;
        }

        void Remove(Stroke s)
        {
            allStrokes.Remove(s);
            drawLayer.Children.Remove(s.Line);
            if (s.Tag != null) drawLayer.Children.Remove(s.Tag);
            if (s.Key != null) strokes.Remove(s.Key);
        }

        double EraserRadius() { return Math.Max(12, Picture().Height / 40); }

        /// <summary>The eraser at p rubs out whole lines it touches: by's own (anyone's, if it's the host's).</summary>
        void EraseAt(Point p, string by, bool host)
        {
            double r = EraserRadius();
            for (int i = allStrokes.Count - 1; i >= 0; i--)
            {
                Stroke s = allStrokes[i];
                if (!host && s.Owner != by) continue;
                PointCollection pts = s.Line.Points;
                double reach = r + s.Line.StrokeThickness / 2;
                bool hit = pts.Count == 1 && (pts[0] - p).Length <= reach;
                for (int k = 1; k < pts.Count && !hit; k++) hit = SegDist(p, pts[k - 1], pts[k]) <= reach;
                if (hit) Remove(s);
            }
        }

        static double SegDist(Point p, Point a, Point b)
        {
            Vector ab = b - a, ap = p - a;
            double len = ab.LengthSquared;
            double t = len < 1e-6 ? 0 : Math.Max(0, Math.Min(1, (ap.X * ab.X + ap.Y * ab.Y) / len));
            return (p - (a + ab * t)).Length;
        }

        /// <summary>The host wipes every line, everyone's.</summary>
        void ClearAll()
        {
            if (!IAmHost) return;
            EndMine();
            while (allStrokes.Count > 0) Remove(allStrokes[0]);
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["type"] = "social-send";
            d["kind"] = "draw";
            d["what"] = "c|0|1||clear";
            win.Post(d);
            Note("Erased everything");
        }

        void KeepMine()
        {
            if (mine == null || mine.Line == null) return;
            myLines.Add(new KeyValuePair<string, Stroke>(mineId, mine));
            if (myLines.Count > 200) myLines.RemoveAt(0);
        }

        /// <summary>Ctrl+Z: takes back your last line that's still there, on everyone's screen.</summary>
        public void UndoMine()
        {
            if (drawLayer == null) return;
            EndMine();
            while (myLines.Count > 0)
            {
                KeyValuePair<string, Stroke> last = myLines[myLines.Count - 1];
                myLines.RemoveAt(myLines.Count - 1);
                if (!allStrokes.Contains(last.Value)) continue;   // already rubbed out
                Remove(last.Value);
                Dictionary<string, object> d = new Dictionary<string, object>();
                d["type"] = "social-send";
                d["kind"] = "draw";
                d["what"] = last.Key + "|0|1||undo";
                win.Post(d);
                return;
            }
            Note("No lines of yours to undo");
        }

        void DrawDown(object sender, MouseButtonEventArgs e)
        {
            e.Handled = true;   // not a pause
            EndMine();
            mineId = Convert.ToString(rnd.Next(0x10000000, int.MaxValue), 16);
            mineMode = erasing ? "erase" : (penColor ?? MyColor);
            mine = erasing ? new Stroke { Pic = Picture(), Owner = "me" } : NewStroke(mineMode, "me", null);
            KeepMine();
            minePart = 0;
            minePts.Clear();
            drawLayer.CaptureMouse();
            AddMine(e.GetPosition(drawLayer), true);
        }

        void DrawMove(object sender, MouseEventArgs e)
        {
            Point p = e.GetPosition(drawLayer);
            if (erasing)
            {
                double r = EraserRadius();
                eraserRing.Width = eraserRing.Height = r * 2;
                Canvas.SetLeft(eraserRing, p.X - r);
                Canvas.SetTop(eraserRing, p.Y - r);
                eraserRing.Visibility = Visibility.Visible;
            }
            if (mine == null) return;
            e.Handled = true;   // drawing doesn't bring the controls up
            AddMine(p, false);
            if ((DateTime.Now - mineSent).TotalMilliseconds >= 60) SendMine(false);
        }

        void AddMine(Point p, bool first)
        {
            if (!first && (p - mineLast).Length < 2.5) return;
            mineLast = p;
            if (mine.Line != null) mine.Line.Points.Add(p);
            else EraseAt(p, "me", IAmHost);
            Rect r = mine.Pic;
            int x = (int)Math.Round(Math.Max(0, Math.Min(1, (p.X - r.X) / r.Width)) * 1000), y = (int)Math.Round(Math.Max(0, Math.Min(1, (p.Y - r.Y) / r.Height)) * 1000);
            minePts.Add(x + "," + y);
        }

        void SendMine(bool end)
        {
            if (mine == null || (minePts.Count == 0 && !end)) return;
            mineSent = DateTime.Now;
            Dictionary<string, object> d = new Dictionary<string, object>();
            d["type"] = "social-send";
            d["kind"] = "draw";
            d["what"] = mineId + "|" + minePart + "|" + (end ? "1" : "0") + "|" + string.Join(",", minePts.ToArray()) + "|" + mineMode;
            minePart++;
            minePts.Clear();
            win.Post(d);
        }

        void EndMine()
        {
            if (mine == null) return;
            SendMine(true);
            mine = null;
            if (drawLayer.IsMouseCaptured) drawLayer.ReleaseMouseCapture();
        }

        /// <summary>Someone else's line (or eraser), a piece at a time: "id|part|end|x,y,x,y…|colour or erase or clear",
        /// 0-1000 across their picture. from is "h:id" for the host, "g:id" for a guest.</summary>
        void DrawPart(string what, string name, string from)
        {
            if (drawLayer == null || string.IsNullOrEmpty(what)) return;
            string[] f = what.Split('|');
            if (f.Length != 5) return;
            bool host = from != null && from.StartsWith("h:");
            string by = from != null && from.Length > 2 ? from.Substring(2) : name;
            string mode = f[4];
            if (mode == "clear")
            {
                if (!host) return;
                EndMine();
                while (allStrokes.Count > 0) Remove(allStrokes[0]);
                return;
            }
            if (mode == "erase")
            {
                Rect pic = Picture();
                string[] e = f[3].Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
                for (int i = 0; i + 1 < e.Length; i += 2)
                {
                    double x, y;
                    if (!double.TryParse(e[i], out x) || !double.TryParse(e[i + 1], out y)) continue;
                    EraseAt(new Point(pic.X + x / 1000 * pic.Width, pic.Y + y / 1000 * pic.Height), by, host);
                }
                return;
            }
            string key = by + "/" + f[0];
            Stroke st;
            if (mode == "undo")   // they took that line back
            {
                undone.Add(key);
                if (strokes.TryGetValue(key, out st)) Remove(st);
                return;
            }
            if (undone.Contains(key)) return;
            if (!strokes.TryGetValue(key, out st))
            {
                st = NewStroke(mode, by, key);
                strokes[key] = st;
                // whose line it is, by where it starts (the name goes after a few seconds; the line stays until it's erased)
                TextBlock tag = new TextBlock { Text = name, FontSize = 12.5, FontWeight = FontWeights.Bold, Foreground = new SolidColorBrush(Color.FromRgb(8, 14, 30)), IsHitTestVisible = false };
                st.Tag = new Border { Child = tag, Background = st.Line.Stroke, CornerRadius = new CornerRadius(8), Padding = new Thickness(7, 1, 7, 2), IsHitTestVisible = false, Visibility = Visibility.Collapsed };
                drawLayer.Children.Add(st.Tag);
                Border b = st.Tag;
                DoubleAnimation a = new DoubleAnimation(1, 0, TimeSpan.FromMilliseconds(700)) { BeginTime = TimeSpan.FromSeconds(4) };
                a.Completed += delegate { drawLayer.Children.Remove(b); };
                b.BeginAnimation(UIElement.OpacityProperty, a);
            }
            // the pieces can arrive out of order (two routes through the room): draw them in order
            int part;
            if (!int.TryParse(f[1], out part) || part < st.Next || st.Done) return;
            st.Wait[part] = f;
            Stroke s2 = st;
            if (f[2] == "1") DispatcherTimerOnce(900, delegate { Flush(s2, true); });
            Flush(st, st.Wait.Count > 4);
        }

        void Flush(Stroke st, bool skipGaps)
        {
            while (st.Wait.Count > 0 && !st.Done)
            {
                int first = 0;
                foreach (int k in st.Wait.Keys) { first = k; break; }
                if (first != st.Next && !skipGaps) break;
                string[] f = st.Wait[first];
                st.Wait.Remove(first);
                st.Next = first + 1;
                Apply(st, f);
            }
        }

        void Apply(Stroke st, string[] f)
        {
            string[] nums = f[3].Split(new[] { ',' }, StringSplitOptions.RemoveEmptyEntries);
            Rect r = st.Pic;
            for (int i = 0; i + 1 < nums.Length; i += 2)
            {
                double x, y;
                if (!double.TryParse(nums[i], out x) || !double.TryParse(nums[i + 1], out y)) continue;
                Point p = new Point(r.X + x / 1000 * r.Width, r.Y + y / 1000 * r.Height);
                if (st.Line.Points.Count == 0 && st.Tag != null) { Canvas.SetLeft(st.Tag, p.X + 8); Canvas.SetTop(st.Tag, p.Y - 26); st.Tag.Visibility = Visibility.Visible; }
                st.Line.Points.Add(p);
            }
            if (f[2] == "1") st.Done = true;
        }

        /// <summary>For automated checks: the pen draws "x,y_x,y…" (0-1 across the window), as a mouse would;
        /// "erase:x,y_…" rubs out, "color:#rrggbb" picks a colour, "clear" erases everything (host), "undo" is Ctrl+Z.</summary>
        void TestDraw(string arg)
        {
            if (drawLayer == null) return;
            Pen(true);
            arg = arg ?? "";
            if (arg.StartsWith("color:")) { SetPenColor(arg.Substring(6)); return; }
            if (arg == "clear") { ClearAll(); return; }
            if (arg == "undo") { UndoMine(); return; }
            bool er = arg.StartsWith("erase:");
            if (er) arg = arg.Substring(6);
            SetEraser(er);
            string[] pts = arg.Split('_');
            double w = root.ActualWidth, h = root.ActualHeight;
            for (int i = 0; i < pts.Length; i++)
            {
                string[] xy = pts[i].Split(',');
                if (xy.Length != 2) continue;
                Point p = new Point(double.Parse(xy[0], System.Globalization.CultureInfo.InvariantCulture) * w, double.Parse(xy[1], System.Globalization.CultureInfo.InvariantCulture) * h);
                if (mine == null)
                {
                    mineId = Convert.ToString(rnd.Next(0x10000000, int.MaxValue), 16);
                    mineMode = er ? "erase" : (penColor ?? MyColor);
                    mine = er ? new Stroke { Pic = Picture(), Owner = "me" } : NewStroke(mineMode, "me", null);
                    KeepMine();
                    minePart = 0; minePts.Clear(); AddMine(p, true);
                }
                else AddMine(p, false);
                if (i % 4 == 3) SendMine(false);
            }
            EndMine();
            SetEraser(false);
        }

        void DispatcherTimerOnce(int ms, Action act)
        {
            System.Windows.Threading.DispatcherTimer t = new System.Windows.Threading.DispatcherTimer { Interval = TimeSpan.FromMilliseconds(ms) };
            t.Tick += delegate { t.Stop(); act(); };
            t.Start();
        }

        // ------------------------------------------------------------------ comments flying across the picture

        void Fly(string name, string text, bool mine, string color)
        {
            double w = root.ActualWidth, h = root.ActualHeight;
            if (w < 50 || h < 50 || string.IsNullOrEmpty(text)) return;
            double fs = Math.Max(18, Math.Min(30, h / 30));
            TextBlock tb = new TextBlock { FontSize = fs, FontWeight = FontWeights.SemiBold, Foreground = Brushes.White };
            Brush nameBrush = accentBrush;
            try { nameBrush = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color)); nameBrush.Freeze(); } catch { }
            tb.Inlines.Add(new System.Windows.Documents.Run(name + "  ") { Foreground = nameBrush, FontSize = fs * .72, FontWeight = FontWeights.Bold });
            tb.Inlines.Add(new System.Windows.Documents.Run(text));
            tb.Effect = new DropShadowEffect { Color = Colors.Black, ShadowDepth = 0, BlurRadius = 5, Opacity = 1 };
            FrameworkElement el = tb;
            if (mine) el = new Border { Child = tb, BorderBrush = accentBrush, BorderThickness = new Thickness(1.5), CornerRadius = new CornerRadius(6), Padding = new Thickness(6, 0, 6, 1) };
            el.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
            double tw = el.DesiredSize.Width, lh = el.DesiredSize.Height + 6;
            // lanes across the top part of the picture; the first one the last comment has cleared
            int lanes = Math.Max(3, (int)(h * .45 / lh));
            while (laneFree.Count < lanes) laneFree.Add(0);
            double now = Environment.TickCount / 1000.0, dur = 9.0, speed = (w + tw) / dur;
            int lane = -1;
            for (int i = 0; i < lanes; i++) if (laneFree[i] <= now) { lane = i; break; }
            if (lane < 0) { lane = 0; for (int i = 1; i < lanes; i++) if (laneFree[i] < laneFree[lane]) lane = i; }
            laneFree[lane] = now + (tw + 40) / speed;
            TranslateTransform t = new TranslateTransform(w, 0);
            el.RenderTransform = t;
            Canvas.SetTop(el, Math.Max(72, h * .1) + lane * lh);   // under the title and clock
            dmLayer.Children.Add(el);
            DoubleAnimation a = new DoubleAnimation(w, -tw - 20, TimeSpan.FromSeconds(dur));
            a.Completed += delegate { dmLayer.Children.Remove(el); };
            t.BeginAnimation(TranslateTransform.XProperty, a);
        }

        // ------------------------------------------------------------------ reactions

        static readonly Color[] Paper = {
            Color.FromRgb(0xff, 0x6f, 0x61), Color.FromRgb(0xff, 0xc8, 0x45), Color.FromRgb(0x2e, 0xd3, 0xb7), Color.FromRgb(0x8f, 0xd3, 0xff),
            Color.FromRgb(0x9d, 0x8b, 0xff), Color.FromRgb(0xff, 0x8f, 0xd0), Color.FromRgb(0xb6, 0xf0, 0x6b), Colors.White };

        void React(string what, string name, string color)
        {
            double w = root.ActualWidth, h = root.ActualHeight;
            if (w < 50 || h < 50 || Array.IndexOf(ReactKeys, what) < 0) return;
            double k = Math.Max(.6, h / 800);
            if (what == "party")
            {
                // two cannons in the bottom corners, aimed up and in
                for (int side = 0; side < 2; side++)
                    for (int i = 0; i < 90; i++)
                    {
                        double th = (8 + rnd.NextDouble() * 34) * Math.PI / 180, sp = (950 + rnd.NextDouble() * 650) * k, dir = side == 0 ? 1 : -1;
                        Color c = Paper[rnd.Next(Paper.Length)];
                        double pw = (6 + rnd.NextDouble() * 6) * k, ph = (10 + rnd.NextDouble() * 8) * k;
                        Shape p = rnd.Next(4) == 0 ? (Shape)new Ellipse { Width = pw, Height = pw } : new Rectangle { Width = pw, Height = ph, RadiusX = 1.5, RadiusY = 1.5 };
                        p.Fill = new SolidColorBrush(c);
                        Add(new Bit
                        {
                            El = p, Kind = 0, X = side == 0 ? -10 : w + 10, Y = h + 10, Vx = dir * Math.Sin(th) * sp, Vy = -Math.Cos(th) * sp,
                            Rot = rnd.Next(360), Vr = (rnd.NextDouble() - .5) * 900, Life = 3.6 + rnd.NextDouble() * 1.4, Phase = rnd.NextDouble() * 6, Size = pw
                        });
                    }
                for (int i = 0; i < 3; i++) Rise("party", w * (.3 + .2 * i), h, k, i * .12, i == 1 ? name : null, color);
                return;
            }
            // a little crowd of them floating up from the bottom right, the first one says who
            for (int i = 0; i < 7; i++) Rise(what, w - (110 + rnd.NextDouble() * 120) * Math.Min(1.4, k), h, k, i * .09, i == 0 ? name : null, color);
        }

        void Rise(string what, double x, double h, double k, double delay, string name, string color)
        {
            double size = (46 + rnd.NextDouble() * 26) * k;
            FrameworkElement img = EmojiImage(what, size);
            FrameworkElement el = img;
            if (!string.IsNullOrEmpty(name))
            {
                StackPanel sp = new StackPanel();
                sp.Children.Add(img);
                Brush nb = accentBrush;
                try { nb = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color)); } catch { }
                sp.Children.Add(new Border
                {
                    HorizontalAlignment = HorizontalAlignment.Center, CornerRadius = new CornerRadius(8), Padding = new Thickness(7, 1, 7, 2), Margin = new Thickness(0, 2, 0, 0),
                    Background = panelStrong, Child = new TextBlock { Text = name, FontSize = 12.5 * Math.Min(1.3, k), FontWeight = FontWeights.SemiBold, Foreground = nb }
                });
                el = sp;
            }
            Add(new Bit
            {
                El = el, Kind = 1, X = x, X0 = x, Y = h - 30 * k, Vy = -(260 + rnd.NextDouble() * 120) * k, Age = -delay, Life = 2.9 + rnd.NextDouble() * .7,
                Phase = rnd.NextDouble() * 6, Size = size, Vr = what == "lol" ? 1 : what == "down" ? -1 : 0
            });
        }

        void Add(Bit b)
        {
            b.T = new TranslateTransform(b.X, b.Y);
            b.R = new RotateTransform(b.Rot);
            b.S = new ScaleTransform(1, 1);
            TransformGroup g = new TransformGroup();
            g.Children.Add(b.S);
            g.Children.Add(b.R);
            g.Children.Add(b.T);
            b.El.RenderTransform = g;
            b.El.RenderTransformOrigin = new Point(.5, .5);
            if (b.Age < 0) b.El.Opacity = 0;
            fxLayer.Children.Add(b.El);
            bits.Add(b);
            if (!rendering) { rendering = true; lastFrame = TimeSpan.Zero; CompositionTarget.Rendering += OnFrame; }
        }

        void OnFrame(object sender, EventArgs e)
        {
            TimeSpan now = ((RenderingEventArgs)e).RenderingTime;
            if (now == lastFrame) return;
            double dt = lastFrame == TimeSpan.Zero ? 1 / 60.0 : Math.Min(.05, (now - lastFrame).TotalSeconds);
            lastFrame = now;
            double h = root.ActualHeight, k = Math.Max(.6, h / 800);
            for (int i = bits.Count - 1; i >= 0; i--)
            {
                Bit b = bits[i];
                b.Age += dt;
                if (b.Age < 0) continue;
                if (b.Age >= b.Life || closed) { fxLayer.Children.Remove(b.El); bits.RemoveAt(i); continue; }
                double left = b.Life - b.Age;
                if (b.Kind == 0)
                {
                    // paper: thrown up, slowed by the air, then fluttering down
                    b.Vy += 1500 * k * dt;
                    b.Vx *= Math.Pow(.35, dt);
                    b.Vy = Math.Min(b.Vy, (170 + 40 * Math.Sin(b.Phase)) * k);
                    b.X += (b.Vx + Math.Sin(b.Age * 5 + b.Phase) * 40 * k) * dt;
                    b.Y += b.Vy * dt;
                    b.Rot += b.Vr * dt;
                    b.S.ScaleY = Math.Cos(b.Age * 9 + b.Phase);   // the flip of a piece of paper
                    b.El.Opacity = Math.Min(1, left / .6);
                }
                else
                {
                    // emoji: pop in, drift up with a sway, fade out
                    b.Y += b.Vy * dt;
                    b.Vy *= Math.Pow(.72, dt);
                    b.X = b.X0 + Math.Sin(b.Age * 2.6 + b.Phase) * 22 * k;
                    double pop = b.Age < .28 ? .4 + .75 * Math.Sin(b.Age / .28 * Math.PI / 2) * 1.08 : 1 + .06 * Math.Sin(b.Age * 7);
                    b.S.ScaleX = b.S.ScaleY = Math.Min(1.2, pop);
                    b.Rot = b.Vr > 0 ? Math.Sin(b.Age * 16) * 13 : b.Vr < 0 ? Math.Sin(b.Age * 5) * 10 - 8 : Math.Sin(b.Age * 4 + b.Phase) * 8;
                    b.El.Opacity = Math.Min(1, Math.Min(b.Age / .12, left / .7));
                }
                b.T.X = b.X - b.El.ActualWidth / 2;
                b.T.Y = b.Y - b.El.ActualHeight / 2;
                b.R.Angle = b.Rot;
            }
            if (bits.Count == 0) { rendering = false; CompositionTarget.Rendering -= OnFrame; }
        }

        void StopSocial()
        {
            if (rendering) { rendering = false; CompositionTarget.Rendering -= OnFrame; }
            bits.Clear();
        }
    }
}
