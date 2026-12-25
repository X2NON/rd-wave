package com.rdwave.app;

import android.animation.ValueAnimator;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.LinearGradient;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.Shader;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.SystemClock;
import android.util.Log;
import android.util.TypedValue;
import android.view.DisplayCutout;
import android.view.GestureDetector;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.DecelerateInterpolator;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;
import org.videolan.libvlc.LibVLC;
import org.videolan.libvlc.Media;
import org.videolan.libvlc.MediaPlayer;
import org.videolan.libvlc.util.VLCVideoLayout;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * The built-in player: libVLC (VLC's own engine, so 4K HDR, TrueHD, DTS and every subtitle format play),
 * streaming from Real-Debrid or playing a download, dressed like the rest of RD Wave and like the PC's
 * player: thin type, the theme's accent and glow, a ring of ribbons while it waits, and Next episode.
 */
public class PlayerActivity extends Activity implements MediaPlayer.EventListener {
    public static final String EXTRA_URL = "url", EXTRA_TITLE = "title", EXTRA_START = "start", EXTRA_STOP = "stop",
            EXTRA_SKIPS = "skips", EXTRA_MORE = "more";
    static final String TAG = "RDWavePlayer";
    static volatile PlayerActivity live;
    static final Pattern EPISODE = Pattern.compile("S\\d{1,2}[ ._-]*E\\d{1,3}|(^|[^A-Za-z0-9])\\d{1,2}x\\d{2,3}([^0-9]|$)", Pattern.CASE_INSENSITIVE);

    LibVLC lib;
    MediaPlayer mp;
    VLCVideoLayout video;
    FrameLayout root;
    Social social;   // a room's chat, reactions and games
    final Handler ui = new Handler(Looper.getMainLooper());
    SharedPreferences prefs;
    boolean debug;

    // what's playing
    String url, title, link, file, downloadId, resumeKey;
    double startSec, stopSec, resumeSec;
    ParcelFileDescriptor localFd;
    boolean started, wasPlaying = true, ended, opening, buffering, reported, shown = true;
    boolean broke;          // it "ended" because the stream broke off, not because the video was over
    long brokeAt = -1;      // where it last broke off
    boolean shortEnd;       // it ended twice at that same place: the copy itself is cut short, so that is its end
    boolean toldWatched;    // RD Wave has been told this viewing counts as watched: once is enough
    boolean reopened;       // this video was opened again somewhere in the middle: VLC's Media starts there, not at 0
    int onlineChosen = -1;  // the subtitles from the internet that are on (their place in the list), to put back after opening again
    int onlineAgain = -1;
    boolean onlineQuiet;
    boolean onlinePicked;   // the online subtitles owed to this opening are ones you picked yourself: say how it went
    int subsPicks;          // how many times you have chosen subtitles (an automatic add that finishes later doesn't override a choice)
    int opens;              // how many times a video has been opened here (a new one, or the same one again after a break)
    boolean freshLoad;      // a video was just loaded (not the same one opened again after a break)
    long nextNoteAt;        // when the next episode was last heard about
    static boolean sleepCarry;   // the next episode was asked for: a sleep timer that runs out meanwhile pauses it as it arrives
    boolean awake = true;   // the screen is being kept on
    boolean resumeHold;     // "Pick up at…" is unanswered: leaving now must not wipe the place
    double offered;         // the place it offered
    boolean focused;        // this player holds the phone's audio focus
    Object focusReq;
    View menuFrom;          // what was picked when a menu opened (a remote goes back to it)

    // More: speed, a sleep timer and the sound's timing, as on the PC. Speed and the timer carry over to the next video.
    static float speed = 1;
    static long sleepAt;    // SystemClock.elapsedRealtime() to pause at; 0 = off
    static boolean sleepAtEnd;
    boolean speedApplied, sleepWarned, audioDelayApplied;
    static final float[] SPEEDS = { .5f, .75f, 1, 1.25f, 1.5f, 1.75f, 2 };
    long length, lastInteraction, bufferSince;
    String errorText;
    int scaleMode, cropMode;
    boolean pictureDue;   // the aspect ratio and crop picked before for this film or show, still to show once it plays
    float volScale = 1;                // 1 = 100 %, up to 1.5 (as on the PC)
    android.media.session.MediaSession session;   // headset and Bluetooth buttons

    // subtitles from the internet (OpenSubtitles via RD Wave): [lang, code, url, release]
    final ArrayList<String[]> online = new ArrayList<>();
    final java.util.HashMap<Integer, Integer> onlineTrack = new java.util.HashMap<>();   // index -> VLC's track id
    final java.util.HashMap<Integer, String> trackNames = new java.util.HashMap<>();     // VLC's track id -> "English · online"
    boolean onlineBusy, onlineAutoTried;
    long playingSince;
    long subDelayMs;                   // subtitles: + later, - earlier; this video only
    TextView delayText;

    // Next episode: RD Wave finds it and its player takes over this one
    static int nextSeq;
    String nextNote;
    boolean nextSpin;

    // Skip Intro: from the file's own chapters (named Intro, Opening, Recap...) or RD Wave's lookup
    boolean skipOn = true;
    double[] knownIntro, knownRecap;
    final ArrayList<double[]> segs = new ArrayList<>();
    final ArrayList<String> segKinds = new ArrayList<>();
    int shownSeg = -1, chapterTries;

    // the theme (RD Wave sends it whenever it changes)
    int accent, deep, sky0, text, dim, line, panel, panelStrong;
    Typeface light, regular, medium;

    // the controls
    LinearLayout top, bottom, skipBox, resumeBox;
    FrameLayout menuLayer;
    TextView tTitle, tSub, tDate, tClock, tTime, tLeft, tStatus, tOsd, skipText;
    AutoSwitch autoBtn;
    boolean autoTried;   // this ending already asked for the next one
    long autoAt;         // when the next one starts (0: not counting)
    long lastPos;        // where it last was while playing: a stream that breaks off also "ends"
    Btn playBtn, nextBtn, skipGlyph, volBtn;
    SeekView seek;
    RingView ring;
    FlashView flash;
    int safeL, safeR, safeT;

    // watching together (see Rooms and room.js): opens paused, tells the room what you do, takes the room's say
    static volatile Relay.Growing pendingGrowing;
    Relay.Growing growing;          // the file the room's player reads while it still fills
    boolean room, guest, userPaused, readySent, waitSent, dataWait, waitingNow, everShown;
    long seekWaitByte = -1, seekTargetMs = -1;   // a jump that waits for its part to arrive: where it goes
    String label;                   // "S1 · E8 · Name" for an episode
    boolean episode;                // RD Wave says it's an episode (a stream's link has no name to tell)

    // the tracks chosen in earlier videos (TrackPrefs), applied in the first seconds
    int prefTicks, audioSeen = -1, subsSeen = -1, audioSet = Integer.MIN_VALUE, subsSet = Integer.MIN_VALUE;
    boolean userAudio, userSubs;

    float dp(float v) { return TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, getResources().getDisplayMetrics()); }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        Wlog.init(this);
        live = this;
        debug = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        prefs = getSharedPreferences("player", MODE_PRIVATE);
        TrackPrefs.load(this);
        readTheme();

        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON | WindowManager.LayoutParams.FLAG_FULLSCREEN);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(lp);
        }
        immersive();

        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        video = new VLCVideoLayout(this);
        // libVLC puts its own fit back whenever the layout changes (turning the phone): the chosen ratio goes back on after it
        video.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
            if ((scaleMode != 0 || cropMode != 0) && (r - l != or - ol || b - t != ob - ot)) video.postDelayed(() -> { applyAspect(); applyCrop(); }, 150);
        });
        root.addView(video, new FrameLayout.LayoutParams(-1, -1));
        buildControls();
        social = new Social(this, root);
        setContentView(root);
        // made anew while small (the phone's font size or language changed): Android doesn't say "small" a second time
        try { if (Build.VERSION.SDK_INT >= 24 && isInPictureInPictureMode()) { pip = true; aside(true); } } catch (Exception ignored) { }

        ArrayList<String> o = new ArrayList<>();
        o.add("--network-caching=8000");
        o.add("--file-caching=1500");
        o.add("--http-reconnect");
        o.add("--audio-time-stretch");
        // a room's catch-up speeds keep the pitch without warbling: a longer crossfade and a wider search than VLC's defaults
        o.add("--scaletempo-overlap=0.5");
        o.add("--scaletempo-search=30");
        o.add("--no-stats");
        o.addAll(subStyleArgs(getSharedPreferences("wave", MODE_PRIVATE).getString("subStyle", "")));
        if (debug) o.add("-vv");
        lib = new LibVLC(this, o);
        mp = new MediaPlayer(lib);
        mp.setEventListener(this);
        volScale = Math.max(0, Math.min(150, prefs.getInt("volume", 100))) / 100f;
        if (volScale <= 0) volScale = 1;   // never starts silent
        startSession();
        load(getIntent());
    }

    /** Takes in what to play (also when Next episode hands the player a new one). */
    void load(Intent i) {
        url = i.getStringExtra(EXTRA_URL);
        title = i.getStringExtra(EXTRA_TITLE);
        startSec = i.getDoubleExtra(EXTRA_START, 0);
        stopSec = i.getDoubleExtra(EXTRA_STOP, 0);
        if (title == null || title.isEmpty()) title = url == null ? "" : Uri.parse(url).getLastPathSegment();
        link = null; file = null; downloadId = null; resumeSec = 0;
        online.clear(); onlineTrack.clear(); trackNames.clear(); onlineAutoTried = false; playingSince = 0; subDelayMs = 0; delayText = null;
        restorePicture();
        boolean wasRoom = room;
        room = false; guest = false; label = null; episode = false;
        try {
            String more = i.getStringExtra(EXTRA_MORE);
            if (more != null && !more.isEmpty()) {
                JSONObject m = new JSONObject(more);
                link = m.optString("link", null);
                file = m.optString("file", null);
                downloadId = m.has("download") ? m.optString("download") : null;
                resumeSec = m.optDouble("resume", 0);
                room = m.optBoolean("room", false);
                guest = m.optBoolean("guest", false);
                label = m.optString("label", null);
                if (label != null && label.isEmpty()) label = null;
                episode = m.optBoolean("ep", false);
                online.clear();
                org.json.JSONArray subs = m.optJSONArray("subs");
                if (subs != null) for (int k = 0; k < subs.length() && k < 80; k++) {
                    JSONObject x = subs.optJSONObject(k);
                    if (x == null) continue;
                    String u = x.optString("u", "");
                    if (u.startsWith("https://") || (debug && u.startsWith("http://127.0.0.1:"))) online.add(new String[] { x.optString("l", "?"), x.optString("c", ""), u, x.optString("r", "") });
                }
            }
        } catch (Exception e) {
            Wlog.w(TAG, "extra: " + e.getMessage());
        }
        if (link == null || link.isEmpty()) link = url;
        if (wasRoom && growing != null && growing != pendingGrowing) Relay.forget(growing);
        growing = room ? pendingGrowing : null;
        pendingGrowing = null;
        userPaused = room;
        if (social != null) social.room(room);
        readySent = waitSent = dataWait = waitingNow = everShown = false;
        seekWaitByte = -1; seekTargetMs = -1;
        prefTicks = 0; audioSeen = subsSeen = -1; audioSet = subsSet = Integer.MIN_VALUE; userAudio = userSubs = false;
        segs.clear();
        segKinds.clear();
        shownSeg = -1;
        chapterTries = 0;
        knownIntro = knownRecap = null;
        skipOn = true;
        readSkips(i.getStringExtra(EXTRA_SKIPS));
        // one place to continue from per episode (the title alone is the show's, the same for every episode)
        resumeKey = "resume:" + title + (label != null ? " | " + label : file != null && EPISODE.matcher(file).find() ? " | " + file : "");
        ended = false;
        broke = false; resumeHold = false; offerUnseen = false; offered = 0; speedApplied = false; audioDelayApplied = false; sleepWarned = false;
        brokeAt = -1; shortEnd = false; toldWatched = false; reopened = false; onlineChosen = onlineAgain = -1; onlinePicked = false; freshLoad = true; opens++;
        sleepAtEnd = false;       // "when this video ends" was about the one before
        awayReset();
        autoTried = false;
        autoAt = lastPos = 0;
        reported = false;
        length = 0;
        errorText = null;
        buffering = false;
        opening = true;
        if (!(nextNote != null && nextSpin)) nextNote = null;   // the next episode's name stays under the ring until it plays
        if (tTitle != null) {
            tTitle.setText(title);
            // the file's name under the title, unless it's only the title again with its extension
            String bare = file == null ? "" : file.replaceFirst("\\.[A-Za-z0-9]{2,4}$", "");
            String sub = file != null && !file.equals(title) && !bare.equals(title) ? file : "";
            java.util.regex.Matcher em = label == null ? null : java.util.regex.Pattern.compile("^(S\\d+ · E\\d+)(?: · (.+))?$").matcher(label);
            if (em != null && em.find()) {
                // an episode: "S1 · E8" in the theme's colour, then its name
                android.text.SpannableStringBuilder sb = new android.text.SpannableStringBuilder();
                String se = em.group(1).replace(" · ", "  ·  ");
                sb.append(se);
                sb.setSpan(new android.text.style.ForegroundColorSpan(accent), 0, se.length(), 0);
                if (em.group(2) != null) {
                    int at = sb.length();
                    sb.append("     ").append(em.group(2));
                    sb.setSpan(new android.text.style.ForegroundColorSpan(text), at, sb.length(), 0);
                }
                tSub.setText(sb);
                tSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
                sub = sb.toString();
            } else {
                if (label != null) sub = label;
                tSub.setText(sub);
                tSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f);
            }
            tSub.setVisibility(sub.isEmpty() ? View.GONE : View.VISIBLE);
            nextBtn.setVisibility(hasNext() ? View.VISIBLE : View.GONE);
            autoBtn.setVisibility(hasNext() && stopSec <= 0 ? View.VISIBLE : View.GONE);
            seek.set(0);
            skipBox.setVisibility(View.GONE);
            skipBox.setAlpha(0);
            hideResume(false);
            closeMenu();
        }
    }

    boolean hasNext() {
        if (room) return false;    // in a room the host picks what comes next
        if (episode) return true;
        for (String s : new String[] { file, title })
            if (s != null && EPISODE.matcher(s).find()) return true;
        return false;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeOver(intent);
    }

    /** Another video for the player that is already open (Next episode, or one picked in the app while this one plays
        in its small window). */
    void takeOver(Intent intent) {
        setIntent(intent);
        report();                 // the one that was playing: where it got to, for Stremio and the download
        mp.stop();
        closeLocal();
        load(intent);
        begin();
        showControls(true);
    }

    // ---- the small window (picture-in-picture): Home while a video plays shrinks it to a corner instead of stopping it

    /** In its small window now: nothing but the picture is drawn, and nothing in it can be pressed. */
    volatile boolean pip;

    /** A video that is playing, by itself, on a phone or tablet that has small windows. Not in a room (its chat and
        voices need the whole screen), not on a TV, and not when the phone's settings say no for this app. */
    boolean canPip() {
        try {
            return Build.VERSION.SDK_INT >= 26 && !room && !ended && errorText == null && mp != null && !mp.isReleased() && mp.isPlaying()
                    && !tv() && getPackageManager().hasSystemFeature(android.content.pm.PackageManager.FEATURE_PICTURE_IN_PICTURE);
        } catch (Exception e) { return false; }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (pip || !canPip()) return;
        try {
            int w = 16, h = 9;
            org.videolan.libvlc.interfaces.IMedia.VideoTrack vt = mp.getCurrentVideoTrack();
            if (vt != null && vt.width > 0 && vt.height > 0) {
                double a = vt.width * (vt.sarNum > 0 && vt.sarDen > 0 ? vt.sarNum / (double) vt.sarDen : 1) / vt.height;
                a = Math.max(1 / 2.3, Math.min(2.3, a));   // Android refuses shapes thinner than about 2.39 to 1
                w = (int) Math.round(a * 1000); h = 1000;
            }
            boolean in = enterPictureInPictureMode(new android.app.PictureInPictureParams.Builder().setAspectRatio(new android.util.Rational(w, h)).build());
            Wlog.i(TAG, "small window: " + (in ? "asked for, " + w + ":" + h : "refused"));
        } catch (Exception e) { Wlog.w(TAG, "small window: " + e); }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean in, android.content.res.Configuration c) {
        super.onPictureInPictureModeChanged(in, c);
        pip = in;
        Wlog.i(TAG, in ? "in the small window" : "out of the small window");
        if (in) {
            if (menuLayer.getVisibility() == View.VISIBLE) closeMenu();
            showControls(false);
            takeOffer();
        }
        // a brightness set by swiping is for the full-screen video: the small window sits over other apps, which keep
        // the phone's own brightness
        if (brightSet >= 0) applyBrightness(in ? -1 : brightSet);
        aside(in);
        if (!in) {
            immersive();
            pipOutAt = android.os.SystemClock.uptimeMillis();   // (onStop reads this: see there)
            if (stopped) closedSmall();                          // (newer Androids stop the player first, then say this)
            else if (!isFinishing()) showControls(true);
        }
    }

    /** When the small window was last left, and whether the player is stopped (off the screen): together they tell
        the small window's X, after which the player is done with, from its being opened to full size again. Android
        says "stopped" and "no longer small" in either order, depending on its version. */
    long pipOutAt;
    boolean stopped;

    /** The small window was closed with its X. The player lives apart from the app while it is small, so nothing else
        would ever close it: it would sit there unseen, holding the video, and RD Wave would go on thinking a video is
        open (and the next video would open a second player). */
    void closedSmall() {
        if (isFinishing()) return;
        Wlog.i(TAG, "the small window was closed: closing the player");
        endApart();
    }

    @Override
    protected void onResume() {
        super.onResume();
        pipOutAt = 0;   // opened to full size again
    }
    /** Everything drawn over the picture (controls, notes, panels) is moved far to the side while the window is small,
        and back after. Their own showing and hiding goes on as ever, unseen, so nothing is out of step later. */
    void aside(boolean in) {
        for (int i = 0; i < root.getChildCount(); i++) {
            View v = root.getChildAt(i);
            if (v == video) continue;
            if (in) { if (!asideWas.containsKey(v)) { asideWas.put(v, v.getTranslationX()); v.setTranslationX(PIP_ASIDE); } }
            else { Float was = asideWas.remove(v); if (was != null) v.setTranslationX(was); }
        }
        if (!in) asideWas.clear();
    }

    /** A video is about to be opened from the app. A player may already be up where the app's own start would miss it:
        in its small window, or (on Androids before 12, which don't put it back) in a task of its own after having been
        small. If that player is on the screen it takes the video and this returns true: nothing more to do. If it is
        out of sight, or small when a room's video arrives (a room needs the whole screen), it is closed quietly and
        this returns false, so the start that follows opens the only player. */
    static boolean handOver(Intent i, int appTask, boolean roomVideo) {
        final PlayerActivity p = live;
        if (p == null || p.isFinishing() || p.isDestroyed()) return false;
        boolean apart = p.getTaskId() != appTask;
        if (!p.pip && !apart) return false;   // on top of the app, as usual: the app's start reaches it
        if (!p.stopped && !(p.pip && roomVideo)) { p.takeOver(i); return true; }   // (stopped: the screen is off, or it is out of sight)
        Wlog.i(TAG, "an earlier player is closed for the new video");
        p.replaced = true;
        // (a small window is already "paused" as Android counts it, so nothing else would hush it before it has gone)
        try { if (p.mp != null && !p.mp.isReleased() && p.mp.isPlaying()) p.mp.pause(); } catch (Exception ignored) { }
        p.endApart();
        if (live == p) live = null;
        return false;
    }

    /** Closes this player when it sits in a task of its own, and takes that task off the recent-apps list with it,
        but only when the player is all the task holds: never anything else that has since been opened in it. */
    void endApart() {
        boolean alone = false;
        try {
            android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(ACTIVITY_SERVICE);
            for (android.app.ActivityManager.AppTask t : am.getAppTasks()) {
                android.app.ActivityManager.RecentTaskInfo ti = t.getTaskInfo();
                int id = Build.VERSION.SDK_INT >= 29 ? ti.taskId : ti.persistentId;
                if (id == getTaskId()) alone = ti.numActivities <= 1;
            }
        } catch (Exception ignored) { }
        try { if (alone) finishAndRemoveTask(); else finish(); } catch (Exception e) { finish(); }
    }

    static final float PIP_ASIDE = 100000f;
    final java.util.WeakHashMap<View, Float> asideWas = new java.util.WeakHashMap<>();


    @Override
    protected void onStart() {
        super.onStart();
        stopped = false;
        mp.attachViews(video, null, true, false);
        if (session != null) try { session.setActive(true); } catch (Exception ignored) { }
        try {
            android.content.IntentFilter nf = new android.content.IntentFilter(android.media.AudioManager.ACTION_AUDIO_BECOMING_NOISY);
            if (Build.VERSION.SDK_INT >= 33) registerReceiver(noisy, nf, Context.RECEIVER_NOT_EXPORTED);
            else registerReceiver(noisy, nf);
            noisyOn = true;
        } catch (Exception e) { Wlog.w(TAG, "noisy: " + e); }
        if (!started) {
            started = true;
            begin();
        } else if (wasPlaying && !ended && !room && !away) {
            mp.play();
        }
        ui.removeCallbacks(tick);
        ui.post(tick);
    }

    void begin() {
        Media m;
        try {
            m = media(url);
        } catch (Exception e) {
            Wlog.w(TAG, "open: " + e);
            errorText = "This file isn't on the phone any more.";
            opening = false;
            refreshStatus();
            return;
        }
        m.setHWDecoderEnabled(true, false);
        if (startSec >= 1) m.addOption(":start-time=" + (long) startSec);
        if (stopSec >= 1) m.addOption(":stop-time=" + (long) Math.ceil(stopSec));
        if (room) m.addOption(":start-paused");
        // this Media begins in the middle: Play after its end opens it anew, from the start (a clip, which has an end
        // set too, plays its own stretch again)
        reopened = startSec >= 1 && stopSec < 1;
        mp.setMedia(m);
        m.release();
        mp.play();
        opening = true;
        refreshStatus();
        Wlog.i(TAG, "open " + (debug || isLocal() ? url : "<link>") + " start=" + startSec + (downloadId != null ? " (download)" : ""));
        double resume = resumeSec >= 30 ? resumeSec : prefs.getLong(resumeKey, 0) / 1000.0;
        if (resume >= 30 && startSec < 1 && !room) showResume(resume);
    }

    boolean isLocal() { return url != null && (url.startsWith("content:") || url.startsWith("/")); }

    /** A download from the phone (by its file), or a link through Relay: several connections at once, IPv4 first. */
    Media media(String u) throws Exception {
        if (u.startsWith("content:")) {
            localFd = getContentResolver().openFileDescriptor(Uri.parse(u), "r");
            if (localFd == null) throw new java.io.FileNotFoundException(u);
            return new Media(lib, localFd.getFileDescriptor());
        }
        if (u.startsWith("/")) return new Media(lib, u);
        String s = u;
        relayed = null;
        // a torrent played directly is served on this phone already (Torrent.java): no relay in between
        boolean torrent = u.matches("^http://127\\.0\\.0\\.1:\\d+/[0-9a-f]{40}/\\d+/.*");
        if (!torrent && (u.startsWith("http://") || u.startsWith("https://"))) {
            try { s = relayed = Relay.get().wrap(u); } catch (Exception e) { Wlog.w(TAG, "relay unavailable: " + e); }
        }
        return new Media(lib, Uri.parse(s));
    }

    void closeLocal() {
        if (localFd == null) return;
        try { localFd.close(); } catch (Exception ignored) { }
        localFd = null;
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (isFinishing()) {
            if (mp.isPlaying() && !room) mp.pause();   // the sound stops with the picture, not half a second later over the menu's music
            report();
            tellClosed();
        }
    }

    /** Set when this player is closed only to make way for another video's player: RD Wave isn't told "the player
        closed" then, since for RD Wave a video is still open. */
    boolean replaced;

    void tellClosed() {
        if (replaced) return;
        MainActivity m = MainActivity.live;
        if (m == null) return;
        m.js("window.onPlayerClosed && window.onPlayerClosed()");
        // RD Wave was in front all along, with the video in its small window over it: it never "comes back" to hear
        // that it may play its own music again, so it is told here
        if (m.resumed) m.js("window.onAppResume && window.onAppResume()");
    }

    @Override
    protected void onStop() {
        super.onStop();
        ui.removeCallbacks(tick);
        savePosition();
        wasPlaying = mp.isPlaying();
        autoAt = 0;   // away from the player: the count starts over on coming back
        if (room) {
            // the screen went off or another app came up: everyone waits rather than this phone falling behind
            if (!userPaused) { userPaused = true; emit("pause", false, -1); }
            wasPlaying = false;
        }
        if (wasPlaying || mp.isPlaying()) mp.pause();
        mp.detachViews();
        // Home, the power button, another app: where it got to is told now, in case the player is never closed with Back
        if (!isFinishing() && !reported) progress();
        // a headset's button mustn't start the film behind another app, and other apps get the sound back
        if (session != null) try { session.setActive(false); } catch (Exception ignored) { }
        dropFocus();
        if (noisyOn) { noisyOn = false; try { unregisterReceiver(noisy); } catch (Exception ignored) { } }
        stopped = true;
        // the small window's X on older Androids: "no longer small" came first, and this stop right after it
        boolean justLeft = pipOutAt != 0 && android.os.SystemClock.uptimeMillis() - pipOutAt < 2500;
        pipOutAt = 0;
        if (justLeft) closedSmall();
    }

    boolean noisyOn;
    /** Headphones pulled out, a Bluetooth speaker gone: pause rather than carry on from the loudspeaker. */
    final android.content.BroadcastReceiver noisy = new android.content.BroadcastReceiver() {
        @Override public void onReceive(Context c, Intent i) { if (mp != null && !mp.isReleased() && mp.isPlaying()) { Wlog.i(TAG, "the sound's way out went: paused"); hush(); } }
    };

    /** A pause nobody pressed: a call, another app's sound, headphones unplugged. A room is told, as for a real pause. */
    void hush() {
        if (room) { if (!userPaused) { userPaused = true; emit("pause", false, -1); } }
        mp.pause();
        showControls(true);
    }

    final android.media.AudioManager.OnAudioFocusChangeListener focusHeard = change -> {
        if (room) return;
        if (change == android.media.AudioManager.AUDIOFOCUS_LOSS || change == android.media.AudioManager.AUDIOFOCUS_LOSS_TRANSIENT) {
            focused = false;
            if (mp != null && !mp.isReleased() && mp.isPlaying()) { Wlog.i(TAG, "another app took the sound: paused"); hush(); }
        }
    };

    /** While it plays, the sound is this player's: music in another app stops, and a call pauses the film. */
    void takeFocus() {
        if (focused || room) return;   // not in a room: the room's voices play from RD Wave itself and would take it straight back
        try {
            android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
            int r;
            if (Build.VERSION.SDK_INT >= 26) {
                android.media.AudioFocusRequest q = new android.media.AudioFocusRequest.Builder(android.media.AudioManager.AUDIOFOCUS_GAIN)
                        .setAudioAttributes(new android.media.AudioAttributes.Builder().setUsage(android.media.AudioAttributes.USAGE_MEDIA).setContentType(android.media.AudioAttributes.CONTENT_TYPE_MOVIE).build())
                        .setOnAudioFocusChangeListener(focusHeard, ui).build();
                focusReq = q;
                r = am.requestAudioFocus(q);
            } else r = am.requestAudioFocus(focusHeard, android.media.AudioManager.STREAM_MUSIC, android.media.AudioManager.AUDIOFOCUS_GAIN);
            focused = r == android.media.AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
        } catch (Exception e) { Wlog.w(TAG, "audio focus: " + e); }
    }

    void dropFocus() {
        try {
            android.media.AudioManager am = (android.media.AudioManager) getSystemService(AUDIO_SERVICE);
            if (Build.VERSION.SDK_INT >= 26) { if (focusReq != null) am.abandonAudioFocusRequest((android.media.AudioFocusRequest) focusReq); }
            else am.abandonAudioFocus(focusHeard);
        } catch (Exception ignored) { }
        focused = false;
    }

    /** The screen stays on while a video plays or opens, through the count to the next episode and while that one is
        found (and all through a room); paused, at "The end" or failed, the phone may sleep. */
    void keepAwake(boolean on) {
        boolean want = on || room || opening || autoAt != 0 || (nextNote != null && nextSpin);
        if (want == awake) return;
        awake = want;
        if (want) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        if (isFinishing()) sleepCarry = false;   // left the player: nothing is being waited for
        // closed without Back (RD Wave opened again from the home screen, a notification): still told where it got to
        if (isFinishing() && !reported) {
            try {
                report();
                tellClosed();
            } catch (Exception e) { Wlog.w(TAG, "late report: " + e); }
        }
        dropFocus();
        if (growing != null) Relay.release(growing);
        if (live == this) live = null;
        if (social != null) social.destroy();
        if (session != null) { session.setActive(false); session.release(); session = null; }
        mp.setEventListener(null);
        mp.stop();
        mp.release();
        lib.release();
        closeLocal();
    }

    @Override
    public void onBackPressed() {
        if (social != null && social.back()) return;
        if (menuLayer.getVisibility() == View.VISIBLE) { closeMenu(); return; }
        if (resumeBox.getVisibility() == View.VISIBLE) { hideResume(true); return; }
        finish();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) immersive();
    }

    void immersive() {
        getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN
                | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    /** "Pick up at…" was offered and nobody chose: until two minutes have played, the place it had is kept. */
    boolean resumeHeld() {
        if (!resumeHold) return false;
        if (mp.getTime() >= 120000) resumeHold = false;
        return resumeHold;
    }

    /** How close to its length a video's real end is: its last 90 seconds or its last thirtieth; for a short one, its last eighth. */
    long endMargin() { return length < 1440000 ? Math.min(90000, length / 8) : Math.max(90000, length / 30); }

    /** Where it is: where it last played when the stream broke off. */
    long placeMs() { return away ? awayAt : settleAt > 0 ? settleAt : broke || (shortEnd && ended) ? lastPos : mp.getTime(); }

    void savePosition() {
        if (mp == null || length <= 0 || room || resumeHeld()) return;
        long t = placeMs();
        SharedPreferences.Editor e = prefs.edit();
        if (watched()) e.remove(resumeKey);
        else if (t > 30000) e.putLong(resumeKey, t);
        else return;   // a look of a few seconds: the place it had stays
        e.apply();
    }

    /** Played to the end, or closed in the credits: the last 3 minutes, or the last 8% of a long film
        (whichever starts first). A part of a file counts once it is within 30 seconds of the part's end. */
    boolean watched() {
        if (ended && !broke && !shortEnd) return true;
        double t = placeMs() / 1000.0, len = length / 1000.0;
        if (t <= 0 || len <= 0) return false;
        if (stopSec > 0) return t >= stopSec - 30;
        // its last 3 minutes for an episode of 24 minutes or more, its last eighth for anything shorter, its last 8% for a long film
        double from = len - (len < 1440 ? Math.min(180, len * .125) : Math.max(180, len * .08));
        return t >= from;
    }

    /** Where it is now, told without closing anything (the player went to the background and may never come back). */
    void progress() {
        if (mp == null || guest || room || length <= 0 || resumeHeld()) return;
        double len = length / 1000.0, sec = ended && !broke && !shortEnd ? len : Math.max(0, placeMs()) / 1000.0;
        if (sec < 30) return;
        boolean seen = watched();
        if (seen) { if (toldWatched) return; toldWatched = true; }   // told once: a second time would count the viewing twice
        else toldWatched = false;   // went back and left in the middle: that place is the last word, until it ends again
        try {
            JSONObject o = new JSONObject();
            o.put("link", link == null ? "" : link);
            o.put("file", file == null ? "" : file);
            o.put("sec", sec);
            o.put("len", len);
            o.put("watched", seen);
            MainActivity m = MainActivity.live;
            if (m != null) m.js("window.onPlayed && window.onPlayed(" + o + ")");
            if (downloadId != null && !seen) Downloads.get(this).played(downloadId, sec, len, false);   // its Continue point; deleting waits for the real close
        } catch (Exception e) { Wlog.w(TAG, "progress: " + e); }
    }

    /** Where it got to, to RD Wave (for Stremio) and the downloader (Continue, or delete once watched). */
    void report() {
        if (reported || mp == null) return;
        reported = true;
        double len = length / 1000.0, sec = ended && !broke && !shortEnd ? len : Math.max(0, placeMs()) / 1000.0;
        if (len <= 0 && sec <= 0) return;
        boolean watched = watched();
        if (resumeHeld()) { sec = offered; watched = false; }   // opened, never chose, left
        if (room) emit("closed", watched, sec);
        savePosition();
        Wlog.i(TAG, "closed at " + clock((long) (sec * 1000)) + " of " + clock(length) + (watched ? " (watched)" : ""));
        MainActivity m = MainActivity.live;
        try {
            JSONObject o = new JSONObject();
            o.put("link", link == null ? "" : link);
            o.put("file", file == null ? "" : file);
            o.put("sec", sec);
            o.put("len", len);
            o.put("watched", watched);
            // watched and already told so (the player went to the background at the end): not a second viewing
            if (m != null && !guest && !(watched && toldWatched)) m.js("window.onPlayed && window.onPlayed(" + o + ")");
        } catch (Exception ignored) { }
        if (downloadId != null) {
            String note = Downloads.get(this).played(downloadId, sec, len, watched);
            if (note != null) {
                Wlog.i(TAG, "deleted the download after watching");
                if (m != null) m.js("typeof Host !== 'undefined' && Host.emit({ type: 'toast', text: " + JSONObject.quote(note) + " })");
            }
        }
    }

    // ------------------------------------------------------------------ libVLC events

    @Override
    public void onEvent(MediaPlayer.Event e) {
        switch (e.type) {
            case MediaPlayer.Event.Opening:
                opening = true;
                break;
            case MediaPlayer.Event.Buffering:
                if (e.getBuffering() < 100) {
                    if (!buffering) { buffering = true; bufferSince = SystemClock.uptimeMillis(); }
                } else buffering = false;
                break;
            case MediaPlayer.Event.Playing:
                opening = false;
                buffering = false;
                ended = false;
                broke = false;
                failed = false;
                autoTried = false;
                autoAt = 0;
                errorText = null;
                if (nextNote != null && nextSpin) nextNote = null;   // the next episode is here
                if (pictureDue) {
                    pictureDue = false;
                    applyAspect();
                    ui.postDelayed(this::applyCrop, 100);   // also undoes the last title's crop
                    String said = (scaleMode != 0 ? "Aspect ratio: " + ASPECTS[scaleMode] : "") + (scaleMode != 0 && cropMode != 0 ? " · " : "") + (cropMode != 0 ? "Crop: " + CROPS[cropMode] : "");
                    if (!said.isEmpty()) osd(said);
                }
                everShown = true;
                if (room && (userPaused || dataWait)) { mp.pause(); playBtn.setShape(Btn.PLAY); break; }   // the room says when
                playBtn.setShape(Btn.PAUSE);
                takeFocus();
                keepAwake(true);
                if (playingSince == 0) { playingSince = SystemClock.uptimeMillis(); if (volScale != 1) setVolume(volScale, false); }
                sessionState(true);
                Wlog.i(TAG, "playing");
                break;
            case MediaPlayer.Event.Paused:
                everShown = true;
                opening = false;
                playBtn.setShape(Btn.PLAY);
                sessionState(false);
                keepAwake(false);
                break;
            case MediaPlayer.Event.LengthChanged:
                length = e.getLengthChanged();
                break;
            case MediaPlayer.Event.Vout:
                if (e.getVoutCount() > 0 && cropMode != 0) ui.postDelayed(this::applyCrop, 100);
                return;
            case MediaPlayer.Event.EndReached:
                ended = true;
                // a stream that broke off "ends" too: only the video's real end clears the place and counts as watched
                broke = !room && !isLocal() && length > 0 && lastPos < length - endMargin() && !(stopSec > 0 && lastPos >= (stopSec - 30) * 1000);
                if (broke && brokeAt >= 0 && Math.abs(lastPos - brokeAt) < 5000) {
                    // twice at the same place: this copy is cut short (or its length is wrong). Not a dropped connection,
                    // and not a video seen to its end either.
                    broke = false; shortEnd = true;
                    Wlog.w(TAG, "ended again at " + clock(lastPos) + " of " + clock(length) + ": this copy stops here");
                } else if (broke) brokeAt = lastPos;
                sessionState(false);
                if (broke) {
                    if (lastPos > 30000) prefs.edit().putLong(resumeKey, lastPos).apply();
                    errorText = "The connection dropped. Press play to carry on.";
                    Wlog.w(TAG, "the stream broke off at " + clock(lastPos) + " of " + clock(length));
                } else if (!shortEnd) prefs.edit().remove(resumeKey).apply();
                playBtn.setShape(Btn.PLAY);
                showControls(true);
                break;
            case MediaPlayer.Event.EncounteredError:
                opening = false;
                failed = true;
                errorText = isLocal() ? "This file couldn't be played." : "This couldn't be played. The link may have expired; go back and press Play again.";
                keepAwake(false);
                if (nextNote != null && nextSpin) nextNote = null;
                Wlog.w(TAG, "error");
                break;
            default:
                return;
        }
        refreshStatus();
    }

    final Runnable tick = new Runnable() {
        long lastLog, lastSave;
        @Override
        public void run() {
            long t = mp.getTime();
            if (length <= 0) length = mp.getLength();
            if (settleAt > 0 && t > 0 && (t >= settleAt - 15000 || SystemClock.uptimeMillis() > settleUntil)) settleAt = 0;
            if (t > 0 && mp.isPlaying() && !away && settleAt == 0) lastPos = t;
            if (away) t = awayAt;
            if (!seek.scrubbing && length > 0) seek.set(t / (float) length);
            tTime.setText(clock(t));
            tLeft.setText(length > 0 ? "−" + clock(Math.max(0, length - t)) : "");
            Date now = new Date();
            tClock.setText(new SimpleDateFormat("HH:mm", Locale.getDefault()).format(now));
            tDate.setText(new SimpleDateFormat("EEE d MMM", Locale.getDefault()).format(now).toUpperCase(Locale.getDefault()));
            if (shown && mp.isPlaying() && !seek.scrubbing && menuLayer.getVisibility() != View.VISIBLE
                    && System.currentTimeMillis() - lastInteraction > 3500) showControls(false);
            long nowMs = System.currentTimeMillis();
            if (debug && nowMs - lastLog > 3000) {
                lastLog = nowMs;
                Wlog.i(TAG, "state playing=" + mp.isPlaying() + " time=" + clock(t) + " length=" + clock(length)
                        + " ring=" + ring.wanted + " note=" + nextNote + " audio=" + tracks(false) + " subs=" + tracks(true) + " subDelay=" + (mp.getSpuDelay() / 1000));
            }
            if (nowMs - lastSave > 15000) { lastSave = nowMs; savePosition(); }
            if (skipOn && length > 0 && chapterTries < 10) findSegments();
            if (length > 0 && prefTicks < 50) applyPrefs();
            if (!onlineAutoTried && playingSince > 0 && SystemClock.uptimeMillis() - playingSince > 4000) autoOnline();
            if (room) roomTick(t);
            // nothing heard about the next episode for ten minutes (RD Wave was reloaded, its answer got lost): the wait is over
            if (nextNote != null && nextSpin && SystemClock.uptimeMillis() - nextNoteAt > 600000) {
                Wlog.i(TAG, "the next episode never arrived");
                nextNote = null; nextSpin = false; sleepCarry = false;
            }
            keepAwake(mp.isPlaying() || (away && !awayHeld));
            checkAway();
            extrasTick();
            updateSkip(t);
            refreshStatus();
            ui.postDelayed(this, 250);
        }
    };

    // ------------------------------------------------------------------ when the connection goes

    /* At the start or half way: the player says so, keeps asking, and carries on from the same place by itself once
       the video answers again (as on the PC: PlayerAway.cs). */
    static final int[] AWAY_WAITS = { 2, 3, 4, 5, 8, 10, 15 };
    static final long AWAY_FOR = 15 * 60000;     // after this long it waits for Play: nobody wants a film starting by itself at night
    String relayed;               // the address VLC has open, when it goes through Relay
    boolean away, awayBusy, awayHeld, awayStuck, awayMoved, cutHere, neverOn;
    boolean failed;               // VLC gave up on it
    long awayAt, awaySince, awayNext, awayBack, backAt;
    int awayTries, awayReturns, awayGen;
    long seenAt = -1, seenLife;
    long settleAt, settleUntil;   // opened again at this place, and not there yet: VLC says 0 meanwhile

    void awayReset() {
        away = awayHeld = awayStuck = awayMoved = cutHere = neverOn = failed = false;
        awayReturns = awayTries = 0; awayBack = 0; seenLife = 0; settleAt = 0; awayGen++;
    }

    void checkAway() {
        if (room || relayed == null) return;
        long now = SystemClock.uptimeMillis(), t = mp.getTime();
        boolean halted = failed || ended, paused = !halted && !opening && !buffering && !mp.isPlaying();
        boolean life = t != seenAt;
        if (life || paused || seenLife == 0) { seenAt = t; seenLife = now; }
        Relay.Trouble f = Relay.trouble(relayed);
        if (away) {
            if (awayStuck && halted) awayStuck = false;
            if (awayStuck && life && f == null) {      // it got going again without being opened afresh
                away = awayStuck = false;
                Wlog.i(TAG, "the connection is back after " + (now - awaySince) / 1000 + " s, and the video carried on");
                if (awayMoved) mp.setTime(awayAt);
            } else awayTick(f, now);
            return;
        }
        boolean stuck = !halted && !life && now - seenLife > 2500 && f != null;
        if (!stuck && !halted) {
            if (awayReturns > 0 && now - backAt > 25000 && mp.isPlaying()) { awayReturns = awayTries = 0; }
            return;
        }
        boolean really = ended && length > 0 && lastPos >= length - endMargin();
        // VLC plays out what it had fetched first, so the end can come after the connection is back: early is early
        boolean quiet = f == null;   // nothing went wrong on the way: once more, and then it is the copy
        if (f == null && ended && length > 0 && !really) { f = new Relay.Trouble(); f.passing = true; }
        if (f == null || really || (stopSec > 0 && lastPos >= (stopSec - 30) * 1000)) return;
        long at = length > 0 ? lastPos : 0;
        // the server answers each time: a copy that plays and stops at the same place ends there; one that never gets going is let be
        boolean same = Math.abs(at - awayAt) < 5000;
        cutHere = at > 0 && same && (quiet ? awayReturns >= 1 : awayReturns >= 3 && settleAt == 0);
        neverOn = !cutHere && awayReturns >= 5 && same;
        away = true;
        awayHeld = cutHere || neverOn;
        awayStuck = stuck;
        awayMoved = false;
        awayBack = 0;
        awayAt = at;
        ended = broke = shortEnd = false;
        errorText = null;
        brokeAt = -1;
        autoAt = 0;
        if (awayReturns == 0) awaySince = now;
        awayNext = now + (awayReturns == 0 ? 1000 : AWAY_WAITS[Math.min(awayReturns, AWAY_WAITS.length - 1)] * 1000L);
        if (awayHeld) Wlog.w(TAG, "stopped at " + clock(at) + " " + (awayReturns + 1) + " times: " + (cutHere ? "this copy stops here" : "it never gets going"));
        else Wlog.w(TAG, "the connection to the video is gone at " + clock(at) + (f.code > 0 ? " (the server answered " + f.code + ")" : "") + (f.passing ? "; trying again by itself" : ""));
        savePosition();
        showControls(true);
    }

    void awayTick(Relay.Trouble f, long now) {
        if (!awayBusy && !awayHeld && f != null) {
            boolean asleep = sleepAt != 0 && sleepAt <= SystemClock.elapsedRealtime();
            if (asleep) sleepAt = 0;
            if (!f.passing || asleep || now - awaySince >= AWAY_FOR) {
                awayHeld = true;
                Wlog.i(TAG, "stopped trying: " + (!f.passing ? "the link is gone (" + f.code + ")" : asleep ? "the sleep timer" : "15 minutes"));
            }
        }
        if (awayBack != 0) {
            // the server answers: a video VLC still has open gets a moment to go on by itself
            if (!awayStuck || awayMoved || now - awayBack > 4000) comeBack();
            return;
        }
        if (awayBusy || awayHeld || now < awayNext) return;
        awayBusy = true;
        awayTries++;
        final String target = relayed;
        final int gen = awayGen;
        Thread th = new Thread(() -> {
            final boolean ok = Relay.again(target);
            ui.post(() -> {
                awayBusy = false;
                if (gen != awayGen || !away || mp == null || mp.isReleased()) return;
                if (ok) awayBack = SystemClock.uptimeMillis();
                else awayNext = SystemClock.uptimeMillis() + AWAY_WAITS[Math.min(awayTries, AWAY_WAITS.length) - 1] * 1000L;
            });
        }, "away");
        th.setDaemon(true);
        th.start();
    }

    String awayWords() {
        Relay.Trouble f = Relay.trouble(relayed);
        if (awayHeld && cutHere) return "This copy stops here. Go back and pick another source.";
        if (awayHeld && neverOn) return "It keeps breaking off here. Press play to try again, or pick another source.";
        if (awayHeld && f != null && !f.passing) return "This link doesn't work any more. Go back and pick another source.";
        String who = f != null && f.who != null ? f.who + " can't be reached." : f != null && f.code > 0 ? "The video's server is busy." : "The connection dropped.";
        if (awayHeld) return who + " Press play to try again.";
        return who + (length > 0 || awayAt > 0 ? " It carries on by itself when " : " It starts by itself when ") + (f != null && f.code > 0 ? "it answers." : "the connection is back.");
    }

    /** Play, while it waits: asks at once. */
    void awayNow() {
        Relay.Trouble f = Relay.trouble(relayed);
        if (awayHeld) { awaySince = SystemClock.uptimeMillis(); awayReturns = 0; if (f != null) f.passing = true; }
        awayHeld = cutHere = neverOn = false;
        awayTries = 0;
        awayBack = 0;
        awayNext = SystemClock.uptimeMillis();
        flash.show(Btn.PLAY);
        touch();
        refreshStatus();
    }

    void comeBack() {
        away = awayStuck = failed = false;
        awayReturns++;
        backAt = SystemClock.uptimeMillis();
        seenLife = 0;
        Wlog.i(TAG, "the connection is back after " + (backAt - awaySince) / 1000 + " s (" + awayTries + (awayTries == 1 ? " try)" : " tries)"));
        reopen(awayAt <= 0 && length <= 0 && startSec >= 1 ? (long) (startSec * 1000) : awayAt);
    }

    // ------------------------------------------------------------------ the middle: the ring and a line of text

    String statusNow;
    boolean spinNow;

    void refreshStatus() {
        if (nextNote != null) { status(nextNote.isEmpty() ? null : nextNote, nextSpin); return; }
        if (away) { status(awayWords(), !awayHeld); return; }
        if (errorText != null) { status(errorText, false); return; }
        if (ended) { atEnd(); return; }
        boolean wait = !ended && ((opening && !(room && everShown)) || (buffering && SystemClock.uptimeMillis() - bufferSince > 450) || waitingNow);
        status(null, wait);
    }

    /** The end: with Autoplay on, five seconds' notice and then the next episode (once; it isn't asked for again if
        there's none). Playing again, turning Autoplay off or leaving the player stops the count. */
    void atEnd() {
        boolean really = length > 0 && lastPos >= length - endMargin();
        if (sleepHoldsEnd() && really && !autoTried) {   // the sleep timer: this is where the evening stops
            autoTried = true; sleepAtEnd = false; sleepAt = 0;
            Wlog.i(TAG, "the end, and the sleep timer stops here");
        }
        if (!autoplay() || !hasNext() || stopSec > 0 || autoTried || !really) { autoAt = 0; status("The end", false); return; }
        long now = SystemClock.uptimeMillis();
        if (autoAt == 0) { autoAt = now + 5000; Wlog.i(TAG, "the end, next episode in 5 s (autoplay)"); }
        long left = autoAt - now;
        if (left > 0) { status("Next episode in " + (left + 999) / 1000, false); return; }
        autoTried = true;
        autoAt = 0;
        requestNext();
    }

    boolean autoplay() { return prefs.getBoolean("autoplay", true); }

    void toggleAutoplay() {
        prefs.edit().putBoolean("autoplay", !autoplay()).apply();
        autoTried = false;
        autoBtn.show(true);
        osd(autoplay() ? "Autoplay is on" : "Autoplay is off");
        touch();
    }

    void status(String s, boolean spin) {
        if (spin == spinNow && (s == null ? statusNow == null : s.equals(statusNow))) return;
        statusNow = s;
        spinNow = spin;
        if (s != null) tStatus.setText(s);
        tStatus.animate().cancel();
        tStatus.animate().alpha(s != null ? 1 : 0).setDuration(s != null ? 300 : 400).start();
        ring.setWanted(spin);
        ring.animate().cancel();
        ring.animate().alpha(spin ? 1 : 0).setDuration(spin ? 350 : 450).start();
    }

    // ------------------------------------------------------------------ next episode

    void requestNext() {
        if (!hasNext() || (nextNote != null && nextSpin)) return;
        MainActivity m = MainActivity.live;
        if (m == null) { osd("Open RD Wave to find the next episode"); return; }
        int id = ++nextSeq;
        if (mp.isPlaying()) mp.pause();
        savePosition();
        ui.removeCallbacks(clearNext);
        nextNote = "";          // the ring alone until RD Wave knows which episode it is
        nextSpin = true;
        nextNoteAt = SystemClock.uptimeMillis();
        sleepCarry = true;
        refreshStatus();
        osd("Next episode");
        try {
            JSONObject o = new JSONObject();
            o.put("id", id);
            o.put("file", file == null ? "" : file);
            o.put("title", title == null ? "" : title);
            o.put("link", link == null ? "" : link);
            m.js("window.onNextEpisode && window.onNextEpisode(" + o + ")");
            Wlog.i(TAG, "next episode asked for");
        } catch (Exception ignored) { }
    }

    /** RD Wave's progress finding the next episode (or why it couldn't). */
    void nextNote(String text, boolean failed) {
        if (text == null || text.isEmpty() || nextNote == null) return;
        nextNote = text;
        nextSpin = !failed;
        nextNoteAt = SystemClock.uptimeMillis();
        if (failed) sleepCarry = false;
        refreshStatus();
        ui.removeCallbacks(clearNext);
        if (failed) {
            Wlog.i(TAG, "no next episode: " + text);
            ui.postDelayed(clearNext, 6000);
        }
    }

    final Runnable clearNext = () -> { if (!nextSpin) { nextNote = null; refreshStatus(); } };

    // ------------------------------------------------------------------ skip intro

    void readSkips(String json) {
        if ("off".equals(json)) { skipOn = false; return; }
        if (json == null || json.isEmpty()) return;
        try {
            JSONObject o = new JSONObject(json);
            knownIntro = range(o.optJSONArray("intro"));
            knownRecap = range(o.optJSONArray("recap"));
        } catch (Exception e) {
            Wlog.w(TAG, "skip times: " + e.getMessage());
        }
    }

    static double[] range(JSONArray a) {
        if (a == null || a.length() != 2) return null;
        double from = a.optDouble(0, -1), to = a.optDouble(1, -1);
        return from >= 0 && to > from ? new double[] { from, to } : null;
    }

    void findSegments() {
        chapterTries++;
        MediaPlayer.Chapter[] ch = mp.getChapters(-1);
        if ((ch == null || ch.length == 0) && chapterTries < 10) return;   // chapters can take a moment to be read
        chapterTries = 99;
        if (ch != null)
            for (MediaPlayer.Chapter c : ch) {
                String kind = kindOf(c.name);
                double from = c.timeOffset / 1000.0, to = (c.timeOffset + c.duration) / 1000.0;
                if (kind == null || to - from < 8 || to - from > 300 || segKinds.contains(kind)) continue;
                segs.add(new double[] { from, to });
                segKinds.add(kind);
                Wlog.i(TAG, "skip " + kind + " " + clock((long) (from * 1000)) + "-" + clock((long) (to * 1000)) + " (chapter \"" + c.name + "\")");
            }
        addKnown("intro", knownIntro);
        addKnown("recap", knownRecap);
    }

    void addKnown(String kind, double[] r) {
        if (r == null || segKinds.contains(kind) || r[1] - r[0] < 5 || r[1] - r[0] > 300) return;
        if (length > 0 && r[1] * 1000 > length - 5000) return;
        segs.add(r);
        segKinds.add(kind);
        Wlog.i(TAG, "skip " + kind + " " + clock((long) (r[0] * 1000)) + "-" + clock((long) (r[1] * 1000)) + " (intro database)");
    }

    static String kindOf(String name) {
        String n = name == null ? "" : name.trim().toLowerCase(Locale.ROOT);
        if (n.contains("recap") || n.contains("previously")) return "recap";
        if (n.contains("intro") || n.contains("opening") || n.equals("op") || n.startsWith("op ") || n.contains("title sequence")
                || n.contains("main title") || n.contains("theme song") || n.equals("theme")) return "intro";
        return null;
    }

    void updateSkip(long tMs) {
        int now = -1;
        double t = tMs / 1000.0;
        if (skipOn && !seek.scrubbing)
            for (int i = 0; i < segs.size(); i++) {
                double[] s = segs.get(i);
                if (t >= s[0] - 0.3 && t < s[1] - 2) { now = i; break; }
            }
        if (now == shownSeg) return;
        shownSeg = now;
        skipBox.animate().cancel();
        if (now >= 0) {
            skipText.setText(spaced("recap".equals(segKinds.get(now)) ? "Skip Recap" : "Skip Intro"));
            skipBox.setVisibility(View.VISIBLE);
            skipBox.animate().alpha(1).setDuration(250).start();
            if (debug) Wlog.i(TAG, "skip button shown for " + segKinds.get(now));
        } else {
            skipBox.animate().alpha(0).setDuration(400).withEndAction(() -> { if (shownSeg < 0) skipBox.setVisibility(View.GONE); }).start();
        }
    }

    void skip() {
        if (shownSeg < 0) return;
        double[] s = segs.get(shownSeg);
        String kind = segKinds.get(shownSeg);
        seekTo((long) (s[1] * 1000));
        osd("recap".equals(kind) ? "Skipped the recap" : "Skipped the intro");
        Wlog.i(TAG, "skipped " + kind + " to " + clock((long) (s[1] * 1000)));
        updateSkip((long) (s[1] * 1000));
    }

    String tracks(boolean subs) {
        MediaPlayer.TrackDescription[] list = subs ? mp.getSpuTracks() : mp.getAudioTracks();
        if (list == null) return "[]";
        int cur = subs ? mp.getSpuTrack() : mp.getAudioTrack();
        StringBuilder sb = new StringBuilder("[");
        for (MediaPlayer.TrackDescription d : list) sb.append(d.id == cur ? "*" : "").append(d.id).append(':').append(d.name).append(" | ");
        return sb.append(']').toString();
    }

    // ------------------------------------------------------------------ actions

    /** A TV (Android TV, Google TV, Fire TV), or a test build pretending to be one. */
    boolean tv() {
        try {
            android.app.UiModeManager u = (android.app.UiModeManager) getSystemService(UI_MODE_SERVICE);
            if (u != null && u.getCurrentModeType() == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION) return true;
            if (getPackageManager().hasSystemFeature("android.software.leanback")) return true;
        } catch (Exception ignored) { }
        return debug && getSharedPreferences("wave", MODE_PRIVATE).getBoolean("tvTest", false);
    }

    void toggle() {
        if (debug) Wlog.i(TAG, "toggle: " + (mp.isPlaying() ? "pausing" : "playing"));
        if (away) { awayNow(); return; }
        if (ended) {
            // after a stream that broke off, it carries on where it was; after the real end, from the start
            long from = broke ? lastPos : 0;
            userPaused = false;
            if (!room && (from > 0 || reopened)) { reopen(from); return; }
            ended = false; broke = false; shortEnd = false; errorText = null;
            mp.stop();
            mp.play();
            emit("play", false, 0);
            return;
        }
        if (room) {
            userPaused = !userPaused;
            if (userPaused) { mp.pause(); flash.show(Btn.PAUSE); }
            else { if (!dataWait && seekWaitByte < 0) mp.play(); flash.show(Btn.PLAY); }
            emit(userPaused ? "pause" : "play", false, -1);
            touch();
            return;
        }
        if (mp.isPlaying()) { mp.pause(); flash.show(Btn.PAUSE); }
        else { mp.play(); flash.show(Btn.PLAY); }
        touch();
    }

    /** Opens the same video again at ms: Play after a broken stream, or a jump back from "The end". */
    void reopen(long ms) {
        try {
            mp.stop();
            closeLocal();
            Media m = media(url);
            m.setHWDecoderEnabled(true, false);
            if (ms >= 1000) m.addOption(":start-time=" + (ms / 1000));
            if (stopSec >= 1) m.addOption(":stop-time=" + (long) Math.ceil(stopSec));
            mp.setMedia(m);
            m.release();
            ended = false; broke = false; shortEnd = false; errorText = null; autoTried = false; autoAt = 0;
            // it is a new opening for VLC: the sound and subtitles chosen before, the subtitles added from the internet
            // and both timings are put back as they come up
            prefTicks = 0; audioSeen = subsSeen = -1; audioSet = subsSet = Integer.MIN_VALUE; userAudio = userSubs = false;
            if (onlineChosen >= 0) onlineAgain = onlineChosen;   // (else: the ones still owed from the opening before)
            onlineChosen = -1; opens++;
            onlineTrack.clear(); trackNames.clear(); onlineAutoTried = false;
            audioDelayApplied = false; speedApplied = false; playingSince = 0;
            lastPos = ms;
            settleAt = Math.max(0, ms);
            settleUntil = SystemClock.uptimeMillis() + 30000;
            reopened = ms >= 1000;
            opening = true;
            mp.play();
            Wlog.i(TAG, "opened again at " + clock(ms));
        } catch (Exception e) {
            Wlog.w(TAG, "reopen: " + e);
            errorText = "This couldn't be played. Go back and press Play again.";
        }
        refreshStatus();
    }

    void seekBy(long ms) {
        long t = Math.max(0, (away ? awayAt : ended ? (broke || shortEnd ? lastPos : length) : mp.getTime()) + ms);
        if (length > 0) t = Math.min(length - 1000, t);
        seekTo(t);
        osd((ms < 0 ? "−" : "+") + Math.abs(ms / 1000) + " s   ·   " + clock(t));
        touch();
    }

    /** VLC's own aspect ratios, in VLC's order, then the screen's own shape (fills the screen). */
    static final String[] ASPECTS = { "Default", "16:9", "4:3", "1:1", "16:10", "2.21:1", "2.35:1", "2.39:1", "5:4", "screen" };

    void cycleScale() {
        scaleMode = (scaleMode + 1) % ASPECTS.length;
        osd("Aspect ratio: " + applyAspect());
        rememberPicture();
        touch();
    }

    /** VLC only reads whole numbers: "2.35:1" goes to it as "235:100". */
    static String vlcRatio(String r) {
        if (!r.contains(".")) return r;
        String[] p = r.split(":");
        return Math.round(Double.parseDouble(p[0]) * 100) + ":" + Math.round(Double.parseDouble(p[1]) * 100);
    }

    String applyAspect() {
        String name = ASPECTS[scaleMode];
        if (mp == null || mp.isReleased()) return name;
        String ratio = scaleMode == 0 ? null : vlcRatio(name);
        if ("screen".equals(name)) {
            int w = Math.max(1, video.getWidth()), h = Math.max(1, video.getHeight());
            ratio = w + ":" + h;
            name = String.format(java.util.Locale.ROOT, "%.2f:1", w / (double) h) + " (your screen)";
        }
        mp.setAspectRatio(ratio);
        return name;
    }

    /** Goes to ms; in a room, tells everyone, and waits there if that part hasn't arrived yet. */
    void seekTo(long ms) {
        if (length > 0) ms = Math.max(0, Math.min(length - 500, ms));
        if (away) { awayAt = lastPos = Math.max(0, ms); awayMoved = true; return; }   // it carries on from there once it is back
        if (ended && !room) { reopen(ms); return; }   // VLC doesn't move once a video is over: it is opened again there
        settleAt = 0;
        mp.setTime(ms);
        if (!room) lastPos = ms;   // dragged to the very end, it can be over before the next tick reads the place
        if (room) {
            markSeek(ms);
            emit("seek", false, ms / 1000.0);
        }
    }

    void markSeek(long ms) {
        if (growing == null || length <= 0) return;
        long size = growing.size();
        long b = (long) ((double) ms / length * size);
        seekWaitByte = growing.runEnd(0) >= size ? -1 : b;
        seekTargetMs = seekWaitByte >= 0 ? ms : -1;
    }

    // ------------------------------------------------------------------ watching together

    /** Tells the room what you did here: play, pause, seek, ready, waiting, closed (t < 0: where the player is). */
    void emit(String ev, boolean on, double t) {
        if (!room) return;
        MainActivity m = MainActivity.live;
        if (m == null) return;
        try {
            JSONObject o = new JSONObject();
            o.put("type", "player");
            o.put("ev", ev);
            o.put("t", t >= 0 ? t : (seekTargetMs >= 0 ? seekTargetMs : Math.max(0, mp.getTime())) / 1000.0);
            o.put("len", length / 1000.0);
            o.put("on", on);
            m.js("typeof Host !== 'undefined' && Host.emit(" + o + ")");
        } catch (Exception ignored) { }
    }

    /** The room's say: play, pause, seek (to t seconds) or rate (t), without telling the room back. */
    void remote(String cmd, double t) {
        switch (cmd) {
            case "play":
                if (!userPaused) return;
                userPaused = false;
                if (ended) { ended = false; mp.stop(); }
                if (!dataWait && seekWaitByte < 0) mp.play();
                flash.show(Btn.PLAY);
                break;
            case "pause":
                if (userPaused) return;
                userPaused = true;
                mp.pause();
                flash.show(Btn.PAUSE);
                break;
            case "seek": {
                long ms = (long) (t * 1000);
                if (length > 0) ms = Math.max(0, Math.min(length - 500, ms));
                mp.setTime(ms);
                markSeek(ms);
                if (length > 0) seek.set(ms / (float) length);
                break;
            }
            case "duck": return;   // older RD Waves: the film quieter while someone talks, gone
            case "rate":
                mp.setRate((float) Math.max(0.5, Math.min(2, t)));
                break;
            default:
                return;
        }
        refreshStatus();
    }

    void remoteNote(String text) {
        if (text != null && !text.isEmpty()) osd(text, 3200);   // long enough to read who did what
    }

    /** Where the player is, for the room. */
    JSONObject roomState() throws Exception {
        JSONObject o = new JSONObject();
        o.put("open", !isFinishing());
        o.put("t", (seekTargetMs >= 0 ? seekTargetMs : Math.max(0, mp.getTime())) / 1000.0);
        o.put("len", length / 1000.0);
        o.put("paused", userPaused);
        o.put("waiting", waitingNow);
        o.put("ready", readySent);
        o.put("ended", ended);
        return o;
    }

    /** Every quarter second in a room: ready once it's open; and not playing past what has arrived. */
    void roomTick(long t) {
        if (!readySent && everShown && length > 0) {
            readySent = true;
            if (userPaused && mp.isPlaying()) mp.pause();
            Wlog.i(TAG, "room: ready, " + clock(length));
            emit("ready", false, -1);
        }
        boolean waiting = false;
        if (growing != null && length > 0) {
            long size = growing.size();
            boolean whole = growing.runEnd(0) >= size;
            if (!whole) {
                long at = (long) ((double) Math.max(0, t) / length * size);
                long guard = Math.max(12L << 20, size / 100), extra = Math.max(16L << 20, size / 50);
                long have = growing.runEnd(at);
                if (!dataWait && !userPaused && mp.isPlaying() && seekWaitByte < 0 && have < Math.min(size, at + guard)) {
                    dataWait = true;
                    mp.pause();
                    Wlog.i(TAG, "room: waiting for the video at " + clock(t));
                } else if (dataWait && have >= Math.min(size, at + guard + extra)) {
                    dataWait = false;
                    if (!userPaused) mp.play();
                }
            } else if (dataWait) {
                dataWait = false;
                if (!userPaused) mp.play();
            }
            if (seekWaitByte >= 0) {
                long b = seekWaitByte;
                if (whole || growing.runEnd(Math.max(0, b - (1L << 20))) >= Math.min(size, b + Math.max(4L << 20, Math.max(12L << 20, size / 100) / 2))) {
                    seekWaitByte = -1;
                    seekTargetMs = -1;
                    if (!userPaused && !dataWait) mp.play();
                }
            }
        }
        waiting = dataWait || seekWaitByte >= 0 || !readySent || (buffering && SystemClock.uptimeMillis() - bufferSince > 450);
        waitingNow = waiting;
        if (waiting != waitSent) { waitSent = waiting; emit("waiting", waiting, -1); }
    }

    // ------------------------------------------------------------------ the tracks chosen before

    /** You picked a track: later videos pick the same language. */
    void remember(boolean subs, int id, String desc) {
        if (subs) {
            userSubs = true;
            subsPicks++;
            onlineChosen = onlineAgain = -1;
            onlinePicked = false;
            TrackPrefs.subsOn = id >= 0;
            if (id >= 0) { TrackPrefs.subLang = TrackPrefs.lang(desc); TrackPrefs.subName = desc; }
        } else {
            if (id < 0) return;
            userAudio = true;
            TrackPrefs.audioLang = TrackPrefs.lang(desc);
            TrackPrefs.audioName = desc;
        }
        TrackPrefs.save(this);
        Wlog.i(TAG, "remembering " + (subs ? "subtitles " + (id < 0 ? "off" : TrackPrefs.subLang) : "audio " + TrackPrefs.audioLang));
    }

    /** The first seconds of a video: the tracks chosen in earlier videos. Tracks can turn up one by one, and the
        file can switch on its own default subtitles meanwhile, so it looks again whenever something changes. */
    void applyPrefs() {
        prefTicks++;
        if (!userAudio && (TrackPrefs.audioLang != null || TrackPrefs.audioName != null)) {
            MediaPlayer.TrackDescription[] list = mp.getAudioTracks();
            int n = list == null ? 0 : list.length, cur = mp.getAudioTrack();
            if (n != audioSeen || (audioSet != Integer.MIN_VALUE && cur != audioSet)) {
                audioSeen = n;
                int id = TrackPrefs.best(list, TrackPrefs.audioLang, TrackPrefs.audioName);
                if (id >= 0) {
                    if (id != cur) mp.setAudioTrack(id);
                    if (audioSet != id) Wlog.i(TAG, "audio " + TrackPrefs.audioLang + " as before (track " + id + ")");
                    audioSet = id;
                }
            }
        }
        if (!userSubs && TrackPrefs.subsOn != null) {
            MediaPlayer.TrackDescription[] list = mp.getSpuTracks();
            int n = list == null ? 0 : list.length, cur = mp.getSpuTrack();
            if (n != subsSeen || (subsSet != Integer.MIN_VALUE && cur != subsSet)) {
                subsSeen = n;
                // off; or the same language (-2: this file doesn't have it, so its own choice stands)
                int id = TrackPrefs.subsOn ? TrackPrefs.best(list, TrackPrefs.subLang, TrackPrefs.subName) : -1;
                if (id != -2) {
                    if (id != cur) mp.setSpuTrack(id);
                    if (subsSet != id) Wlog.i(TAG, "subtitles " + (id < 0 ? "off" : TrackPrefs.subLang + " (track " + id + ")") + " as before");
                    subsSet = id;
                }
            }
        }
    }

    // ------------------------------------------------------------------ subtitles from the internet

    String trackName(MediaPlayer.TrackDescription d) { String n = trackNames.get(d.id); return n != null ? n : d.name; }

    /** The online subtitles to list, not yet added: your language first, then English (up to 3 each), then one of every other. */
    ArrayList<Integer> onlineRows() {
        ArrayList<Integer> idx = new ArrayList<>();
        for (int i = 0; i < online.size(); i++) if (!onlineTrack.containsKey(i)) idx.add(i);
        final String mine = TrackPrefs.subLang;
        java.util.Collections.sort(idx, (a, b) -> {
            int ra = onlineRank(online.get(a)[0], mine), rb = onlineRank(online.get(b)[0], mine);
            if (ra != rb) return ra - rb;
            if (ra == 2) { int c = online.get(a)[0].compareTo(online.get(b)[0]); if (c != 0) return c; }
            return a - b;
        });
        ArrayList<Integer> out = new ArrayList<>();
        java.util.HashMap<String, Integer> per = new java.util.HashMap<>();
        for (int i : idx) {
            String l = online.get(i)[0];
            int n = per.containsKey(l) ? per.get(l) : 0;
            if (n >= (onlineRank(l, mine) < 2 ? 3 : 1)) continue;
            per.put(l, n + 1);
            out.add(i);
        }
        return out;
    }

    static int onlineRank(String lang, String mine) {
        String l = TrackPrefs.lang(lang);
        return l != null && l.equals(mine) ? 0 : "english".equals(l) ? 1 : 2;
    }

    /** Downloads an online subtitle (kept in the app's cache) and adds it to the video; user: you picked it. */
    void addOnline(final int i, final boolean user) {
        if (i < 0 || i >= online.size() || mp == null || mp.isReleased()) return;
        final String[] s = online.get(i);
        Integer have = onlineTrack.get(i);
        if (have != null) { onlinePicked = false; mp.setSpuTrack(have); if (user) { remember(true, have, s[0] + " · online"); osd("Subtitles: " + s[0] + " · online"); } onlineChosen = i; onlineAgain = -1; return; }
        if (onlineBusy) return;
        onlineBusy = true;
        final boolean again = onlineQuiet;
        onlineQuiet = false;
        final boolean owed = onlinePicked && !user;   // picked before the video was opened again, fetched anew now
        onlinePicked = false;
        final int picks = subsPicks, opened = opens;
        if (user) osd("Getting " + s[0] + " subtitles…", 4000);
        final String forUrl = url;
        new Thread(() -> {
            java.io.File f = null;
            String err = null;
            try { f = fetchSub(s[2]); } catch (Exception e) { err = e.toString(); }
            final java.io.File got = f;
            final String why = err;
            ui.post(() -> {
                if (mp == null || mp.isReleased()) { onlineBusy = false; return; }
                // another video by now, or this one opened again: asked for anew, for what is open now
                if (forUrl == null || !forUrl.equals(url) || opens != opened) { onlineLate(i, s, user, owed, picks, forUrl); return; }
                if (got == null) { onlineBusy = false; Wlog.w(TAG, "online subtitles failed: " + why); if (user || owed) osd("Couldn't get those subtitles. Try another."); return; }
                final java.util.HashSet<Integer> before = new java.util.HashSet<>();
                MediaPlayer.TrackDescription[] l0 = mp.getSpuTracks();
                if (l0 != null) for (MediaPlayer.TrackDescription d : l0) before.add(d.id);
                mp.addSlave(org.videolan.libvlc.interfaces.IMedia.Slave.Type.Subtitle, Uri.fromFile(got), true);
                // the new track turns up a moment later
                ui.postDelayed(new Runnable() {
                    int tries;
                    @Override
                    public void run() {
                        if (mp == null || mp.isReleased()) { onlineBusy = false; return; }
                        if (!forUrl.equals(url) || opens != opened) { onlineLate(i, s, user, owed, picks, forUrl); return; }
                        MediaPlayer.TrackDescription[] l = mp.getSpuTracks();
                        int id = -1;
                        if (l != null) for (MediaPlayer.TrackDescription d : l) if (d.id >= 0 && !before.contains(d.id)) { id = d.id; break; }
                        if (id < 0 && ++tries < 40) { ui.postDelayed(this, 100); return; }
                        onlineBusy = false;
                        if (id < 0) { Wlog.w(TAG, "online subtitles didn't show up"); if (user || owed) osd("Couldn't add those subtitles."); return; }
                        String name = s[0] + " · online";
                        trackNames.put(id, name);
                        onlineTrack.put(i, id);
                        // 8: you chose something else (or Off) while it was being fetched: it joins the list, and your choice stays
                        if (!user && subsPicks != picks) { onlineAgain = -1; Wlog.i(TAG, "online subtitles " + s[0] + " added, not switched to (you chose meanwhile)"); return; }
                        mp.setSpuTrack(id);
                        subsSet = id;
                        if (user) { remember(true, id, name); osd("Subtitles: " + name); }
                        else { userSubs = true; if (owed) osd("Subtitles: " + name); else if (!again) osd("Subtitles: " + name + " (this video has none in " + s[0] + ")", 4000); }
                        onlineChosen = i; onlineAgain = -1;
                        Wlog.i(TAG, "online subtitles " + s[0] + (user ? "" : " (added by itself)") + " for " + s[3] + " (track " + id + ")");
                    }
                }, 150);
            });
        }, "subs").start();
    }

    /** Online subtitles that arrived after the video they were fetched for had been opened again, or another one
        had taken its place. They belonged to that opening's player, so they are asked for anew: the ones you picked
        (kept as your choice, as if they had gone on), or whatever this opening would get by itself, whose own try
        was turned away while this fetch was in the air. */
    void onlineLate(int i, String[] s, boolean user, boolean owed, int picks, String forUrl) {
        onlineBusy = false;
        boolean same = forUrl != null && forUrl.equals(url) && i < online.size() && online.get(i) == s;   // the same list still
        if ((user || owed) && subsPicks == picks && same) {
            if (user) remember(true, 0, s[0] + " · online");   // (this clears what is owed, so it comes first)
            onlineAgain = i;
            onlinePicked = true;
        }
        if (onlineAutoTried) autoOnline();
    }

    java.io.File fetchSub(String u) throws Exception {
        java.io.File dir = new java.io.File(getCacheDir(), "subs");
        dir.mkdirs();
        java.security.MessageDigest md = java.security.MessageDigest.getInstance("SHA-1");
        StringBuilder h = new StringBuilder();
        for (byte b : md.digest(u.getBytes("UTF-8"))) h.append(String.format(Locale.ROOT, "%02x", b));
        java.io.File f = new java.io.File(dir, h.substring(0, 20) + ".srt");
        if (f.length() > 0) return f;
        java.net.HttpURLConnection c = (java.net.HttpURLConnection) new java.net.URL(u).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(20000);
        c.setInstanceFollowRedirects(true);
        try (java.io.InputStream in = c.getInputStream(); java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
            if (c.getResponseCode() != 200) throw new java.io.IOException("HTTP " + c.getResponseCode());
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) { out.write(buf, 0, n); if (out.size() > (8 << 20)) throw new java.io.IOException("too big"); }
            if (out.size() < 10) throw new java.io.IOException("empty");
            java.io.File tmp = new java.io.File(dir, f.getName() + ".tmp");
            try (java.io.FileOutputStream fo = new java.io.FileOutputStream(tmp)) { out.writeTo(fo); }
            if (!tmp.renameTo(f)) throw new java.io.IOException("couldn't save");
        } finally { c.disconnect(); }
        return f;
    }

    /** A few seconds in: you watch with subtitles in a language this file doesn't have, so the best online one in it. */
    void autoOnline() {
        onlineAutoTried = true;
        if (onlineAgain >= 0) {   // the same video opened again: the subtitles that were on, not the first in that language
            int i = onlineAgain;   // (it stays owed until it is on: a break in the middle of fetching it asks again)
            if (!room && i < online.size()) { onlineQuiet = true; addOnline(i, false); onlineQuiet = false; return; }
            onlineAgain = -1;
            onlinePicked = false;
        }
        if (userSubs || online.isEmpty() || room || !Boolean.TRUE.equals(TrackPrefs.subsOn) || TrackPrefs.subLang == null) return;
        if (TrackPrefs.best(mp.getSpuTracks(), TrackPrefs.subLang, TrackPrefs.subName) >= 0) return;   // the file has it
        for (int i = 0; i < online.size(); i++)
            if (TrackPrefs.subLang.equals(TrackPrefs.lang(online.get(i)[0]))) { addOnline(i, false); return; }
    }

    // ------------------------------------------------------------------ how subtitles look (Settings; as on the PC)

    /** VLC's text-renderer options for Settings' subtitle style. Text subtitles only: ASS/SSA keep their own styles. */
    static ArrayList<String> subStyleArgs(String json) {
        ArrayList<String> a = new ArrayList<>();
        if (json == null || json.isEmpty()) return a;
        try {
            JSONObject s = new JSONObject(json);
            String outline = s.optString("outline", "normal");
            int thick = "none".equals(outline) ? 0 : "thin".equals(outline) ? 2 : "thick".equals(outline) ? 6 : 4;
            a.add("--freetype-color=" + rgb(s.optString("color"), 0xffffff));
            a.add("--freetype-opacity=" + alpha(s.optInt("opacity", 100), 10));
            a.add(s.optBoolean("bold", false) ? "--freetype-bold" : "--no-freetype-bold");
            a.add("--freetype-outline-thickness=" + thick);
            a.add("--freetype-outline-color=" + rgb(s.optString("outlineColor"), 0));
            a.add("--freetype-outline-opacity=" + alpha(s.optInt("outlineOpacity", 100), 0));
            a.add("--freetype-shadow-opacity=" + (s.optBoolean("shadow", true) ? 128 : 0));
            a.add("--freetype-background-opacity=" + alpha(s.optInt("box", 0), 0));
            a.add("--freetype-background-color=" + rgb(s.optString("boxColor"), 0));
            a.add("--sub-text-scale=" + Math.max(50, Math.min(250, s.optInt("size", 100))));
        } catch (Exception e) { Wlog.w(TAG, "subtitle style: " + e); a.clear(); }
        return a;
    }

    static int rgb(String hex, int fallback) {
        try { return hex != null && hex.matches("#[0-9a-fA-F]{6}") ? Integer.parseInt(hex.substring(1), 16) : fallback; } catch (Exception e) { return fallback; }
    }

    static int alpha(int pct, int min) { return Math.round(Math.max(min, Math.min(100, pct)) * 255 / 100f); }

    // ------------------------------------------------------------------ subtitle delay

    static String delayLabel(long ms) {
        if (ms == 0) return "In sync";
        return (ms > 0 ? "+" : "−") + String.format(Locale.ROOT, "%.1f", Math.abs(ms) / 1000.0) + " s · " + (ms > 0 ? "later" : "earlier");
    }

    /** Moves the subtitles earlier (-) or later (+); 0 puts them back in sync. */
    void subDelayBy(long ms) {
        if (mp == null || mp.isReleased()) return;
        subDelayMs = ms == 0 ? 0 : Math.max(-60000, Math.min(60000, subDelayMs + ms));
        mp.setSpuDelay(subDelayMs * 1000);
        if (delayText != null) delayText.setText(delayLabel(subDelayMs));
        osd("Subtitles " + (subDelayMs == 0 ? "in sync" : delayLabel(subDelayMs).replace(" · ", " ")));
        Wlog.i(TAG, "subtitle delay " + subDelayMs + " ms");
        touch();
    }

    /** The Subtitles menu's delay line: − and + (a tenth of a second; hold for a whole one); tap the value to reset. */
    View delayRow() {
        LinearLayout wrap = new LinearLayout(this);
        wrap.setOrientation(LinearLayout.VERTICAL);
        wrap.setPadding((int) dp(18), 0, (int) dp(18), (int) dp(10));
        TextView cap = label(10.5f, dim, medium);
        cap.setLetterSpacing(.2f);
        cap.setText(spaced("Delay"));
        cap.setPadding(0, 0, 0, (int) dp(8));
        wrap.addView(cap);
        LinearLayout line = new LinearLayout(this);
        line.setGravity(Gravity.CENTER_VERTICAL);
        line.addView(delayButton("−", -100));
        delayText = label(15, text, light);
        delayText.setText(delayLabel(subDelayMs));
        delayText.setPadding((int) dp(14), 0, (int) dp(14), 0);
        delayText.setOnClickListener(v -> subDelayBy(0));
        line.addView(delayText);
        line.addView(delayButton("+", 100));
        wrap.addView(line);
        return wrap;
    }

    TextView delayButton(String glyph, final long step) {
        TextView b = label(20, text, regular);
        b.setText(glyph);
        b.setGravity(Gravity.CENTER);
        b.setBackground(shape(alpha(Color.WHITE, .08f), line, 1, 20));
        b.setLayoutParams(new LinearLayout.LayoutParams((int) dp(40), (int) dp(40)));
        b.setOnClickListener(v -> subDelayBy(step));
        b.setOnLongClickListener(v -> { subDelayBy(step * 10); return true; });
        return b;
    }

    // ------------------------------------------------------------------ brightness (this video only; the phone's own setting is left alone)

    /** The brightness chosen by swiping in this video, or -1 while the phone's own is in use. */
    float brightSet = -1;

    float brightnessNow() {
        if (brightSet >= 0) return brightSet;
        try {
            int raw = android.provider.Settings.System.getInt(getContentResolver(), android.provider.Settings.System.SCREEN_BRIGHTNESS);
            // most phones count to 255, some to 2047 or 4095: the phone says which in a setting of its own
            int max = 255;
            try {
                int id = android.content.res.Resources.getSystem().getIdentifier("config_screenBrightnessSettingMaximum", "integer", "android");
                if (id != 0) { int m = android.content.res.Resources.getSystem().getInteger(id); if (m >= 255) max = m; }
            } catch (Exception ignored) { }
            return raw > max ? .5f : Math.max(.01f, Math.min(1, raw / (float) max));
        } catch (Exception e) { return .5f; }
    }

    void setBrightness(float v) {
        v = Math.max(.01f, Math.min(1, v));   // never fully dark: the way back would be invisible
        brightSet = v;
        if (!pip) applyBrightness(v);
        osd("Brightness " + Math.round(v * 100) + " %");
    }

    /** 0.01 to 1, or -1 for the phone's own brightness. */
    void applyBrightness(float v) {
        try {
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.screenBrightness = v;
            getWindow().setAttributes(lp);
        } catch (Exception e) { Wlog.w(TAG, "brightness: " + e); }
    }

    // ------------------------------------------------------------------ volume (up to 150 %, as on the PC)

    void setVolume(float v, boolean show) {
        volScale = Math.max(0, Math.min(1.5f, Math.round(v * 20) / 20f));
        if (mp != null && !mp.isReleased()) mp.setVolume(Math.round(volScale * 100));
        if (volBtn != null) volBtn.setShape(volScale <= 0 ? Btn.MUTED : Btn.VOLUME);
        prefs.edit().putInt("volume", Math.round(volScale * 100)).apply();
        if (show) osd(volScale <= 0 ? "Muted" : "Volume " + Math.round(volScale * 100) + " %" + (volScale > 1 ? "  ·  boosted" : ""));
    }

    float lastLoud = 1;

    void toggleMute() {
        if (volScale > 0) { lastLoud = volScale; setVolume(0, true); }
        else setVolume(lastLoud > 0 ? lastLoud : 1, true);
        touch();
    }

    /** A slider from 0 to 150 % above the button; above 100 % VLC amplifies (quiet films, a phone speaker). */
    void showVolume() {
        menuLayer.removeAllViews();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding((int) dp(22), (int) dp(18), (int) dp(22), (int) dp(14));
        box.setBackground(shape(panelStrong, line, 1, 22));
        box.setClickable(true);
        TextView head = label(11, accent, medium);
        head.setLetterSpacing(.2f);
        head.setText(spaced("Volume"));
        box.addView(head);
        final TextView val = label(24, text, light);
        val.setText(Math.round(volScale * 100) + " %");
        val.setPadding(0, (int) dp(8), 0, (int) dp(4));
        box.addView(val);
        android.widget.SeekBar bar = new android.widget.SeekBar(this);
        bar.setMax(30);
        bar.setProgress(Math.round(volScale * 20));
        bar.setProgressTintList(android.content.res.ColorStateList.valueOf(accent));
        bar.setThumbTintList(android.content.res.ColorStateList.valueOf(text));
        bar.setOnSeekBarChangeListener(new android.widget.SeekBar.OnSeekBarChangeListener() {
            @Override public void onProgressChanged(android.widget.SeekBar s, int p, boolean fromUser) {
                if (!fromUser) return;
                setVolume(p / 20f, false);
                val.setText(volScale <= 0 ? "Muted" : Math.round(volScale * 100) + " %");
                touch();
            }
            @Override public void onStartTrackingTouch(android.widget.SeekBar s) { }
            @Override public void onStopTrackingTouch(android.widget.SeekBar s) { }
        });
        box.addView(bar, new LinearLayout.LayoutParams(-1, (int) dp(40)));
        TextView mute = pill(volScale > 0 ? "Mute" : "Unmute", false, () -> { toggleMute(); closeMenu(); });
        box.addView(mute);
        TextView hint = label(11.5f, dim, regular);
        hint.setText("Above 100 % makes quiet videos louder. The phone's own volume buttons work too.");
        hint.setPadding(0, (int) dp(12), 0, 0);
        box.addView(hint);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams((int) dp(300), -2, Gravity.BOTTOM | Gravity.START);
        lp.setMargins((int) dp(26) + safeL, 0, 0, (int) dp(118));
        menuLayer.addView(box, lp);
        menuIn(box, bar);   // a remote's left and right change the volume straight away
        touch();
    }

    // ------------------------------------------------------------------ crop (VLC's list, and the screen's own shape)

    static final String[] CROPS = { "Default", "16:10", "16:9", "4:3", "1.85:1", "2.21:1", "2.35:1", "2.39:1", "5:3", "5:4", "1:1", "screen" };

    void cycleCrop() {
        cropMode = (cropMode + 1) % CROPS.length;
        osd("Crop: " + applyCrop());
        rememberPicture();
        touch();
    }

    String pictureKey() { return "picture:" + (title == null ? "" : title.trim().toLowerCase(java.util.Locale.ROOT)); }

    /** Kept for this film or show: its other episodes, and next time, open the same way. */
    void rememberPicture() {
        if (title == null || title.isEmpty()) return;
        if (scaleMode == 0 && cropMode == 0) prefs.edit().remove(pictureKey()).apply();
        else prefs.edit().putString(pictureKey(), ASPECTS[scaleMode] + "|" + CROPS[cropMode]).apply();
        if (debug) Wlog.i(TAG, "picture for " + title + ": " + ASPECTS[scaleMode] + " / crop " + CROPS[cropMode]);
    }

    /** The aspect ratio and crop picked before for this film or show (Default when never changed). */
    void restorePicture() {
        String v = title == null ? null : prefs.getString(pictureKey(), null);
        String[] p = v == null ? null : v.split("\\|");
        int a = p != null && p.length == 2 ? java.util.Arrays.asList(ASPECTS).indexOf(p[0]) : 0;
        int c = p != null && p.length == 2 ? java.util.Arrays.asList(CROPS).indexOf(p[1]) : 0;
        boolean was = scaleMode != 0 || cropMode != 0;
        scaleMode = Math.max(0, a);
        cropMode = Math.max(0, c);
        pictureDue = was || scaleMode != 0 || cropMode != 0;
        if (debug) Wlog.i(TAG, "picture as before for " + title + ": " + ASPECTS[scaleMode] + " / crop " + CROPS[cropMode]);
    }

    static double ratio(String r) {
        String[] p = r.split(":");
        return Double.parseDouble(p[0]) / Double.parseDouble(p[1]);
    }

    /** The picture's own surface (not the subtitles' one, so they stay on screen when it grows). */
    View pictureView() {
        int id = getResources().getIdentifier("surface_video", "id", getPackageName());
        View v = id != 0 ? video.findViewById(id) : null;
        if (v == null) { id = getResources().getIdentifier("texture_video", "id", getPackageName()); v = id != 0 ? video.findViewById(id) : null; }
        return v;
    }

    /** libVLC for Android can't crop (and ignores its zoom), so the picture's view grows instead: the chosen shape of
        the picture fills the screen as far as it fits, and the rest falls outside it. Same picture as VLC's crop. */
    String applyCrop() {
        String name = CROPS[cropMode];
        int sw = video.getWidth(), sh = video.getHeight();
        if ("screen".equals(name)) name = String.format(Locale.ROOT, "%.2f:1", sw / (double) Math.max(1, sh)) + " (your screen)";
        if (mp == null || mp.isReleased()) return name;
        View pic = pictureView();
        if (pic == null) { Wlog.w(TAG, "crop: no picture view"); return name; }
        if (cropMode == 0) { pic.setScaleX(1); pic.setScaleY(1); return name; }
        org.videolan.libvlc.interfaces.IMedia.VideoTrack vt = mp.getCurrentVideoTrack();
        if (vt == null || vt.width <= 0 || vt.height <= 0 || sw <= 0 || sh <= 0) return name;
        // the picture's shape as shown (its own, or the aspect ratio chosen), in units of its height
        double a = scaleMode != 0 ? ("screen".equals(ASPECTS[scaleMode]) ? sw / (double) sh : ratio(ASPECTS[scaleMode]))
                : vt.width * (vt.sarNum > 0 && vt.sarDen > 0 ? vt.sarNum / (double) vt.sarDen : 1) / vt.height;
        double c = "screen".equals(CROPS[cropMode]) ? sw / (double) sh : ratio(CROPS[cropMode]);
        double w = vt.height * a, h = vt.height;               // the whole picture
        double rw = c >= a ? w : h * c, rh = c >= a ? w / c : h; // the part to keep
        float zoom = (float) (Math.min(sw / rw, sh / rh) / Math.min(sw / w, sh / h));   // against the picture as it fits now
        pic.setPivotX(pic.getWidth() / 2f);
        pic.setPivotY(pic.getHeight() / 2f);
        pic.setScaleX(zoom);
        pic.setScaleY(zoom);
        if (debug) Wlog.i(TAG, "crop " + CROPS[cropMode] + ": zoom " + zoom + " (picture " + vt.width + "x" + vt.height + " sar " + vt.sarNum + "/" + vt.sarDen + ", screen " + sw + "x" + sh + ")");
        return name;
    }

    // ------------------------------------------------------------------ keys: keyboards, TV remotes, headsets

    void sessionState(boolean playing) {
        if (session == null) return;
        session.setPlaybackState(new android.media.session.PlaybackState.Builder()
                .setActions(android.media.session.PlaybackState.ACTION_PLAY_PAUSE | android.media.session.PlaybackState.ACTION_PLAY
                        | android.media.session.PlaybackState.ACTION_PAUSE | android.media.session.PlaybackState.ACTION_SKIP_TO_NEXT
                        | android.media.session.PlaybackState.ACTION_FAST_FORWARD | android.media.session.PlaybackState.ACTION_REWIND)
                .setState(playing ? android.media.session.PlaybackState.STATE_PLAYING : android.media.session.PlaybackState.STATE_PAUSED,
                        mp == null || mp.isReleased() ? 0 : mp.getTime(), playing ? 1 : 0).build());
    }

    void startSession() {
        try {
            session = new android.media.session.MediaSession(this, "RD Wave");
            session.setCallback(new android.media.session.MediaSession.Callback() {
                @Override public void onPlay() { if (!mp.isPlaying()) toggle(); }
                @Override public void onPause() { if (mp.isPlaying() || (room && !userPaused)) toggle(); }
                @Override public void onSkipToNext() { requestNext(); }
                @Override public void onFastForward() { seekBy(30000); }
                @Override public void onRewind() { seekBy(-10000); }
            });
            session.setActive(true);
            sessionState(false);
        } catch (Exception e) { Wlog.w(TAG, "media session: " + e); }
    }

    @Override
    public boolean onKeyDown(int code, android.view.KeyEvent e) {
        boolean shift = e.isShiftPressed();
        switch (code) {
            case android.view.KeyEvent.KEYCODE_SPACE: case android.view.KeyEvent.KEYCODE_K:
            case android.view.KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE: case android.view.KeyEvent.KEYCODE_HEADSETHOOK:
                toggle(); return true;
            case android.view.KeyEvent.KEYCODE_MEDIA_PLAY: if (!mp.isPlaying()) toggle(); return true;
            case android.view.KeyEvent.KEYCODE_MEDIA_PAUSE: if (mp.isPlaying()) toggle(); return true;
            case android.view.KeyEvent.KEYCODE_DPAD_LEFT: case android.view.KeyEvent.KEYCODE_J: case android.view.KeyEvent.KEYCODE_MEDIA_REWIND:
                if (menuLayer.getVisibility() == View.VISIBLE) return super.onKeyDown(code, e);
                if (onButton(code)) return alongRow(code);
                seekBy(shift ? -60000 : -10000); return true;
            case android.view.KeyEvent.KEYCODE_DPAD_RIGHT: case android.view.KeyEvent.KEYCODE_L:
                if (menuLayer.getVisibility() == View.VISIBLE) return super.onKeyDown(code, e);
                if (onButton(code)) return alongRow(code);
                seekBy(shift ? 60000 : 10000); return true;
            case android.view.KeyEvent.KEYCODE_MEDIA_FAST_FORWARD: seekBy(30000); return true;
            case android.view.KeyEvent.KEYCODE_MEDIA_NEXT: case android.view.KeyEvent.KEYCODE_N: requestNext(); return true;
            case android.view.KeyEvent.KEYCODE_S: showMenu(true); return true;
            case android.view.KeyEvent.KEYCODE_G: subDelayBy(shift ? -1000 : -100); return true;
            case android.view.KeyEvent.KEYCODE_H: subDelayBy(shift ? 1000 : 100); return true;
            case android.view.KeyEvent.KEYCODE_A: showMenu(false); return true;
            case android.view.KeyEvent.KEYCODE_P: case android.view.KeyEvent.KEYCODE_MENU: showMore(); return true;
            case android.view.KeyEvent.KEYCODE_LEFT_BRACKET: speedBy(-1); return true;
            case android.view.KeyEvent.KEYCODE_RIGHT_BRACKET: speedBy(1); return true;
            case android.view.KeyEvent.KEYCODE_COMMA: audioDelayBy(-50); return true;
            case android.view.KeyEvent.KEYCODE_PERIOD: audioDelayBy(50); return true;
            case android.view.KeyEvent.KEYCODE_V: showVolume(); return true;
            case android.view.KeyEvent.KEYCODE_Z: cycleScale(); return true;
            case android.view.KeyEvent.KEYCODE_C: cycleCrop(); return true;
            case android.view.KeyEvent.KEYCODE_M: case android.view.KeyEvent.KEYCODE_VOLUME_MUTE: toggleMute(); return true;
            case android.view.KeyEvent.KEYCODE_I: if (shownSeg >= 0) skip(); return true;
            case android.view.KeyEvent.KEYCODE_HOME: case android.view.KeyEvent.KEYCODE_MOVE_HOME: seekTo(0); touch(); return true;
            case android.view.KeyEvent.KEYCODE_DPAD_UP: case android.view.KeyEvent.KEYCODE_DPAD_DOWN:
            case android.view.KeyEvent.KEYCODE_DPAD_CENTER: case android.view.KeyEvent.KEYCODE_ENTER:
                if (menuLayer.getVisibility() == View.VISIBLE) return super.onKeyDown(code, e);
                if (shown) {
                    touch();
                    View f = getCurrentFocus();
                    // nothing picked yet (or the picked one has gone): the seek bar first, as on TV apps
                    if (f == null || !f.isShown()) { seek.requestFocusFromTouch(); return true; }
                    if (f == seek && (code == android.view.KeyEvent.KEYCODE_DPAD_CENTER || code == android.view.KeyEvent.KEYCODE_ENTER)) { toggle(); return true; }
                    return super.onKeyDown(code, e);
                }
                if (shownSeg >= 0 && (code == android.view.KeyEvent.KEYCODE_DPAD_CENTER || code == android.view.KeyEvent.KEYCODE_ENTER)) { skip(); return true; }
                showControls(true);
                seek.requestFocusFromTouch();
                return true;
            case android.view.KeyEvent.KEYCODE_ESCAPE: onBackPressed(); return true;
            default: return super.onKeyDown(code, e);
        }
    }

    /** A remote's left or right while a button of the controls is picked: it moves along them (on the seek bar it seeks). */
    boolean onButton(int code) {
        if (resumeBox.getVisibility() == View.VISIBLE && code != android.view.KeyEvent.KEYCODE_J && code != android.view.KeyEvent.KEYCODE_L) return true;   // its two buttons
        if (!shown || code == android.view.KeyEvent.KEYCODE_J || code == android.view.KeyEvent.KEYCODE_L || code == android.view.KeyEvent.KEYCODE_MEDIA_REWIND) return false;
        View f = getCurrentFocus();
        if (f == null || f == seek || !f.isShown()) return false;
        touch();
        return true;
    }

    /** Left or right along the buttons: they stop at the ends of their row (rather than jumping up to the seek bar). */
    boolean alongRow(int code) {
        View f = getCurrentFocus();
        View next = f == null ? null : f.focusSearch(code == android.view.KeyEvent.KEYCODE_DPAD_LEFT ? View.FOCUS_LEFT : View.FOCUS_RIGHT);
        if (next != null && next.getParent() == f.getParent()) next.requestFocus();
        return true;
    }

    // ------------------------------------------------------------------ building the controls

    void readTheme() {
        SharedPreferences w = getSharedPreferences("wave", MODE_PRIVATE);
        accent = parse(w.getString("accent", null), 0xff8fd3ff);
        String[] sky = w.getString("sky", "").split(",");
        sky0 = parse(sky.length > 0 ? sky[0] : null, 0xff06122c);
        int s2 = parse(sky.length > 2 ? sky[2] : null, 0xff02060f);
        deep = mix(s2, Color.BLACK, .35f);
        text = 0xfff4f8ff;
        dim = alpha(text, .62f);
        line = alpha(Color.WHITE, .16f);
        panel = alpha(mix(sky0, Color.BLACK, .45f), .62f);
        panelStrong = alpha(mix(sky0, Color.BLACK, .55f), .9f);
        light = Typeface.create("sans-serif-light", Typeface.NORMAL);
        regular = Typeface.create("sans-serif", Typeface.NORMAL);
        medium = Typeface.create("sans-serif-medium", Typeface.NORMAL);
    }

    static int parse(String s, int fallback) {
        try { return s == null || s.trim().isEmpty() ? fallback : Color.parseColor(s.trim()); } catch (Exception e) { return fallback; }
    }

    static int alpha(int c, float a) { return (c & 0x00ffffff) | (Math.round(Math.max(0, Math.min(1, a)) * 255) << 24); }

    static int mix(int a, int b, float t) {
        return Color.rgb((int) (Color.red(a) + (Color.red(b) - Color.red(a)) * t), (int) (Color.green(a) + (Color.green(b) - Color.green(a)) * t),
                (int) (Color.blue(a) + (Color.blue(b) - Color.blue(a)) * t));
    }

    static String spaced(String s) { return s.toUpperCase(Locale.getDefault()); }

    TextView label(float sp, int color, Typeface tf) {
        TextView t = new TextView(this);
        t.setTextSize(sp);
        t.setTextColor(color);
        t.setTypeface(tf);
        t.setIncludeFontPadding(false);
        return t;
    }

    GradientDrawable shape(int fill, int stroke, float strokeDp, float radiusDp) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fill);
        if (strokeDp > 0) g.setStroke(Math.max(1, (int) dp(strokeDp)), stroke);
        g.setCornerRadius(dp(radiusDp));
        return g;
    }

    void buildControls() {
        // touch layer: a tap shows or hides the controls, a double tap on a side jumps 10 seconds, and a drag up or
        // down sets the screen's brightness (left half) or the volume (right half)
        final GestureDetector gd = new GestureDetector(this, new GestureDetector.SimpleOnGestureListener() {
            int drag;            // this touch: 0 not decided yet, 1 brightness, 2 volume, -1 not an up-or-down drag
            float dragFrom;      // the brightness or volume when the drag took hold
            float dragBase;      // how far the finger had moved by then

            // taking the press is what gets the rest of the touch (the lift) sent here, so a tap can be told apart
            @Override
            public boolean onDown(MotionEvent e) { drag = 0; return true; }

            @Override
            public boolean onScroll(MotionEvent e1, MotionEvent e2, float dx, float dy) {
                if (e1 == null || e2 == null || drag < 0) return true;
                float h = root.getHeight(), w = root.getWidth();
                float ty = e2.getY() - e1.getY(), tx = e2.getX() - e1.getX();
                if (drag == 0) {
                    if (Math.abs(ty) < dp(20) && Math.abs(tx) < dp(20)) return true;   // a tap that slipped a little
                    // Left alone: sideways drags, ones that begin at the top or bottom edge (Android's own swipes
                    // start there), and any while a menu or the "pick up at" panel is open.
                    if (Math.abs(ty) < Math.abs(tx) * 1.5f || e1.getY() < dp(48) || e1.getY() > h - dp(48) || h <= 0
                            || menuLayer.getVisibility() == View.VISIBLE || resumeBox.getVisibility() == View.VISIBLE) { drag = -1; return true; }
                    drag = e1.getX() < w / 2 ? 1 : 2;
                    dragFrom = drag == 1 ? brightnessNow() : volScale;
                    dragBase = ty;
                }
                float moved = -(ty - dragBase) / (h * .7f);   // most of the screen's height is the whole range
                if (drag == 1) setBrightness(dragFrom + moved);
                else setVolume(dragFrom + moved * 1.5f, true);
                return true;
            }

            @Override
            public boolean onSingleTapConfirmed(MotionEvent e) { showControls(!shown); return true; }

            @Override
            public boolean onDoubleTap(MotionEvent e) {
                float x = e.getX(), w = root.getWidth();
                if (x < w / 3) seekBy(-10000);
                else if (x > w * 2 / 3) seekBy(10000);
                else toggle();
                return true;
            }
        });
        View touch = new View(this);
        touch.setOnTouchListener((v, ev) -> gd.onTouchEvent(ev));
        root.addView(touch, new FrameLayout.LayoutParams(-1, -1));

        // the middle: the play/pause flash, and the ring with a line of text under it
        flash = new FlashView(this);
        root.addView(flash, new FrameLayout.LayoutParams((int) dp(150), (int) dp(150), Gravity.CENTER));
        LinearLayout mid = new LinearLayout(this);
        mid.setOrientation(LinearLayout.VERTICAL);
        mid.setGravity(Gravity.CENTER_HORIZONTAL);
        ring = new RingView(this);
        ring.setAlpha(0);
        mid.addView(ring, new LinearLayout.LayoutParams((int) dp(96), (int) dp(96)));
        tStatus = label(17, text, light);
        tStatus.setGravity(Gravity.CENTER);
        tStatus.setShadowLayer(dp(8), 0, 0, Color.BLACK);
        tStatus.setAlpha(0);
        tStatus.setPadding((int) dp(40), (int) dp(10), (int) dp(40), 0);
        mid.addView(tStatus, new LinearLayout.LayoutParams(-2, -2));
        root.addView(mid, new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER));

        // top: back, the title, the date and time
        top = new LinearLayout(this);
        top.setGravity(Gravity.TOP);
        top.setBackground(new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM, new int[] { Color.argb(200, 0, 0, 0), Color.argb(90, 0, 0, 0), Color.TRANSPARENT }));
        Btn back = new Btn(this, Btn.BACK, false);
        back.setOnClickListener(v -> finish());
        top.addView(back, new LinearLayout.LayoutParams((int) dp(46), (int) dp(46)));
        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        tTitle = label(23, text, light);
        tTitle.setSingleLine(true);
        tTitle.setEllipsize(android.text.TextUtils.TruncateAt.END);
        tTitle.setShadowLayer(dp(12), 0, 0, alpha(Color.WHITE, .3f));
        tTitle.setPadding(0, (int) dp(8), 0, (int) dp(2));
        tSub = label(12, dim, regular);
        tSub.setSingleLine(true);
        tSub.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        tSub.setPadding(0, (int) dp(4), 0, 0);
        titles.addView(tTitle);
        titles.addView(tSub);
        LinearLayout.LayoutParams tl = new LinearLayout.LayoutParams(0, -2, 1);
        tl.setMargins((int) dp(10), 0, (int) dp(24), 0);
        top.addView(titles, tl);
        LinearLayout clock = new LinearLayout(this);
        clock.setOrientation(LinearLayout.VERTICAL);
        clock.setGravity(Gravity.END);
        tDate = label(10, dim, regular);
        tDate.setLetterSpacing(.16f);
        tDate.setPadding(0, (int) dp(6), 0, (int) dp(3));
        tClock = label(23, text, light);
        tClock.setShadowLayer(dp(10), 0, 0, alpha(Color.WHITE, .3f));
        clock.addView(tDate);
        clock.addView(tClock);
        top.addView(clock);
        root.addView(top, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));

        // bottom: the seek bar between the times, and the buttons
        bottom = new LinearLayout(this);
        bottom.setOrientation(LinearLayout.VERTICAL);
        bottom.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP, new int[] { Color.argb(215, 0, 0, 0), Color.argb(110, 0, 0, 0), Color.TRANSPARENT }));
        LinearLayout seekRow = new LinearLayout(this);
        seekRow.setGravity(Gravity.CENTER_VERTICAL);
        tTime = label(13, text, regular);
        tTime.setFontFeatureSettings("tnum");
        tTime.setMinWidth((int) dp(60));
        tTime.setPadding(0, (int) dp(14), 0, 0);
        tLeft = label(13, dim, regular);
        tLeft.setFontFeatureSettings("tnum");
        tLeft.setMinWidth((int) dp(66));
        tLeft.setGravity(Gravity.END);
        tLeft.setPadding(0, (int) dp(14), 0, 0);
        seek = new SeekView(this);
        seek.setFocusable(true);   // TV remotes: the seek bar takes left and right, down goes to the buttons
        seek.setDefaultFocusHighlightEnabled(false);   // it shows being picked itself (it grows)
        seek.setFocusedByDefault(true);   // a remote's first key lands here, not on the top bar's back arrow
        seek.setOnFocusChangeListener((v, has) -> seek.growTo(has ? 1 : 0));
        seekRow.addView(tTime);
        seekRow.addView(seek, new LinearLayout.LayoutParams(0, (int) dp(58), 1));
        seekRow.addView(tLeft);
        bottom.addView(seekRow);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.CENTER_VERTICAL);
        playBtn = new Btn(this, Btn.PAUSE, true);
        playBtn.setOnClickListener(v -> toggle());
        playBtn.setId(View.generateViewId());
        seek.setNextFocusDownId(playBtn.getId());   // a remote's down from the seek bar: play / pause first
        if (debug) root.getViewTreeObserver().addOnGlobalFocusChangeListener((was, now) -> Wlog.i(TAG, "picked: " + (now == null ? "nothing" : now == seek ? "the seek bar" : now.getContentDescription() != null && now.getContentDescription().length() > 0 ? now.getContentDescription() : now.getClass().getSimpleName() + " " + now.getLeft() + "," + now.getTop() + " " + now.getWidth() + "x" + now.getHeight() + " in " + ((View) now.getParent()).getClass().getSimpleName() + " (" + (now instanceof ViewGroup ? ((ViewGroup) now).getChildCount() + " inside" : "") + ")")));
        buttons.addView(playBtn, new LinearLayout.LayoutParams((int) dp(56), (int) dp(56)));
        buttons.addView(new View(this), new LinearLayout.LayoutParams((int) dp(8), 1));
        buttons.addView(button(Btn.BACK10, v -> seekBy(-10000)));
        buttons.addView(button(Btn.FWD30, v -> seekBy(30000)));
        nextBtn = button(Btn.NEXT, v -> requestNext());
        buttons.addView(nextBtn);
        volBtn = button(Btn.VOLUME, v -> showVolume());
        volBtn.setOnLongClickListener(v -> { toggleMute(); return true; });
        buttons.addView(volBtn);
        buttons.addView(new View(this), new LinearLayout.LayoutParams(0, 1, 1));
        autoBtn = new AutoSwitch(this);
        autoBtn.setOnClickListener(v -> toggleAutoplay());
        buttons.addView(autoBtn, new LinearLayout.LayoutParams((int) dp(52), (int) dp(48)));
        buttons.addView(button(Btn.MORE, v -> showMore()));
        buttons.addView(button(Btn.SUBS, v -> showMenu(true)));
        buttons.addView(button(Btn.AUDIO, v -> showMenu(false)));
        buttons.addView(button(Btn.CROP, v -> cycleCrop()));
        buttons.addView(button(Btn.ASPECT, v -> cycleScale()));
        bottom.addView(buttons);
        root.addView(bottom, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));

        // Skip Intro: bottom right, above the controls; it stays while the intro plays even when they fade
        skipBox = new LinearLayout(this);
        skipBox.setGravity(Gravity.CENTER_VERTICAL);
        skipBox.setPadding((int) dp(22), (int) dp(11), (int) dp(18), (int) dp(11));
        final GradientDrawable pill = shape(panel, alpha(Color.WHITE, .55f), 1.2f, 26);
        skipBox.setBackground(pill);
        skipText = label(13, text, medium);
        skipText.setLetterSpacing(.14f);
        skipText.setText(spaced("Skip Intro"));
        skipBox.addView(skipText);
        skipGlyph = new Btn(this, Btn.SKIP, false);
        skipGlyph.setClickable(false);
        skipGlyph.iconDp = 15;
        LinearLayout.LayoutParams gl = new LinearLayout.LayoutParams((int) dp(24), (int) dp(24));
        gl.setMargins((int) dp(8), 0, 0, 0);
        skipBox.addView(skipGlyph, gl);
        skipBox.setOnClickListener(v -> skip());
        skipBox.setOnTouchListener((v, ev) -> {
            boolean down = ev.getAction() == MotionEvent.ACTION_DOWN;
            if (down || ev.getAction() == MotionEvent.ACTION_UP || ev.getAction() == MotionEvent.ACTION_CANCEL) {
                pill.setColor(down ? accent : panel);
                pill.setStroke((int) dp(1.2f), down ? accent : alpha(Color.WHITE, .55f));
                skipText.setTextColor(down ? deep : text);
                skipGlyph.tint = down ? deep : Color.WHITE;
                skipGlyph.invalidate();
            }
            return false;
        });
        skipBox.setAlpha(0);
        skipBox.setVisibility(View.GONE);
        root.addView(skipBox, new FrameLayout.LayoutParams(-2, -2, Gravity.BOTTOM | Gravity.END));

        // a short note at the top: seeking, the picture's fit, tracks
        tOsd = label(13, text, regular);
        tOsd.setPadding((int) dp(20), (int) dp(9), (int) dp(20), (int) dp(10));
        tOsd.setBackground(shape(panelStrong, line, 1, 20));
        tOsd.setAlpha(0);
        FrameLayout.LayoutParams op = new FrameLayout.LayoutParams(-2, -2, Gravity.TOP | Gravity.CENTER_HORIZONTAL);
        op.topMargin = (int) dp(92);
        root.addView(tOsd, op);

        // Continue watching
        resumeBox = new LinearLayout(this);
        resumeBox.setOrientation(LinearLayout.VERTICAL);
        resumeBox.setGravity(Gravity.CENTER_HORIZONTAL);
        resumeBox.setPadding((int) dp(34), (int) dp(24), (int) dp(34), (int) dp(26));
        resumeBox.setBackground(shape(panelStrong, line, 1, 26));
        resumeBox.setVisibility(View.GONE);
        resumeBox.setClickable(true);
        resumeBox.setFocusable(false);   // its two buttons take a remote's pick, not the box
        root.addView(resumeBox, new FrameLayout.LayoutParams(-2, -2, Gravity.CENTER));

        // the audio and subtitle lists
        menuLayer = new FrameLayout(this);
        menuLayer.setVisibility(View.GONE);
        menuLayer.setOnClickListener(v -> closeMenu());
        root.addView(menuLayer, new FrameLayout.LayoutParams(-1, -1));

        root.setOnApplyWindowInsetsListener((v, ins) -> {
            if (Build.VERSION.SDK_INT >= 28) {
                DisplayCutout c = ins.getDisplayCutout();
                safeL = c == null ? 0 : c.getSafeInsetLeft();
                safeR = c == null ? 0 : c.getSafeInsetRight();
                safeT = c == null ? 0 : c.getSafeInsetTop();
            }
            place();
            return ins;
        });
        place();
        touch();
    }

    /** Keeps the controls clear of the camera cutout. */
    void place() {
        top.setPadding((int) dp(16) + safeL, (int) dp(12) + safeT, (int) dp(26) + safeR, (int) dp(44));
        bottom.setPadding((int) dp(22) + safeL, (int) dp(36), (int) dp(22) + safeR, (int) dp(12));
        FrameLayout.LayoutParams sp = (FrameLayout.LayoutParams) skipBox.getLayoutParams();
        sp.setMargins(0, 0, (int) dp(28) + safeR, (int) dp(34));
        skipBox.setLayoutParams(sp);
    }

    Btn button(int shape, View.OnClickListener l) {
        Btn b = new Btn(this, shape, false);
        b.setOnClickListener(l);
        b.setLayoutParams(new LinearLayout.LayoutParams((int) dp(48), (int) dp(48)));
        return b;
    }

    void touch() { lastInteraction = System.currentTimeMillis(); }

    void showControls(boolean show) {
        shown = show;
        if (show) touch();
        for (final View v : new View[] { top, bottom }) {
            v.animate().cancel();
            if (show) {
                v.setVisibility(View.VISIBLE);
                v.animate().alpha(1).translationY(0).setDuration(220).setInterpolator(new DecelerateInterpolator()).start();
            } else {
                // invisible once faded, so taps there reach the video and bring the controls back
                v.animate().alpha(0).translationY(v == top ? -dp(10) : dp(12)).setDuration(450).withEndAction(() -> { if (!shown) v.setVisibility(View.INVISIBLE); }).start();
            }
        }
        if (!show) immersive();
        if (social != null) social.controls(show);
        // the skip button sits just above the controls, and drops down when they fade
        if (skipBox != null) skipBox.animate().translationY(show ? -dp(108) : 0).setDuration(show ? 200 : 450).start();
    }

    final Runnable osdHide = () -> tOsd.animate().alpha(0).setDuration(350).start();

    void osd(String s) { osd(s, 1300); }

    void osd(String s, int ms) {
        if (debug) Wlog.i(TAG, "osd: " + s);
        tOsd.setText(s);
        tOsd.animate().cancel();
        tOsd.animate().alpha(1).setDuration(140).start();
        ui.removeCallbacks(osdHide);
        ui.postDelayed(osdHide, ms);
    }

    // ------------------------------------------------------------------ continue watching

    final Runnable resumeTimeout = new Runnable() {
        @Override
        public void run() {
            if (away && !isFinishing()) ui.postDelayed(this, 6000);   // nothing plays yet: the offer stands until it does
            else hideResume(true);
        }
    };

    void showResume(final double sec) {
        resumeBox.removeAllViews();
        TextView head = label(11, accent, medium);
        head.setLetterSpacing(.2f);
        head.setText(spaced("Continue watching"));
        resumeBox.addView(head);
        TextView big = label(26, text, light);
        big.setText("Pick up at " + clock((long) (sec * 1000)));
        big.setShadowLayer(dp(12), 0, 0, alpha(Color.WHITE, .25f));
        big.setPadding(0, (int) dp(10), 0, (int) dp(20));
        resumeBox.addView(big);
        LinearLayout row = new LinearLayout(this);
        offered = sec;
        resumeHold = true;
        row.addView(pill("Continue", true, () -> { resumeHold = false; if (away) seekTo((long) (sec * 1000)); else mp.setTime((long) (sec * 1000)); Wlog.i(TAG, "resumed at " + clock((long) (sec * 1000))); hideResume(true); }));
        row.addView(pill("From the start", false, () -> { resumeHold = false; hideResume(true); }));
        resumeBox.addView(row);
        resumeBox.setVisibility(View.VISIBLE);
        if (tv()) {   // a TV remote: OK carries on (after the window's own first pick, which would take the seek bar)
            final View go = row.getChildAt(0);
            for (int ms : new int[] { 0, 300, 900 }) ui.postDelayed(() -> { if (resumeBox.getVisibility() == View.VISIBLE && go.isAttachedToWindow() && !go.isFocused() && (getCurrentFocus() == null || getCurrentFocus() == seek)) go.requestFocusFromTouch(); }, ms);
        }
        resumeBox.setAlpha(0);
        resumeBox.setTranslationY(dp(14));
        resumeBox.animate().alpha(1).translationY(0).setDuration(420).setInterpolator(new DecelerateInterpolator()).start();
        ui.removeCallbacks(resumeTimeout);
        ui.postDelayed(resumeTimeout, 12000);
        Wlog.i(TAG, "offered to continue at " + clock((long) (sec * 1000)));
        offerUnseen = pip;
        if (pip) ui.postDelayed(offerRetry, 400);
    }

    /** The offer came up, or was still up, in the small window: nobody could have answered it. */
    boolean offerUnseen;
    final Runnable offerRetry = this::takeOffer;

    /** In the small window the offer can't be seen or answered, and left alone it would start the video from the
        beginning and, two minutes in, lose the place it had. So it is taken: carrying on is what it was opened for. */
    void takeOffer() {
        ui.removeCallbacks(offerRetry);
        if (!pip || !resumeHold || mp == null || mp.isReleased() || isFinishing()) return;
        if (resumeBox.getVisibility() == View.VISIBLE) offerUnseen = true;
        if (!offerUnseen) return;   // it was shown full-screen and let go by: that is the viewer's answer, as before
        // still opening, or paused: wait (the offer's own 12 seconds may run out meanwhile, which changes nothing here)
        if (!mp.isPlaying()) { ui.postDelayed(offerRetry, 700); return; }
        resumeHold = false; offerUnseen = false;
        mp.setTime((long) (offered * 1000));
        Wlog.i(TAG, "resumed at " + clock((long) (offered * 1000)) + " (small window)");
        hideResume(false);
    }

    void hideResume(boolean fade) {
        ui.removeCallbacks(resumeTimeout);
        if (resumeBox.getVisibility() != View.VISIBLE) return;
        if (!fade) { resumeBox.setVisibility(View.GONE); return; }
        resumeBox.animate().alpha(0).setDuration(220).withEndAction(() -> resumeBox.setVisibility(View.GONE)).start();
    }

    TextView pill(String label, boolean primary, final Runnable onTap) {
        final TextView t = label(15, primary ? deep : text, primary ? medium : regular);
        t.setText(label);
        t.setPadding((int) dp(24), (int) dp(11), (int) dp(24), (int) dp(12));
        t.setBackground(shape(primary ? accent : alpha(Color.WHITE, .07f), primary ? accent : line, 1, 22));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-2, -2);
        lp.setMargins((int) dp(6), 0, (int) dp(6), 0);
        t.setLayoutParams(lp);
        t.setContentDescription(label);
        t.setFocusable(true);
        t.setDefaultFocusHighlightEnabled(false);
        final android.graphics.drawable.Drawable plain = t.getBackground();
        t.setOnFocusChangeListener((v, has) -> {   // a remote's pick: a bright ring, a little bigger
            t.setBackground(has ? shape(primary ? accent : alpha(Color.WHITE, .16f), Color.WHITE, 2.5f, 22) : plain);
            t.animate().scaleX(has ? 1.06f : 1).scaleY(has ? 1.06f : 1).setDuration(140).start();
        });
        t.setOnClickListener(v -> onTap.run());
        return t;
    }

    // ------------------------------------------------------------------ audio and subtitle lists

    void showMenu(final boolean subs) {
        final MediaPlayer.TrackDescription[] list0 = subs ? mp.getSpuTracks() : mp.getAudioTracks();
        ArrayList<MediaPlayer.TrackDescription> keep = new ArrayList<>();
        if (list0 != null) for (MediaPlayer.TrackDescription d : list0) if (subs || d.id >= 0) keep.add(d);
        final MediaPlayer.TrackDescription[] list = keep.toArray(new MediaPlayer.TrackDescription[0]);
        final ArrayList<Integer> onlineRows = subs ? onlineRows() : new ArrayList<>();
        if (list.length == 0 && onlineRows.isEmpty()) { osd(subs ? "This has no subtitles" : "This has one soundtrack"); return; }
        int cur = subs ? mp.getSpuTrack() : mp.getAudioTrack();
        View pickRow = null;
        menuLayer.removeAllViews();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding((int) dp(8), (int) dp(18), (int) dp(8), (int) dp(10));
        TextView head = label(11, accent, medium);
        head.setLetterSpacing(.2f);
        head.setText(spaced(subs ? "Subtitles" : "Audio"));
        head.setPadding((int) dp(18), 0, (int) dp(18), (int) dp(10));
        box.addView(head);
        if (subs) box.addView(delayRow());
        for (final MediaPlayer.TrackDescription d : list) {
            boolean on = d.id == cur;
            LinearLayout r = new LinearLayout(this);
            r.setGravity(Gravity.CENTER_VERTICAL);
            r.setPadding((int) dp(18), (int) dp(11), (int) dp(18), (int) dp(11));
            r.setBackground(shape(on ? alpha(accent, .1f) : Color.TRANSPARENT, 0, 0, 14));
            View dot = new View(this);
            dot.setBackground(shape(on ? accent : Color.TRANSPARENT, 0, 0, 3));
            LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams((int) dp(6), (int) dp(6));
            dl.setMargins(0, 0, (int) dp(12), 0);
            r.addView(dot, dl);
            TextView t = label(16, on ? accent : text, light);
            t.setText(d.id < 0 ? "Off" : trackName(d));
            if (on) t.setShadowLayer(dp(10), 0, 0, alpha(accent, .6f));
            r.addView(t);
            r.setOnClickListener(v -> {
                if (subs) mp.setSpuTrack(d.id);
                else mp.setAudioTrack(d.id);
                remember(subs, d.id, trackName(d));
                if (subs && d.id >= 0)
                    for (java.util.Map.Entry<Integer, Integer> en : onlineTrack.entrySet())
                        if (en.getValue() != null && en.getValue() == d.id) { onlineChosen = en.getKey(); break; }
                osd((subs ? "Subtitles: " : "Audio: ") + (d.id < 0 ? "off" : trackName(d)));
                closeMenu();
            });
            box.addView(r);
            if (on || pickRow == null) pickRow = r;
        }
        if (!onlineRows.isEmpty()) {
            TextView oh = label(10.5f, dim, medium);
            oh.setLetterSpacing(.2f);
            oh.setText(spaced("Online · OpenSubtitles"));
            oh.setPadding((int) dp(18), (int) dp(16), (int) dp(18), (int) dp(6));
            box.addView(oh);
            for (final int i : onlineRows) {
                String[] s = online.get(i);
                LinearLayout r = new LinearLayout(this);
                r.setOrientation(LinearLayout.VERTICAL);
                r.setPadding((int) dp(36), (int) dp(9), (int) dp(18), (int) dp(9));
                TextView t = label(15, text, light);
                t.setText(s[0]);
                r.addView(t);
                if (!s[3].isEmpty()) {
                    TextView rel = label(11, dim, regular);
                    rel.setText(s[3]);
                    rel.setSingleLine(true);
                    rel.setEllipsize(android.text.TextUtils.TruncateAt.END);
                    rel.setPadding(0, (int) dp(3), 0, 0);
                    r.addView(rel);
                }
                r.setOnClickListener(v -> { addOnline(i, true); closeMenu(); });
                box.addView(r);
            }
        }
        ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        sv.addView(box);
        sv.setBackground(shape(panelStrong, line, 1, 22));
        sv.setClickable(true);
        int maxH = (int) (root.getHeight() * 0.62f);
        FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams((int) dp(330), -2, Gravity.BOTTOM | Gravity.END);
        lp.setMargins(0, 0, (int) dp(26) + safeR, (int) dp(118));
        menuLayer.addView(sv, lp);
        sv.post(() -> { if (sv.getHeight() > maxH && maxH > 0) { lp.height = maxH; sv.setLayoutParams(lp); } });
        menuIn(sv, pickRow);
        touch();
    }

    /** Brings a menu in; with a remote or a keyboard, the pick goes to its current row (and back where it was on closing). */
    void menuIn(final View sv, final View row) {
        boolean was = menuLayer.getVisibility() == View.VISIBLE && menuLayer.getAlpha() > .9f;
        if (!was) {
            View f = getCurrentFocus();
            menuFrom = f != null && f.isShown() ? f : null;
            menuLayer.setVisibility(View.VISIBLE);
            menuLayer.setAlpha(0);
            sv.setTranslationY(dp(14));
            menuLayer.animate().alpha(1).setDuration(200).start();
            sv.animate().translationY(0).setDuration(320).setInterpolator(new DecelerateInterpolator()).start();
        }
        if (row != null) sv.post(() -> { if (!sv.isInTouchMode() && row.isAttachedToWindow()) row.requestFocus(); });
    }

    void closeMenu() {
        if (menuLayer == null || menuLayer.getVisibility() != View.VISIBLE) return;
        final View back = menuFrom;
        menuFrom = null;
        menuLayer.animate().alpha(0).setDuration(180).withEndAction(() -> {
            menuLayer.setVisibility(View.GONE);
            menuLayer.removeAllViews();
            immersive();
            if (back != null && back.isShown() && !back.isInTouchMode()) back.requestFocus();
        }).start();
        touch();
    }

    // ------------------------------------------------------------------ More: speed, a sleep timer, the sound's timing

    interface Pick { boolean run(); }   // true: the menu stays (the row drew it again)

    /** A menu of choices, in the look of the track menus. */
    void optionMenu(String title, String hint, String[] labels, int on, final Pick[] acts) { optionMenu(title, hint, labels, on, on, acts); }

    /** on: the row marked as chosen. focus: the row a remote starts on. */
    void optionMenu(String title, String hint, String[] labels, int on, int focus, final Pick[] acts) {
        menuLayer.removeAllViews();
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding((int) dp(8), (int) dp(18), (int) dp(8), (int) dp(10));
        TextView head = label(11, accent, medium);
        head.setLetterSpacing(.2f);
        head.setText(spaced(title));
        head.setPadding((int) dp(18), 0, (int) dp(18), (int) dp(10));
        box.addView(head);
        if (hint != null) {
            TextView t = label(12, dim, regular);
            t.setText(hint);
            t.setPadding((int) dp(18), 0, (int) dp(18), (int) dp(8));
            box.addView(t);
        }
        View pick = null;
        for (int i = 0; i < labels.length; i++) {
            final int n = i;
            boolean is = i == on;
            LinearLayout r = new LinearLayout(this);
            r.setGravity(Gravity.CENTER_VERTICAL);
            r.setPadding((int) dp(18), (int) dp(11), (int) dp(18), (int) dp(11));
            final GradientDrawable plain = shape(is ? alpha(accent, .1f) : Color.TRANSPARENT, 0, 0, 14);
            r.setBackground(plain);
            View dot = new View(this);
            dot.setBackground(shape(is ? accent : Color.TRANSPARENT, 0, 0, 3));
            LinearLayout.LayoutParams dl = new LinearLayout.LayoutParams((int) dp(6), (int) dp(6));
            dl.setMargins(0, 0, (int) dp(12), 0);
            r.addView(dot, dl);
            TextView t = label(16, is ? accent : text, light);
            t.setText(labels[i]);
            r.addView(t);
            r.setFocusable(true);
            r.setDefaultFocusHighlightEnabled(false);
            r.setOnFocusChangeListener((v, has) -> v.setBackground(has ? shape(alpha(Color.WHITE, .14f), Color.WHITE, 1.5f, 14) : plain));
            r.setOnClickListener(v -> { if (!acts[n].run()) closeMenu(); });
            box.addView(r);
            if (i == focus || pick == null) pick = r;
        }
        ScrollView sv = new ScrollView(this);
        sv.setVerticalScrollBarEnabled(false);
        sv.addView(box);
        sv.setBackground(shape(panelStrong, line, 1, 22));
        sv.setClickable(true);
        final int maxH = (int) (root.getHeight() * 0.62f);
        final FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams((int) dp(330), -2, Gravity.BOTTOM | Gravity.END);
        lp.setMargins(0, 0, (int) dp(26) + safeR, (int) dp(118));
        menuLayer.addView(sv, lp);
        sv.post(() -> { if (sv.getHeight() > maxH && maxH > 0) { lp.height = maxH; sv.setLayoutParams(lp); } });
        menuIn(sv, pick);
        touch();
    }

    static String speedLabel(float s) {
        String t = String.format(Locale.ROOT, "%.2f", s);
        if (t.contains(".")) t = t.replaceAll("0+$", "").replaceAll("\\.$", "");
        return t + "×";
    }

    long audioDelayMs() { return prefs.getLong("audioDelay", 0); }
    static String delayWords(long v) { return v == 0 ? "in sync" : Math.abs(v) + " ms " + (v < 0 ? "earlier" : "later"); }

    static String sleepWords() {
        if (sleepAtEnd) return "when this ends";
        if (sleepAt == 0) return "off";
        long left = sleepAt - SystemClock.elapsedRealtime();
        return left <= 60000 ? "under a minute" : (left + 59999) / 60000 + " min left";
    }

    /** True while the sleep timer says this video's end is where the evening stops (no next episode). */
    static boolean sleepHoldsEnd() { return sleepAtEnd || (sleepAt != 0 && sleepAt <= SystemClock.elapsedRealtime() + 20000); }

    void showMore() {
        if (room) {
            optionMenu("More", null, new String[] { "Sound timing  ·  " + delayWords(audioDelayMs()) }, -1, new Pick[] { () -> { showTiming(); return true; } });
            return;
        }
        optionMenu("More", null,
                new String[] { "Speed  ·  " + speedLabel(speed), "Sleep timer  ·  " + sleepWords(), "Sound timing  ·  " + delayWords(audioDelayMs()) }, -1,
                new Pick[] { () -> { showSpeed(); return true; }, () -> { showSleep(); return true; }, () -> { showTiming(); return true; } });
    }

    void showSpeed() {
        String[] names = new String[SPEEDS.length];
        Pick[] acts = new Pick[SPEEDS.length];
        int on = -1;
        for (int i = 0; i < SPEEDS.length; i++) {
            final float v = SPEEDS[i];
            names[i] = v == 1 ? "Normal" : speedLabel(v);
            if (v == speed) on = i;
            acts[i] = () -> { setSpeed(v); return false; };
        }
        optionMenu("Speed", "Voices keep their pitch.", names, on, acts);
    }

    void showSleep() {
        final int[] mins = { 15, 30, 45, 60, 90 };
        String[] names = new String[mins.length + 2];
        Pick[] acts = new Pick[mins.length + 2];
        boolean off = sleepAt == 0 && !sleepAtEnd;
        names[0] = "Off";
        acts[0] = () -> { setSleep(0, false); return false; };
        for (int i = 0; i < mins.length; i++) {
            final int m = mins[i];
            names[i + 1] = m + " minutes";
            acts[i + 1] = () -> { setSleep(m, false); return false; };
        }
        names[mins.length + 1] = "When this video ends";
        acts[mins.length + 1] = () -> { setSleep(0, true); return false; };
        optionMenu("Sleep timer", off ? "Pauses the video and keeps your place. It carries on into the next episode." : "Now: " + sleepWords() + ".",
                names, off ? 0 : sleepAtEnd ? mins.length + 1 : -1, acts);
    }

    void showTiming() { showTiming(audioDelayMs() == 0 ? 2 : 0); }

    void showTiming(int focus) {
        optionMenu("Sound timing", "Now: " + delayWords(audioDelayMs()) + ". Lips move before you hear them (Bluetooth)? Make the sound earlier. Kept for every video.",
                new String[] { "Sound earlier  (−50 ms)", "Sound later  (+50 ms)", "Back in sync" }, audioDelayMs() == 0 ? 2 : -1, focus,
                new Pick[] { () -> { audioDelayBy(-50); showTiming(0); return true; }, () -> { audioDelayBy(50); showTiming(1); return true; }, () -> { audioDelayBy(0); showTiming(2); return true; } });
    }

    /** Faster or slower. libVLC stretches the sound in time, so voices keep their pitch (--audio-time-stretch above). */
    void setSpeed(float s) {
        if (room) { osd("In a room everyone plays at the same speed", 2200); return; }
        speed = Math.max(.5f, Math.min(2, s));
        mp.setRate(speed);
        osd(speed == 1 ? "Normal speed" : "Speed " + speedLabel(speed), 1600);
        Wlog.i(TAG, "speed " + speedLabel(speed));
    }

    void speedBy(int step) {
        int i = 2;
        for (int k = 0; k < SPEEDS.length; k++) if (SPEEDS[k] == speed) i = k;
        setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, i + step))]);
    }

    /** Moves the sound earlier (-) or later (+) against the picture; 0 puts it back. Remembered for next time. */
    void audioDelayBy(long ms) {
        long v = ms == 0 ? 0 : Math.max(-3000, Math.min(3000, audioDelayMs() + ms));
        prefs.edit().putLong("audioDelay", v).apply();
        mp.setAudioDelay(v * 1000);
        osd(v == 0 ? "Sound in sync" : "Sound " + Math.abs(v) + " ms " + (v < 0 ? "earlier" : "later"), 1600);
        Wlog.i(TAG, "audio delay " + v + " ms");
    }

    void setSleep(int minutes, boolean atEnd) {
        sleepAtEnd = atEnd;
        sleepAt = minutes > 0 ? SystemClock.elapsedRealtime() + minutes * 60000L : 0;
        sleepWarned = false;
        osd(atEnd ? "Pausing when this video ends" : minutes > 0 ? "Pausing in " + minutes + " minutes" : "Sleep timer off", 2200);
        Wlog.i(TAG, "sleep timer " + (atEnd ? "at the end" : minutes > 0 ? minutes + " min" : "off"));
    }

    /** With every tick once the video plays: the speed and the sound's timing go on, and the sleep timer is watched. */
    void extrasTick() {
        if (playingSince == 0 || mp == null || mp.isReleased()) return;
        long now = SystemClock.elapsedRealtime();
        if (!speedApplied) {
            speedApplied = true;
            // a timer that ran out while nothing played is over, unless this is the next episode it was waiting for
            if (freshLoad && sleepAt != 0 && sleepAt <= now && !(sleepCarry && sleepAt > now - 600000)) sleepAt = 0;
            sleepCarry = false; freshLoad = false;
            if (room) { if (mp.getRate() != 1) mp.setRate(1); }   // the room sets the pace
            else if (speed != 1) { mp.setRate(speed); osd("Speed " + speedLabel(speed), 2600); }
        }
        if (!audioDelayApplied && mp.isPlaying() && mp.getTime() > 300) {
            audioDelayApplied = true;
            if (audioDelayMs() != 0) mp.setAudioDelay(audioDelayMs() * 1000);
            if (subDelayMs != 0) mp.setSpuDelay(subDelayMs * 1000);   // after the same video was opened again
        }
        if (sleepAt != 0 && !room && !away) {   // while the connection is gone, awayTick minds it
            long left = sleepAt - now;
            if (left <= 0 && nextNote != null && nextSpin) return;   // the next episode is on its way: it pauses as that arrives
            if (left <= 0) {
                sleepAt = 0;
                sleepWarned = false;
                if (mp.isPlaying()) mp.pause();
                savePosition();
                showControls(true);
                osd("Sleep timer: paused", 6000);
                Wlog.i(TAG, "sleep timer paused the video");
            } else if (left <= 60000 && !sleepWarned) { sleepWarned = true; osd("Pausing in a minute", 3000); }
        }
    }

    static String clock(long ms) {
        long s = Math.max(0, ms / 1000);
        return String.format(Locale.US, "%d:%02d:%02d", s / 3600, (s / 60) % 60, s % 60);
    }

    // ------------------------------------------------------------------ the seek bar

    /** A thin rail of light: the played part in the accent with a glow, a bright thumb, and the time in a bubble while dragging. */
    final class SeekView extends View {
        float frac, scrub;
        boolean scrubbing;
        float grow;
        ValueAnimator anim;
        final Paint rail = new Paint(Paint.ANTI_ALIAS_FLAG), played = new Paint(Paint.ANTI_ALIAS_FLAG), knob = new Paint(Paint.ANTI_ALIAS_FLAG),
                bubble = new Paint(Paint.ANTI_ALIAS_FLAG), bubbleLine = new Paint(Paint.ANTI_ALIAS_FLAG), bubbleText = new Paint(Paint.ANTI_ALIAS_FLAG);
        final RectF r = new RectF();

        SeekView(Context c) {
            super(c);
            rail.setColor(alpha(Color.WHITE, .18f));
            played.setShadowLayer(dp(6), 0, 0, accent);
            knob.setColor(text);
            knob.setShadowLayer(dp(8), 0, 0, accent);
            bubble.setColor(panelStrong);
            bubbleLine.setStyle(Paint.Style.STROKE);
            bubbleLine.setStrokeWidth(dp(1));
            bubbleLine.setColor(line);
            bubbleText.setColor(text);
            bubbleText.setTextSize(dp(12.5f));
            bubbleText.setTypeface(regular);
            bubbleText.setTextAlign(Paint.Align.CENTER);
        }

        void set(float f) {
            f = Math.max(0, Math.min(1, f));
            if (Math.abs(f - frac) < 0.0002f) return;
            frac = f;
            invalidate();
        }

        void growTo(float to) {
            if (anim != null) anim.cancel();
            anim = ValueAnimator.ofFloat(grow, to);
            anim.setDuration(to > grow ? 160 : 260);
            anim.addUpdateListener(a -> { grow = (float) a.getAnimatedValue(); invalidate(); });
            anim.start();
        }

        float x0() { return dp(10); }
        float x1() { return getWidth() - dp(10); }
        float railY() { return getHeight() - dp(22); }

        @Override
        protected void onDraw(Canvas c) {
            float x0 = x0(), x1 = x1(), y = railY();
            float th = dp(3) * (1 + .7f * grow);
            r.set(x0, y - th / 2, x1, y + th / 2);
            c.drawRoundRect(r, th / 2, th / 2, rail);
            float f = scrubbing ? scrub : frac;
            float px = x0 + (x1 - x0) * f;
            if (px > x0 + 1) {
                played.setShader(new LinearGradient(x0, 0, px, 0, mix(accent, Color.WHITE, .25f), accent, Shader.TileMode.CLAMP));
                r.set(x0, y - th / 2, px, y + th / 2);
                c.drawRoundRect(r, th / 2, th / 2, played);
            }
            c.drawCircle(px, y, dp(6.5f) * (1 + .3f * grow), knob);
            if (grow > 0.01f && length > 0) {
                String s = clock((long) (length * f));
                float w = bubbleText.measureText(s) + dp(22), h = dp(25);
                float bx = Math.max(0, Math.min(getWidth() - w, px - w / 2)), by = y - dp(18) - h;
                int a = (int) (255 * grow);
                bubble.setAlpha(a * Color.alpha(panelStrong) / 255);
                bubbleLine.setAlpha(a * Color.alpha(line) / 255);
                bubbleText.setAlpha(a);
                r.set(bx, by, bx + w, by + h);
                c.drawRoundRect(r, h / 2, h / 2, bubble);
                c.drawRoundRect(r, h / 2, h / 2, bubbleLine);
                c.drawText(s, bx + w / 2, by + h / 2 + dp(4.3f), bubbleText);
            }
        }

        @Override
        public boolean onTouchEvent(MotionEvent e) {
            float f = (e.getX() - x0()) / Math.max(1, x1() - x0());
            f = Math.max(0, Math.min(1, f));
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    scrubbing = true;
                    scrub = f;
                    getParent().requestDisallowInterceptTouchEvent(true);
                    growTo(1);
                    touch();
                    return true;
                case MotionEvent.ACTION_MOVE:
                    scrub = f;
                    if (length > 0) tTime.setText(clock((long) (length * f)));
                    invalidate();
                    touch();
                    return true;
                case MotionEvent.ACTION_UP:
                    scrub = f;
                    if (length > 0) seekTo((long) (length * f));
                    frac = f;
                    scrubbing = false;
                    growTo(0);
                    touch();
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    scrubbing = false;
                    growTo(0);
                    return true;
                default:
                    return true;
            }
        }
    }

    // ------------------------------------------------------------------ the waiting ring

    /** Three thin ribbons of light wound into a ring, each rippling at its own pace so they drift through each other
        the way the menu's waves do, while the ring turns slowly and a spark runs round the brightest one. No words. */
    final class RingView extends View {
        final Paint[] pens = new Paint[3];
        final Paint spark = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path p = new Path();
        final long born = SystemClock.uptimeMillis();
        final double[] lobes = { 3, 4, 5 }, speed = { 1.25, -0.9, 0.65 }, amp = { 3.4, 2.6, 2.0 }, phase = { 0, 2.1, 4.2 };
        boolean wanted;

        RingView(Context c) {
            super(c);
            float[] alphaOf = { .95f, .5f, .3f }, thick = { 1.9f, 1.3f, 1.0f };
            int soft = mix(accent, Color.WHITE, .5f);
            for (int i = 0; i < 3; i++) {
                Paint q = new Paint(Paint.ANTI_ALIAS_FLAG);
                q.setStyle(Paint.Style.STROKE);
                q.setStrokeJoin(Paint.Join.ROUND);
                q.setStrokeWidth(dp(thick[i]));
                q.setColor(alpha(i == 0 ? accent : soft, alphaOf[i]));
                if (i == 0) q.setShadowLayer(dp(7), 0, 0, accent);
                pens[i] = q;
            }
            spark.setColor(Color.WHITE);
            spark.setShadowLayer(dp(5), 0, 0, accent);
        }

        void setWanted(boolean w) {
            wanted = w;
            if (w) postInvalidateOnAnimation();
        }

        double radius(int i, double a, double t, double r0, float u) {
            double breathe = .65 + .35 * Math.sin(t * 1.1 + i * 1.7);
            return r0 + u * (amp[i] * breathe * Math.sin(lobes[i] * a + speed[i] * t * 2 + phase[i]) + 1.2 * Math.sin(2 * a - t * .8 + i));
        }

        @Override
        protected void onDraw(Canvas c) {
            if (!wanted && getAlpha() < .01f) return;
            double t = (SystemClock.uptimeMillis() - born) / 1000.0;
            float u = getWidth() / 96f * 1.25f;   // the PC's ring is drawn in a 76-unit box
            double cx = getWidth() / 2.0, cy = getHeight() / 2.0, r0 = Math.min(cx, cy) - 14 * u;
            double turn = t * .55;
            final int n = 120;
            for (int i = 2; i >= 0; i--) {
                p.reset();
                for (int j = 0; j < n; j++) {
                    double a = j * 2 * Math.PI / n;
                    double r = radius(i, a, t, r0, u);
                    float x = (float) (cx + r * Math.cos(a + turn)), y = (float) (cy + r * Math.sin(a + turn));
                    if (j == 0) p.moveTo(x, y);
                    else p.lineTo(x, y);
                }
                p.close();
                c.drawPath(p, pens[i]);
            }
            double sa = t * 2.4;
            double sr = radius(0, sa, t, r0, u);
            float pulse = (float) (2.1 + .5 * Math.sin(t * 5)) * u;
            c.drawCircle((float) (cx + sr * Math.cos(sa + turn)), (float) (cy + sr * Math.sin(sa + turn)), pulse, spark);
            postInvalidateOnAnimation();
        }
    }

    // ------------------------------------------------------------------ the play/pause flash

    /** A glass disc that swells and fades, with the glyph of what just happened. */
    final class FlashView extends View {
        final Paint disc = new Paint(Paint.ANTI_ALIAS_FLAG), rim = new Paint(Paint.ANTI_ALIAS_FLAG), glyph = new Paint(Paint.ANTI_ALIAS_FLAG);
        int shape = Btn.PLAY;

        FlashView(Context c) {
            super(c);
            disc.setColor(panel);
            disc.setShadowLayer(dp(22), 0, 0, alpha(accent, .55f));
            rim.setStyle(Paint.Style.STROKE);
            rim.setStrokeWidth(dp(1));
            rim.setColor(alpha(Color.WHITE, .22f));
            glyph.setColor(text);
            setAlpha(0);
        }

        void show(int s) {
            shape = s;
            invalidate();
            animate().cancel();
            setAlpha(1);
            setScaleX(.86f);
            setScaleY(.86f);
            animate().scaleX(1.12f).scaleY(1.12f).alpha(0).setStartDelay(120).setDuration(560).setInterpolator(new DecelerateInterpolator()).start();
        }

        @Override
        protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f, r = dp(52);
            c.drawCircle(cx, cy, r, disc);
            c.drawCircle(cx, cy, r, rim);
            float u = dp(34) / 24f;
            c.translate(cx - 12 * u, cy - 12 * u);
            if (shape == Btn.PAUSE) {
                c.drawRect(7 * u, 5 * u, 10.5f * u, 19 * u, glyph);
                c.drawRect(13.5f * u, 5 * u, 17 * u, 19 * u, glyph);
            } else {
                Path p = new Path();
                p.moveTo(8 * u, 5 * u); p.lineTo(19 * u, 12 * u); p.lineTo(8 * u, 19 * u); p.close();
                c.drawPath(p, glyph);
            }
        }
    }

    // ------------------------------------------------------------------ line-art buttons, drawn like the PC player's

    /** Autoplay: a small switch, its knob showing play (on) or pause (off). */
    final class AutoSwitch extends View {
        final Paint q = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path tri = new Path();
        float at;
        AutoSwitch(Context c) { super(c); setClickable(true); setFocusable(true); setOnFocusChangeListener((v, has) -> invalidate()); show(false); }
        void show(boolean move) {
            float to = autoplay() ? 1 : 0;
            setContentDescription(autoplay() ? "Autoplay is on" : "Autoplay is off");
            if (!move) { at = to; invalidate(); return; }
            android.animation.ValueAnimator v = android.animation.ValueAnimator.ofFloat(at, to).setDuration(160);
            v.addUpdateListener(x -> { at = (Float) x.getAnimatedValue(); invalidate(); });
            v.start();
        }
        @Override protected void onDraw(Canvas c) {
            float cx = getWidth() / 2f, cy = getHeight() / 2f, w = dp(17), k = dp(10);
            boolean on = autoplay();
            if (isFocused()) { q.setColor(alpha(Color.WHITE, .14f)); c.drawCircle(cx, cy, Math.min(cx, cy) - dp(1), q); }
            q.setColor(on ? alpha(accent, .75f) : alpha(Color.WHITE, .28f));
            c.drawRoundRect(cx - w, cy - dp(7), cx + w, cy + dp(7), dp(7), dp(7), q);
            float x = cx - dp(8) + at * dp(16);
            q.setColor(Color.WHITE);
            c.drawCircle(x, cy, k, q);
            q.setColor(0xFF12141C);
            if (on) {
                tri.reset();
                tri.moveTo(x - dp(2.8f), cy - dp(4.2f)); tri.lineTo(x + dp(4.4f), cy); tri.lineTo(x - dp(2.8f), cy + dp(4.2f)); tri.close();
                c.drawPath(tri, q);
            } else {
                c.drawRect(x - dp(3.6f), cy - dp(4), x - dp(1.1f), cy + dp(4), q);
                c.drawRect(x + dp(1.1f), cy - dp(4), x + dp(3.6f), cy + dp(4), q);
            }
        }
    }

    final class Btn extends View {
        static final int PLAY = 0, PAUSE = 1, BACK10 = 2, FWD30 = 3, AUDIO = 4, SUBS = 5, ASPECT = 6, BACK = 7, NEXT = 8, SKIP = 9, CROP = 10, VOLUME = 11, MUTED = 12, MORE = 13;
        int shape;
        final boolean primary;
        float iconDp = 22;
        int tint = Color.WHITE;
        final Paint stroke = new Paint(Paint.ANTI_ALIAS_FLAG), fill = new Paint(Paint.ANTI_ALIAS_FLAG), label = new Paint(Paint.ANTI_ALIAS_FLAG),
                bg = new Paint(Paint.ANTI_ALIAS_FLAG), ringP = new Paint(Paint.ANTI_ALIAS_FLAG);
        final Path p = new Path();
        final RectF r = new RectF();

        final android.graphics.Rect textBox = new android.graphics.Rect();
        Btn(Context c, int shape, boolean primary) {
            super(c);
            this.shape = shape;
            this.primary = primary;
            setContentDescription(NAMES[shape]);
            stroke.setStyle(Paint.Style.STROKE);
            stroke.setStrokeCap(Paint.Cap.ROUND);
            stroke.setStrokeJoin(Paint.Join.ROUND);
            label.setTextAlign(Paint.Align.CENTER);
            label.setTypeface(medium);
            ringP.setStyle(Paint.Style.STROKE);
            setClickable(true);
        }

        void setShape(int s) { if (s != shape) { shape = s; setContentDescription(NAMES[s]); invalidate(); } }
        // for TV remotes (each one can be picked) and screen readers (each one says what it is)
        { setFocusable(true); setDefaultFocusHighlightEnabled(false); }
        final String[] NAMES = { "Play", "Pause", "Back 10 seconds", "Forward 30 seconds", "Audio track", "Subtitles", "Aspect ratio", "Back", "Next episode", "Skip", "Crop", "Volume", "Volume (muted)", "More: speed, sleep timer, sound timing" };

        @Override
        protected void drawableStateChanged() {
            super.drawableStateChanged();
            animate().cancel();
            animate().scaleX(isPressed() ? .9f : 1).scaleY(isPressed() ? .9f : 1).setDuration(isPressed() ? 90 : 220).start();
            invalidate();
        }

        @Override
        protected void onDraw(Canvas c) {
            float w = getWidth(), h = getHeight(), cx = w / 2, cy = h / 2, rad = Math.min(w, h) / 2 - dp(1.5f);
            boolean down = isPressed() || isFocused();   // a TV remote's pick shows like a press
            if (primary) {
                bg.setColor(alpha(accent, down ? .32f : .16f));
                c.drawCircle(cx, cy, rad, bg);
                ringP.setStrokeWidth(dp(1.2f));
                ringP.setColor(alpha(accent, .6f));
                c.drawCircle(cx, cy, rad, ringP);
            } else if (down) {
                bg.setColor(alpha(Color.WHITE, isFocused() ? .16f : .1f));
                c.drawCircle(cx, cy, rad, bg);
            }
            if (isFocused()) {   // a TV remote's pick: a bright ring, seen from across the room
                ringP.setStrokeWidth(dp(2.2f));
                ringP.setColor(Color.WHITE);
                ringP.setShadowLayer(dp(8), 0, 0, accent);
                c.drawCircle(cx, cy, rad - dp(1), ringP);
                ringP.setShadowLayer(0, 0, 0, 0);
            }
            int col = tint;
            stroke.setColor(col);
            fill.setColor(col);
            label.setColor(col);
            float glow = down ? dp(8) : 0;
            stroke.setShadowLayer(glow, 0, 0, glow > 0 ? accent : 0);
            fill.setShadowLayer(glow, 0, 0, glow > 0 ? accent : 0);
            float u = dp(iconDp) / 24f;
            c.save();
            c.translate(cx - 12 * u, cy - 12 * u);
            stroke.setStrokeWidth(1.75f * u);
            p.reset();
            switch (shape) {
                case PLAY: p.moveTo(8 * u, 5 * u); p.lineTo(19 * u, 12 * u); p.lineTo(8 * u, 19 * u); p.close(); c.drawPath(p, fill); break;
                case PAUSE: c.drawRect(7 * u, 5 * u, 10.5f * u, 19 * u, fill); c.drawRect(13.5f * u, 5 * u, 17 * u, 19 * u, fill); break;
                case BACK10: case FWD30: {
                    // a ring open at the top, the arrowhead at its top end pointing into the gap
                    // (left: back, right: forward), the number in the middle of the ring
                    boolean back = shape == BACK10;
                    r.set(4.5f * u, 4.5f * u, 19.5f * u, 19.5f * u);
                    c.drawArc(r, back ? -90 : -30, 300, false, stroke);
                    float s = 2.8f * u, dx = back ? s : -s;
                    p.moveTo(12 * u + dx, 4.5f * u - s); p.lineTo(12 * u, 4.5f * u); p.lineTo(12 * u + dx, 4.5f * u + s);
                    c.drawPath(p, stroke);
                    String n = back ? "10" : "30";
                    label.setTextSize(7.4f * u);
                    label.getTextBounds(n, 0, n.length(), textBox);
                    c.drawText(n, 12 * u, 12 * u - (textBox.top + textBox.bottom) / 2f, label);
                    break;
                }
                case NEXT:
                    p.moveTo(5.5f * u, 5.5f * u); p.lineTo(15 * u, 12 * u); p.lineTo(5.5f * u, 18.5f * u); p.close();
                    p.moveTo(18.5f * u, 5.5f * u); p.lineTo(18.5f * u, 18.5f * u);
                    c.drawPath(p, stroke);
                    break;
                case AUDIO:
                    p.moveTo(9 * u, 18 * u); p.lineTo(9 * u, 7 * u); p.lineTo(20 * u, 5 * u); p.lineTo(20 * u, 16 * u);
                    c.drawPath(p, stroke);
                    c.drawCircle(6.5f * u, 18 * u, 2.5f * u, stroke);
                    c.drawCircle(17.5f * u, 16 * u, 2.5f * u, stroke);
                    break;
                case SUBS:
                    r.set(3 * u, 6 * u, 21 * u, 18 * u);
                    c.drawRoundRect(r, 2 * u, 2 * u, stroke);
                    c.drawLine(6.5f * u, 11 * u, 10 * u, 11 * u, stroke);
                    c.drawLine(12 * u, 11 * u, 17.5f * u, 11 * u, stroke);
                    c.drawLine(6.5f * u, 14.5f * u, 14 * u, 14.5f * u, stroke);
                    break;
                case ASPECT:
                    p.moveTo(4 * u, 9 * u); p.lineTo(4 * u, 4 * u); p.lineTo(9 * u, 4 * u);
                    p.moveTo(15 * u, 4 * u); p.lineTo(20 * u, 4 * u); p.lineTo(20 * u, 9 * u);
                    p.moveTo(20 * u, 15 * u); p.lineTo(20 * u, 20 * u); p.lineTo(15 * u, 20 * u);
                    p.moveTo(9 * u, 20 * u); p.lineTo(4 * u, 20 * u); p.lineTo(4 * u, 15 * u);
                    c.drawPath(p, stroke);
                    break;
                case BACK:
                    p.moveTo(14.5f * u, 5 * u); p.lineTo(7.5f * u, 12 * u); p.lineTo(14.5f * u, 19 * u);
                    c.drawPath(p, stroke);
                    break;
                case CROP:
                    p.moveTo(7 * u, 3 * u); p.lineTo(7 * u, 17 * u); p.lineTo(21 * u, 17 * u);
                    p.moveTo(3 * u, 7 * u); p.lineTo(17 * u, 7 * u); p.lineTo(17 * u, 21 * u);
                    c.drawPath(p, stroke);
                    break;
                case VOLUME: case MUTED:
                    p.moveTo(4 * u, 9 * u); p.lineTo(8 * u, 9 * u); p.lineTo(13 * u, 5 * u); p.lineTo(13 * u, 19 * u); p.lineTo(8 * u, 15 * u); p.lineTo(4 * u, 15 * u); p.close();
                    c.drawPath(p, stroke);
                    p.reset();
                    if (shape == MUTED) { p.moveTo(16.5f * u, 9.5f * u); p.lineTo(21.5f * u, 14.5f * u); p.moveTo(21.5f * u, 9.5f * u); p.lineTo(16.5f * u, 14.5f * u); }
                    else { r.set(11 * u, 8 * u, 18 * u, 16 * u); p.addArc(r, -55, 110); r.set(10 * u, 5 * u, 21.5f * u, 19 * u); p.addArc(r, -55, 110); }
                    c.drawPath(p, stroke);
                    break;
                case SKIP:
                    p.moveTo(4 * u, 6 * u); p.lineTo(11 * u, 12 * u); p.lineTo(4 * u, 18 * u); p.close();
                    p.moveTo(11 * u, 6 * u); p.lineTo(18 * u, 12 * u); p.lineTo(11 * u, 18 * u); p.close();
                    c.drawPath(p, fill);
                    c.drawLine(19.5f * u, 6 * u, 19.5f * u, 18 * u, stroke);
                    break;
                case MORE:
                    c.drawCircle(5.5f * u, 12 * u, 1.7f * u, fill);
                    c.drawCircle(12 * u, 12 * u, 1.7f * u, fill);
                    c.drawCircle(18.5f * u, 12 * u, 1.7f * u, fill);
                    break;
                default:
                    break;
            }
            c.restore();
        }
    }
}
