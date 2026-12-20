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
    static final String[] KEYS = { "party", "up", "down", "lol", "love", "wow", "fire", "clap", "cry", "scared", "dead", "mind" };
    static final String[] GLYPHS = { "\uD83C\uDF89", "\uD83D\uDC4D", "\uD83D\uDC4E", "\uD83D\uDE02", "\u2764\uFE0F", "\uD83D\uDE2E", "\uD83D\uDD25", "\uD83D\uDC4F", "\uD83D\uDE2D", "\uD83D\uDE31", "\uD83D\uDC80", "\uD83E\uDD2F" };
    static final String[] RAIL_KEYS = { "party", "up", "lol", "love" };   // on the rail; the rest behind the + button
    LinearLayout more;
    TextView moreBtn;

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
        for (String rk : RAIL_KEYS) {
            final String k = rk;
            View rb = railButton(GLYPHS[java.util.Arrays.asList(KEYS).indexOf(k)], v -> sendReact(k));
            rail.addView(rb);
            loud.add(rb);
        }
        // the other reactions: two columns beside the rail, behind a + that turns into an x
        moreBtn = (TextView) railButton("+", v -> showMore(more.getVisibility() != View.VISIBLE));
        moreBtn.setTextColor(0xFFF4F8FF);
        rail.addView(moreBtn);
        loud.add(moreBtn);
        more = new LinearLayout(a);
        more.setOrientation(LinearLayout.VERTICAL);
        LinearLayout row = null;
        for (String rk : KEYS) {
            if (java.util.Arrays.asList(RAIL_KEYS).contains(rk)) continue;
            final String k = rk;
            if (row == null || row.getChildCount() == 2) { row = new LinearLayout(a); row.setOrientation(LinearLayout.HORIZONTAL); more.addView(row); }
            View mb = railButton(GLYPHS[java.util.Arrays.asList(KEYS).indexOf(k)], v -> sendReact(k));
            ((LinearLayout.LayoutParams) mb.getLayoutParams()).setMargins((int) dp(3), (int) dp(3), (int) dp(3), (int) dp(3));
            row.addView(mb);
        }
        more.setVisibility(View.GONE);
        View sep = new View(a);
        sep.setBackgroundColor(0x33FFFFFF);
        LinearLayout.LayoutParams sl = new LinearLayout.LayoutParams((int) dp(24), 1);
        sl.gravity = Gravity.CENTER_HORIZONTAL;
        sl.setMargins(0, (int) dp(6), 0, (int) dp(6));
        rail.addView(sep, sl);
        loud.add(sep);
        penBtn = (TextView) railButton("\u270E", v -> pen(!penOn));
        penBtn.setTextColor(0xFFF4F8FF);
        rail.addView(penBtn);
        rail.addView(railButton(emoji(0x1F4AC), v -> panel(true, "chat", null)));
        rail.addView(railButton(emoji(0x1F3AE), v -> panel(true, "games", null)));
        buildVoice();
        FrameLayout.LayoutParams rl = new FrameLayout.LayoutParams(-2, -2, Gravity.END | Gravity.CENTER_VERTICAL);
        rl.rightMargin = (int) dp(14);
        draw = new DrawView(a);
        root.addView(draw, new FrameLayout.LayoutParams(-1, -1));   // over the controls' touch area, but it only takes touches while the pen is on
        root.addView(rail, rl);
        FrameLayout.LayoutParams vl = new FrameLayout.LayoutParams(-2, -2, Gravity.START | Gravity.TOP);
        vl.leftMargin = (int) dp(18);
        vl.topMargin = (int) dp(16);
        root.addView(voiceHud, vl);
        voiceHud.setTranslationZ(dp(12));   // above the controls' title bar, so a tap on a name reaches it
        // the mic: bottom left, for a thumb to hold, above the seek bar (the rail on the right is full on a phone)
        FrameLayout.LayoutParams mbl = new FrameLayout.LayoutParams((int) dp(56), (int) dp(56), Gravity.START | Gravity.BOTTOM);
        mbl.leftMargin = (int) dp(18);
        mbl.bottomMargin = (int) dp(124);
        root.addView(micBtn, mbl);
        rail.setVisibility(View.GONE);
        FrameLayout.LayoutParams ml = new FrameLayout.LayoutParams(-2, -2, Gravity.END | Gravity.CENTER_VERTICAL);
        ml.rightMargin = (int) dp(14 + 44 + 10);
        root.addView(more, ml);
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (b - t != ob - ot) fit(); });
    }

    /** The buttons fit between the title and the seek bar, however short the screen. */
    void fit() {
        float d = a.getResources().getDisplayMetrics().density;
        float hdp = root.getHeight() / d;
        if (hdp <= 0) return;
        int size = (int) dp(Math.max(30, Math.min(44, (hdp - 215) / 7.6f)));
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
        for (int i = 0; i < more.getChildCount(); i++) {
            ViewGroup row = (ViewGroup) more.getChildAt(i);
            for (int j = 0; j < row.getChildCount(); j++) {
                TextView c = (TextView) row.getChildAt(j);
                LinearLayout.LayoutParams lp = (LinearLayout.LayoutParams) c.getLayoutParams();
                lp.width = lp.height = size;
                c.setLayoutParams(lp);
                c.setTextSize(TypedValueSp(size * .45f));
            }
        }
        FrameLayout.LayoutParams ml = (FrameLayout.LayoutParams) more.getLayoutParams();
        ml.bottomMargin = (int) dp(34);
        ml.rightMargin = (int) dp(14) + size + (int) dp(10);
        more.setLayoutParams(ml);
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

    /** The other reactions, popping in one after another; the + turns into an x. */
    void showMore(boolean on) {
        if (more == null || (more.getVisibility() == View.VISIBLE) == on) return;
        more.setVisibility(on ? View.VISIBLE : View.GONE);
        moreBtn.animate().rotation(on ? 45 : 0).setDuration(200).start();
        if (!on) return;
        int n = 0;
        for (int i = 0; i < more.getChildCount(); i++) {
            ViewGroup row = (ViewGroup) more.getChildAt(i);
            for (int j = 0; j < row.getChildCount(); j++) {
                View c = row.getChildAt(j);
                c.setScaleX(0); c.setScaleY(0);
                c.animate().scaleX(1).scaleY(1).setStartDelay(30L * n++).setDuration(260).setInterpolator(new android.view.animation.OvershootInterpolator(2f)).start();
            }
        }
    }

    /** The room's quiet mode: no reaction buttons, and nothing plays. The page says, and it outlives one player. */
    static volatile boolean quiet;
    final ArrayList<View> loud = new ArrayList<>();   // what quiet mode hides on the rail

    void showQuiet() {
        for (View v : loud) v.setVisibility(quiet ? View.GONE : View.VISIBLE);
        if (quiet) { showMore(false); fx.clear(); }
    }

    /** The player switched video: the buttons only in a room. */
    void room(boolean on) {
        room = on;
        rail.setVisibility(on ? View.VISIBLE : View.GONE);
        rail.setAlpha(a.shown ? 1 : 0);
        showQuiet();
        drawVoice();
        if (!on) { panel(false, null, null); dm.removeAllViews(); fx.clear(); pen(false); draw.clear(); showMore(false); }
    }

    void controls(boolean show) {
        if (!room) return;
        rail.animate().cancel();
        if (show) rail.setVisibility(View.VISIBLE);
        if (!show && penOn) return;   // the pen button stays, to stop drawing
        if (!show) showMore(false);
        if (voiceHud != null) voiceHud.animate().translationY(show ? dp(64) : 0).setDuration(show ? 220 : 450).start();   // (drawVoice sets it too)
        rail.animate().alpha(show ? 1 : 0).setDuration(show ? 220 : 450).withEndAction(() -> { if (!a.shown && room) rail.setVisibility(View.INVISIBLE); }).start();
    }

    void sendReact(String what) {
        long now = SystemClock.uptimeMillis();
        if (now - lastReact < 350) return;
        lastReact = now;
        MainActivity m = MainActivity.live;
        if (m != null) m.js("Side.react(" + JSONObject.quote(what) + ")");
    }

    // ------------------------------------------------------------------ voice chat: who's talking, top left; hold the mic to talk

    /** From the page: who's in voice (one line each: name, colour, talking, muted, you; tabs between), and whether it's an open mic. */
    static volatile String voiceList = "";
    static volatile boolean voiceHudOn = true;   // the list over the video, shown or not (the mic button stays either way)
    static volatile boolean talkOpen;
    LinearLayout voiceHud;
    TextView micBtn;
    boolean talkHeld;
    final HashMap<String, VoiceRow> voiceRows = new HashMap<>();

    final class VoiceRow {
        LinearLayout el; GradientDrawable av; TextView name; MicOff muted; boolean talking, shown;
        String id = "";      // the person (from the page; "" from an older one)
        int vol = 100;       // how loud they are for you, 0-100
        boolean off, me;     // you muted them; it's you
    }

    void buildVoice() {
        voiceHud = new LinearLayout(a);
        voiceHud.setOrientation(LinearLayout.VERTICAL);
        voiceHud.setVisibility(View.GONE);
        micBtn = (TextView) railButton(emoji(0x1F399), v -> { if (talkOpen) js("Voice.on ? Voice.setMuted(!Voice.muted) : Voice.start()"); });
        micBtn.setOnTouchListener((v, e) -> {
            if (talkOpen) return false;   // a tap mutes
            int act = e.getActionMasked();
            if (act == MotionEvent.ACTION_DOWN) { a.touch(); talk(true); v.animate().scaleX(1.12f).scaleY(1.12f).setDuration(120).start(); }
            else if (act == MotionEvent.ACTION_UP || act == MotionEvent.ACTION_CANCEL) { talk(false); v.animate().scaleX(1).scaleY(1).setDuration(160).start(); }
            return true;
        });
        micBtn.setVisibility(View.GONE);
        micBtn.setContentDescription("Hold to talk");
        micBtn.setTextSize(22);
    }

    void js(String code) { MainActivity m = MainActivity.live; if (m != null) m.js(code); }

    void talk(boolean on) {
        if (on == talkHeld) return;
        talkHeld = on;
        js("Voice.ptt(" + on + ")");
        GradientDrawable bg = (GradientDrawable) micBtn.getBackground();
        bg.setColor(on ? 0xFF2FB866 : 0x99060C1E);
        bg.setStroke((int) Math.max(1, dp(1)), on ? 0xFF43D17A : 0x33FFFFFF);
    }

    /** The rows appear, light up and go, without redrawing the rest. */
    void drawVoice() {
        if (voiceHud == null) return;
        java.util.HashSet<String> seen = new java.util.HashSet<>();
        int at = 0;
        boolean in = false, myMuted = false;
        for (String ln : (voiceList == null ? "" : voiceList).split("\n")) {
            String[] f = ln.split("\t", -1);
            if (f.length < 5 || f[0].isEmpty()) continue;
            boolean talking = "1".equals(f[2]), muted = "1".equals(f[3]), me = "1".equals(f[4]);
            String pid = f.length >= 8 ? f[5] : "";
            int vol = 100;
            if (f.length >= 8) try { vol = Math.max(0, Math.min(100, Integer.parseInt(f[6]))); } catch (NumberFormatException ignored) { }
            boolean off = f.length >= 8 && "1".equals(f[7]);
            if (me) { in = true; myMuted = muted; }
            String key = f[0] + "\u0001" + f[1];
            if (!seen.add(key)) continue;
            VoiceRow r = voiceRows.get(key);
            if (r == null) { r = voiceRow(f[0], f[1]); voiceRows.put(key, r); r.el.setAlpha(0); }
            int i = voiceHud.indexOfChild(r.el);
            if (i != at) { if (i >= 0) voiceHud.removeViewAt(i); voiceHud.addView(r.el, at); }
            at++;
            r.id = pid;
            r.me = me;
            if (pvRow != r || !pvDrag) { r.vol = vol; r.off = off; }
            r.el.setClickable(!me && !pid.isEmpty());
            if (pvRow == r) showVolume();
            r.muted.setVisibility(muted ? View.VISIBLE : View.GONE);
            if (!r.shown || r.talking != talking) {
                r.shown = true;
                r.talking = talking;
                r.el.animate().alpha(talking ? 1 : .62f).setDuration(talking ? 90 : 260).start();
                r.av.setStroke(talking ? (int) dp(2.5f) : 0, 0xFF43D17A);
                r.name.setTextColor(talking ? 0xFFFFFFFF : 0xFFDCDEE4);
            }
        }
        for (String key : new ArrayList<>(voiceRows.keySet())) {
            if (seen.contains(key)) continue;
            if (pvRow == voiceRows.get(key)) closeVolume();
            voiceHud.removeView(voiceRows.get(key).el);
            voiceRows.remove(key);
        }
        voiceHud.setVisibility(room && voiceHudOn && voiceHud.getChildCount() > 0 ? View.VISIBLE : View.GONE);
        if (!voiceHudOn) closeVolume();
        voiceHud.setTranslationY(a.shown ? dp(64) : 0);   // below the title while the controls show
        micBtn.setVisibility(room && in ? View.VISIBLE : View.GONE);
        micBtn.setText(talkOpen && myMuted ? emoji(0x1F507) : emoji(0x1F399));
        if (talkOpen && talkHeld) talk(false);
    }

    VoiceRow voiceRow(String name, String color) {
        VoiceRow r = new VoiceRow();
        int c = 0xFF8FD3FF;
        try { c = Color.parseColor(color); } catch (Exception ignored) { }
        FrameLayout av = new FrameLayout(a);
        TextView letter = new TextView(a);
        String t = name.trim();
        letter.setText(t.isEmpty() ? "?" : t.substring(0, 1).toUpperCase());
        letter.setTextColor(0xFF061026);
        letter.setTextSize(14);
        letter.setTypeface(Typeface.DEFAULT_BOLD);
        letter.setGravity(Gravity.CENTER);
        r.av = new GradientDrawable();
        r.av.setShape(GradientDrawable.OVAL);
        r.av.setColor(c);
        letter.setBackground(r.av);
        av.addView(letter, new FrameLayout.LayoutParams((int) dp(32), (int) dp(32)));
        r.muted = new MicOff(a);
        FrameLayout.LayoutParams ml = new FrameLayout.LayoutParams((int) dp(15), (int) dp(15), Gravity.END | Gravity.BOTTOM);
        av.addView(r.muted, ml);
        r.muted.setVisibility(View.GONE);
        r.name = new TextView(a);
        r.name.setText(name);
        r.name.setTextSize(13);
        r.name.setTypeface(Typeface.DEFAULT_BOLD);
        r.name.setTextColor(0xFFDCDEE4);
        r.name.setSingleLine(true);
        r.name.setMaxWidth((int) dp(180));
        r.name.setEllipsize(android.text.TextUtils.TruncateAt.END);
        GradientDrawable pill = new GradientDrawable();
        pill.setColor(0xB812141C);
        pill.setCornerRadius(dp(4));
        r.name.setBackground(pill);
        r.name.setPadding((int) dp(7), (int) dp(2), (int) dp(8), (int) dp(3));
        r.el = new LinearLayout(a);
        r.el.setOrientation(LinearLayout.HORIZONTAL);
        r.el.setGravity(Gravity.CENTER_VERTICAL);
        r.el.addView(av, new LinearLayout.LayoutParams((int) dp(34), (int) dp(34)));
        LinearLayout.LayoutParams nl = new LinearLayout.LayoutParams(-2, -2);
        nl.leftMargin = (int) dp(8);
        r.el.addView(r.name, nl);
        r.el.setPadding(0, 0, 0, (int) dp(6));
        final VoiceRow row = r;
        r.el.setOnClickListener(v -> {   // someone else: their volume, just for you
            if (row.me || row.id.isEmpty()) return;
            a.touch();
            if (pvRow == row) closeVolume(); else openVolume(row);
        });
        return r;
    }

    // ------------------------------------------------------------------ someone's volume, next to their name

    VoiceRow pvRow;
    LinearLayout pvBox;
    TextView pvMute, pvText;
    android.widget.SeekBar pvBar;
    boolean pvDrag;
    final Runnable pvClose = () -> { if (!pvDrag) closeVolume(); };

    void openVolume(VoiceRow r) {
        closeVolume();
        pvRow = r;
        pvBox = new LinearLayout(a);
        pvBox.setOrientation(LinearLayout.HORIZONTAL);
        pvBox.setGravity(Gravity.CENTER_VERTICAL);
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(0xE612141C);
        bg.setCornerRadius(dp(22));
        pvBox.setBackground(bg);
        pvBox.setPadding((int) dp(6), (int) dp(4), (int) dp(10), (int) dp(4));
        pvBox.setClickable(true);   // touches here aren't the video's
        pvMute = new TextView(a);
        pvMute.setTextSize(18);
        pvMute.setGravity(Gravity.CENTER);
        pvMute.setOnClickListener(v -> { r.off = !r.off; showVolume(); sendVolume(true); });
        pvBox.addView(pvMute, new LinearLayout.LayoutParams((int) dp(40), (int) dp(40)));
        pvBar = new android.widget.SeekBar(a);
        pvBar.setMax(20);   // steps of 5 %
        pvBar.setProgressTintList(android.content.res.ColorStateList.valueOf(a.accent));
        pvBar.setProgressBackgroundTintList(android.content.res.ColorStateList.valueOf(0x55FFFFFF));
        pvBar.setThumbTintList(android.content.res.ColorStateList.valueOf(0xFFFFFFFF));
        pvBar.setOnSeekBarChangeListener(new android.widget.SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(android.widget.SeekBar b, int p, boolean user) {
                if (!user || pvRow == null) return;
                pvRow.vol = p * 5;
                pvRow.off = false;
                showVolume();
                sendVolume(false);
            }
            @Override public void onStartTrackingTouch(android.widget.SeekBar b) { pvDrag = true; a.touch(); }
            @Override public void onStopTrackingTouch(android.widget.SeekBar b) { pvDrag = false; sendVolume(true); }
        });
        pvBox.addView(pvBar, new LinearLayout.LayoutParams((int) dp(170), -2));
        pvText = new TextView(a);
        pvText.setTextSize(13);
        pvText.setTextColor(0xFFDCDEE4);
        pvText.setMinWidth((int) dp(50));
        pvBox.addView(pvText);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.START);
        root.addView(pvBox, lp);
        pvBox.setTranslationZ(dp(14));
        int[] rl = new int[2], el = new int[2];
        root.getLocationOnScreen(rl);
        r.el.getLocationOnScreen(el);
        pvBox.setTranslationX(el[0] - rl[0] + r.el.getWidth() + dp(8));
        pvBox.setTranslationY(el[1] - rl[1] - dp(6));
        pvBox.setAlpha(0);
        pvBox.animate().alpha(1).setDuration(140).start();
        showVolume();
        keepVolume();
    }

    void showVolume() {
        if (pvBox == null || pvRow == null) return;
        VoiceRow r = pvRow;
        pvMute.setText(emoji(r.off || r.vol == 0 ? 0x1F507 : 0x1F50A));
        pvMute.setContentDescription(r.off ? "Unmute " + r.name.getText() : "Mute " + r.name.getText() + ", just for you");
        if (!pvDrag) pvBar.setProgress(r.vol / 5);
        pvBar.setAlpha(r.off ? .4f : 1);
        pvText.setText(r.off ? "Muted" : r.vol + "%");
    }

    void sendVolume(boolean save) {
        if (pvRow == null) return;
        keepVolume();
        js("Voice.playerVolume(" + JSONObject.quote(pvRow.id) + "," + (pvRow.vol / 100.0) + "," + pvRow.off + "," + save + ")");
    }

    /** It closes by itself a few seconds after the last touch. */
    void keepVolume() {
        if (pvBox == null) return;
        pvBox.removeCallbacks(pvClose);
        pvBox.postDelayed(pvClose, 5000);
    }

    void closeVolume() {
        pvRow = null;
        pvDrag = false;
        if (pvBox == null) return;
        final LinearLayout b = pvBox;
        pvBox = null;
        b.removeCallbacks(pvClose);
        b.animate().alpha(0).setDuration(160).withEndAction(() -> root.removeView(b)).start();
    }

    /** A small crossed-out mic, for someone muted. */
    final class MicOff extends View {
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        MicOff(Context c) { super(c); }
        @Override protected void onDraw(Canvas cv) {
            float w = getWidth(), h = getHeight();
            p.setStyle(Paint.Style.FILL);
            p.setColor(0xFF12141C);
            cv.drawCircle(w / 2, h / 2, w / 2, p);
            p.setStyle(Paint.Style.STROKE);
            p.setStrokeWidth(w * .1f);
            p.setStrokeCap(Paint.Cap.ROUND);
            p.setColor(0xFFFF6B6B);
            cv.drawRoundRect(new RectF(w * .4f, h * .22f, w * .6f, h * .58f), w * .1f, w * .1f, p);
            cv.drawArc(new RectF(w * .3f, h * .35f, w * .7f, h * .7f), 0, 180, false, p);
            cv.drawLine(w * .5f, h * .7f, w * .5f, h * .8f, p);
            cv.drawLine(w * .25f, h * .25f, w * .75f, h * .78f, p);
        }
    }

    /** From the room (or you): a chat line flies across, a reaction plays. */
    void social(String kind, String name, String text, String what, boolean mine, String color) {
        if ("voice".equals(kind) || "talkmode".equals(kind) || "voicehud".equals(kind)) { drawVoice(); return; }
        if ("quiet".equals(kind)) { showQuiet(); return; }
        if (!room) return;
        if ("chat".equals(kind)) { if (danmaku) fly(name, text, mine, color); }
        else if ("react".equals(kind)) { if (!quiet) react(what, name, color); }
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
        if (on && penColor == 0) {
            int mine = parse(myColor, PEN_COLORS[5]);
            int pick = PEN_COLORS[5];
            for (int c : PEN_COLORS) if (c == mine) pick = c;
            setPenColor(pick);
        }
        if (!on) setEraser(false);
        if (on) a.osd("Pen on: draw on the picture, everyone sees it. Tap the pen again to stop.", 3000);
    }

    /** The colours, the eraser and "erase everything", beside the buttons while the pen is on (everyone can erase anything). */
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

    /** Wipes every line, everyone's (anyone in the room can). */
    void clearAll() {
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
            else { eraseAt(x, y, "me", true); ring = true; rx = x; ry = y; }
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
            if ("clear".equals(mode)) { endMine(); clear(); return; }
            if ("erase".equals(mode)) {
                RectF r = picture();
                String[] n = f[3].isEmpty() ? new String[0] : f[3].split(",");
                for (int i = 0; i + 1 < n.length; i += 2) {
                    try { eraseAt(r.left + Integer.parseInt(n[i]) / 1000f * r.width(), r.top + Integer.parseInt(n[i + 1]) / 1000f * r.height(), by, true); } catch (NumberFormatException e) { }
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

    // ------------------------------------------------------------------ reactions: each its own little show (as on the PC)

    void react(String what, String name, String color) {
        if (java.util.Arrays.asList(KEYS).indexOf(what) < 0) return;
        fx.play(what, name, parse(color, 0xFF8FD3FF));
    }

    interface Step { void go(Bit b, float dt); }

    static final class Bit {
        int type;   // 0 paper, 1 glyph, 2 dot, 3 ring, 4 ray, 5 dark edges, 6 name tag
        String glyph, label;
        int color;
        float x, y, vx, vy, rot, vr, age, life, size, w, h, phase, x0, y0, mark, sx = 1, sy = 1, alpha;
        Bit lead;
        Step step;
    }

    final class FxView extends View {
        final ArrayList<Bit> bits = new ArrayList<>();
        final ArrayList<Bit> born = new ArrayList<>();   // added while drawing: joins on the next frame
        final Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Paint tp = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF r = new RectF();
        long last;
        float k = 1;
        final int[] paper = { 0xFFFF6F61, 0xFFFFC845, 0xFF2ED3B7, 0xFF8FD3FF, 0xFF9D8BFF, 0xFFFF8FD0, 0xFFB6F06B, 0xFFFFFFFF };
        final int[] flame = { 0xFFFFD84A, 0xFFFF9A2E, 0xFFFF5E3A };
        static final int TEAR = 0xFF7CC8FF, GOLD = 0xFFFFD24A;

        FxView(Context c) { super(c); tp.setTextAlign(Paint.Align.CENTER); }

        void clear() { bits.clear(); born.clear(); invalidate(); }

        float rnd() { return rnd.nextFloat(); }
        float popE(float t) { t = Math.max(0, Math.min(1, t)); float u = t - 1; return 1 + 2.70158f * u * u * u + 1.70158f * u * u; }
        float elastic(float t) { if (t <= 0) return 0; if (t >= 1) return 1; return (float) (Math.pow(2, -10 * t) * Math.sin((t * 10 - .75) * (2 * Math.PI / 3)) + 1); }
        float fade(Bit b, float fin, float fout) { return Math.max(0, Math.min(1, Math.min(b.age / fin, (b.life - b.age) / fout))); }

        Bit add(int type, float x, float y, float size, float life, float delay, Step step) {
            Bit b = new Bit();
            b.type = type; b.x = b.x0 = x; b.y = b.y0 = y; b.size = b.w = b.h = size; b.life = life; b.age = -delay; b.phase = rnd() * 6; b.step = step;
            born.add(b);
            return b;
        }
        Bit pic(String key, float size, float x, float y, float life, float delay, Step step) {
            Bit b = add(1, x, y, size, life, delay, step);
            b.glyph = GLYPHS[java.util.Arrays.asList(KEYS).indexOf(key)];
            return b;
        }
        Bit dot(int color, float w, float h, float x, float y, float life, float delay, Step step) { Bit b = add(2, x, y, w, life, delay, step); b.h = h; b.color = color; return b; }
        Bit ring(int color, float size, float thick, float x, float y, float life, float delay, Step step) { Bit b = add(3, x, y, size, life, delay, step); b.h = thick; b.color = color; return b; }
        Bit ray(int color, float len, float thick, float x, float y, float angle, float life, float delay, Step step) {
            Bit b = add(4, x, y, len, life, delay, step); b.h = thick; b.color = color; b.phase = angle; b.rot = (float) Math.toDegrees(angle); return b;
        }
        void tag(String name, int color, Bit lead, float x, float y, float life, float delay) {
            if (name == null || name.isEmpty()) return;
            Bit b = add(6, x, y, 0, lead != null ? lead.life - lead.age + .5f : life, lead != null ? -Math.min(0, lead.age) : delay, null);
            b.label = name; b.color = color; b.lead = lead;
            b.step = (d, dt) -> {
                Bit l = d.lead;
                if (l != null && l.age < l.life) { d.x = l.x; d.y = l.y + l.size * .5f * Math.max(.6f, Math.abs(l.sy)) + 14 * k; d.alpha = l.alpha; }
                else if (l != null) d.alpha = Math.max(0, (d.life - d.age) / .5f);
                else { d.y = d.y0 - d.age * 14 * k; d.alpha = fade(d, .15f, .6f); }
            };
        }

        void play(String what, String name, int color) {
            float w = getWidth(), h = getHeight();
            if (w < 50 || h < 50) return;
            k = Math.max(.6f, h / 800f);
            float rx = w - 190 * Math.min(1.4f, k) - (panelOn ? 0 : dp(30));
            switch (what) {
                case "party": party(w, h, name, color); break;
                case "up": up(h, rx, name, color); break;
                case "down": down(h, rx, name, color); break;
                case "lol": lol(w, h, name, color); break;
                case "love": love(h, rx, name, color); break;
                case "wow": wow(h, rx, name, color); break;
                case "fire": fire(w, h, name, color); break;
                case "clap": clap(h, rx, name, color); break;
                case "cry": cry(h, rx, name, color); break;
                case "scared": scared(w, h, rx, name, color); break;
                case "dead": dead(h, rx, name, color); break;
                case "mind": mind(h, rx, name, color); break;
            }
            last = 0;
            postInvalidateOnAnimation();
        }

        final Step floatUp = (d, dt) -> {
            d.y += d.vy * dt; d.vy *= Math.pow(.72, dt);
            d.x = (float) (d.x0 + Math.sin(d.age * 2.6 + d.phase) * 22 * k);
            d.sx = d.sy = d.age < .28f ? popE(d.age / .28f) : (float) (1 + .06 * Math.sin(d.age * 7));
            d.rot = (float) (Math.sin(d.age * 4 + d.phase) * 8);
            d.alpha = fade(d, .12f, .7f);
        };

        void party(float w, float h, String name, int color) {
            for (int side = 0; side < 2; side++)
                for (int i = 0; i < 80; i++) {
                    double th = Math.toRadians(8 + rnd() * 34);
                    float sp = (950 + rnd() * 650) * k, dir = side == 0 ? 1 : -1, pw = (6 + rnd() * 6) * k;
                    Bit b = add(0, side == 0 ? -10 : w + 10, h + 10, pw, 3.6f + rnd() * 1.4f, 0, null);
                    b.h = rnd.nextInt(4) == 0 ? pw : (10 + rnd() * 8) * k;
                    b.vx = (float) (dir * Math.sin(th) * sp); b.vy = (float) (-Math.cos(th) * sp);
                    b.rot = rnd.nextInt(360); b.vr = (rnd() - .5f) * 900; b.color = paper[rnd.nextInt(paper.length)];
                }
            for (int i = 0; i < 3; i++) {
                Bit b = pic("party", (54 + rnd() * 20) * k, w * (.3f + .2f * i), h - 30 * k, 3.1f + rnd() * .5f, i * .12f, floatUp);
                b.vy = -(280 + rnd() * 110) * k;
                if (i == 1) tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void up(float h, float rx, String name, int color) {
            float cx = rx - 40 * k, cy = h * .52f, size = 150 * k;
            Bit m = pic("up", size, cx, cy, 2.7f, 0, (d, dt) -> {
                float t = d.age;
                if (t < .22f) { float u = t / .22f; d.sx = d.sy = 2.6f - 1.6f * u * u; d.alpha = u; }
                else if (t < .5f) { float u = (t - .22f) / .28f, sq = (float) (Math.sin(u * Math.PI) * (1 - u)); d.sx = 1 + .28f * sq; d.sy = 1 - .22f * sq; d.alpha = 1; }
                else { d.sx = d.sy = 1; d.rot = (float) (-14 * Math.sin((t - .5) * 9) * Math.exp(-(t - .5) * 3)); }
                if (t > 1.9f) { d.y = d.y0 - (t - 1.9f) * (t - 1.9f) * 300 * k; d.alpha = Math.max(0, (d.life - t) / .8f); }
            });
            tag(name, color, m, 0, 0, 0, 0);
            ring(GOLD, size * .9f, 5 * k, cx, cy, .7f, .2f, (d, dt) -> { float u = d.age / d.life; d.sx = d.sy = .6f + 1.6f * u; d.alpha = 1 - u; });
            for (int i = 0; i < 12; i++)
                ray(0xFFFFE07A, 26 * k, 4 * k, cx, cy, (float) (i * Math.PI / 6 + .26), .55f, .2f, (d, dt) -> {
                    float u = d.age / d.life, rr = (70 + 100 * u) * k;
                    d.x = (float) (d.x0 + Math.cos(d.phase) * rr); d.y = (float) (d.y0 + Math.sin(d.phase) * rr); d.sx = 1 - .6f * u; d.alpha = 1 - u;
                });
            for (int i = 0; i < 4; i++) {
                double a2 = -2.6 + i * .95 + rnd() * .3; float rr = (130 + rnd() * 40) * k;
                pic("up", 46 * k, (float) (cx + Math.cos(a2) * rr), (float) (cy + Math.sin(a2) * rr), 1.8f, .35f + i * .1f, (d, dt) -> {
                    d.sx = d.sy = popE(d.age / .3f); d.y -= 40 * k * dt; d.rot = (float) (Math.sin(d.age * 6 + d.phase) * 10); d.alpha = fade(d, .05f, .5f);
                });
            }
        }

        void down(float h, float rx, String name, int color) {
            final float floor = h * .86f;
            for (int i = 0; i < 5; i++) {
                Bit b = pic("down", (54 + rnd() * 22) * k, rx + 60 * k - rnd() * 280 * k, -70 * k, 3.4f, i * .16f, (d, dt) -> {
                    if (d.age < 2.5f) {
                        d.vy += 2300 * k * dt; d.y += d.vy * dt; d.x += d.vx * dt;
                        float bottom = floor - d.size / 2;
                        if (d.y > bottom && d.vy > 0) { d.y = bottom; d.vy = Math.abs(d.vy) < 160 * k ? 0 : -d.vy * .42f; d.vx *= .6f; d.mark = d.age; }
                        float since = d.age - d.mark, sq = d.mark > 0 && since < .25f ? (float) (Math.sin(since / .25 * Math.PI) * (1 - since / .25) * .35) : 0;
                        d.sx = 1 + sq; d.sy = 1 - sq;
                        d.rot += d.vr * dt; d.vr *= Math.pow(.3, dt);
                    } else { d.y += 110 * k * dt; d.sx = d.sy = 1; }
                    d.alpha = Math.min(Math.min(1, d.age / .05f), (d.life - d.age) / .8f);
                });
                b.vx = (rnd() - .5f) * 80 * k; b.vr = (rnd() - .5f) * 220;
                if (i == 0) tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void lol(float w, float h, String name, int color) {
            for (int i = 0; i < 6; i++) {
                float size = (50 + rnd() * 24) * k;
                Bit b = pic("lol", size, w + size, h * .8f - rnd() * h * .25f, 3.6f, i * .14f, (d, dt) -> {
                    d.x -= d.vx * dt; d.vx *= Math.pow(.5, dt);
                    d.rot = (float) Math.toDegrees(-(d.x0 - d.x) / (d.size / 2));
                    d.y = (float) (d.y0 - Math.abs(Math.sin(d.age * 7 + d.phase)) * 22 * k);
                    d.alpha = Math.min(Math.min(1, d.age / .05f), (d.life - d.age) / .6f);
                    d.mark -= dt;
                    if (d.mark <= 0 && d.life - d.age > .8f) {
                        d.mark = .06f;
                        float s = rnd.nextBoolean() ? -1 : 1;
                        tear(d.x + s * d.size * .38f, d.y - d.size * .05f, s * (150 + rnd() * 160) * k, -(220 + rnd() * 200) * k, .9f);
                    }
                });
                b.vx = (420 + rnd() * 220) * k;
                if (i == 0) tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void tear(float x, float y, float vx, float vy, float life) {
            Bit t = dot(TEAR, 7 * k, 11 * k, x, y, life, 0, (d, dt) -> {
                d.vy += 1400 * k * dt; d.x += d.vx * dt; d.y += d.vy * dt;
                d.rot = (float) Math.toDegrees(Math.atan2(d.vy, d.vx)) - 90;
                d.alpha = Math.min(1, (d.life - d.age) / .3f) * .9f;
            });
            t.vx = vx; t.vy = vy;
        }

        void love(float h, float rx, String name, int color) {
            for (int i = 0; i < 9; i++) {
                Bit b = pic("love", (40 + rnd() * 26) * k, rx + 20 * k - rnd() * 160 * k, h - 20 * k, 2.3f + rnd() * .8f, i * .13f, (d, dt) -> {
                    d.y += d.vy * dt; d.vy *= Math.pow(.8, dt);
                    d.x = (float) (d.x0 + Math.sin(d.age * 3 + d.phase) * 34 * k);
                    float beat = (d.age * 1.6f) % 1;
                    float pulse = beat < .12f ? (float) Math.sin(beat / .12 * Math.PI) * .22f : beat > .2f && beat < .32f ? (float) Math.sin((beat - .2) / .12 * Math.PI) * .14f : 0;
                    float s = (d.age < .25f ? popE(d.age / .25f) : 1) + pulse, left = d.life - d.age;
                    d.alpha = Math.min(1, d.age / .1f);
                    if (left < .25f) {
                        if (d.mark == 0) {
                            d.mark = 1;
                            for (int j = 0; j < 6; j++) {
                                double a2 = j * Math.PI / 3 + rnd() * .5; float v = (180 + rnd() * 120) * k;
                                Bit m = pic("love", 16 * k, d.x, d.y, .7f, 0, (e, et) -> {
                                    e.x += e.vx * et; e.y += e.vy * et; e.vx *= Math.pow(.08, et); e.vy *= Math.pow(.08, et); e.sx = e.sy = popE(e.age / .15f); e.alpha = fade(e, .05f, .4f);
                                });
                                m.vx = (float) (Math.cos(a2) * v); m.vy = (float) (Math.sin(a2) * v);
                            }
                        }
                        s *= 1 + (.25f - left) * 2.4f; d.alpha = left / .25f;
                    }
                    d.sx = d.sy = s; d.rot = (float) (Math.sin(d.age * 2 + d.phase) * 10);
                });
                b.vy = -(300 + rnd() * 120) * k;
                if (i == 0) tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void wow(float h, float rx, String name, int color) {
            float cx = rx - 60 * k, cy = h * .48f, size = 170 * k;
            Bit m = pic("wow", size, cx, cy, 2.5f, 0, (d, dt) -> {
                float t = d.age, s = t < .5f ? elastic(t / .5f) : 1;
                float jaw = t > .5f && t < 1.9f ? (float) (.07 * Math.sin((t - .5) * 16) * Math.exp(-(t - .5) * 2.2)) : 0;
                if (t > 1.9f) s = 1 - (t - 1.9f) / .6f * .7f;
                d.sx = s * (1 - jaw); d.sy = s * (1 + jaw * 2);
                d.alpha = t > 1.9f ? Math.max(0, (d.life - t) / .6f) : Math.min(1, t / .08f);
            });
            tag(name, color, m, 0, 0, 0, 0);
            for (int i = 0; i < 3; i++)
                ring(0xFFFFFFFF, size * .8f, 4 * k, cx, cy, 1f, .15f + i * .2f, (d, dt) -> { float u = d.age / d.life; d.sx = d.sy = .7f + 2.2f * u; d.alpha = (1 - u) * .85f; });
            for (int i = 0; i < 8; i++) {
                double a2 = i * Math.PI / 4 + .4; float rr = size * (.75f + rnd() * .2f);
                dot(GOLD, 9 * k, 9 * k, (float) (cx + Math.cos(a2) * rr), (float) (cy + Math.sin(a2) * rr), .8f, .35f + rnd() * .3f, (d, dt) -> {
                    float u = d.age / d.life; d.sx = d.sy = (float) Math.sin(u * Math.PI) * 1.4f; d.alpha = 1;
                });
            }
        }

        void fire(float w, float h, String name, int color) {
            int n = (int) Math.max(6, Math.min(14, w / (90 * k)));
            for (int i = 0; i < n; i++) {
                float size = (64 + rnd() * 32) * k, x = (i + .5f) * w / n + (rnd() - .5f) * 30 * k;
                pic("fire", size, x, h + size * .25f, 3f + rnd() * .5f, rnd() * .25f, (d, dt) -> {
                    float t = d.age, upv = t < .4f ? popE(t / .4f) : 1, dn = d.life - t < .7f ? (d.life - t) / .7f : 1;
                    d.y = d.y0 - d.size * .6f * upv * dn;
                    d.sx = (float) (1 + .08 * Math.sin(t * 23 + d.phase)); d.sy = (float) (1 + .13 * Math.sin(t * 17 + d.phase * 2));
                    d.rot = (float) (Math.sin(t * 11 + d.phase) * 5);
                    d.alpha = Math.min(1, t / .15f) * Math.min(1, dn * 1.4f);
                    d.mark -= dt;
                    if (d.mark <= 0 && dn == 1) { d.mark = .08f + rnd() * .12f; ember(d.x + (rnd() - .5f) * d.size * .5f, d.y - d.size * .3f); }
                });
            }
            tag(name, color, null, w / 2, h - 150 * k, 2.8f, .2f);
        }

        void ember(float x, float y) {
            float s = (4 + rnd() * 4) * k;
            dot(flame[rnd.nextInt(flame.length)], s, s, x, y, 1.1f + rnd() * .7f, 0, (d, dt) -> {
                d.y -= (120 + d.phase * 25) * k * dt; d.x = (float) (d.x0 + Math.sin(d.age * 6 + d.phase) * 14 * k); d.alpha = Math.min(1, (d.life - d.age) / .5f);
            });
        }

        void clap(float h, float rx, String name, int color) {
            for (int i = 0; i < 7; i++) {
                Bit b = pic("clap", (48 + rnd() * 20) * k, rx + 40 * k - rnd() * 250 * k, h * .35f + rnd() * h * .4f, 2.6f + rnd() * .5f, i * .1f, (d, dt) -> {
                    float t = d.age, beat = ((t + d.phase) * 3.2f) % 1, hit = beat < .18f ? (float) Math.sin(beat / .18 * Math.PI) : 0, s = t < .25f ? popE(t / .25f) : 1;
                    d.sx = s * (1 - .2f * hit); d.sy = s * (1 + .1f * hit);
                    d.y -= 18 * k * dt;
                    d.alpha = fade(d, .08f, .5f);
                    if (beat < d.mark && t > .25f && d.life - t > .4f) sparks(d.x, d.y - d.size * .45f);
                    d.mark = beat;
                });
                b.mark = 1;
                if (i == 0) tag(name, color, b, 0, 0, 0, 0);
            }
        }

        void sparks(float x, float y) {
            for (int j = -1; j <= 1; j++)
                ray(0xFFFFFFFF, 12 * k, 3 * k, x, y, (float) (-Math.PI / 2 + j * .7), .28f, 0, (d, dt) -> {
                    float u = d.age / d.life, rr = (8 + 26 * u) * k;
                    d.x = (float) (d.x0 + Math.cos(d.phase) * rr); d.y = (float) (d.y0 + Math.sin(d.phase) * rr); d.alpha = 1 - u;
                });
        }

        void cry(float h, float rx, String name, int color) {
            float size = 120 * k;
            Bit m = pic("cry", size, rx - 50 * k, h * .3f, 3.4f, 0, (d, dt) -> {
                d.sx = d.sy = d.age < .3f ? popE(d.age / .3f) : (float) (1 + .04 * Math.sin(d.age * 18));
                d.y = (float) (d.y0 + Math.sin(d.age * 2.2) * 8 * k); d.rot = (float) (Math.sin(d.age * 9) * 3);
                d.alpha = fade(d, .1f, .6f);
                d.mark -= dt;
                if (d.mark <= 0 && d.age > .3f && d.life - d.age > .7f) {
                    d.mark = .035f;
                    for (int s = -1; s <= 1; s += 2) tear(d.x + s * d.size * .27f, d.y + d.size * .02f, s * (60 + rnd() * 110) * k, -(60 + rnd() * 120) * k, 1.3f);
                }
            });
            tag(name, color, m, 0, 0, 0, 0);
            for (int i = 0; i < 2; i++)
                pic("cry", 54 * k, rx - 50 * k + (i == 0 ? -170 : 120) * k, h * .55f, 3f, .4f + i * .2f, (d, dt) -> {
                    d.y = d.y0 + d.age * 40 * k; d.x = (float) (d.x0 + Math.sin(d.age * 2 + d.phase) * 10 * k); d.sx = d.sy = popE(d.age / .3f); d.rot = (float) (Math.sin(d.age * 8) * 6);
                    d.alpha = fade(d, .1f, .7f);
                });
        }

        void scared(float w, float h, float rx, String name, int color) {
            add(5, w / 2, h / 2, w, 2.8f, 0, (d, dt) -> d.alpha = Math.min(Math.min(1, d.age / .35f), (d.life - d.age) / .8f) * .85f).h = h;
            Bit lead = null;
            for (int i = 0; i < 3; i++) {
                Bit b = pic("scared", (64 + i * 22) * k, rx - (i * 120 + rnd() * 30) * k, h * (.35f + .18f * i), 2.6f, .15f + i * .15f, (d, dt) -> {
                    float t = d.age, j = 9 * k * (t < 1.8f ? 1 : .3f);
                    float s = t < .3f ? .6f * popE(t / .3f) : .6f + .45f * Math.min(1, (t - .3f) / 1.5f);
                    if (t > 1.8f) { s *= 1 - (t - 1.8f) / .8f * .6f; d.y0 += 500 * k * dt * (t - 1.8f); }
                    d.x = d.x0 + (rnd() - .5f) * j; d.y = d.y0 + (rnd() - .5f) * j;
                    d.sx = d.sy = s;
                    d.alpha = fade(d, .1f, .5f);
                });
                if (i == 1) lead = b;
            }
            tag(name, color, lead, 0, 0, 0, 0);
        }

        void dead(float h, float rx, String name, int color) {
            for (int i = 0; i < 6; i++) {
                float size = (46 + rnd() * 24) * k;
                Bit b = pic("dead", size, rx + 40 * k - rnd() * 240 * k, h + size, 2.6f, i * .12f, (d, dt) -> {
                    d.vy += 1500 * k * dt; d.y += d.vy * dt; d.x += d.vx * dt;
                    d.sx = (float) Math.cos(d.age * d.vr); d.rot = (float) (Math.sin(d.age * 3 + d.phase) * 20);
                    d.alpha = Math.min(Math.min(1, d.age / .05f), (d.life - d.age) / .4f);
                });
                b.vy = -(1050 + rnd() * 350) * k; b.vx = (rnd() - .5f) * 220 * k; b.vr = 9 + rnd() * 6;
                if (i == 0) tag(name, color, null, rx - 60 * k, h * .5f, 2.2f, .3f);
            }
        }

        void mind(float h, float rx, String name, int color) {
            float cx = rx - 60 * k, cy = h * .45f, size = 130 * k;
            pic("mind", size, cx, cy, 1.15f, 0, (d, dt) -> {
                float t = d.age, s = t < .25f ? popE(t / .25f) : 1 + (t - .25f) * .35f, shake = t > .25f ? (t - .25f) * 16 * k : 0;
                d.x = d.x0 + (rnd() - .5f) * shake; d.y = d.y0 + (rnd() - .5f) * shake;
                d.alpha = Math.min(1, t / .08f);
                if (t > 1f) { s *= 1 + (t - 1f) * 5; d.alpha = Math.max(0, (d.life - t) / .15f); }
                d.sx = d.sy = s;
                if (t >= .97f && d.mark == 0) { d.mark = 1; boom(d.x0, d.y0 - d.size * .15f); }
            });
            tag(name, color, null, cx, cy + size * .75f, 2.3f, 0);
        }

        void boom(float x, float y) {
            ring(GOLD, 80 * k, 6 * k, x, y, .6f, 0, (d, dt) -> { float u = d.age / d.life; d.sx = d.sy = .5f + 3.2f * u; d.alpha = 1 - u; });
            for (int i = 0; i < 8; i++) {
                double a2 = rnd() * Math.PI * 2; float v = (60 + rnd() * 90) * k, s = (40 + rnd() * 30) * k;
                Bit b = dot(0x966A7080, s, s, x, y, 1.2f, 0, (d, dt) -> { d.x += d.vx * dt; d.y += d.vy * dt - 20 * k * dt; d.sx = d.sy = 1 + d.age * 1.2f; d.alpha = (1 - d.age / d.life) * .7f; });
                b.vx = (float) (Math.cos(a2) * v); b.vy = (float) (Math.sin(a2) * v);
            }
            for (int i = 0; i < 64; i++) {
                double a2 = rnd() * Math.PI * 2; float v = (300 + rnd() * 650) * k, s = (5 + rnd() * 7) * k;
                int c = rnd.nextBoolean() ? flame[rnd.nextInt(flame.length)] : paper[rnd.nextInt(paper.length)];
                Bit b = dot(c, s, s, x, y, 1.1f + rnd() * .7f, 0, (d, dt) -> {
                    d.vx *= Math.pow(.12, dt); d.vy *= Math.pow(.12, dt); d.vy += 380 * k * dt;
                    d.x += d.vx * dt; d.y += d.vy * dt; d.alpha = Math.min(1, (d.life - d.age) / .5f);
                });
                b.vx = (float) (Math.cos(a2) * v); b.vy = (float) (Math.sin(a2) * v);
            }
        }

        @Override
        protected void onDraw(Canvas c) {
            long now = SystemClock.uptimeMillis();
            float dt = last == 0 ? 1 / 60f : Math.min(.05f, (now - last) / 1000f);
            last = now;
            float h = getHeight();
            k = Math.max(.6f, h / 800f);
            bits.addAll(born);
            born.clear();
            for (int i = bits.size() - 1; i >= 0; i--) {
                Bit b = bits.get(i);
                b.age += dt;
                if (b.age < 0) continue;
                if (b.age >= b.life) { bits.remove(i); continue; }
                if (b.step != null) b.step.go(b, dt);
                else {
                    // paper: thrown up, slowed by the air, then fluttering down
                    float left = b.life - b.age;
                    b.vy += 1500 * k * dt;
                    b.vx *= Math.pow(.35, dt);
                    b.vy = (float) Math.min(b.vy, (170 + 40 * Math.sin(b.phase)) * k);
                    b.x += (b.vx + Math.sin(b.age * 5 + b.phase) * 40 * k) * dt;
                    b.y += b.vy * dt;
                    b.rot += b.vr * dt;
                    b.sy = (float) Math.cos(b.age * 9 + b.phase);
                    b.alpha = Math.min(1, left / .6f);
                }
                int alpha = (int) (255 * Math.max(0, Math.min(1, b.alpha)));
                if (alpha == 0) continue;
                c.save();
                c.translate(b.x, b.y);
                if (b.type != 6 && b.type != 5) { c.rotate(b.rot); c.scale(b.sx, b.sy); }
                switch (b.type) {
                    case 0:
                        p.setColor(b.color); p.setAlpha(alpha); p.setStyle(Paint.Style.FILL);
                        r.set(-b.w / 2, -b.h / 2, b.w / 2, b.h / 2);
                        if (b.w == b.h) c.drawOval(r, p); else c.drawRoundRect(r, dp(1), dp(1), p);
                        break;
                    case 1:
                        tp.setTextSize(b.size * .82f); tp.setColor(Color.WHITE); tp.setAlpha(alpha);
                        c.drawText(b.glyph, 0, b.size * .3f, tp);
                        break;
                    case 2:
                        p.setColor(b.color); p.setAlpha((int) (alpha * (Color.alpha(b.color) / 255f))); p.setStyle(Paint.Style.FILL);
                        r.set(-b.w / 2, -b.h / 2, b.w / 2, b.h / 2);
                        c.drawOval(r, p);
                        break;
                    case 3:
                        p.setColor(b.color); p.setAlpha(alpha); p.setStyle(Paint.Style.STROKE); p.setStrokeWidth(b.h);
                        c.drawCircle(0, 0, b.size / 2, p);
                        p.setStyle(Paint.Style.FILL);
                        break;
                    case 4:
                        p.setColor(b.color); p.setAlpha(alpha); p.setStyle(Paint.Style.FILL);
                        r.set(-b.w / 2, -b.h / 2, b.w / 2, b.h / 2);
                        c.drawRoundRect(r, b.h / 2, b.h / 2, p);
                        break;
                    case 5:
                        p.setShader(new android.graphics.RadialGradient(0, 0, Math.max(b.w, b.h) * .62f, new int[] { 0x00000000, 0x00000000, 0xF0000000 }, new float[] { 0, .45f, 1 }, android.graphics.Shader.TileMode.CLAMP));
                        p.setAlpha(alpha);
                        c.drawRect(-b.w / 2, -b.h / 2, b.w / 2, b.h / 2, p);
                        p.setShader(null);
                        break;
                    case 6:
                        tp.setTextSize(dp(11) * Math.min(1.3f, k));
                        float lw = tp.measureText(b.label) + dp(12);
                        p.setColor(0xE0060C1E); p.setAlpha((int) (alpha * .88f)); p.setStyle(Paint.Style.FILL);
                        r.set(-lw / 2, -dp(8.5f), lw / 2, dp(8.5f));
                        c.drawRoundRect(r, dp(8), dp(8), p);
                        tp.setColor(b.color); tp.setAlpha(alpha);
                        c.drawText(b.label, 0, dp(4), tp);
                        break;
                }
                c.restore();
            }
            if (!bits.isEmpty() || !born.isEmpty()) postInvalidateOnAnimation();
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
