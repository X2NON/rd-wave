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
        static readonly string[] ReactKeys = { "party", "up", "down", "lol", "love", "wow", "fire", "clap", "cry", "scared", "dead", "mind" };
        static readonly string[] ReactTips = { "Confetti for everyone", "Thumbs up", "Thumbs down", "Crying laughing", "Love it", "Wow", "Fire", "Applause", "Sobbing", "Scared", "I'm dead", "Mind blown" };
        static readonly string[] ReactText = { "\U0001F389", "\U0001F44D", "\U0001F44E", "\U0001F602", "\u2764\uFE0F", "\U0001F62E", "\U0001F525", "\U0001F44F", "\U0001F62D", "\U0001F631", "\U0001F480", "\U0001F92F" };
        static readonly string[] RailKeys = { "party", "up", "lol", "love" };   // on the rail; the rest behind the + button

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
        /// <summary>The room's quiet mode: no reaction buttons, and nothing plays. The page says, and it outlives one player.</summary>
        public static bool Quiet;
        readonly List<UIElement> loud = new List<UIElement>();   // what quiet mode hides on the rail
        StackPanel reactRail;
        System.Windows.Controls.Primitives.UniformGrid moreGrid;
        Border moreBtn;
        RotateTransform moreTurn;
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
            public double X, Y, Vx, Vy, Rot, Vr, Age, Life, Size, Phase, X0, Y0, Mark;
            public double Sx = 1, Sy = 1;
            public int Kind;   // 0 confetti paper (when there's no Step)
            public Action<Bit, double> Step;   // moves it along by dt seconds (and sets its opacity)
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
            foreach (string rk in RailKeys)
            {
                string k = rk;
                Border rb = RailButton(k, ReactTips[Array.IndexOf(ReactKeys, k)], delegate { SendReact(k); });
                reactRail.Children.Add(rb);
                loud.Add(rb);
            }
            // the other reactions: a grid beside the rail, behind a + that turns into an x
            moreTurn = new RotateTransform(0);
            System.Windows.Shapes.Path plus = new System.Windows.Shapes.Path { Data = Geometry.Parse("M12,4 V20 M4,12 H20"), Width = 18, Height = 18, Stretch = Stretch.Uniform, Stroke = text, StrokeThickness = 2.2, StrokeStartLineCap = PenLineCap.Round, StrokeEndLineCap = PenLineCap.Round, IsHitTestVisible = false, RenderTransform = moreTurn, RenderTransformOrigin = new Point(.5, .5) };
            moreBtn = RailButton(plus, "More reactions", delegate { ShowMore(moreGrid.Visibility != Visibility.Visible); });
            reactRail.Children.Add(moreBtn);
            loud.Add(moreBtn);
            moreGrid = new System.Windows.Controls.Primitives.UniformGrid { Columns = 2, HorizontalAlignment = HorizontalAlignment.Right, VerticalAlignment = VerticalAlignment.Center, Margin = new Thickness(0, 0, 22 + 48 + 14, 40), Visibility = Visibility.Collapsed };
            foreach (string rk in ReactKeys)
            {
                if (Array.IndexOf(RailKeys, rk) >= 0) continue;
                string k = rk;
                Border mb = RailButton(k, ReactTips[Array.IndexOf(ReactKeys, k)], delegate { SendReact(k); });
                mb.Margin = new Thickness(4);
                moreGrid.Children.Add(mb);
            }
            Panel.SetZIndex(moreGrid, 40);
            root.Children.Add(moreGrid);
            Border railLine = new Border { Height = 1, Margin = new Thickness(10, 8, 10, 8), Background = line };
            reactRail.Children.Add(railLine);
            loud.Add(railLine);
            ShowQuiet();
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

        /// <summary>Quiet mode came on or went off: the reaction buttons go or come back, and what's still flying stops.</summary>
        public void ShowQuiet()
        {
            foreach (UIElement e in loud) e.Visibility = Quiet ? Visibility.Collapsed : Visibility.Visible;
            if (!Quiet) return;
            ShowMore(false);
            if (fxLayer != null) fxLayer.Children.Clear();
        }

        void ShowMore(bool on)
        {
            if (moreGrid == null || (moreGrid.Visibility == Visibility.Visible) == on) return;
            moreGrid.Visibility = on ? Visibility.Visible : Visibility.Collapsed;
            Anim(moreTurn, RotateTransform.AngleProperty, on ? 45 : 0, 200, null);
            if (on)
            {
                int n = 0;
                foreach (UIElement c in moreGrid.Children)
                {
                    // each one pops in, a moment after the one before
                    ScaleTransform sc = ((FrameworkElement)c).RenderTransform as ScaleTransform;
                    if (sc == null) continue;
                    DoubleAnimation a = new DoubleAnimation(0, 1, TimeSpan.FromMilliseconds(260)) { BeginTime = TimeSpan.FromMilliseconds(30 * n++), EasingFunction = new BackEase { EasingMode = EasingMode.EaseOut } };
                    sc.BeginAnimation(ScaleTransform.ScaleXProperty, a);
                    sc.BeginAnimation(ScaleTransform.ScaleYProperty, a);
                }
            }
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
            else if (kind == "react") { if (!Quiet) React(what, name, color); }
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

        /// <summary>The colours, the eraser and "erase everything", beside the buttons while the pen is on (everyone can erase anything).</summary>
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
            eraserBtn = ToolButton(EraserIcon, "Eraser: rub out anyone's lines", delegate { SetEraser(!erasing); });
            col.Children.Add(eraserBtn);
            undoBtn = ToolButton(UndoIcon, "Undo your last line, for everyone (Ctrl+Z)", UndoMine);
            col.Children.Add(undoBtn);
            clearBtn = ToolButton(TrashIcon, "Erase everything, for everyone", ClearAll);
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

        /// <summary>Wipes every line, everyone's (anyone in the room can).</summary>
        void ClearAll()
        {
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
            else EraseAt(p, "me", true);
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
                    EraseAt(new Point(pic.X + x / 1000 * pic.Width, pic.Y + y / 1000 * pic.Height), by, true);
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

        // ------------------------------------------------------------------ reactions: each its own little show

        static readonly Color[] Paper = {
            Color.FromRgb(0xff, 0x6f, 0x61), Color.FromRgb(0xff, 0xc8, 0x45), Color.FromRgb(0x2e, 0xd3, 0xb7), Color.FromRgb(0x8f, 0xd3, 0xff),
            Color.FromRgb(0x9d, 0x8b, 0xff), Color.FromRgb(0xff, 0x8f, 0xd0), Color.FromRgb(0xb6, 0xf0, 0x6b), Colors.White };
        static readonly Color[] Flame = { Color.FromRgb(0xff, 0xd8, 0x4a), Color.FromRgb(0xff, 0x9a, 0x2e), Color.FromRgb(0xff, 0x5e, 0x3a) };
        static readonly Color Tearful = Color.FromRgb(0x7c, 0xc8, 0xff);
        static readonly Color Gold = Color.FromRgb(0xff, 0xd2, 0x4a);
        double fk = 1;   // the size of things for this picture (1 at 800 px high)

        static double Pop(double t) { t = Math.Max(0, Math.Min(1, t)); double u = t - 1; return 1 + 2.70158 * u * u * u + 1.70158 * u * u; }
        static double Elastic(double t) { if (t <= 0) return 0; if (t >= 1) return 1; return Math.Pow(2, -10 * t) * Math.Sin((t * 10 - .75) * (2 * Math.PI / 3)) + 1; }
        static double Fade(Bit b, double fin, double fout) { return Math.Max(0, Math.Min(1, Math.Min(b.Age / fin, (b.Life - b.Age) / fout))); }

        Bit Pic(string key, double size, double x, double y, double life, double delay, Action<Bit, double> step)
        {
            return new Bit { El = EmojiImage(key, size), X = x, Y = y, X0 = x, Y0 = y, Size = size, Life = life, Age = -delay, Phase = rnd.NextDouble() * 6, Step = step };
        }
        Bit Dot(Color c, double wd, double ht, double x, double y, double life, double delay, Action<Bit, double> step)
        {
            Ellipse e = new Ellipse { Width = wd, Height = ht, Fill = new SolidColorBrush(c), IsHitTestVisible = false };
            return new Bit { El = e, X = x, Y = y, X0 = x, Y0 = y, Size = wd, Life = life, Age = -delay, Phase = rnd.NextDouble() * 6, Step = step };
        }
        Bit RingBit(Color c, double size, double thick, double x, double y, double life, double delay, Action<Bit, double> step)
        {
            Ellipse e = new Ellipse { Width = size, Height = size, Stroke = new SolidColorBrush(c), StrokeThickness = thick, IsHitTestVisible = false };
            return new Bit { El = e, X = x, Y = y, X0 = x, Y0 = y, Size = size, Life = life, Age = -delay, Step = step };
        }
        Bit RayBit(Color c, double len, double thick, double x, double y, double angle, double life, double delay, Action<Bit, double> step)
        {
            Rectangle r = new Rectangle { Width = len, Height = thick, RadiusX = thick / 2, RadiusY = thick / 2, Fill = new SolidColorBrush(c), IsHitTestVisible = false };
            return new Bit { El = r, X = x, Y = y, X0 = x, Y0 = y, Size = len, Life = life, Age = -delay, Phase = angle, Rot = angle * 180 / Math.PI, Step = step };
        }

        /// <summary>Who sent it, in their colour: under the lead picture (upright, whatever the picture does), or at a spot.</summary>
        void Tag(string name, string color, Bit lead, double x, double y, double life, double delay)
        {
            if (string.IsNullOrEmpty(name)) return;
            Brush nb = accentBrush;
            try { nb = new SolidColorBrush((Color)ColorConverter.ConvertFromString(color)); } catch { }
            Border t = new Border
            {
                CornerRadius = new CornerRadius(8), Padding = new Thickness(7, 1, 7, 2), Background = panelStrong, IsHitTestVisible = false,
                Child = new TextBlock { Text = name, FontSize = 12.5 * Math.Min(1.3, fk), FontWeight = FontWeights.SemiBold, Foreground = nb }
            };
            Bit b = new Bit { El = t, X = x, Y = y, X0 = x, Y0 = y, Size = 60, Life = lead != null ? lead.Life - lead.Age + .5 : life, Age = lead != null ? Math.Min(0, lead.Age) : -delay };
            b.Step = (d, dt) =>
            {
                if (lead != null && lead.Age < lead.Life)
                {
                    d.X = lead.X;
                    d.Y = lead.Y + lead.Size * .5 * Math.Max(.6, Math.Abs(lead.Sy)) + 14 * fk;
                    d.El.Opacity = lead.El.Opacity;
                }
                else if (lead != null) d.El.Opacity = Math.Max(0, (d.Life - d.Age) / .5);
                else { d.Y = d.Y0 - d.Age * 14 * fk; d.El.Opacity = Fade(d, .15, .6); }
            };
            Add(b);
        }

        void React(string what, string name, string color)
        {
            double w = root.ActualWidth, h = root.ActualHeight;
            if (w < 50 || h < 50 || Array.IndexOf(ReactKeys, what) < 0) return;
            double k = fk = Math.Max(.6, h / 800);
            double rx = w - 190 * Math.Min(1.4, k);   // the right side of the picture, clear of the buttons
            switch (what)
            {
                case "party": Party(w, h, k, name, color); break;
                case "up": ThumbUp(h, k, rx, name, color); break;
                case "down": ThumbDown(h, k, rx, name, color); break;
                case "lol": Lol(w, h, k, name, color); break;
                case "love": Love(h, k, rx, name, color); break;
                case "wow": Wow(h, k, rx, name, color); break;
                case "fire": Fire(w, h, k, name, color); break;
                case "clap": Clap(h, k, rx, name, color); break;
                case "cry": Cry(h, k, rx, name, color); break;
                case "scared": Scared(w, h, k, rx, name, color); break;
                case "dead": Dead(h, k, rx, name, color); break;
                case "mind": Mind(h, k, rx, name, color); break;
            }
        }

        /// <summary>Confetti: two cannons in the bottom corners, aimed up and in, and three poppers floating up.</summary>
        void Party(double w, double h, double k, string name, string color)
        {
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
            for (int i = 0; i < 3; i++)
            {
                Bit b = Pic("party", (54 + rnd.NextDouble() * 20) * k, w * (.3 + .2 * i), h - 30 * k, 3.1 + rnd.NextDouble() * .5, i * .12, FloatUp);
                b.Vy = -(280 + rnd.NextDouble() * 110) * k;
                Add(b);
                if (i == 1) Tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void FloatUp(Bit d, double dt)
        {
            d.Y += d.Vy * dt;
            d.Vy *= Math.Pow(.72, dt);
            d.X = d.X0 + Math.Sin(d.Age * 2.6 + d.Phase) * 22 * fk;
            d.Sx = d.Sy = d.Age < .28 ? Pop(d.Age / .28) : 1 + .06 * Math.Sin(d.Age * 7);
            d.Rot = Math.Sin(d.Age * 4 + d.Phase) * 8;
            d.El.Opacity = Fade(d, .12, .7);
        }

        /// <summary>Thumbs up: one big thumb stamps onto the picture with a gold ring and rays, nods, and little ones pop up round it.</summary>
        void ThumbUp(double h, double k, double rx, string name, string color)
        {
            double cx = rx - 40 * k, cy = h * .52, size = 150 * k;
            Bit m = Pic("up", size, cx, cy, 2.7, 0, (d, dt) =>
            {
                double t = d.Age;
                if (t < .22) { double u = t / .22; d.Sx = d.Sy = 2.6 - 1.6 * u * u; d.El.Opacity = u; }
                else if (t < .5) { double u = (t - .22) / .28, sq = Math.Sin(u * Math.PI) * (1 - u); d.Sx = 1 + .28 * sq; d.Sy = 1 - .22 * sq; d.El.Opacity = 1; }
                else { d.Sx = d.Sy = 1; d.Rot = -14 * Math.Sin((t - .5) * 9) * Math.Exp(-(t - .5) * 3); }
                if (t > 1.9) { d.Y = d.Y0 - (t - 1.9) * (t - 1.9) * 300 * fk; d.El.Opacity = Math.Max(0, (d.Life - t) / .8); }
            });
            Add(m);
            Tag(name, color, m, 0, 0, 0, 0);
            Add(RingBit(Gold, size * .9, 5 * k, cx, cy, .7, .2, (d, dt) => { double u = d.Age / d.Life; d.Sx = d.Sy = .6 + 1.6 * u; d.El.Opacity = 1 - u; }));
            for (int i = 0; i < 12; i++)
                Add(RayBit(Color.FromRgb(0xff, 0xe0, 0x7a), 26 * k, 4 * k, cx, cy, i * Math.PI / 6 + .26, .55, .2, (d, dt) =>
                {
                    double u = d.Age / d.Life, r = (70 + 100 * u) * fk;
                    d.X = d.X0 + Math.Cos(d.Phase) * r; d.Y = d.Y0 + Math.Sin(d.Phase) * r; d.Sx = 1 - .6 * u; d.El.Opacity = 1 - u;
                }));
            for (int i = 0; i < 4; i++)
            {
                double a = -2.6 + i * .95 + rnd.NextDouble() * .3, r = (130 + rnd.NextDouble() * 40) * k;
                Add(Pic("up", 46 * k, cx + Math.Cos(a) * r, cy + Math.Sin(a) * r, 1.8, .35 + i * .1, (d, dt) =>
                {
                    d.Sx = d.Sy = Pop(d.Age / .3); d.Y -= 40 * fk * dt; d.Rot = Math.Sin(d.Age * 6 + d.Phase) * 10; d.El.Opacity = Fade(d, .05, .5);
                }));
            }
        }

        /// <summary>Thumbs down: they drop from the top, bounce with a squash where the picture ends, then sink away.</summary>
        void ThumbDown(double h, double k, double rx, string name, string color)
        {
            double floor = h * .86;
            for (int i = 0; i < 5; i++)
            {
                Bit b = Pic("down", (54 + rnd.NextDouble() * 22) * k, rx + 60 * k - rnd.NextDouble() * 280 * k, -70 * k, 3.4, i * .16, (d, dt) =>
                {
                    if (d.Age < 2.5)
                    {
                        d.Vy += 2300 * fk * dt; d.Y += d.Vy * dt; d.X += d.Vx * dt;
                        double bottom = floor - d.Size / 2;
                        if (d.Y > bottom && d.Vy > 0) { d.Y = bottom; d.Vy = Math.Abs(d.Vy) < 160 * fk ? 0 : -d.Vy * .42; d.Vx *= .6; d.Mark = d.Age; }
                        double since = d.Age - d.Mark, sq = d.Mark > 0 && since < .25 ? Math.Sin(since / .25 * Math.PI) * (1 - since / .25) * .35 : 0;
                        d.Sx = 1 + sq; d.Sy = 1 - sq;
                        d.Rot += d.Vr * dt; d.Vr *= Math.Pow(.3, dt);
                    }
                    else { d.Y += 110 * fk * dt; d.Sx = d.Sy = 1; }
                    d.El.Opacity = Math.Min(Math.Min(1, d.Age / .05), (d.Life - d.Age) / .8);
                });
                b.Vx = (rnd.NextDouble() - .5) * 80 * k; b.Vr = (rnd.NextDouble() - .5) * 220;
                Add(b);
                if (i == 0) Tag(name, color, b, 0, 0, 0, 0);
            }
        }

        /// <summary>Crying laughing: faces roll in from the right, bouncing with laughter and spraying tears.</summary>
        void Lol(double w, double h, double k, string name, string color)
        {
            for (int i = 0; i < 6; i++)
            {
                double size = (50 + rnd.NextDouble() * 24) * k;
                Bit b = Pic("lol", size, w + size, h * .8 - rnd.NextDouble() * h * .25, 3.6, i * .14, (d, dt) =>
                {
                    d.X -= d.Vx * dt; d.Vx *= Math.Pow(.5, dt);
                    d.Rot = -(d.X0 - d.X) / (d.Size / 2) * 180 / Math.PI;
                    d.Y = d.Y0 - Math.Abs(Math.Sin(d.Age * 7 + d.Phase)) * 22 * fk;
                    d.El.Opacity = Math.Min(Math.Min(1, d.Age / .05), (d.Life - d.Age) / .6);
                    d.Mark -= dt;
                    if (d.Mark <= 0 && d.Life - d.Age > .8)
                    {
                        d.Mark = .06;
                        double s = rnd.Next(2) == 0 ? -1 : 1;
                        Tear(d.X + s * d.Size * .38, d.Y - d.Size * .05, s * (150 + rnd.NextDouble() * 160) * fk, -(220 + rnd.NextDouble() * 200) * fk, .9);
                    }
                });
                b.Vx = (420 + rnd.NextDouble() * 220) * k;
                Add(b);
                if (i == 0) Tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void Tear(double x, double y, double vx, double vy, double life)
        {
            Bit t = Dot(Tearful, 7 * fk, 11 * fk, x, y, life, 0, (d, dt) =>
            {
                d.Vy += 1400 * fk * dt; d.X += d.Vx * dt; d.Y += d.Vy * dt;
                d.Rot = Math.Atan2(d.Vy, d.Vx) * 180 / Math.PI - 90;
                d.El.Opacity = Math.Min(1, (d.Life - d.Age) / .3) * .9;
            });
            t.Vx = vx; t.Vy = vy;
            Add(t);
        }

        /// <summary>Love: hearts rise in a sway, beating (lub-dub), and each bursts into tiny hearts at the top.</summary>
        void Love(double h, double k, double rx, string name, string color)
        {
            for (int i = 0; i < 9; i++)
            {
                Bit b = Pic("love", (40 + rnd.NextDouble() * 26) * k, rx + 20 * k - rnd.NextDouble() * 160 * k, h - 20 * k, 2.3 + rnd.NextDouble() * .8, i * .13, (d, dt) =>
                {
                    d.Y += d.Vy * dt; d.Vy *= Math.Pow(.8, dt);
                    d.X = d.X0 + Math.Sin(d.Age * 3 + d.Phase) * 34 * fk;
                    double beat = (d.Age * 1.6) % 1;
                    double pulse = beat < .12 ? Math.Sin(beat / .12 * Math.PI) * .22 : beat > .2 && beat < .32 ? Math.Sin((beat - .2) / .12 * Math.PI) * .14 : 0;
                    double s = (d.Age < .25 ? Pop(d.Age / .25) : 1) + pulse, left = d.Life - d.Age;
                    d.El.Opacity = Math.Min(1, d.Age / .1);
                    if (left < .25)
                    {
                        if (d.Mark == 0)
                        {
                            d.Mark = 1;
                            for (int j = 0; j < 6; j++)
                            {
                                double a = j * Math.PI / 3 + rnd.NextDouble() * .5, v = (180 + rnd.NextDouble() * 120) * fk;
                                Bit m = Pic("love", 16 * fk, d.X, d.Y, .7, 0, (e, et) => { e.X += e.Vx * et; e.Y += e.Vy * et; e.Vx *= Math.Pow(.08, et); e.Vy *= Math.Pow(.08, et); e.Sx = e.Sy = Pop(e.Age / .15); e.El.Opacity = Fade(e, .05, .4); });
                                m.Vx = Math.Cos(a) * v; m.Vy = Math.Sin(a) * v;
                                Add(m);
                            }
                        }
                        s *= 1 + (.25 - left) * 2.4; d.El.Opacity = left / .25;
                    }
                    d.Sx = d.Sy = s; d.Rot = Math.Sin(d.Age * 2 + d.Phase) * 10;
                });
                b.Vy = -(300 + rnd.NextDouble() * 120) * k;
                Add(b);
                if (i == 0) Tag(name, color, b, 0, 0, 0, 0);
            }
        }

        /// <summary>Wow: one face zooms in with a wobble, rings ripple out from it, its jaw drops, then it shrinks away.</summary>
        void Wow(double h, double k, double rx, string name, string color)
        {
            double cx = rx - 60 * k, cy = h * .48, size = 170 * k;
            Bit m = Pic("wow", size, cx, cy, 2.5, 0, (d, dt) =>
            {
                double t = d.Age, s = t < .5 ? Elastic(t / .5) : 1;
                double jaw = t > .5 && t < 1.9 ? .07 * Math.Sin((t - .5) * 16) * Math.Exp(-(t - .5) * 2.2) : 0;
                if (t > 1.9) s = 1 - (t - 1.9) / .6 * .7;
                d.Sx = s * (1 - jaw); d.Sy = s * (1 + jaw * 2);
                d.El.Opacity = t > 1.9 ? Math.Max(0, (d.Life - t) / .6) : Math.Min(1, t / .08);
            });
            Add(m);
            Tag(name, color, m, 0, 0, 0, 0);
            for (int i = 0; i < 3; i++)
                Add(RingBit(Colors.White, size * .8, 4 * k, cx, cy, 1.0, .15 + i * .2, (d, dt) => { double u = d.Age / d.Life; d.Sx = d.Sy = .7 + 2.2 * u; d.El.Opacity = (1 - u) * .85; }));
            for (int i = 0; i < 8; i++)
            {
                double a = i * Math.PI / 4 + .4, r = size * (.75 + rnd.NextDouble() * .2);
                Add(Dot(Gold, 9 * k, 9 * k, cx + Math.Cos(a) * r, cy + Math.Sin(a) * r, .8, .35 + rnd.NextDouble() * .3, (d, dt) =>
                {
                    double u = d.Age / d.Life; d.Sx = d.Sy = Math.Sin(u * Math.PI) * 1.4; d.Rot += 200 * dt; d.El.Opacity = 1;
                }));
            }
        }

        /// <summary>Fire: flames lick up along the bottom of the picture, flickering, throwing up embers.</summary>
        void Fire(double w, double h, double k, string name, string color)
        {
            int n = (int)Math.Max(6, Math.Min(14, w / (90 * k)));
            for (int i = 0; i < n; i++)
            {
                double size = (64 + rnd.NextDouble() * 32) * k, x = (i + .5) * w / n + (rnd.NextDouble() - .5) * 30 * k;
                Add(Pic("fire", size, x, h + size * .25, 3.0 + rnd.NextDouble() * .5, rnd.NextDouble() * .25, (d, dt) =>
                {
                    double t = d.Age, up = t < .4 ? Pop(t / .4) : 1, down = d.Life - t < .7 ? (d.Life - t) / .7 : 1;
                    d.Y = d.Y0 - d.Size * .6 * up * down;
                    d.Sx = 1 + .08 * Math.Sin(t * 23 + d.Phase); d.Sy = 1 + .13 * Math.Sin(t * 17 + d.Phase * 2);
                    d.Rot = Math.Sin(t * 11 + d.Phase) * 5;
                    d.El.Opacity = Math.Min(1, t / .15) * Math.Min(1, down * 1.4);
                    d.Mark -= dt;
                    if (d.Mark <= 0 && down == 1) { d.Mark = .08 + rnd.NextDouble() * .12; Ember(d.X + (rnd.NextDouble() - .5) * d.Size * .5, d.Y - d.Size * .3); }
                }));
            }
            Tag(name, color, null, w / 2, h - 150 * k, 2.8, .2);
        }

        void Ember(double x, double y)
        {
            double s = (4 + rnd.NextDouble() * 4) * fk;
            Add(Dot(Flame[rnd.Next(Flame.Length)], s, s, x, y, 1.1 + rnd.NextDouble() * .7, 0, (d, dt) =>
            {
                d.Y -= (120 + d.Phase * 25) * fk * dt; d.X = d.X0 + Math.Sin(d.Age * 6 + d.Phase) * 14 * fk; d.El.Opacity = Math.Min(1, (d.Life - d.Age) / .5);
            }));
        }

        /// <summary>Applause: hands pop up round the right side and clap to a beat, with little sparks on each clap.</summary>
        void Clap(double h, double k, double rx, string name, string color)
        {
            for (int i = 0; i < 7; i++)
            {
                Bit b = Pic("clap", (48 + rnd.NextDouble() * 20) * k, rx + 40 * k - rnd.NextDouble() * 250 * k, h * .35 + rnd.NextDouble() * h * .4, 2.6 + rnd.NextDouble() * .5, i * .1, (d, dt) =>
                {
                    double t = d.Age, beat = ((t + d.Phase) * 3.2) % 1, hit = beat < .18 ? Math.Sin(beat / .18 * Math.PI) : 0, s = t < .25 ? Pop(t / .25) : 1;
                    d.Sx = s * (1 - .2 * hit); d.Sy = s * (1 + .1 * hit);
                    d.Y -= 18 * fk * dt;
                    d.El.Opacity = Fade(d, .08, .5);
                    if (beat < d.Mark && t > .25 && d.Life - t > .4) Sparks(d.X, d.Y - d.Size * .45);
                    d.Mark = beat;
                });
                b.Mark = 1;
                Add(b);
                if (i == 0) Tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void Sparks(double x, double y)
        {
            for (int j = -1; j <= 1; j++)
                Add(RayBit(Colors.White, 12 * fk, 3 * fk, x, y, -Math.PI / 2 + j * .7, .28, 0, (d, dt) =>
                {
                    double u = d.Age / d.Life, r = (8 + 26 * u) * fk;
                    d.X = d.X0 + Math.Cos(d.Phase) * r; d.Y = d.Y0 + Math.Sin(d.Phase) * r; d.El.Opacity = 1 - u;
                }));
        }

        /// <summary>Sobbing: a big face shakes with sobs while two fountains of tears pour from its eyes; two small ones sink.</summary>
        void Cry(double h, double k, double rx, string name, string color)
        {
            double size = 120 * k;
            Bit m = Pic("cry", size, rx - 50 * k, h * .3, 3.4, 0, (d, dt) =>
            {
                d.Sx = d.Sy = d.Age < .3 ? Pop(d.Age / .3) : 1 + .04 * Math.Sin(d.Age * 18);
                d.Y = d.Y0 + Math.Sin(d.Age * 2.2) * 8 * fk; d.Rot = Math.Sin(d.Age * 9) * 3;
                d.El.Opacity = Fade(d, .1, .6);
                d.Mark -= dt;
                if (d.Mark <= 0 && d.Age > .3 && d.Life - d.Age > .7)
                {
                    d.Mark = .035;
                    for (int s = -1; s <= 1; s += 2) Tear(d.X + s * d.Size * .27, d.Y + d.Size * .02, s * (60 + rnd.NextDouble() * 110) * fk, -(60 + rnd.NextDouble() * 120) * fk, 1.3);
                }
            });
            Add(m);
            Tag(name, color, m, 0, 0, 0, 0);
            for (int i = 0; i < 2; i++)
                Add(Pic("cry", 54 * k, rx - 50 * k + (i == 0 ? -170 : 120) * k, h * .55, 3.0, .4 + i * .2, (d, dt) =>
                {
                    d.Y = d.Y0 + d.Age * 40 * fk; d.X = d.X0 + Math.Sin(d.Age * 2 + d.Phase) * 10 * fk; d.Sx = d.Sy = Pop(d.Age / .3); d.Rot = Math.Sin(d.Age * 8) * 6;
                    d.El.Opacity = Fade(d, .1, .7);
                }));
        }

        /// <summary>Scared: the edges of the picture go dark, faces tremble as they creep closer, then flee.</summary>
        void Scared(double w, double h, double k, double rx, string name, string color)
        {
            RadialGradientBrush g = new RadialGradientBrush { RadiusX = .72, RadiusY = .72 };
            g.GradientStops.Add(new GradientStop(Color.FromArgb(0, 0, 0, 0), .35));
            g.GradientStops.Add(new GradientStop(Color.FromArgb(240, 0, 0, 0), 1));
            Add(new Bit { El = new Rectangle { Width = w, Height = h, Fill = g, IsHitTestVisible = false }, X = w / 2, Y = h / 2, Size = w, Life = 2.8, Step = (d, dt) => d.El.Opacity = Math.Min(Math.Min(1, d.Age / .35), (d.Life - d.Age) / .8) * .85 });
            Bit lead = null;
            for (int i = 0; i < 3; i++)
            {
                Bit b = Pic("scared", (64 + i * 22) * k, rx - (i * 120 + rnd.NextDouble() * 30) * k, h * (.35 + .18 * i), 2.6, .15 + i * .15, (d, dt) =>
                {
                    double t = d.Age, j = 9 * fk * (t < 1.8 ? 1 : .3);
                    double s = t < .3 ? .6 * Pop(t / .3) : .6 + .45 * Math.Min(1, (t - .3) / 1.5);
                    if (t > 1.8) { s *= 1 - (t - 1.8) / .8 * .6; d.Y0 += 500 * fk * dt * (t - 1.8); }
                    d.X = d.X0 + (rnd.NextDouble() - .5) * j; d.Y = d.Y0 + (rnd.NextDouble() - .5) * j;
                    d.Sx = d.Sy = s;
                    d.El.Opacity = Fade(d, .1, .5);
                });
                Add(b);
                if (i == 1) lead = b;
            }
            Tag(name, color, lead, 0, 0, 0, 0);
        }

        /// <summary>Dead: skulls tossed up from the bottom, flipping like coins, falling back out of sight.</summary>
        void Dead(double h, double k, double rx, string name, string color)
        {
            for (int i = 0; i < 6; i++)
            {
                double size = (46 + rnd.NextDouble() * 24) * k;
                Bit b = Pic("dead", size, rx + 40 * k - rnd.NextDouble() * 240 * k, h + size, 2.6, i * .12, (d, dt) =>
                {
                    d.Vy += 1500 * fk * dt; d.Y += d.Vy * dt; d.X += d.Vx * dt;
                    d.Sx = Math.Cos(d.Age * d.Vr); d.Rot = Math.Sin(d.Age * 3 + d.Phase) * 20;
                    d.El.Opacity = Math.Min(Math.Min(1, d.Age / .05), (d.Life - d.Age) / .4);
                });
                b.Vy = -(1050 + rnd.NextDouble() * 350) * k; b.Vx = (rnd.NextDouble() - .5) * 220 * k; b.Vr = 9 + rnd.NextDouble() * 6;
                Add(b);
                if (i == 0) Tag(name, color, null, rx - 60 * k, h * .5, 2.2, .3);
            }
        }

        /// <summary>Mind blown: a face swells up, shaking harder and harder, then bursts in a ring of colour and smoke.</summary>
        void Mind(double h, double k, double rx, string name, string color)
        {
            double cx = rx - 60 * k, cy = h * .45, size = 130 * k;
            Add(Pic("mind", size, cx, cy, 1.15, 0, (d, dt) =>
            {
                double t = d.Age, s = t < .25 ? Pop(t / .25) : 1 + (t - .25) * .35, shake = t > .25 ? (t - .25) * 16 * fk : 0;
                d.X = d.X0 + (rnd.NextDouble() - .5) * shake; d.Y = d.Y0 + (rnd.NextDouble() - .5) * shake;
                d.El.Opacity = Math.Min(1, t / .08);
                if (t > 1.0) { s *= 1 + (t - 1.0) * 5; d.El.Opacity = Math.Max(0, (d.Life - t) / .15); }
                d.Sx = d.Sy = s;
                if (t >= .97 && d.Mark == 0) { d.Mark = 1; Boom(d.X0, d.Y0 - d.Size * .15); }
            }));
            Tag(name, color, null, cx, cy + size * .75, 2.3, 0);
        }

        void Boom(double x, double y)
        {
            double k = fk;
            Add(RingBit(Gold, 80 * k, 6 * k, x, y, .6, 0, (d, dt) => { double u = d.Age / d.Life; d.Sx = d.Sy = .5 + 3.2 * u; d.El.Opacity = 1 - u; }));
            for (int i = 0; i < 8; i++)
            {
                double a = rnd.NextDouble() * Math.PI * 2, v = (60 + rnd.NextDouble() * 90) * k, s = (40 + rnd.NextDouble() * 30) * k;
                Bit p = Dot(Color.FromArgb(150, 0x6a, 0x70, 0x80), s, s, x, y, 1.2, 0, (d, dt) => { d.X += d.Vx * dt; d.Y += d.Vy * dt - 20 * fk * dt; d.Sx = d.Sy = 1 + d.Age * 1.2; d.El.Opacity = (1 - d.Age / d.Life) * .7; });
                p.Vx = Math.Cos(a) * v; p.Vy = Math.Sin(a) * v;
                Add(p);
            }
            for (int i = 0; i < 64; i++)
            {
                double a = rnd.NextDouble() * Math.PI * 2, v = (300 + rnd.NextDouble() * 650) * k, s = (5 + rnd.NextDouble() * 7) * k;
                Color c = rnd.Next(2) == 0 ? Flame[rnd.Next(Flame.Length)] : Paper[rnd.Next(Paper.Length)];
                Bit p = Dot(c, s, s, x, y, 1.1 + rnd.NextDouble() * .7, 0, (d, dt) =>
                {
                    d.Vx *= Math.Pow(.12, dt); d.Vy *= Math.Pow(.12, dt); d.Vy += 380 * fk * dt;
                    d.X += d.Vx * dt; d.Y += d.Vy * dt; d.El.Opacity = Math.Min(1, (d.Life - d.Age) / .5);
                });
                p.Vx = Math.Cos(a) * v; p.Vy = Math.Sin(a) * v;
                Add(p);
            }
        }

        void Add(Bit b)
        {
            b.T = new TranslateTransform(b.X, b.Y);
            b.R = new RotateTransform(b.Rot);
            b.S = new ScaleTransform(b.Sx, b.Sy);
            TransformGroup g = new TransformGroup();
            g.Children.Add(b.S);
            g.Children.Add(b.R);
            g.Children.Add(b.T);
            b.El.RenderTransform = g;
            b.El.RenderTransformOrigin = new Point(.5, .5);
            b.El.Opacity = 0;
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
            double h = root.ActualHeight, k = fk = Math.Max(.6, h / 800);
            for (int i = bits.Count - 1; i >= 0; i--)
            {
                if (i >= bits.Count) continue;
                Bit b = bits[i];
                b.Age += dt;
                if (b.Age < 0) continue;
                if (b.Age >= b.Life || closed) { fxLayer.Children.Remove(b.El); bits.RemoveAt(i); continue; }
                if (b.Step != null) b.Step(b, dt);
                else
                {
                    // paper: thrown up, slowed by the air, then fluttering down
                    double left = b.Life - b.Age;
                    b.Vy += 1500 * k * dt;
                    b.Vx *= Math.Pow(.35, dt);
                    b.Vy = Math.Min(b.Vy, (170 + 40 * Math.Sin(b.Phase)) * k);
                    b.X += (b.Vx + Math.Sin(b.Age * 5 + b.Phase) * 40 * k) * dt;
                    b.Y += b.Vy * dt;
                    b.Rot += b.Vr * dt;
                    b.Sy = Math.Cos(b.Age * 9 + b.Phase);   // the flip of a piece of paper
                    b.El.Opacity = Math.Min(1, left / .6);
                }
                double ew = b.El.ActualWidth, eh = b.El.ActualHeight;
                if (!(ew > 0)) ew = double.IsNaN(b.El.Width) ? b.Size : b.El.Width;
                if (!(eh > 0)) eh = double.IsNaN(b.El.Height) ? b.Size : b.El.Height;
                b.T.X = b.X - ew / 2;
                b.T.Y = b.Y - eh / 2;
                b.R.Angle = b.Rot;
                b.S.ScaleX = b.Sx;
                b.S.ScaleY = b.Sy;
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
