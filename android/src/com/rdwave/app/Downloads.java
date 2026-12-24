package com.rdwave.app;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.os.StatFs;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.webkit.MimeTypeMap;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.EOFException;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.BitSet;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Files kept on the phone: RD Wave's own downloader. A file comes down in 8 MB pieces over four
 * connections at once (IPv4 first, the same client as the player's relay), each piece written straight
 * into place. How far each unfinished piece got is remembered too, so a pause, a lost connection or the
 * app being closed loses almost nothing: it carries on from where the bytes stop.
 * Videos go to Movies › RD Wave, anything else to Download › RD Wave. One file at a time; the rest wait.
 * DownloadService keeps it going with the screen off and shows the progress in the notifications.
 */
final class Downloads {
    static final String TAG = "RDWaveDownloads";
    static final int PIECE = 8 << 20;
    static final int CONNECTIONS = 4;
    static final int TRIES = 6;             // a connection gives up after this many failures in a row
    static final long OFFLINE_FOR = 20 * 60000L;   // a dropped connection (no Wi-Fi, a tunnel, the router restarting) is waited out this long

    /** A failure of the connection itself, not of the file or of Real-Debrid's link. */
    static boolean offline(Throwable e) {
        return e instanceof java.net.UnknownHostException || e instanceof java.net.ConnectException || e instanceof java.net.NoRouteToHostException
                || e instanceof java.net.SocketTimeoutException || e instanceof java.net.SocketException || e instanceof java.io.EOFException
                // a certificate that is wrong stays wrong: that one is the server's fault, and waiting won't mend it.
                // (A connection lost in the middle of the handshake is also a handshake failure, and that one is the network's.)
                || (e instanceof javax.net.ssl.SSLException && !(e instanceof javax.net.ssl.SSLPeerUnverifiedException) && !certFault(e) && !protocolFault(e));
    }

    /** A handshake the two ends couldn't agree on (an old TLS version, a refused cipher): the server's doing, the same
        on every try. A connection lost mid-handshake doesn't read like this. */
    static boolean protocolFault(Throwable e) {
        for (int i = 0; e != null && i < 8; i++, e = e.getCause()) {
            String m = e.getMessage();
            if (m == null) continue;
            if (m.contains("I/O error") || m.contains("Connection reset") || m.contains("connection abort") || m.contains("closed by peer")) return false;
            // "wrong version number", an unreadable first packet: plain text where TLS was expected. A sign-in page of a
            // hotel's or a café's Wi-Fi answers like that, and that one does pass: waited for, like no network.
            if (m.contains("WRONG_VERSION_NUMBER") || m.contains("Unable to parse TLS packet header")) return false;
            if (m.contains("Failure in SSL library") || m.contains("protocol error") || m.contains("_ALERT_")) return true;
        }
        return false;
    }

    /** Was it the server's certificate that failed (anywhere in what caused it)? */
    static boolean certFault(Throwable e) {
        for (int i = 0; e != null && i < 8; i++, e = e.getCause()) {
            if (e instanceof java.security.cert.CertificateException || e instanceof java.security.cert.CertPathValidatorException
                    || e instanceof javax.net.ssl.SSLPeerUnverifiedException) return true;
        }
        return false;
    }

    private static Downloads instance;
    final Context app;
    final File store;
    final ArrayList<Item> items = new ArrayList<>();
    final Handler main = new Handler(Looper.getMainLooper());
    boolean autoDelete;
    Run run;
    long savedAt;

    static synchronized Downloads get(Context c) {
        if (instance == null) instance = new Downloads(c.getApplicationContext());
        return instance;
    }

    private Downloads(Context c) {
        app = c;
        store = new File(c.getFilesDir(), "downloads.json");
        autoDelete = c.getSharedPreferences("wave", Context.MODE_PRIVATE).getBoolean("autoDelete", false);
        load();
    }

    // ------------------------------------------------------------------ one file

    static final class Item {
        String id, name, title = "", link = "", url, skips = "", uri, state = "queued", message;
        long size = -1, added, finished;
        double resume;                        // where it was left, in seconds (for Continue)
        BitSet pieces = new BitSet();
        /** Pieces that are partly there: how many bytes from each one's start are already in the file. Kept across pauses. */
        final java.util.concurrent.ConcurrentHashMap<Integer, Long> part = new java.util.concurrent.ConcurrentHashMap<>();
        volatile long speed;                  // bytes per second, while it runs
        volatile boolean room;                // a watch-together video: goes first, its start and end before the rest
        volatile long want = -1;              // where a room's player is reading: the pieces from there come next
        final AtomicLong live = new AtomicLong();   // bytes of pieces still on their way

        int count() { return size <= 0 ? 0 : (int) ((size + PIECE - 1) / PIECE); }
        long len(int i) { return Math.min(PIECE, size - (long) i * PIECE); }
        boolean complete() { int n = count(); return n > 0 && pieces.nextClearBit(0) >= n; }
        void restart() { pieces.clear(); part.clear(); }

        long have() {
            if ("done".equals(state)) return Math.max(size, 0);
            if (size <= 0) return 0;
            long h = 0;
            int n = count();
            for (int i = pieces.nextSetBit(0); i >= 0 && i < n; i = pieces.nextSetBit(i + 1)) h += len(i);
            for (Map.Entry<Integer, Long> e : part.entrySet()) if (e.getKey() < n && !pieces.get(e.getKey())) h += Math.min(e.getValue(), len(e.getKey()));
            return Math.min(size, h + Math.max(0, live.get()));
        }

        JSONObject save() throws Exception {
            JSONObject o = new JSONObject();
            o.put("id", id); o.put("name", name); o.put("title", title); o.put("link", link); o.put("skips", skips);
            if (url != null) o.put("url", url);
            if (uri != null) o.put("uri", uri);
            o.put("state", state);
            if (message != null) o.put("message", message);
            o.put("size", size); o.put("added", added); o.put("finished", finished); o.put("resume", resume);
            o.put("pieces", Base64.encodeToString(pieces.toByteArray(), Base64.NO_WRAP));
            JSONObject pt = new JSONObject();
            for (Map.Entry<Integer, Long> e : part.entrySet()) if (e.getValue() > 0) pt.put(String.valueOf(e.getKey()), (long) e.getValue());
            o.put("part", pt);
            return o;
        }

        static Item from(JSONObject o) {
            Item it = new Item();
            it.id = o.optString("id");
            it.name = o.optString("name", "video");
            it.title = o.optString("title", "");
            it.link = o.optString("link", "");
            it.skips = o.optString("skips", "");
            it.url = o.has("url") ? o.optString("url") : null;
            it.uri = o.has("uri") ? o.optString("uri") : null;
            it.state = o.optString("state", "paused");
            it.message = o.has("message") ? o.optString("message") : null;
            it.size = o.optLong("size", -1);
            it.added = o.optLong("added");
            it.finished = o.optLong("finished");
            it.resume = o.optDouble("resume", 0);
            try { it.pieces = BitSet.valueOf(Base64.decode(o.optString("pieces", ""), Base64.DEFAULT)); } catch (Exception ignored) { }
            JSONObject pt = o.optJSONObject("part");
            if (pt != null) for (java.util.Iterator<String> k = pt.keys(); k.hasNext(); ) {
                String key = k.next();
                try { long v = pt.getLong(key); if (v > 0) it.part.put(Integer.parseInt(key), v); } catch (Exception ignored) { }
            }
            return it;
        }
    }

    // ------------------------------------------------------------------ the list, kept in a file

    synchronized void load() {
        items.clear();
        try {
            if (!store.exists()) return;
            byte[] b = new byte[(int) store.length()];
            try (java.io.FileInputStream in = new java.io.FileInputStream(store)) { Net.readFully(in, b); }
            JSONArray a = new JSONObject(new String(b, StandardCharsets.UTF_8)).optJSONArray("items");
            for (int i = 0; a != null && i < a.length(); i++) {
                Item it = Item.from(a.getJSONObject(i));
                if ("downloading".equals(it.state)) it.state = "queued";   // the app closed while it ran: carry on
                items.add(it);
            }
        } catch (Exception e) {
            Wlog.w(TAG, "list: " + e);
        }
    }

    synchronized void save() {
        savedAt = System.currentTimeMillis();
        try {
            JSONArray a = new JSONArray();
            for (Item it : items) a.put(it.save());
            JSONObject o = new JSONObject();
            o.put("items", a);
            File tmp = new File(store.getPath() + ".tmp");
            try (FileOutputStream out = new FileOutputStream(tmp)) { out.write(o.toString().getBytes(StandardCharsets.UTF_8)); out.getFD().sync(); }
            if (!tmp.renameTo(store)) throw new IOException("couldn't replace the list");
        } catch (Exception e) {
            Wlog.w(TAG, "save: " + e);
        }
    }

    synchronized Item find(String id) {
        for (Item it : items) if (it.id.equals(id)) return it;
        return null;
    }

    /** What the Downloads page shows, newest first. */
    synchronized String list() {
        try {
            JSONArray a = new JSONArray();
            for (int i = items.size() - 1; i >= 0; i--) {
                Item it = items.get(i);
                JSONObject o = new JSONObject();
                String st = it.state;
                long have = it.have(), want = Math.max(it.size, 0);
                o.put("id", it.id); o.put("name", it.name); o.put("title", it.title); o.put("link", it.link);
                o.put("path", "dl:" + it.id); o.put("bytes", want);
                o.put("state", "queued".equals(st) ? "downloading" : st);
                o.put("have", have); o.put("want", want);
                o.put("pct", want > 0 ? have * 100.0 / want : 0);
                o.put("speed", "downloading".equals(st) ? it.speed : 0);
                o.put("eta", "downloading".equals(st) && it.speed > 0 && want > 0 ? (want - have) / it.speed : 0);
                o.put("media", isVideo(it.name));
                o.put("ready", it.url != null && !"done".equals(st));   // can be watched (streamed) while it comes down
                o.put("canResume", "paused".equals(st) || "error".equals(st));
                o.put("resume", it.resume);
                if ("queued".equals(st)) o.put("part", "waiting for the one before it");
                if (it.message != null) o.put("message", it.message);
                a.put(o);
            }
            JSONObject out = new JSONObject();
            out.put("items", a);
            return out.toString();
        } catch (Exception e) {
            return "{\"items\":[]}";
        }
    }

    // ------------------------------------------------------------------ what the page asks for

    /** Starts (or queues) a download; the answer is {message} or {error}. */
    synchronized String add(String url, String name, String link, String title, String skips) {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return answer("error", "That isn't a link that can be downloaded.");
        if (link != null && !link.isEmpty())
            for (Item x : items)
                if (link.equals(x.link)) {
                    if ("done".equals(x.state)) return answer("message", "It's already on your phone, in Downloads.");
                    x.url = url;
                    if (!"downloading".equals(x.state) && !"queued".equals(x.state)) { x.state = "queued"; x.message = null; }
                    save();
                    kick();
                    changed();
                    return answer("message", "Carrying on with it. It's in Downloads.");
                }
        Item it = new Item();
        it.id = Long.toString(System.currentTimeMillis(), 36) + Integer.toString((int) (Math.random() * 1296), 36);
        it.name = safeName(name);
        it.title = title == null ? "" : title;
        it.link = link == null ? "" : link;
        it.skips = skips == null ? "" : skips;
        it.url = url;
        it.added = System.currentTimeMillis();
        items.add(it);
        save();
        kick();
        changed();
        return answer("message", run != null && run.it != it ? "Added to your downloads. It starts when the one before it is done." : "Downloading to your phone. It's in Downloads.");
    }

    /** A room's video: starts now (ahead of any other download, which waits) and fills in the order the room needs.
        The same file already here (or on its way) is used as it is. */
    synchronized Item forRoom(String url, String name, String link, String title, long size) {
        Item it = null;
        // the same file already here or on its way (never one of another size: that's a different file)
        if (link != null && !link.isEmpty())
            for (Item x : items) if (link.equals(x.link) && (size <= 0 || x.size <= 0 || x.size == size)) { it = x; break; }
        if (it == null) {
            it = new Item();
            it.id = Long.toString(System.currentTimeMillis(), 36) + Integer.toString((int) (Math.random() * 1296), 36);
            it.name = safeName(name);
            it.title = title == null ? "" : title;
            it.link = link == null ? "" : link;
            it.added = System.currentTimeMillis();
            if (size > 0) it.size = size;
            items.add(it);
        }
        it.room = true;
        it.want = -1;
        if (!"done".equals(it.state)) {
            it.url = url;
            if (!"downloading".equals(it.state)) { it.state = "queued"; it.message = null; }
            if (run != null && run.it != it) run.stop("queued", null);   // the other one carries on after
        }
        save();
        kick();
        changed();
        return it;
    }

    /** What of a download has arrived, as [from, to) stretches in order. */
    synchronized java.util.List<long[]> ranges(Item it) {
        ArrayList<long[]> out = new ArrayList<>();
        if ("done".equals(it.state)) { if (it.size > 0) out.add(new long[] { 0, it.size }); return out; }
        int n = it.count();
        for (int i = 0; i < n; i++) {
            long a = (long) i * PIECE, b;
            if (it.pieces.get(i)) b = a + it.len(i);
            else {
                Long p = it.part.get(i);
                if (p == null || p <= 0) continue;
                b = a + Math.min(p, it.len(i));
            }
            if (!out.isEmpty() && out.get(out.size() - 1)[1] == a) out.get(out.size() - 1)[1] = b;
            else out.add(new long[] { a, b });
        }
        return out;
    }

    /** Where the arrived run that includes pos ends (pos when pos hasn't arrived). */
    long runEnd(Item it, long pos) {
        if ("done".equals(it.state)) return Math.max(it.size, 0);
        for (long[] x : ranges(it)) if (x[0] <= pos && pos < x[1]) return x[1];
        return pos;
    }

    ParcelFileDescriptor openRead(String uri) throws IOException {
        if (uri == null) throw new FileNotFoundException("not started");
        if (uri.startsWith("content:")) {
            ParcelFileDescriptor p = app.getContentResolver().openFileDescriptor(Uri.parse(uri), "r");
            if (p == null) throw new FileNotFoundException(uri);
            return p;
        }
        return ParcelFileDescriptor.open(new File(uri), ParcelFileDescriptor.MODE_READ_ONLY);
    }

    synchronized void pause(String id) {
        Item it = find(id);
        if (it == null) return;
        if (run != null && run.it == it) run.stop("paused", null);
        else if ("queued".equals(it.state)) it.state = "paused";
        save();
        changed();
    }

    synchronized void resume(String id, String url) {
        Item it = find(id);
        if (it == null || "done".equals(it.state)) return;
        if (url != null && !url.isEmpty()) it.url = url;
        if (!"downloading".equals(it.state)) { it.state = "queued"; it.message = null; }
        save();
        kick();
        changed();
    }

    synchronized void delete(String id, boolean toTrash) {
        Item it = find(id);
        if (it == null) return;
        if (run != null && run.it == it) run.stop("paused", null);
        items.remove(it);
        save();
        final String uri = it.uri;
        new Thread(() -> remove(uri, toTrash), "rdwave-delete").start();   // the run lets go of the file first
        changed();
    }

    synchronized void setAutoDelete(boolean on) {
        autoDelete = on;
        app.getSharedPreferences("wave", Context.MODE_PRIVATE).edit().putBoolean("autoDelete", on).apply();
    }

    /** The player closed on a download: remember where it got to, or delete it when watched and the setting is on.
        Returns a note for the page when it was deleted. */
    synchronized String played(String id, double sec, double len, boolean watched) {
        Item it = find(id);
        if (it == null) return null;
        if (watched && autoDelete && "done".equals(it.state)) {
            delete(id, true);
            return "Deleted \"" + (it.title.isEmpty() ? it.name : it.title) + "\" now that you've watched it.";
        }
        it.resume = watched ? 0 : sec;
        save();
        changed();
        return null;
    }

    /** Starts the next waiting download, if nothing is running. */
    synchronized void kick() {
        Item first = null;
        for (Item it : items) if (it.room && "queued".equals(it.state)) { first = it; break; }
        if (run == null)
            for (Item it : items)
                if ("queued".equals(it.state) && (first == null || it == first)) {
                    run = new Run(it);
                    it.state = "downloading";
                    it.message = null;
                    run.start();
                    main.removeCallbacks(tick);
                    main.postDelayed(tick, 1000);
                    break;
                }
        boolean busy = run != null;
        if (busy) DownloadService.start(app);
        else DownloadService.finish();
    }

    /** Tells the page (when it's open) that the list changed. */
    void changed() {
        MainActivity m = MainActivity.live;
        if (m != null) m.js("window.onDownloads && window.onDownloads()");
    }

    final Runnable tick = new Runnable() {
        long lastMoved;
        Run lastRun;
        @Override
        public void run() {
            Run r;
            synchronized (Downloads.this) { r = run; }
            if (r == null) return;
            if (r != lastRun) { lastRun = r; lastMoved = 0; }   // each download counts from its own start
            long moved = r.moved.get();
            long d = moved - lastMoved;
            lastMoved = moved;
            Item it = r.it;
            it.speed = it.speed == 0 ? d : (long) (it.speed * 0.6 + d * 0.4);
            long have = it.have();
            int pct = it.size > 0 ? (int) (have * 100 / it.size) : 0;
            String waits = it.speed <= 0 ? it.message : null;
            String line = pct + "%" + (it.speed > 0 ? "  ·  " + speed(it.speed) : waits != null ? "  ·  " + waits : "")
                    + (it.speed > 0 && it.size > 0 ? "  ·  " + eta((it.size - have) / it.speed) + " left" : "");
            DownloadService.progress(it.title.isEmpty() ? it.name : it.title, line, it.size > 0 ? pct : -1, waiting());
            if (System.currentTimeMillis() - savedAt > 5000) save();
            main.postDelayed(this, 1000);
        }
    };

    synchronized int waiting() {
        int n = 0;
        for (Item it : items) if ("queued".equals(it.state)) n++;
        return n;
    }

    /** A run ended (finished, paused, failed): on to the next one. */
    synchronized void ended(Run r) {
        if (run == r) run = null;
        save();
        changed();
        kick();
    }

    // ------------------------------------------------------------------ fetching

    static final class Yield extends IOException { Yield() { super("left for a part that's needed sooner"); } }

    static final class Gone extends IOException {
        Gone(int code) { super("Real-Debrid's link for it has expired (" + code + ")."); }
    }

    final class Run {
        final Item it;
        final AtomicLong moved = new AtomicLong();
        final BitSet taken = new BitSet();
        final Net.Response[] open = new Net.Response[CONNECTIONS];
        volatile boolean stopped;
        String endState, endMessage;
        String target;                         // the file's own address, after any redirects
        boolean ranges;
        FileChannel out;
        ParcelFileDescriptor pfd;

        Run(Item it) { this.it = it; }

        void start() { new Thread(this::main, "rdwave-download").start(); }

        volatile long lastGood = System.currentTimeMillis();   // when something last arrived

        /** A line under the download while it waits ("waiting for the internet"), or null to take it away. */
        void note(String m) {
            synchronized (Downloads.this) {
                if (stopped || (m == null ? it.message == null : m.equals(it.message))) return;
                it.message = m;
            }
            changed();
        }

        /** Waits, unless the download is paused or removed meanwhile (then false, within a quarter of a second). */
        boolean nap(long ms) {
            long until = System.currentTimeMillis() + ms;
            while (!stopped && System.currentTimeMillis() < until) {
                try { Thread.sleep(250); } catch (InterruptedException e) { return false; }
            }
            return !stopped;
        }

        /** prepare(), waiting out a connection that isn't there yet. */
        void prepareOnline() throws IOException {
            for (int n = 0; ; n++) {
                try { prepare(); note(null); return; }
                catch (Gone g) { throw g; }
                catch (IOException e) {
                    if (stopped || !offline(e) || System.currentTimeMillis() - lastGood > OFFLINE_FOR) throw e;
                    Wlog.i(TAG, "finding the file: " + e);
                    close();
                    note("waiting for the internet");
                    if (!nap(Math.min(30000, 3000L << Math.min(n, 4)))) throw e;
                }
            }
        }

        void main() {
            try {
                prepareOnline();
                int n = ranges ? CONNECTIONS : 1;
                Thread[] t = new Thread[n];
                for (int i = 0; i < n; i++) {
                    final int slot = i;
                    t[i] = new Thread(() -> work(slot), "rdwave-download-" + i);
                    t[i].start();
                }
                for (Thread x : t) x.join();
                close();
                synchronized (Downloads.this) {
                    if (stopped) {
                        it.state = endState != null ? endState : "paused";
                        it.message = endMessage;
                    } else if (it.complete()) {
                        if (it.uri != null && it.uri.startsWith("content:")) pending(it.uri, false);
                        it.state = "done";
                        it.message = null;
                        it.finished = System.currentTimeMillis();
                        Wlog.i(TAG, "done: " + it.name + " (" + it.size + " bytes)");
                        DownloadService.finished(it.title.isEmpty() ? it.name : it.title, it.id.hashCode());
                    } else {
                        it.state = "error";
                        it.message = "some of it didn't arrive. Try again picks up from there.";
                    }
                }
            } catch (Throwable e) {
                Wlog.w(TAG, "download: " + e);
                close();
                synchronized (Downloads.this) {
                    if (stopped && endState != null) { it.state = endState; it.message = endMessage; }
                    else { it.state = "error"; it.message = say(e); }
                }
            } finally {
                it.speed = 0;
                it.live.set(0);
                ended(this);
            }
        }

        /** Finds the file itself, checks there's room, and opens (or makes) the file it goes into. */
        void prepare() throws IOException {
            String t = it.url;
            long size = -1;
            for (int hop = 0; ; hop++) {
                if (hop > 8) throw new IOException("Too many redirects.");
                URL u = new URL(t);
                Map<String, String> h = new HashMap<>();
                h.put("Range", "bytes=0-0");
                h.put("Accept-Encoding", "identity");
                Net.Response r = Net.request("GET", u, h, null, 30000);
                try {
                    if (r.code >= 300 && r.code < 400 && r.header("location") != null) { t = new URL(u, r.header("location")).toString(); continue; }
                    if (r.code == 401 || r.code == 403 || r.code == 404 || r.code == 410) throw new Gone(r.code);
                    if (r.code == 206) {
                        String cr = r.header("content-range");
                        int slash = cr == null ? -1 : cr.lastIndexOf('/');
                        if (slash >= 0) try { size = Long.parseLong(cr.substring(slash + 1).trim()); } catch (NumberFormatException ignored) { }
                        ranges = size > 0;
                    } else if (r.code == 200) {
                        size = r.length;
                        ranges = false;
                    } else throw new IOException("The server answered " + r.code + ".");
                    break;
                } finally {
                    r.close();
                }
            }
            target = t;
            synchronized (Downloads.this) {
                if (size > 0 && it.size > 0 && size != it.size) it.restart();      // not the same file any more
                if (size > 0) it.size = size;
                if (!ranges) it.restart();                                          // no pieces: from the top each time
            }
            long need = (it.size > 0 ? it.size : 0) - it.have();
            long free = freeSpace();
            if (need > 0 && free >= 0 && free < need + (64 << 20))
                throw new IOException("There isn't room on your phone: it needs " + bytes(need) + " and has " + bytes(free) + " free.");
            openFile();
        }

        void openFile() throws IOException {
            if (it.uri != null) {
                try {
                    pfd = openRw(it.uri);
                } catch (Exception e) {
                    Wlog.i(TAG, "the file went away (" + e + "); starting it again");
                    synchronized (Downloads.this) { it.uri = null; it.restart(); }
                }
            }
            if (pfd == null) {
                String u = create(it);
                synchronized (Downloads.this) { it.uri = u; it.restart(); }
                save();
                pfd = openRw(u);
            }
            if (it.uri.startsWith("content:")) pending(it.uri, true);   // hidden from galleries until it's whole
            out = new FileOutputStream(pfd.getFileDescriptor()).getChannel();
        }

        synchronized int claim() {
            int n = it.count();
            if (it.room) {
                // the start, then the end (where many videos keep their index), then from where the player reads
                for (int i : new int[] { 0, n - 1 })
                    if (i >= 0 && i < n && !it.pieces.get(i) && !taken.get(i)) { taken.set(i); return i; }
                long w = it.want;
                int from = w > 0 ? (int) Math.min(n - 1, w / PIECE) : 0;
                for (int k = 0; k < n; k++) {
                    int i = (from + k) % n;
                    if (!it.pieces.get(i) && !taken.get(i)) { taken.set(i); return i; }
                }
                return -1;
            }
            for (int i = it.pieces.nextClearBit(0); i < n; i = it.pieces.nextClearBit(i + 1))
                if (!taken.get(i)) { taken.set(i); return i; }
            return -1;
        }

        void work(int slot) {
            if (!ranges) { whole(); return; }
            int fails = 0, drops = 0, empty = 0;
            long seen = moved.get();
            while (!stopped) {
                int p = claim();
                if (p < 0) return;
                try {
                    piece(slot, p);
                    fails = 0;
                    drops = 0;
                    empty = 0;
                    lastGood = System.currentTimeMillis();
                    note(null);
                    synchronized (Downloads.this) { it.pieces.set(p); it.part.remove(p); }
                    synchronized (this) { taken.clear(p); }
                } catch (Gone g) {
                    synchronized (this) { taken.clear(p); }
                    stop("error", "Real-Debrid's link for it has expired. Try again gets a new one.");
                    return;
                } catch (Yield y) {
                    synchronized (this) { taken.clear(p); }   // what it got stays; it carries on from there later
                } catch (IOException e) {
                    synchronized (this) { taken.clear(p); }
                    if (stopped) return;
                    Wlog.i(TAG, "piece " + p + ": " + e);
                    long m = moved.get();
                    if (m != seen) { seen = m; empty = 0; lastGood = System.currentTimeMillis(); }   // some of it still arrives
                    else if (e instanceof java.io.EOFException) empty++;   // answered, then hung up with nothing
                    else empty = 0;                                        // no answer at all is the network, not the server
                    // the connection went (not the file, not the link): it waits for it to come back rather than failing the whole queue.
                    // A server that answers and then hangs up with nothing, time after time, is not "no internet".
                    boolean hungUp = e instanceof java.io.EOFException && empty >= 4;
                    boolean net = offline(e) && !hungUp && System.currentTimeMillis() - lastGood < OFFLINE_FOR;
                    if (net) { if (++drops >= 2) note("waiting for the internet"); }
                    else if (offline(e) || ++fails >= TRIES) { stop("error", say(e)); return; }
                    if (!nap(Math.min(30000, 1500L << Math.min(net ? drops : fails, 5)))) return;
                }
            }
        }

        /**
         * One piece, on one connection, carrying on from whatever of it is already in the file.
         * Real-Debrid's servers can ignore where a range ends, so it stops reading there itself.
         */
        void piece(int slot, int p) throws IOException {
            long len = it.len(p);
            Long had = it.part.get(p);
            long already = had == null ? 0 : Math.max(0, Math.min(had, len));
            if (already >= len) return;
            long start = (long) p * PIECE + already;
            len -= already;
            Map<String, String> h = new HashMap<>();
            h.put("Range", "bytes=" + start + "-" + (start + len - 1));
            h.put("Accept-Encoding", "identity");
            Net.Response r = Net.request("GET", new URL(target), h, null, 30000);
            long got = 0;
            hold(slot, r);
            try {
                if (r.code == 401 || r.code == 403 || r.code == 404 || r.code == 410) throw new Gone(r.code);
                if (r.code != 206) throw new IOException("The server answered " + r.code + ".");
                long cs = Relay.Seg0.start(r.header("content-range"));
                if (cs != start) throw new IOException("The server sent the wrong part.");
                byte[] buf = new byte[64 << 10];
                InputStream in = r.body;
                int reads = 0;
                while (got < len) {
                    if (stopped) throw new IOException("stopped");
                    int n = in.read(buf, 0, (int) Math.min(buf.length, len - got));
                    if (n < 0) throw new EOFException("The connection ended early.");
                    write(buf, n, start + got);
                    got += n;
                    it.part.put(p, already + got);   // only once it's written, so a pause never counts bytes that aren't there
                    moved.addAndGet(n);
                    if (++reads % 8 == 0 && yieldTo(p, len - got)) throw new Yield();
                }
            } finally {
                hold(slot, null);
                r.close();
            }
        }

        /** A server that won't send parts: the whole file in one go. */
        void whole() {
            Net.Response r = null;
            long got = 0;
            try {
                Map<String, String> h = new HashMap<>();
                h.put("Accept-Encoding", "identity");
                r = Net.request("GET", new URL(target), h, null, 30000);
                hold(0, r);
                if (r.code == 401 || r.code == 403 || r.code == 404 || r.code == 410) throw new Gone(r.code);
                if (r.code != 200) throw new IOException("The server answered " + r.code + ".");
                byte[] buf = new byte[64 << 10];
                int n;
                while ((n = r.body.read(buf)) > 0) {
                    if (stopped) return;
                    write(buf, n, got);
                    got += n;
                    moved.addAndGet(n);
                    synchronized (Downloads.this) {
                        if (it.size <= 0) continue;
                        int done = (int) (got / PIECE);
                        if (got >= it.size) done = it.count();
                        if (done > 0) it.pieces.set(0, done);
                        it.live.set(got - Math.min(got, (long) done * PIECE));
                    }
                }
                synchronized (Downloads.this) {
                    if (it.size <= 0) it.size = got;
                    if (got >= it.size) it.pieces.set(0, it.count());
                }
            } catch (Gone g) {
                stop("error", "Real-Debrid's link for it has expired. Try again gets a new one.");
            } catch (IOException e) {
                if (!stopped) stop("error", say(e));
            } finally {
                hold(0, null);
                if (r != null) r.close();
            }
        }

        void write(byte[] buf, int n, long pos) throws IOException {
            ByteBuffer bb = ByteBuffer.wrap(buf, 0, n);
            while (bb.hasRemaining()) pos += out.write(bb, pos);
        }

        /**
         * In a room, after someone skips to a part nobody has: the piece there (and the one after it) can't wait
         * for every connection to finish what it's on, so one far from there leaves its piece for later.
         */
        boolean yieldTo(int p, long left) {
            if (!it.room || left < (1 << 20)) return false;
            long w = it.want;
            if (w < 0) return false;
            int n = it.count(), wp = (int) Math.min(n - 1, w / PIECE);
            if (p >= wp && p <= wp + 2) return false;
            synchronized (Downloads.this) {
                synchronized (this) {
                    for (int i = wp; i <= Math.min(n - 1, wp + 1); i++)
                        if (!it.pieces.get(i) && !taken.get(i)) return true;
                }
            }
            return false;
        }

        synchronized void hold(int slot, Net.Response r) {
            open[slot] = r;
            if (r != null && stopped) r.close();
        }

        /** Stops every connection: paused by the user, or given up with a reason. */
        void stop(String state, String message) {
            synchronized (this) {
                if (stopped) return;
                stopped = true;
                endState = state;
                endMessage = message;
                for (Net.Response r : open) if (r != null) r.close();
            }
        }

        void close() {
            try { if (out != null) out.close(); } catch (IOException ignored) { }
            try { if (pfd != null) pfd.close(); } catch (IOException ignored) { }
            out = null;
            pfd = null;
        }
    }

    // ------------------------------------------------------------------ files

    ParcelFileDescriptor openRw(String uri) throws IOException {
        if (uri.startsWith("content:")) {
            ParcelFileDescriptor p = app.getContentResolver().openFileDescriptor(Uri.parse(uri), "rw");
            if (p == null) throw new FileNotFoundException(uri);
            return p;
        }
        return ParcelFileDescriptor.open(new File(uri), ParcelFileDescriptor.MODE_READ_WRITE | ParcelFileDescriptor.MODE_CREATE);
    }

    /** A new file for it: Movies › RD Wave for videos, Download › RD Wave for anything else. */
    String create(Item it) throws IOException {
        String mime = mime(it.name);
        boolean video = mime.startsWith("video/");
        if (Build.VERSION.SDK_INT >= 29) {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, it.name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, (video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS) + "/RD Wave");
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri coll = video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
                             : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            Uri u = app.getContentResolver().insert(coll, v);
            if (u == null) throw new IOException("The phone wouldn't make a file for it.");
            return u.toString();
        }
        File dir = app.getExternalFilesDir(video ? Environment.DIRECTORY_MOVIES : Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) throw new IOException("The phone's storage isn't available.");
        dir.mkdirs();
        File f = new File(dir, it.name);
        for (int i = 1; f.exists(); i++) {
            int dot = it.name.lastIndexOf('.');
            f = new File(dir, dot > 0 ? it.name.substring(0, dot) + " (" + i + ")" + it.name.substring(dot) : it.name + " (" + i + ")");
        }
        return f.getAbsolutePath();
    }

    void pending(String uri, boolean on) {
        if (Build.VERSION.SDK_INT < 29) return;
        try {
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.IS_PENDING, on ? 1 : 0);
            app.getContentResolver().update(Uri.parse(uri), v, null, null);
        } catch (Exception e) {
            Wlog.w(TAG, "pending: " + e);
        }
    }

    /** Deletes a file, to the phone's trash where there is one (when asked and it's possible). */
    void remove(String uri, boolean toTrash) {
        if (uri == null) return;
        try { Thread.sleep(400); } catch (InterruptedException ignored) { }
        try {
            if (uri.startsWith("content:")) {
                ContentResolver cr = app.getContentResolver();
                Uri u = Uri.parse(uri);
                if (toTrash && Build.VERSION.SDK_INT >= 30) {
                    try {
                        ContentValues v = new ContentValues();
                        v.put(MediaStore.MediaColumns.IS_PENDING, 0);
                        v.put(MediaStore.MediaColumns.IS_TRASHED, 1);
                        if (cr.update(u, v, null, null) > 0) { Wlog.i(TAG, "to the trash: " + uri); return; }
                    } catch (Exception e) {
                        Wlog.i(TAG, "trash: " + e);
                    }
                }
                cr.delete(u, null, null);
            } else if (!new File(uri).delete()) Wlog.w(TAG, "couldn't delete " + uri);
            Wlog.i(TAG, "deleted: " + uri);
        } catch (Exception e) {
            Wlog.w(TAG, "delete: " + e);
        }
    }

    long freeSpace() {
        try {
            File where = Build.VERSION.SDK_INT >= 29 ? Environment.getExternalStorageDirectory() : app.getExternalFilesDir(null);
            return new StatFs(where.getPath()).getAvailableBytes();
        } catch (Exception e) {
            return -1;
        }
    }

    /** Where the player opens a download from: the file when it's whole, else the link (it streams meanwhile). */
    synchronized String playable(Item it) {
        if ("done".equals(it.state) && it.uri != null) return it.uri;
        return it.url;
    }

    // ------------------------------------------------------------------ small things

    static String answer(String key, String text) {
        try { JSONObject o = new JSONObject(); o.put(key, text); return o.toString(); } catch (Exception e) { return "{}"; }
    }

    static String safeName(String n) {
        String s = (n == null || n.trim().isEmpty() ? "video" : n.trim()).replaceAll("[\\\\/:*?\"<>|\\p{Cntrl}]", "_");
        return s.length() > 180 ? s.substring(0, 180) : s;
    }

    static String ext(String name) {
        int dot = name == null ? -1 : name.lastIndexOf('.');
        return dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    static boolean isVideo(String name) {
        switch (ext(name)) {
            case "mkv": case "mp4": case "m4v": case "avi": case "mov": case "wmv": case "webm": case "ts": case "m2ts": case "mts":
            case "mpg": case "mpeg": case "flv": case "vob": case "ogv": case "3gp": case "divx": case "iso":
                return true;
            default:
                return false;
        }
    }

    static String mime(String name) {
        switch (ext(name)) {
            case "mkv": return "video/x-matroska";
            case "mp4": case "m4v": return "video/mp4";
            case "avi": case "divx": return "video/x-msvideo";
            case "mov": return "video/quicktime";
            case "wmv": return "video/x-ms-wmv";
            case "webm": return "video/webm";
            case "ts": case "m2ts": case "mts": return "video/mp2t";
            case "mpg": case "mpeg": case "vob": return "video/mpeg";
            case "flv": return "video/x-flv";
            case "3gp": return "video/3gpp";
            case "ogv": return "video/ogg";
            default:
                String m = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext(name));
                return m != null ? m : "application/octet-stream";
        }
    }

    static String say(Throwable e) {
        String m = e.getMessage();
        if (e instanceof java.net.UnknownHostException) return "the phone couldn't reach Real-Debrid. Try again once it's online.";
        if (e instanceof java.net.SocketTimeoutException) return "the connection stalled. Try again picks up from there.";
        if (m == null || m.isEmpty()) return "the download failed (" + e.getClass().getSimpleName() + ").";
        return Character.toLowerCase(m.charAt(0)) + m.substring(1);
    }

    static String bytes(long b) {
        if (b >= 1L << 30) return String.format(Locale.US, "%.1f GB", b / (double) (1L << 30));
        if (b >= 1L << 20) return String.format(Locale.US, "%.0f MB", b / (double) (1L << 20));
        return String.format(Locale.US, "%d KB", b >> 10);
    }

    static String speed(long bps) {
        return bps >= 1L << 20 ? String.format(Locale.US, "%.1f MB/s", bps / (double) (1L << 20)) : String.format(Locale.US, "%d KB/s", bps >> 10);
    }

    static String eta(long s) {
        if (s >= 3600) return (s / 3600) + " h " + ((s % 3600) / 60) + " min";
        if (s >= 60) return ((s + 59) / 60) + " min";
        return s + " s";
    }

    static Intent playerIntent(Context c) { return new Intent(c, PlayerActivity.class); }
}
