package com.rdwave.app;

import android.animation.Animator;
import android.animation.AnimatorListenerAdapter;
import android.animation.ObjectAnimator;
import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.MotionEvent;
import android.graphics.RectF;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.SystemClock;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.ForegroundColorSpan;
import android.text.style.RelativeSizeSpan;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.animation.LinearInterpolator;
import android.view.inputmethod.InputMethodManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Random;

/**
 * Watching together, in the phone's player: the room's chat flying across the picture (like bilibili's
 * comments), reactions everyone sees (confetti, thumbs up and down, crying laughing), the buttons for them,
 * and the panel beside the video with the chat and the games (panel.html, kept up to date by the room's page).
 */
final class Social {
    static volatile boolean danmaku = true;
    /** Your colour in the room (the page says, as it joins). */
    static volatile String myColor = "#8fd3ff";
    static final String[] KEYS = { "party", "up", "down", "lol" };
    static final int[] GLYPHS = { 0x1F389, 0x1F44D, 0x1F44E, 0x1F602 };

    final PlayerActivity a;
    final FrameLayout root;
    final FrameLayout dm;
    final FxView fx;
    final LinearLayout rail;
    final DrawView draw;
    TextView penBtn;
    boolean penOn;
    WebView panel;
    boolean room, panelOn, panelWide, panelReady;
    String panelTab = "chat";
    final ArrayList<Long> laneFree = new ArrayList<>();
    final Random rnd = new Random();
    final HashMap<View, Integer> margins = new HashMap<>();
    long lastReact;

    static String emoji(int cp) { return new String(Character.toChars(cp)); }
    float dp(float v) { return a.dp(v); }

