package com.rdwave.app;

import android.app.Activity;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.os.Environment;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Map;

/**
 * RD Wave for Android: the shared interface in a WebView. Its files are served from the app's
 * assets at https://app.rdwave/, and /x forwards the page's web requests natively, since
 * Real-Debrid's API doesn't allow calls from web pages.
 */
public class MainActivity extends Activity {
    static final String HOST = "app.rdwave";
    static final String HOME = "https://" + HOST + "/index.html";

    WebView web;
    String pendingMagnet;
    boolean loaded;
    /** The open RD Wave page, for the player and the downloader to talk to (null while it's closed). */
    static volatile MainActivity live;

    /** Runs a line of script in the page (any thread). */
    void js(final String code) {
        runOnUiThread(new Runnable() {
            @Override
            public void run() { if (web != null && loaded) web.evaluateJavascript(code, null); }
        });
    }

    @Override
    protected void onCreate(Bundle saved) {
        keepSounds();
        super.onCreate(saved);
        Wlog.init(this);
        live = this;
        Downloads.get(this).kick();   // downloads the app was closed in the middle of carry on
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);
        Relay.debug = debuggable;
        if (debuggable) {
            try { Relay.get(); } catch (IOException ignored) { }   // test builds: up from the start, to measure it
        }

        web = new WebView(this);
        // While the player is in front this page is out of sight, and Android freezes an unseen page's renderer:
        // Next episode, a room's sync and the pop quiz all run here, so it keeps the priority of a visible page.
        if (Build.VERSION.SDK_INT >= 26) web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        web.setBackgroundColor(0xFF06122C);
        setContentView(web);
        edgeToEdge();

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);   // the menu music and start-up chime play on their own
        s.setUserAgentString(s.getUserAgentString() + " RDWave/1.0");

        web.addJavascriptInterface(new Bridge(), "AndroidHost");
        web.setWebViewClient(new Client());
        web.setWebChromeClient(new Chrome());

        // a magnet link opened RD Wave once: not again when Android rebuilds the screen or reopens it from Recents
        if (saved == null && (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) == 0) takeMagnet(getIntent());
        if (saved != null && web.restoreState(saved) != null) loaded = true;
        else web.loadUrl(HOME);
    }

    // The page draws all the way to the screen's edges (sky behind the status bar and the camera);
    // it is told how much room the bars and the cutout take, and keeps its controls clear of them.
    String insetJs;

    void edgeToEdge() {
        Window w = getWindow();
        w.setStatusBarColor(0);
        w.setNavigationBarColor(0);
        if (Build.VERSION.SDK_INT >= 29) {
            w.setStatusBarContrastEnforced(false);
            w.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams lp = w.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            w.setAttributes(lp);
        }
        if (Build.VERSION.SDK_INT >= 30) w.setDecorFitsSystemWindows(false);
        else w.getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        web.setOnApplyWindowInsetsListener((v, ins) -> {
            int t, b, l, r;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = ins.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                t = i.top; b = i.bottom; l = i.left; r = i.right;
            } else {
                t = ins.getSystemWindowInsetTop(); b = ins.getSystemWindowInsetBottom(); l = ins.getSystemWindowInsetLeft(); r = ins.getSystemWindowInsetRight();
            }
            float d = getResources().getDisplayMetrics().density;
            insetJs = "(function(){if(!document.documentElement)return;var s=document.documentElement.style;s.setProperty('--sat','" + Math.round(t / d) + "px');s.setProperty('--sab','"
                    + Math.round(b / d) + "px');s.setProperty('--sal','" + Math.round(l / d) + "px');s.setProperty('--sar','" + Math.round(r / d) + "px');})()";
            applyInsets();
            return ins;
        });
    }

    void applyInsets() {
        if (insetJs != null && web != null) web.evaluateJavascript(insetJs, null);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        takeMagnet(intent);
        if (loaded) deliverMagnet();
    }

    // The page fades its menu music out while the app is in the background or a video plays over it.
    @Override
    protected void onPause() {
        super.onPause();
        resumed = false;
        if (web != null) web.evaluateJavascript("window.onAppPause && window.onAppPause()", null);
        vizStop();
    }

    /** In front right now (the player reads this). */
    volatile boolean resumed;

    /** A video is playing in its small window over the app. */
    boolean underVideo() {
        final PlayerActivity p = PlayerActivity.live;
        return p != null && p.pip && !p.isFinishing() && !p.isDestroyed();
    }

    @Override
    protected void onResume() {
        super.onResume();
        Images.resumed();   // back in the app, perhaps on another network: there, servers it couldn't reach get another try
        resumed = true;
        // (not while a video plays in its small window over the app: the menu's music stays off under it; the player
        // says so when it closes)
        if (web != null && loaded) web.evaluateJavascript(underVideo() ? "window.onAppPause && window.onAppPause()" : "window.onAppResume && window.onAppResume()", null);
        if (vizWanted) vizStart();
    }

    @Override
    protected void onDestroy() {
        if (live == this) live = null;
        vizStop();
        super.onDestroy();
    }

    /** Asks once to show download progress in the notifications (Android 13 and later need permission). */
    void askNotifications() {
        if (Build.VERSION.SDK_INT < 33) return;
        if (checkSelfPermission("android.permission.POST_NOTIFICATIONS") == android.content.pm.PackageManager.PERMISSION_GRANTED) return;
        android.content.SharedPreferences p = getSharedPreferences("wave", MODE_PRIVATE);
        if (p.getBoolean("askedNotifications", false)) return;
        p.edit().putBoolean("askedNotifications", true).apply();
        requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, 3);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        if (web != null) web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        // The page decides: close a dialog or title page, go back to Movies, or let the app close.
        if (web == null) { super.onBackPressed(); return; }
        web.evaluateJavascript("(window.onAndroidBack && window.onAndroidBack()) ? 'yes' : 'no'", new ValueCallback<String>() {
            @Override
            public void onReceiveValue(String v) {
                if (v == null || !v.contains("yes")) finish();
            }
        });
    }

    void takeMagnet(Intent i) {
        if (i != null && Intent.ACTION_VIEW.equals(i.getAction()) && i.getData() != null && "magnet".equals(i.getData().getScheme())) {
            pendingMagnet = i.getDataString();
            setIntent(new Intent(Intent.ACTION_MAIN));   // taken: this screen no longer carries it
        }
    }

    void deliverMagnet() {
        if (pendingMagnet == null) return;
        String m = JSONObject.quote(pendingMagnet);
        pendingMagnet = null;
        if (web != null) web.evaluateJavascript("window.onMagnet && window.onMagnet(" + m + ")", null);
    }

    // ------------------------------------------------------------------ requests from the page

    class Client extends WebViewClient {
        /** Android ended the page's renderer (it crashed, or the phone needed the memory): open the page again instead of closing RD Wave. */
        @Override
        public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail d) {
            Wlog.w("RDWave.Page", "the page stopped (" + (d != null && d.didCrash() ? "it crashed" : "Android ended it, probably for memory") + "); opening it again");
            if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view);
            view.destroy();
            if (view == web) { web = null; loaded = false; recreate(); }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) return null;   // posters and other images load normally
            String path = u.getPath() == null ? "/" : u.getPath();
            if ("/x".equals(path)) return forward(u);
            if ("/img".equals(path)) return Images.serve(MainActivity.this, u.getQueryParameter("u"));
            if (path.startsWith("/pc/")) return Rooms.get(MainActivity.this).handle(path.substring(4), u);   // watch together
            return asset(path);
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (HOST.equals(u.getHost())) return false;
            if (!req.isForMainFrame()) return false;   // a frame inside the page (a room's music: YouTube's player) stays in it
            open(u.toString());
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            loaded = true;
            applyInsets();
            // RD Wave opened afresh under a video in its small window: its start-up music waits for that video
            if (underVideo()) view.evaluateJavascript("window.onAppPause && window.onAppPause()", null);
            view.postDelayed(new Runnable() {
                @Override
                public void run() { deliverMagnet(); }
            }, 1200);
        }
    }

    /** The menu sounds and music are the owner's own files, left out of published builds: a build that has them
     *  saves them here, where every later version (published ones included) finds them. */
    void keepSounds() {
        new Thread(() -> {
            try {
                String[] names = getAssets().list("wave/sound");
                if (names == null || names.length == 0) return;
                File dir = new File(getFilesDir(), "sound");
                dir.mkdirs();
                for (String n : names) {
                    File f = new File(dir, n);
                    if (f.exists()) continue;
                    File part = new File(dir, n + ".part");
                    try (InputStream in = getAssets().open("wave/sound/" + n); java.io.OutputStream out = new java.io.FileOutputStream(part)) {
                        byte[] buf = new byte[1 << 16];
                        int k;
                        while ((k = in.read(buf)) > 0) out.write(buf, 0, k);
                    }
                    part.renameTo(f);
                }
            } catch (IOException e) { Wlog.w("RDWave", "sounds: " + e); }
        }, "rdwave-sounds").start();
    }

    WebResourceResponse asset(String path) {
        if (path.equals("/") || path.isEmpty()) path = "/index.html";
        if (path.contains("..")) return text(404, "Not found");
        try {
            File saved = path.startsWith("/sound/") ? new File(new File(getFilesDir(), "sound"), new File(path).getName()) : null;
            InputStream in = saved != null && saved.exists() ? new java.io.FileInputStream(saved) : getAssets().open("wave" + path);
            WebResourceResponse r = new WebResourceResponse(mime(path), "utf-8", in);
            Map<String, String> h = new HashMap<>();
            h.put("Cache-Control", "no-store");
            r.setResponseHeaders(h);
            return r;
        } catch (IOException e) {
            return text(404, "Not found");
        }
    }

    static String mime(String p) {
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".flac")) return "audio/flac";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".ico")) return "image/x-icon";
        return "application/octet-stream";
    }

    static WebResourceResponse text(int status, String msg) {
        WebResourceResponse r = new WebResourceResponse("application/json", "utf-8",
                new ByteArrayInputStream(("{\"ok\":false,\"error\":" + JSONObject.quote(msg) + "}").getBytes(StandardCharsets.UTF_8)));
        r.setStatusCodeAndReasonPhrase(status, status == 404 ? "Not Found" : "Error");
        return r;
    }

    /** Fetches what the page asked for and hands back the answer as it came. Runs off the UI thread. */
    WebResourceResponse forward(Uri u) {
        String target = u.getQueryParameter("u");
        String method = u.getQueryParameter("m");
        String body = u.getQueryParameter("b");
        String hs = u.getQueryParameter("h");
        if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) return text(400, "Only web addresses can be fetched.");
        if (method == null) method = "GET";
        try {
            Map<String, String> headers = new HashMap<>();
            String contentType = null;
            if (hs != null && hs.length() > 0) {
                JSONObject h = new JSONObject(hs);
                Iterator<String> keys = h.keys();
                while (keys.hasNext()) {
                    String k = keys.next();
                    if (k.equalsIgnoreCase("Content-Type")) contentType = h.getString(k);
                    else headers.put(k, h.getString(k));
                }
            }
            for (int hop = 0; hop < 6; hop++) {
                URL url = new URL(target);
                Map<String, String> h = new HashMap<>(headers);
                byte[] bytes = null;
                if (body != null) {
                    bytes = body.getBytes(StandardCharsets.UTF_8);
                    h.put("Content-Type", contentType != null ? contentType : "application/x-www-form-urlencoded");
                }
                Net.Response r = Net.request(method, url, h, bytes, 60000);
                int code = r.code;
                if (code >= 300 && code < 400 && r.header("location") != null) {
                    target = new URL(url, r.header("location")).toString();
                    if (code == 303 || ((code == 301 || code == 302) && !"GET".equals(method))) { method = "GET"; body = null; }
                    r.close();
                    continue;
                }
                String ct = r.header("content-type");
                String mimeType = "application/octet-stream", charset = "utf-8";
                if (ct != null) {
                    String[] parts = ct.split(";");
                    mimeType = parts[0].trim();
                    for (String p : parts) {
                        p = p.trim();
                        if (p.toLowerCase().startsWith("charset=")) charset = p.substring(8).replace("\"", "");
                    }
                }
                WebResourceResponse w = new WebResourceResponse(mimeType, charset, r.body);
                w.setStatusCodeAndReasonPhrase(code, reason(code));
                Map<String, String> out = new HashMap<>();
                out.put("Cache-Control", "no-store");
                w.setResponseHeaders(out);
                return w;
            }
            return text(502, "Too many redirects.");
        } catch (Exception e) {
            String m = e.getMessage();
            return text(502, e.getClass().getSimpleName() + (m != null ? ": " + m : ""));
        }
    }

    static String reason(int code) {
        if (code == 200) return "OK";
        if (code == 201) return "Created";
        if (code == 204) return "No Content";
        if (code == 400) return "Bad Request";
        if (code == 401) return "Unauthorized";
        if (code == 403) return "Forbidden";
        if (code == 404) return "Not Found";
        if (code == 429) return "Too Many Requests";
        if (code >= 500) return "Server Error";
        return "Status";
    }

    /** The built-in player; when it's already open (Next episode) it takes the new video over. */
    void startPlayer(String url, String title, double startSec, double stopSec, String skips, String extra) {
        Intent i = new Intent(this, PlayerActivity.class);
        i.putExtra(PlayerActivity.EXTRA_URL, url);
        i.putExtra(PlayerActivity.EXTRA_TITLE, title);
        i.putExtra(PlayerActivity.EXTRA_START, startSec);
        i.putExtra(PlayerActivity.EXTRA_STOP, stopSec);
        i.putExtra(PlayerActivity.EXTRA_SKIPS, skips == null ? "" : skips);
        i.putExtra(PlayerActivity.EXTRA_MORE, extra == null ? "" : extra);
        i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        // (a player in its small window lives apart from the app: a start from here would open a second one beside it)
        if (PlayerActivity.handOver(i, getTaskId(), false)) return;
        startActivity(i);
    }

    void open(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app can open that link.", Toast.LENGTH_LONG).show();
        }
    }

    // ------------------------------------------------------------------ what the page can ask the phone to do

    // ------------------------------------------------------------------ the microphone, for voice chat in rooms

    android.webkit.PermissionRequest micAsk;

    /** Only RD Wave's own page, and only the microphone: asks Android first if the phone hasn't said yes yet. */
    class Chrome extends android.webkit.WebChromeClient {
        @Override public void onPermissionRequest(android.webkit.PermissionRequest r) {
            boolean mine = r.getOrigin() != null && HOME.startsWith(r.getOrigin().toString().replaceAll("/$", ""));
            boolean mic = java.util.Arrays.asList(r.getResources()).contains(android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE);
            if (!mine || !mic) { r.deny(); return; }
            if (checkSelfPermission("android.permission.RECORD_AUDIO") == android.content.pm.PackageManager.PERMISSION_GRANTED) {
                r.grant(new String[] { android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE });
                return;
            }
            if (micAsk != null) micAsk.deny();
            micAsk = r;
            requestPermissions(new String[] { "android.permission.RECORD_AUDIO" }, 7);
        }
        @Override public void onPermissionRequestCanceled(android.webkit.PermissionRequest r) { if (micAsk == r) micAsk = null; }
        /** The page's own errors go into RD Wave's log, for "Report a problem". */
        @Override public boolean onConsoleMessage(android.webkit.ConsoleMessage m) {
            if (m.messageLevel() == android.webkit.ConsoleMessage.MessageLevel.ERROR) {
                String t = m.message() == null ? "" : m.message();
                // only the file's name: an address's ?query can hold a key, and this log goes into reports
                String src = m.sourceId() == null ? "" : m.sourceId().replaceFirst("[?#].*$", "").replaceFirst("^.*/", "");
                t = t.replaceAll("(https?://[^\\s?#\"']+)[?#][^\\s\"']*", "$1");
                Wlog.w("RDWave.Page", (t.length() > 300 ? t.substring(0, 300) : t) + (src.isEmpty() ? "" : " (" + src + ":" + m.lineNumber() + ")"));
            }
            return false;
        }
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        super.onRequestPermissionsResult(code, perms, res);
        if (code == 8) {   // for the waves
            if (web != null) web.evaluateJavascript("window.onVizAllowed && onVizAllowed()", null);
            return;
        }
        if (code != 7 || micAsk == null) return;
        android.webkit.PermissionRequest r = micAsk;
        micAsk = null;
        if (res.length > 0 && res[0] == android.content.pm.PackageManager.PERMISSION_GRANTED) r.grant(new String[] { android.webkit.PermissionRequest.RESOURCE_AUDIO_CAPTURE });
        else r.deny();
    }

    // ------------------------------------------------------------------ the waves move with the music

    /** Android's Visualizer on everything the phone plays (room music in the page, the theme, voices). Android
        allows it only with the microphone permission; nothing is recorded: four loudness levels go to the page. */
    android.media.audiofx.Visualizer viz;
    boolean vizWanted;   // the page wants it (it stops while RD Wave is in the background)

    boolean vizCan() { return checkSelfPermission("android.permission.RECORD_AUDIO") == android.content.pm.PackageManager.PERMISSION_GRANTED; }

    void vizStart() {
        if (viz != null || !vizCan()) return;
        try {
            android.media.audiofx.Visualizer v = new android.media.audiofx.Visualizer(0);
            int[] range = android.media.audiofx.Visualizer.getCaptureSizeRange();
            v.setCaptureSize(Math.max(range[0], Math.min(range[1], 1024)));
            v.setDataCaptureListener(new android.media.audiofx.Visualizer.OnDataCaptureListener() {
                @Override public void onWaveFormDataCapture(android.media.audiofx.Visualizer x, byte[] w, int rate) { }
                @Override public void onFftDataCapture(android.media.audiofx.Visualizer x, byte[] fft, int rate) { vizSend(fft, rate); }
            }, android.media.audiofx.Visualizer.getMaxCaptureRate(), false, true);
            v.setEnabled(true);
            viz = v;
            Wlog.i("RDWave", "waves: listening to what the phone plays");
        } catch (Throwable e) {
            Wlog.w("RDWave", "waves: can't listen here: " + e);
            viz = null;
        }
    }

    void vizStop() {
        if (viz == null) return;
        try { viz.setEnabled(false); } catch (Throwable e) { /* gone */ }
        try { viz.release(); } catch (Throwable e) { /* gone */ }
        viz = null;
    }

    static final double[] VIZ_EDGES = { 30, 160, 600, 3000, 12000 };
    double[] vizPrev;   // each bin's level last time, for the rises (where beats show)

    /** The FFT (real and imaginary bytes, bin k at 2k and 2k+1) in four bands, in dB, to the page. */
    void vizSend(byte[] fft, int rateMilliHz) {
        if (web == null || !loaded || fft == null || fft.length < 8) return;
        int n = fft.length;
        double bin = rateMilliHz / 1000.0 / n;
        StringBuilder sb = new StringBuilder("window.onViz&&onViz([");
        for (int b = 0; b < 4; b++) {
            int lo = Math.max(1, (int) (VIZ_EDGES[b] / bin)), hi = Math.min(n / 2 - 1, (int) (VIZ_EDGES[b + 1] / bin));
            double sum = 0;
            for (int k = lo; k <= hi; k++) { double re = fft[2 * k], im = fft[2 * k + 1]; sum += re * re + im * im; }
            double amp = Math.sqrt(sum / Math.max(1, hi - lo + 1)) / 128.0;
            if (b > 0) sb.append(',');
            sb.append(Math.round(20 * Math.log10(amp + 1e-9) * 10) / 10.0);
        }
        // how much the low end (40-250 Hz) and the middle (250-5000 Hz) rose since last time, bin by bin, in dB
        if (vizPrev == null || vizPrev.length != n / 2) vizPrev = new double[n / 2];
        int l0 = Math.max(1, (int) (40 / bin)), l1 = (int) (250 / bin), m1 = Math.min(n / 2 - 1, (int) (5000 / bin));
        double low = 0, mid = 0;
        for (int k = l0; k <= m1; k++) {
            double re = fft[2 * k], im = fft[2 * k + 1];
            double db = Math.max(-40, 20 * Math.log10(Math.sqrt(re * re + im * im) / 128.0 + 1e-9));   // below -40: the bytes' own roughness
            double rise = db - vizPrev[k];
            vizPrev[k] = db;
            if (rise <= 0) continue;
            if (k <= l1) low += rise; else mid += rise;
        }
        sb.append(',').append(Math.round(low / Math.max(1, l1 - l0 + 1) * 100) / 100.0);
        sb.append(',').append(Math.round(mid / Math.max(1, m1 - l1) * 100) / 100.0);
        web.evaluateJavascript(sb.append("])").toString(), null);
    }

    /** A TV (Android TV, Google TV, Fire TV): moved round with a remote, no touch. Test builds can pretend (prefs "wave" tvTest). */
    boolean isTv() {
        try {
            android.app.UiModeManager u = (android.app.UiModeManager) getSystemService(UI_MODE_SERVICE);
            if (u != null && u.getCurrentModeType() == android.content.res.Configuration.UI_MODE_TYPE_TELEVISION) return true;
            if (getPackageManager().hasSystemFeature("android.software.leanback")) return true;
        } catch (Exception ignored) { }
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0 && getSharedPreferences("wave", MODE_PRIVATE).getBoolean("tvTest", false);
    }

    class Bridge {
        /** Whether this is a TV, for the page (moving round with the remote's arrows). */
        @JavascriptInterface
        public boolean tv() { return isTv(); }
        /** A TV: the page made a text box typeable after OK on the remote; bring up the on-screen keyboard for it. */
        @JavascriptInterface
        public void showKeyboard() {
            runOnUiThread(() -> {
                android.view.inputmethod.InputMethodManager im = (android.view.inputmethod.InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
                if (im != null) im.showSoftInput(web, 0);
            });
        }
        /** Test builds: pretend to be a TV (takes effect when the page next loads). */
        @JavascriptInterface
        public void tvTest(boolean on) { if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) getSharedPreferences("wave", MODE_PRIVATE).edit().putBoolean("tvTest", on).apply(); }

        /** The waves want to hear the music (or not any more). */
        @JavascriptInterface
        public boolean viz(final boolean on) {
            runOnUiThread(() -> { vizWanted = on; if (on) vizStart(); else vizStop(); });
            return on && vizCan();
        }
        @JavascriptInterface
        public boolean vizCan() { return MainActivity.this.vizCan(); }
        /** "Let them hear room music" in Settings: Android asks. */
        @JavascriptInterface
        public void vizAsk() { runOnUiThread(() -> requestPermissions(new String[] { "android.permission.RECORD_AUDIO" }, 8)); }

        /** The room's page has news for the chat and games beside the player. */
        @JavascriptInterface
        public void toPanel(final String json) {
            final PlayerActivity p = PlayerActivity.live;
            if (p != null && p.social != null) p.runOnUiThread(() -> { if (p.social != null) p.social.toPanel(json); });
        }

        /** Plays a link in VLC if it's installed, otherwise in whatever video app the user picks. */
        @JavascriptInterface
        public void play(final String url, final String title) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent i = new Intent(Intent.ACTION_VIEW);
                    i.setDataAndType(Uri.parse(url), "video/*");
                    if (title != null && title.length() > 0) i.putExtra("title", title);
                    i.setPackage("org.videolan.vlc");
                    try {
                        startActivity(i);
                        return;
                    } catch (ActivityNotFoundException e) {
                        i.setPackage(null);
                    }
                    try {
                        startActivity(Intent.createChooser(i, "Play with"));
                    } catch (ActivityNotFoundException e) {
                        Toast.makeText(MainActivity.this, "Install a video player such as VLC to play this.", Toast.LENGTH_LONG).show();
                    }
                }
            });
        }

        /** Plays a link in the built-in player (libVLC). */
        @JavascriptInterface
        public void playInternal(final String url, final String title, final double startSec, final double stopSec) {
            playInternal(url, title, startSec, stopSec, "");
        }

        /** As above, with the intro and recap times RD Wave found ("off" when Skip Intro is turned off). */
        @JavascriptInterface
        public void playInternal(final String url, final String title, final double startSec, final double stopSec, final String skips) {
            playInternal(url, title, startSec, stopSec, skips, "");
        }

        /** As above, with {resume, link, file}: where Stremio says you stopped, and what to report back when the player closes. */
        @JavascriptInterface
        public void playInternal(final String url, final String title, final double startSec, final double stopSec, final String skips, final String extra) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { startPlayer(url, title, startSec, stopSec, skips, extra); }
            });
        }

        // ---- downloads kept on the phone (Downloads does the work)

        @JavascriptInterface
        public String downloads() { return Downloads.get(MainActivity.this).list(); }

        /** Starts downloading a Real-Debrid link; the answer is {message} or {error}. */
        @JavascriptInterface
        public String download(String url, String name, String link, String title, String skips) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { askNotifications(); }
            });
            return Downloads.get(MainActivity.this).add(url, name, link, title, skips);
        }

        @JavascriptInterface
        public void playDownload(String id) { playDownload(id, ""); }

        /** Plays a download: from the phone when it's whole, else streamed from Real-Debrid while it comes down. */
        @JavascriptInterface
        public void playDownload(final String id, final String extra) {
            Downloads d = Downloads.get(MainActivity.this);
            final Downloads.Item it = d.find(id);
            if (it == null) return;
            final String src = d.playable(it);
            if (src == null) return;
            JSONObject x;
            try { x = extra == null || extra.isEmpty() ? new JSONObject() : new JSONObject(extra); } catch (Exception e) { x = new JSONObject(); }
            try {
                x.put("link", it.link);
                x.put("file", it.name);
                x.put("download", it.id);
                if (x.optDouble("resume", 0) < 30 && it.resume >= 30) x.put("resume", it.resume);
            } catch (Exception ignored) { }
            final String more = x.toString();
            runOnUiThread(new Runnable() {
                @Override
                public void run() { startPlayer(src, it.title.isEmpty() ? it.name : it.title, 0, 0, it.skips, more); }
            });
        }

        @JavascriptInterface
        public void pauseDownload(String id) { Downloads.get(MainActivity.this).pause(id); }

        @JavascriptInterface
        public void resumeDownload(String id, String url) { Downloads.get(MainActivity.this).resume(id, url); }

        @JavascriptInterface
        public void deleteDownload(String id) { Downloads.get(MainActivity.this).delete(id, false); }

        @JavascriptInterface
        public void autoDelete(boolean on) { Downloads.get(MainActivity.this).setAutoDelete(on); }

        /** RD Wave's theme, for the player: the accent and the sky's colours. */
        @JavascriptInterface
        public void theme(String accent, String sky) {
            getSharedPreferences("wave", MODE_PRIVATE).edit().putString("accent", accent).putString("sky", sky).apply();
        }

        /** Settings' "Update": downloads the release's APK, checks it and hands it to Android's installer. */
        @JavascriptInterface
        public String update(String url, String sha256, String size, String version) {
            long n = 0;
            try { n = Long.parseLong(size); } catch (Exception e) { /* unknown */ }
            return Updater.start(MainActivity.this, url, sha256, n, version, Relay.debug);
        }

        @JavascriptInterface
        public String updateState() { return Updater.state(); }

        /** How subtitles look (Settings), for the player: used from the next video it opens. */
        @JavascriptInterface
        public void subStyle(String json) {
            getSharedPreferences("wave", MODE_PRIVATE).edit().putString("subStyle", json == null ? "" : json).apply();
        }

        /** How finding the next episode is going (or why it couldn't), for the player's ring. */
        @JavascriptInterface
        public void nextNote(final String text, final boolean failed) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    PlayerActivity p = PlayerActivity.live;
                    if (p != null) p.nextNote(text, failed);
                }
            });
        }

        /** Watch together: a piece of the host's video for this phone's copy (base64). */
        @JavascriptInterface
        public void roomWrite(double off, String b64) {
            try { Rooms.get(MainActivity.this).write(off, b64); } catch (Exception e) { Wlog.w(Rooms.TAG, "write: " + e); }
        }

        /** Torrents played directly, without Real-Debrid (Torrent.java): open, status, select, focus, feed, stop.
            The answer is JSON; {ok: false, error} when it didn't work. */
        @JavascriptInterface
        public String torrent(String cmd, String json) {
            try {
                JSONObject p = json == null || json.isEmpty() ? new JSONObject() : new JSONObject(json);
                if ("feed".equals(cmd)) {
                    // Watch together: the guest's copy fills from the torrent as well
                    Torrent t = Torrents.get(p.optString("hash"));
                    if (t == null) throw new IllegalStateException("That torrent was closed. Open it again.");
                    t.feed(p.optInt("file", -1), Rooms.get(MainActivity.this).sink());
                    return Torrents.command(MainActivity.this, "status", p).toString();
                }
                return Torrents.command(MainActivity.this, cmd, p).toString();
            } catch (Exception e) {
                Wlog.w("RDWave.Torrent", cmd + ": " + e);
                JSONObject o = new JSONObject();
                try {
                    o.put("ok", false);
                    o.put("error", e.getMessage() != null && !e.getMessage().isEmpty() ? e.getMessage() : "Something went wrong with the torrent.");
                } catch (Exception ignored) { }
                return o.toString();
            }
        }

        /** Play on TV (Cast.java): find, play, cmd, state. These wait on the network, so they run apart and the
            answer comes back to the page as Cast.answer(id, json). */
        @JavascriptInterface
        public void cast(final String cmd, final String json, final String id) {
            if (id == null || !id.matches("[a-z0-9]{1,40}")) return;
            new Thread(() -> {
                JSONObject p;
                try { p = json == null || json.isEmpty() ? new JSONObject() : new JSONObject(json); } catch (Exception e) { p = new JSONObject(); }
                String r = Cast.command(MainActivity.this, cmd, p);
                js("typeof Cast !== 'undefined' && Cast.answer(" + JSONObject.quote(id) + ", " + JSONObject.quote(r) + ")");
            }, "cast " + cmd).start();
        }

        /** Watch together: keeps the app going with the screen off while in a room. */
        @JavascriptInterface
        public void roomActive(boolean on) { DownloadService.room(MainActivity.this, on); }

        @JavascriptInterface
        public void openUrl(final String url) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() { open(url); }
            });
        }

        /** "Report a problem": the newest part of RD Wave's log and a line about this phone. The page takes out anything private. */
        @JavascriptInterface
        public String report() {
            JSONObject o = new JSONObject();
            try {
                android.app.ActivityManager am = (android.app.ActivityManager) getSystemService(Context.ACTIVITY_SERVICE);
                android.app.ActivityManager.MemoryInfo mi = new android.app.ActivityManager.MemoryInfo();
                am.getMemoryInfo(mi);
                android.os.StatFs fs = new android.os.StatFs(getFilesDir().getPath());
                String wv = "";
                if (Build.VERSION.SDK_INT >= 26) {
                    android.content.pm.PackageInfo p = WebView.getCurrentWebViewPackage();
                    if (p != null) wv = " · WebView " + p.versionName;
                }
                android.util.DisplayMetrics dm = getResources().getDisplayMetrics();
                o.put("system", "RD Wave " + Wlog.version(MainActivity.this) + " · Android " + Build.VERSION.RELEASE + " (API " + Build.VERSION.SDK_INT + ") · "
                    + Build.MANUFACTURER + " " + Build.MODEL + " · " + Build.SUPPORTED_ABIS[0] + " · RAM " + Math.round(mi.totalMem / 1073741824.0) + " GB (" + Math.round(mi.availMem / 1048576.0) + " MB free)"
                    + " · storage free " + Math.round(fs.getAvailableBytes() / 1073741824.0) + " GB · screen " + dm.widthPixels + "×" + dm.heightPixels + wv);
                o.put("log", Wlog.recent(256 * 1024));
            } catch (Exception e) {
                try { o.put("log", Wlog.recent(256 * 1024)); o.put("system", "Android " + Build.VERSION.RELEASE); } catch (Exception ignored) { }
            }
            return o.toString();
        }

        /** Saves the report the user read and hands it to the app they pick. */
        @JavascriptInterface
        public void shareReport(String name, String text) {
            try {
                java.io.File d = ReportFiles.dir(MainActivity.this);
                java.io.File[] old = d.listFiles();
                if (old != null) for (java.io.File f : old) f.delete();
                String safe = (name == null ? "RD Wave report" : name).replaceAll("[^A-Za-z0-9 ._-]", "_");
                if (!safe.endsWith(".txt")) safe += ".txt";
                java.io.File f = new java.io.File(d, safe);
                try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(text.getBytes(java.nio.charset.StandardCharsets.UTF_8)); }
                final Intent i = new Intent(Intent.ACTION_SEND);
                i.setType("text/plain");
                i.putExtra(Intent.EXTRA_STREAM, ReportFiles.uri(f));
                i.putExtra(Intent.EXTRA_SUBJECT, safe.replaceFirst("\\.txt$", ""));
                i.setClipData(ClipData.newRawUri("", ReportFiles.uri(f)));
                i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                runOnUiThread(() -> startActivity(Intent.createChooser(i, "Send the report with…").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)));
            } catch (Exception e) {
                Wlog.w("RDWave", "report: couldn't share it: " + e);
            }
        }

        @JavascriptInterface
        public void copy(String text) {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            cm.setPrimaryClip(ClipData.newPlainText("RD Wave", text));
        }
    }
}