    Social(PlayerActivity a, FrameLayout root) {
        this.a = a;
        this.root = root;
        dm = new FrameLayout(a);
        dm.setClipChildren(true);
        root.addView(dm, 1, new FrameLayout.LayoutParams(-1, -1));
        fx = new FxView(a);
        root.addView(fx, 2, new FrameLayout.LayoutParams(-1, -1));
        rail = new LinearLayout(a);
        rail.setOrientation(LinearLayout.VERTICAL);
        for (int i = 0; i < KEYS.length; i++) {
            final String k = KEYS[i];
            rail.addView(railButton(emoji(GLYPHS[i]), v -> sendReact(k)));
        }
        View sep = new View(a);
        sep.setBackgroundColor(0x33FFFFFF);
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams((int) dp(24), 1);
        sl.gravity = Gravity.CENTER_HORIZONTAL;
        sl.setMargins(0, (int) dp(6), 0, (int) dp(6));
        rail.addView(sep, sl);
        penBtn = (TextView) railButton("\u270E", v -> pen(!penOn));
        penBtn.setTextColor(0xFFF4F8FF);
        rail.addView(penBtn);
        rail.addView(railButton(emoji(0x1F4AC), v -> panel(true, "chat", null)));
        rail.addView(railButton(emoji(0x1F3AE), v -> panel(true, "games", null)));
        FrameLayout.LayoutParams rl = new FrameLayout.LayoutParams(-2, -2, Gravity.END | Gravity.CENTER_VERTICAL);
        rl.rightMargin = (int) dp(14);
        draw = new DrawView(a);
        root.addView(draw, new FrameLayout.LayoutParams(-1, -1));   // over the controls' touch area, but it only takes touches while the pen is on
        root.addView(rail, rl);
        rail.setVisibility(View.GONE);
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (b - t != ob - ot) fit(); });
    }

    /** The buttons fit between the title and the seek bar, however short the screen. */
    void fit() {
        float d = a.getResources().getDisplayMetrics().density;
        float hdp = root.getHeight() / d;
        if (hdp <= 0) return;
        int size = (int) dp(Math.max(30, Math.min(44, (hdp - 215) / 6.6f)));
        for (int i = 0; i < rail.getChildCount(); i++) {
            View c = rail.getChildAt(i);
            if (!(c instanceof TextView)) continue;
            LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) c.getLayoutParams();
            lp.width = lp.height = size;
            lp.setMargins(0, (int) (size * .06f), 0, (int) (size * .06f));
            c.setLayoutParams(lp);
            ((TextView) c).setTextSize(TypedValueSp(size * .45f));
        }
        FrameLayout.LayoutParams rl = (FrameLayout.LayoutParams) rail.getLayoutParams();
        rl.bottomMargin = (int) dp(34);   // the controls at the bottom are taller than the title at the top
        rail.setLayoutParams(rl);
    }

    float TypedValueSp(float px) { return px / a.getResources().getDisplayMetrics().scaledDensity; }

    View railButton(String glyph, View.OnClickListener l) {
        TextView b = new TextView(a);
        b.setText(glyph);
        b.setTextSize(20);
        b.setGravity(Gravity.CENTER);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(0x99060C1E);
        bg.setStroke((int) Math.max(1, dp(1)), 0x33FFFFFF);
        b.setBackground(bg);
        b.setOnClickListener(v -> {
            a.touch();
            v.animate().cancel();
            v.setScaleX(.85f);
            v.setScaleY(.85f);
            v.animate().scaleX(1).scaleY(1).setDuration(220).start();
            l.onClick(v);
        });
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams((int) dp(44), (int) dp(44));
        lp.setMargins(0, (int) dp(3), 0, (int) dp(3));
        b.setLayoutParams(lp);
        return b;
    }

    /** The player switched video: the buttons only in a room. */
    void room(boolean on) {
        room = on;
        rail.setVisibility(on ? View.VISIBLE : View.GONE);
        rail.setAlpha(a.shown ? 1 : 0);
        if (!on) { panel(false, null, null); dm.removeAllViews(); fx.clear(); pen(false); draw.clear(); }
    }

    void controls(boolean show) {
        if (!room) return;
        rail.animate().cancel();
        if (show) rail.setVisibility(View.VISIBLE);
        if (!show && penOn) return;   // the pen button stays, to stop drawing
        rail.animate().alpha(show ? 1 : 0).setDuration(show ? 220 : 450).withEndAction(() -> { if (!a.shown && room) rail.setVisibility(View.INVISIBLE); }).start();
    }

    void sendReact(String what) {
        long now = SystemClock.uptimeMillis();
        if (now - lastReact < 350) return;
        lastReact = now;
        MainActivity m = MainActivity.live;
        if (m != null) m.js("Side.react(" + JSONObject.quote(what) + ")");
    }

    /** From the room (or you): a chat line flies across, a reaction plays. */
    void social(String kind, String name, String text, String what, boolean mine, String color) {
        if (!room) return;
        if ("chat".equals(kind)) { if (danmaku) fly(name, text, mine, color); }
        else if ("react".equals(kind)) react(what, name, color);
        else if ("draw".equals(kind)) draw.part(what, name, text);
    }

    // ------------------------------------------------------------------ drawing over the picture, for everyone

    static final int[] PEN_COLORS = { 0xFFFFFFFF, 0xFFFF5A5A, 0xFFFFA94D, 0xFFFFE14D, 0xFF4FD18B, 0xFF8FD3FF, 0xFF9D8BFF, 0xFFFF8FD0, 0xFF111522 };
    static volatile boolean iAmHost;
    LinearLayout penTools;
    final ArrayList<View> swatches = new ArrayList<>();
    IconView eraserBtn, clearBtn, undoBtn;
    int penColor;
    boolean erasing;

    void pen(boolean on) {
        if (penBtn == null) return;
        if (!on) draw.endMine();
        penOn = on;
        GradientDrawable bg = (GradientDrawable) penBtn.getBackground();
        bg.setColor(on ? 0xFF8FD3FF : 0x99060C1E);
        penBtn.setTextColor(on ? 0xFF061226 : 0xFFF4F8FF);
        if (penTools == null) buildPenTools();
        penTools.setVisibility(on ? View.VISIBLE : View.GONE);
        clearBtn.setVisibility(iAmHost ? View.VISIBLE : View.GONE);
        if (on && penColor == 0) {
            int mine = parse(myColor, PEN_COLORS[5]);
            int pick = PEN_COLORS[5];
            for (int c : PEN_COLORS) if (c == mine) pick = c;
            setPenColor(pick);
        }
        if (!on) setEraser(false);
        if (on) a.osd("Pen on: draw on the picture, everyone sees it. Tap the pen again to stop.", 3000);
    }

    /** The colours, the eraser and (for the host) "erase everything", beside the buttons while the pen is on. */
    void buildPenTools() {
        penTools = new LinearLayout(a);
        penTools.setOrientation(LinearLayout.VERTICAL);
        penTools.setGravity(Gravity.CENTER_HORIZONTAL);
        int pad = (int) dp(5);
        penTools.setPadding(pad, (int) dp(7), pad, (int) dp(7));
        GradientDrawable box = new GradientDrawable();
        box.setColor(0xCC060C1E);
        box.setCornerRadius(dp(20));
        box.setStroke((int) Math.max(1, dp(1)), 0x33FFFFFF);
        penTools.setBackground(box);
        int s = (int) dp(30);
        for (final int c : PEN_COLORS) {
            View sw = new View(a) {
                final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
                @Override protected void onDraw(Canvas cv) {
                    float r = getWidth() / 2f;
                    if (!erasing && penColor == c) { p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(dp(2)); p.setColor(0xFFFFFFFF); cv.drawCircle(r, r, r - dp(1.5f), p); }
                    p.setStyle(Paint.Style.FILL); p.setColor(c); cv.drawCircle(r, r, r * .62f, p);
                    p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(dp(1)); p.setColor(0x5AFFFFFF); cv.drawCircle(r, r, r * .62f, p);
                }
            };
            sw.setOnClickListener(v -> setPenColor(c));
            swatches.add(sw);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(s, s);
            lp.setMargins(0, (int) dp(1), 0, (int) dp(1));
            penTools.addView(sw, lp);
        }
        View sep = new View(a);
        sep.setBackgroundColor(0x33FFFFFF);
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams((int) dp(20), 1);
        sl.setMargins(0, (int) dp(5), 0, (int) dp(5));
        penTools.addView(sep, sl);
        undoBtn = new IconView(a, 2);
        undoBtn.setOnClickListener(v -> draw.undoMine());
        penTools.addView(undoBtn, new LinearLayout.LayoutParams(s, s));
        eraserBtn = new IconView(a, 0);
        eraserBtn.setOnClickListener(v -> setEraser(!erasing));
        penTools.addView(eraserBtn, new LinearLayout.LayoutParams(s, s));
        clearBtn = new IconView(a, 1);
        clearBtn.setOnClickListener(v -> clearAll());
        penTools.addView(clearBtn, new LinearLayout.LayoutParams(s, s));
        FrameLayout.LayoutParams fl = new FrameLayout.LayoutParams(-2, -2, Gravity.END | Gravity.CENTER_VERTICAL);
        fl.rightMargin = (int) dp(70);
        fl.bottomMargin = (int) dp(34);
        root.addView(penTools, fl);
        penTools.setVisibility(View.GONE);
    }

    void setPenColor(int c) { penColor = c; setEraser(false); for (View v : swatches) v.invalidate(); }

    void setEraser(boolean on) {
        draw.endMine();
        erasing = on;
        if (eraserBtn != null) eraserBtn.setOn(on);
        for (View v : swatches) v.invalidate();
        if (!on) draw.ring = false;
        draw.invalidate();
    }

    /** The host wipes every line, everyone's. */
    void clearAll() {
        if (!iAmHost) return;
        draw.endMine();
        draw.clear();
        sendDraw("c|0|1||clear");
        a.osd("Erased everything", 1500);
    }

    /** A line-drawn eraser (0), bin (1) or undo arrow (2), not an emoji. */
    final class IconView extends View {
        final int kind;
        boolean on;
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path path = new Path();
        IconView(Context c, int kind) { super(c); this.kind = kind; }
        void setOn(boolean v) { on = v; invalidate(); }
        @Override protected void onDraw(Canvas c) {
            float w = getWidth(), k = w / 24f;
            if (on) { p.setStyle(Paint.Style.FILL); p.setColor(0xFF8FD3FF); c.drawCircle(w / 2, w / 2, w / 2, p); }
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(1.6f * k);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setStrokeJoin(Paint.Join.ROUND);
            p.setColor(on ? 0xFF061226 : 0xFFF4F8FF);
            path.reset();
            if (kind == 0) {
                path.moveTo(9 * k, 19 * k); path.lineTo(5 * k, 15 * k); path.lineTo(14 * k, 6 * k); path.lineTo(19 * k, 11 * k); path.lineTo(11 * k, 19 * k); path.close();
                path.moveTo(9.5f * k, 10.5f * k); path.lineTo(14.5f * k, 15.5f * k);
                path.moveTo(11 * k, 19 * k); path.lineTo(19 * k, 19 * k);
            } else if (kind == 2) {
                path.moveTo(9 * k, 14 * k); path.lineTo(4 * k, 9 * k); path.lineTo(9 * k, 4 * k);
                path.moveTo(4 * k, 9 * k); path.lineTo(14.5f * k, 9 * k);
                path.arcTo(new RectF(9 * k, 9 * k, 20 * k, 20 * k), -90, 180);
                path.lineTo(11 * k, 20 * k);
            } else {
                path.moveTo(6 * k, 7.5f * k); path.lineTo(18 * k, 7.5f * k);
                path.moveTo(10 * k, 7.5f * k); path.lineTo(10 * k, 5.5f * k); path.lineTo(14 * k, 5.5f * k); path.lineTo(14 * k, 7.5f * k);
                path.moveTo(7.5f * k, 7.5f * k); path.lineTo(8.3f * k, 19 * k); path.lineTo(15.7f * k, 19 * k); path.lineTo(16.5f * k, 7.5f * k);
                path.moveTo(10.5f * k, 10.5f * k); path.lineTo(10.5f * k, 16 * k); path.moveTo(13.5f * k, 10.5f * k); path.lineTo(13.5f * k, 16 * k);
            }
            c.drawPath(path, p);
        }
    }

    void sendDraw(String d) {
        MainActivity m = MainActivity.live;
        if (m != null) m.js("Side.draw(" + JSONObject.quote(d) + ")");
    }

    static String hex(int c) { return String.format("#%06x", c & 0xFFFFFF); }

    /** Where the picture is on the screen, so lines land on the same spot of it for everyone. */
    RectF picture() {
        float w = draw.getWidth(), h = draw.getHeight();
        RectF r = new RectF(0, 0, Math.max(1, w), Math.max(1, h));
        try {
            org.videolan.libvlc.interfaces.IMedia.VideoTrack t = a.mp != null ? a.mp.getCurrentVideoTrack() : null;
            if (t == null || t.width <= 0 || t.height <= 0 || a.scaleMode != 0) return r;
            float vw = t.width * (t.sarNum > 0 && t.sarDen > 0 ? (float) t.sarNum / t.sarDen : 1f), vh = t.height;
            float k = Math.min(w / vw, h / vh);
            r.set((w - vw * k) / 2, (h - vh * k) / 2, (w + vw * k) / 2, (h + vh * k) / 2);
        } catch (Throwable e) { }
        return r;
    }

    final class DrawView extends View {
        final class Stroke {
            final Path path = new Path(); final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG); final ArrayList<float[]> pts = new ArrayList<>();
            RectF pic; int next; boolean done; long born; float tx = -1, ty; String name, key, owner;
            final java.util.TreeMap<Integer, String[]> wait = new java.util.TreeMap<>();
        }
        final ArrayList<Stroke> list = new ArrayList<>();
        final HashMap<String, Stroke> byKey = new HashMap<>();
        /** Your own lines (id, line), oldest last, for undo; and others' lines they took back, so a late piece doesn't bring one back. */
        final ArrayList<Object[]> myLines = new ArrayList<>();
        final java.util.HashSet<String> undone = new java.util.HashSet<>();

        /** Takes back your last line that's still there, on everyone's screen. */
        void undoMine() {
            endMine();
            while (!myLines.isEmpty()) {
                Object[] last = myLines.remove(myLines.size() - 1);
                Stroke s = (Stroke) last[1];
                if (!list.contains(s)) continue;   // already rubbed out
                remove(s);
                sendDraw(last[0] + "|0|1||undo");
                invalidate();
                return;
            }
            a.osd("No lines of yours to undo", 1500);
        }
        final Paint tagBg = new Paint(Paint.ANTI_ALIAS_FLAG), tagText = new Paint(Paint.ANTI_ALIAS_FLAG), ringP = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF tr = new RectF();
        Stroke mine;
        RectF minePic;
        String mineId, mineMode;
        int part;
        final StringBuilder pts = new StringBuilder();
        long sent;
        float lx, ly;
        boolean ring;
        float rx, ry;

        DrawView(Context c) {
            super(c);
            tagText.setTypeface(Typeface.DEFAULT_BOLD);
            tagText.setTextSize(dp(12));
            tagText.setColor(0xFF061226);
            ringP.setStyle(Paint.Style.STROKE);
            ringP.setStrokeWidth(dp(1.5f));
            ringP.setColor(0xFFFFFFFF);
        }

        void clear() { list.clear(); byKey.clear(); mine = null; invalidate(); }

        Stroke make(int color, String owner, String key) {
            Stroke s = new Stroke();
            s.pic = picture();
            s.owner = owner;
            s.key = key;
            s.born = SystemClock.uptimeMillis();
            s.paint.setStyle(Paint.Style.STROKE);
            s.paint.setStrokeCap(Paint.Cap.ROUND);
            s.paint.setStrokeJoin(Paint.Join.ROUND);
            s.paint.setStrokeWidth(Math.max(dp(3), s.pic.height() / 150));
            s.paint.setColor(color);
            s.paint.setShadowLayer(dp(3), 0, 0, 0x99000000);
            list.add(s);
            while (list.size() > 300) remove(list.get(0));
            return s;
        }

        void remove(Stroke s) { list.remove(s); if (s.key != null) byKey.remove(s.key); }

        float eraserRadius() { return Math.max(dp(14), picture().height() / 40); }

        /** The eraser at (x, y) rubs out whole lines it touches: by's own (anyone's, if it's the host's). */
        void eraseAt(float x, float y, String by, boolean host) {
            float r = eraserRadius();
            for (int i = list.size() - 1; i >= 0; i--) {
                Stroke s = list.get(i);
                if (!host && !by.equals(s.owner)) continue;
                float reach = r + s.paint.getStrokeWidth() / 2;
                boolean hit = s.pts.size() == 1 && Math.hypot(s.pts.get(0)[0] - x, s.pts.get(0)[1] - y) <= reach;
                for (int k = 1; k < s.pts.size() && !hit; k++) hit = segDist(x, y, s.pts.get(k - 1), s.pts.get(k)) <= reach;
                if (hit) remove(s);
            }
        }

        double segDist(float px, float py, float[] a, float[] b) {
            float dx = b[0] - a[0], dy = b[1] - a[1];
            float len = dx * dx + dy * dy;
            float t = len < 1e-6f ? 0 : Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / len));
            return Math.hypot(px - (a[0] + dx * t), py - (a[1] + dy * t));
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            if (!penOn) return false;   // the video's own touches
            float x = e.getX(), y = e.getY();
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    endMine();
                    mineId = Integer.toHexString(rnd.nextInt(0x7fffffff));
                    mineMode = erasing ? "erase" : hex(penColor);
                    minePic = picture();
                    mine = erasing ? null : make(penColor | 0xFF000000, "me", null);
                    if (mine != null) { myLines.add(new Object[] { mineId, mine }); if (myLines.size() > 200) myLines.remove(0); }
                    part = 0;
                    pts.setLength(0);
                    if (mine != null) mine.path.moveTo(x, y);
                    add(x, y, true);
                    break;
                case MotionEvent.ACTION_MOVE:
                    if (mineId == null) break;
                    for (int i = 0; i < e.getHistorySize(); i++) add(e.getHistoricalX(i), e.getHistoricalY(i), false);
                    add(x, y, false);
                    if (SystemClock.uptimeMillis() - sent >= 60) send(false);
                    break;
                case MotionEvent.ACTION_UP: case MotionEvent.ACTION_CANCEL:
                    endMine();
                    break;
            }
            invalidate();
            return true;
        }

        void add(float x, float y, boolean first) {
            if (!first && Math.hypot(x - lx, y - ly) < dp(1.5f)) return;
            lx = x; ly = y;
            if (mine != null) { if (!first) mine.path.lineTo(x, y); mine.pts.add(new float[] { x, y }); }
            else { eraseAt(x, y, "me", iAmHost); ring = true; rx = x; ry = y; }
            RectF r = minePic;
            int nx = Math.round(Math.max(0, Math.min(1, (x - r.left) / r.width())) * 1000), ny = Math.round(Math.max(0, Math.min(1, (y - r.top) / r.height())) * 1000);
            if (pts.length() > 0) pts.append(',');
            pts.append(nx).append(',').append(ny);
        }

        void send(boolean end) {
            if (mineId == null || (pts.length() == 0 && !end)) return;
            sent = SystemClock.uptimeMillis();
            sendDraw(mineId + "|" + part++ + "|" + (end ? 1 : 0) + "|" + pts + "|" + mineMode);
            pts.setLength(0);
        }

        void endMine() {
            if (mineId == null) return;
            send(true);
            mine = null;
            mineId = null;
            ring = false;
            invalidate();
        }

        /** Someone else's line (or eraser), a piece at a time: "id|part|end|x,y,x,y…|colour, erase or clear",
         *  0-1000 across their picture. from is "h:id" for the host, "g:id" for a guest. */
        void part(String what, String name, String from) {
            if (what == null) return;
            String[] f = what.split("\\|", -1);
            if (f.length != 5) return;
            boolean host = from != null && from.startsWith("h:");
            String by = from != null && from.length() > 2 ? from.substring(2) : String.valueOf(name);
            String mode = f[4];
            if ("clear".equals(mode)) { if (host) { endMine(); clear(); } return; }
            if ("erase".equals(mode)) {
                RectF r = picture();
                String[] n = f[3].isEmpty() ? new String[0] : f[3].split(",");
                for (int i = 0; i + 1 < n.length; i += 2) {
                    try { eraseAt(r.left + Integer.parseInt(n[i]) / 1000f * r.width(), r.top + Integer.parseInt(n[i + 1]) / 1000f * r.height(), by, host); } catch (NumberFormatException e) { }
                }
                invalidate();
                return;
            }
            String key = by + "/" + f[0];
            Stroke s = byKey.get(key);
            if ("undo".equals(mode)) { undone.add(key); if (s != null) remove(s); invalidate(); return; }   // they took that line back
            if (undone.contains(key)) return;
            if (s == null) {
                s = make(parse(mode, 0xFF8FD3FF), by, key);
                s.name = name;
                byKey.put(key, s);
            }
            // the pieces can arrive out of order (two routes through the room): draw them in order
            int p;
            try { p = Integer.parseInt(f[1]); } catch (NumberFormatException e) { return; }
            if (p < s.next || s.done) return;
            s.wait.put(p, f);
            final Stroke st2 = s;
            if ("1".equals(f[2])) postDelayed(() -> flush(st2, true), 900);
            flush(s, s.wait.size() > 4);
        }

        void flush(Stroke s, boolean skipGaps) {
            while (!s.wait.isEmpty() && !s.done) {
                int first = s.wait.firstKey();
                if (first != s.next && !skipGaps) break;
                String[] f = s.wait.remove(first);
                s.next = first + 1;
                apply(s, f);
            }
            invalidate();
        }

        void apply(Stroke s, String[] f) {
            String[] n = f[3].isEmpty() ? new String[0] : f[3].split(",");
            RectF r = s.pic;
            for (int i = 0; i + 1 < n.length; i += 2) {
                float x, y;
                try { x = r.left + Integer.parseInt(n[i]) / 1000f * r.width(); y = r.top + Integer.parseInt(n[i + 1]) / 1000f * r.height(); } catch (NumberFormatException e) { continue; }
                if (s.pts.isEmpty()) { s.path.moveTo(x, y); s.tx = x; s.ty = y; s.born = SystemClock.uptimeMillis(); } else s.path.lineTo(x, y);
                s.pts.add(new float[] { x, y });
            }
            if ("1".equals(f[2])) s.done = true;
        }

        @Override
        protected void onDraw(Canvas c) {
            long now = SystemClock.uptimeMillis();
            boolean more = false;
            for (Stroke s : list) {
                c.drawPath(s.path, s.paint);
                // whose line it is, by where it starts: the name goes after a few seconds, the line stays until it's erased
                if (s.name != null && s.tx >= 0) {
                    float t = (now - s.born - 4000) / 700f;
                    if (t >= 1) continue;
                    more = true;
                    float alpha = t > 0 ? 1 - t : 1;
                    float tw = tagText.measureText(s.name);
                    tr.set(s.tx + dp(8), s.ty - dp(26), s.tx + dp(8) + tw + dp(14), s.ty - dp(8));
                    tagBg.setColor(s.paint.getColor());
                    tagBg.setAlpha((int) (255 * alpha));
                    tagText.setAlpha((int) (255 * alpha));
                    c.drawRoundRect(tr, dp(8), dp(8), tagBg);
                    c.drawText(s.name, tr.left + dp(7), tr.bottom - dp(5), tagText);
                }
            }
            if (ring && erasing) c.drawCircle(rx, ry, eraserRadius(), ringP);
            if (more) postInvalidateOnAnimation();
        }
    }

    static int parse(String c, int fallback) {
        try { return Color.parseColor(c); } catch (Exception e) { return fallback; }
    }

    // ------------------------------------------------------------------ comments flying across the picture

    void fly(String name, String text, boolean mine, String color) {
        int w = dm.getWidth(), h = dm.getHeight();
        if (w < 50 || h < 50 || text == null || text.isEmpty()) return;
        TextView tv = new TextView(a);
        SpannableString s = new SpannableString(name + "  " + text);
        s.setSpan(new ForegroundColorSpan(parse(color, 0xFF8FD3FF)), 0, name.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        s.setSpan(new RelativeSizeSpan(.72f), 0, name.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        tv.setText(s);
        tv.setTextColor(Color.WHITE);
        tv.setTypeface(Typeface.DEFAULT_BOLD);
        tv.setTextSize(TypedSize(h));
        tv.setSingleLine(true);
        tv.setShadowLayer(dp(2.5f), 0, 0, Color.BLACK);
        if (mine) {
            GradientDrawable bg = new GradientDrawable();
            bg.setCornerRadius(dp(6));
            bg.setStroke((int) dp(1.5f), 0xFF8FD3FF);
            tv.setBackground(bg);
            tv.setPadding((int) dp(6), 0, (int) dp(6), (int) dp(1));
        }
        tv.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED);
        int tw = tv.getMeasuredWidth(), lh = tv.getMeasuredHeight() + (int) dp(4);
        int lanes = Math.max(3, (int) (h * .42f / lh));
        while (laneFree.size() < lanes) laneFree.add(0L);
        long now = SystemClock.uptimeMillis();
        long dur = 8500;
        float speed = (w + tw) / (float) dur;
        int lane = -1;
        for (int i = 0; i < lanes; i++) if (laneFree.get(i) <= now) { lane = i; break; }
        if (lane < 0) { lane = 0; for (int i = 1; i < lanes; i++) if (laneFree.get(i) < laneFree.get(lane)) lane = i; }
        laneFree.set(lane, now + (long) ((tw + dp(30)) / speed));
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-2, -2);
        lp.topMargin = (int) (Math.max(dp(56), h * .1f) + lane * lh);
        dm.addView(tv, lp);
        tv.setTranslationX(w);
        ObjectAnimator an = ObjectAnimator.ofFloat(tv, View.TRANSLATION_X, w, -tw - dp(20));
        an.setDuration(dur);
        an.setInterpolator(new LinearInterpolator());
        an.addListener(new AnimatorListenerAdapter() {
            @Override
            public void onAnimationEnd(Animator x) { dm.removeView(tv); }
        });
        an.start();
    }

    float TypedSize(int h) {
        float d = a.getResources().getDisplayMetrics().density;
        return Math.max(15, Math.min(24, h / d / 18));
    }

    // ------------------------------------------------------------------ reactions

    void react(String what, String name, String color) {
        int i = java.util.Arrays.asList(KEYS).indexOf(what);
        if (i < 0) return;
        fx.burst(i, name, parse(color, 0xFF8FD3FF));
    }

    final class FxView extends View {
        final ArrayList<float[]> bits = new ArrayList<>();   // x, y, vx, vy, rot, vr, age, life, w, h, color, kind, phase, x0, glyph, size
        final ArrayList<String> labels = new ArrayList<>();
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Paint tp = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF r = new RectF();
        long last;
        final int[] paper = { 0xFFFF6F61, 0xFFFFC845, 0xFF2ED3B7, 0xFF8FD3FF, 0xFF9D8BFF, 0xFFFF8FD0, 0xFFB6F06B, 0xFFFFFFFF };

        FxView(Context c) { super(c); tp.setTextAlign(Paint.Align.CENTER); }

        void clear() { bits.clear(); labels.clear(); invalidate(); }

        void burst(int kind, String name, int color) {
            float w = getWidth(), h = getHeight();
            if (w < 50 || h < 50) return;
            float k = Math.max(.6f, h / dp(400));
            if (kind == 0) {
                for (int side = 0; side < 2; side++)
                    for (int i = 0; i < 80; i++) {
                        double th = Math.toRadians(8 + rnd.nextDouble() * 34);
                        float sp = (float) ((520 + rnd.nextDouble() * 360) * k * dp(1)), dir = side == 0 ? 1 : -1;
                        float pw = (float) ((3 + rnd.nextDouble() * 3) * dp(1) * k), ph = (float) ((5 + rnd.nextDouble() * 4) * dp(1) * k);
                        add(new float[] { side == 0 ? -5 : w + 5, h + 5, (float) (dir * Math.sin(th) * sp), (float) (-Math.cos(th) * sp), rnd.nextInt(360), (float) ((rnd.nextDouble() - .5) * 900),
                                0, (float) (3.6 + rnd.nextDouble() * 1.4), pw, rnd.nextInt(4) == 0 ? pw : ph, paper[rnd.nextInt(paper.length)], 0, (float) (rnd.nextDouble() * 6), 0, 0, 0 }, null);
                    }
                for (int i = 0; i < 3; i++) rise(0, w * (.3f + .2f * i), h, k, i * .12f, i == 1 ? name : null, color);
            } else {
                for (int i = 0; i < 7; i++) rise(kind, w - (float) ((60 + rnd.nextDouble() * 70) * dp(1) * Math.min(1.4, k)) - (panelOn ? 0 : dp(50)), h, k, i * .09f, i == 0 ? name : null, color);
            }
            last = 0;
            postInvalidateOnAnimation();
        }

        void rise(int kind, float x, float h, float k, float delay, String name, int color) {
            float size = (float) ((26 + rnd.nextDouble() * 14) * dp(1) * k);
            add(new float[] { x, h - dp(16) * k, 0, (float) (-(150 + rnd.nextDouble() * 70) * dp(1) * k), 0, kind == 3 ? 1 : kind == 2 ? -1 : 0,
                    -delay, (float) (2.9 + rnd.nextDouble() * .7), 0, 0, color, 1, (float) (rnd.nextDouble() * 6), x, kind, size }, name);
        }

        void add(float[] b, String label) { bits.add(b); labels.add(label); }

        @Override
        protected void onDraw(Canvas c) {
            long now = SystemClock.uptimeMillis();
            float dt = last == 0 ? 1 / 60f : Math.min(.05f, (now - last) / 1000f);
            last = now;
            float h = getHeight(), k = Math.max(.6f, h / dp(400));
            for (int i = bits.size() - 1; i >= 0; i--) {
                float[] b = bits.get(i);
                b[6] += dt;
                if (b[6] < 0) continue;
                if (b[6] >= b[7]) { bits.remove(i); labels.remove(i); continue; }
                float left = b[7] - b[6];
                if (b[11] == 0) {
                    b[3] += 900 * dp(1) * k * dt;
                    b[2] *= Math.pow(.35, dt);
                    b[3] = Math.min(b[3], (float) ((90 + 25 * Math.sin(b[12])) * dp(1) * k));
                    b[0] += (b[2] + Math.sin(b[6] * 5 + b[12]) * 22 * dp(1) * k) * dt;
                    b[1] += b[3] * dt;
                    b[4] += b[5] * dt;
                    p.setColor((int) b[10]);
                    p.setAlpha((int) (255 * Math.min(1, left / .6f)));
                    c.save();
                    c.translate(b[0], b[1]);
                    c.rotate(b[4]);
                    c.scale(1, (float) Math.cos(b[6] * 9 + b[12]));
                    r.set(-b[8] / 2, -b[9] / 2, b[8] / 2, b[9] / 2);
                    if (b[8] == b[9]) c.drawOval(r, p);
                    else c.drawRoundRect(r, dp(1), dp(1), p);
                    c.restore();
                } else {
                    b[1] += b[3] * dt;
                    b[3] *= Math.pow(.72, dt);
                    b[0] = (float) (b[13] + Math.sin(b[6] * 2.6 + b[12]) * 12 * dp(1) * k);
                    float pop = b[6] < .28f ? (float) (.4 + .8 * Math.sin(b[6] / .28 * Math.PI / 2)) : (float) (1 + .06 * Math.sin(b[6] * 7));
                    float rot = b[5] > 0 ? (float) (Math.sin(b[6] * 16) * 13) : b[5] < 0 ? (float) (Math.sin(b[6] * 5) * 10 - 8) : (float) (Math.sin(b[6] * 4 + b[12]) * 8);
                    int alpha = (int) (255 * Math.min(1, Math.min(b[6] / .12f, left / .7f)));
                    c.save();
                    c.translate(b[0], b[1]);
                    c.rotate(rot);
                    c.scale(Math.min(1.2f, pop), Math.min(1.2f, pop));
                    tp.setTextSize(b[15]);
                    tp.setAlpha(alpha);
                    tp.setColor(Color.WHITE);
                    tp.setAlpha(alpha);
                    c.drawText(emoji(GLYPHS[(int) b[14]]), 0, b[15] * .35f, tp);
                    String label = labels.get(i);
                    if (label != null) {
                        tp.setTextSize(dp(11) * Math.min(1.3f, k));
                        float lw = tp.measureText(label) + dp(12), ly = b[15] * .55f;
                        p.setColor(0xE0060C1E);
                        p.setAlpha((int) (alpha * .88f));
                        r.set(-lw / 2, ly, lw / 2, ly + dp(17));
                        c.drawRoundRect(r, dp(8), dp(8), p);
                        tp.setColor((int) b[10]);
                        tp.setAlpha(alpha);
                        c.drawText(label, 0, ly + dp(12.5f), tp);
                    }
                    c.restore();
                }
            }
            if (!bits.isEmpty()) postInvalidateOnAnimation();
        }
    }

    // ------------------------------------------------------------------ the panel beside the video

    /** Opens or closes the chat and games beside the video (the video moves over to make room). */
    void panel(boolean on, String tab, Boolean wide) {
        if (on && !room) on = false;
        if (wide != null) panelWide = wide;
        if (tab != null && !tab.isEmpty()) panelTab = tab;
        if (on && panel == null) makePanel();
        panelOn = on;
        int w = root.getWidth();
        float d = a.getResources().getDisplayMetrics().density;
        int pw = !on ? 0 : (int) Math.min(w * (panelWide ? .62f : .5f), Math.max(dp(300), panelWide ? w * .55f : dp(340)));
        for (int i = 0; i < root.getChildCount(); i++) {
            View v = root.getChildAt(i);
            if (v == panel) continue;
            ViewGroup.LayoutParams lp0 = v.getLayoutParams();
            if (!(lp0 instanceof FrameLayout.LayoutParams)) continue;
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) lp0;
            Integer base = margins.get(v);
            if (base == null) { base = lp.rightMargin; margins.put(v, base); }
            lp.rightMargin = base + pw;
            v.setLayoutParams(lp);
        }
        if (panel != null) {
            FrameLayout.LayoutParams lp = (FrameLayout.LayoutParams) panel.getLayoutParams();
            lp.width = Math.max(1, pw);
            panel.setLayoutParams(lp);
            panel.setVisibility(on ? View.VISIBLE : View.GONE);
            if (panelReady) show();
            if (!on) {
                InputMethodManager im = (InputMethodManager) a.getSystemService(Context.INPUT_METHOD_SERVICE);
                if (im != null) im.hideSoftInputFromWindow(panel.getWindowToken(), 0);
                a.immersive();
            }
        }
        a.touch();
    }

    void show() {
        try {
            JSONObject m = new JSONObject();
            m.put("on", panelOn);
            m.put("tab", panelTab);
            m.put("wide", panelWide);
            panel.evaluateJavascript("Side.show(" + m + "); if (!window.synced) toMain({ fn: 'hello' });", null);
        } catch (Exception ignored) { }
    }

    void makePanel() {
        panel = new WebView(a);
        panel.setBackgroundColor(0xFF050A18);
        WebSettings s = panel.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        panel.addJavascriptInterface(new PanelHost(), "PanelHost");
        panel.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                MainActivity m = MainActivity.live;
                if (!MainActivity.HOST.equals(u.getHost()) || m == null) return null;
                return m.asset(u.getPath() == null ? "/panel.html" : u.getPath());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) { return true; }

            @Override
            public void onPageFinished(WebView view, String url) {
                panelReady = true;
                show();
            }
        });
        root.addView(panel, new FrameLayout.LayoutParams(1, -1, Gravity.END));
        panel.loadUrl("https://" + MainActivity.HOST + "/panel.html");
    }

    /** The room's page has news for the panel. */
    void toPanel(String json) {
        if (panel != null && panelReady) panel.evaluateJavascript("Panel.got(" + json + ")", null);
    }

    boolean back() {
        if (penOn) { pen(false); return true; }
        if (!panelOn) return false;
        panel(false, null, null);
        return true;
    }

    void destroy() {
        if (panel != null) { panel.destroy(); panel = null; }
    }

    final class PanelHost {
        @JavascriptInterface
        public void toMain(String json) {
            MainActivity m = MainActivity.live;
            if (m != null) m.js("window.Panel && Panel.fromPanel(" + JSONObject.quote(json) + ")");
        }

        @JavascriptInterface
        public void cmd(final String path, final String json) {
            a.runOnUiThread(() -> {
                try {
                    JSONObject q = new JSONObject(json);
                    if ("room/panel".equals(path)) {
                        if (q.has("on")) panel(q.optInt("on") == 1, q.optString("tab", null), q.has("wide") ? q.optInt("wide") == 1 : null);
                    } else if ("room/social".equals(path) && "danmaku".equals(q.optString("kind"))) {
                        danmaku = q.optInt("on", 1) != 0;
                    }
                } catch (Exception ignored) { }
            });
        }
    }
}
