package com.rdwave.app;

import android.content.Context;
import android.content.Intent;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.util.Log;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.net.URL;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Watch together on the phone: what the page's room (room.js) asks of the app, at the same /pc/room/... addresses
 * the PC app answers, so the room works the same on both. The host's video is one of the phone's downloads
 * ("dl:<id>"); a guest's copy of the host's video is a file that fills as the pieces come over the direct connection.
 * The player reads either through Relay's growing-file address, which waits for a piece that hasn't come yet.
 */
final class Rooms {
    static final String TAG = "RDWaveRoom";
    private static Rooms instance;
    final Context app;
    final Handler main = new Handler(Looper.getMainLooper());
    RoomFile room;                                   // a guest's copy of the host's video
    final Map<String, ParcelFileDescriptor> readers = new HashMap<>();   // the host's downloads, open for sending
    final Map<String, FileChannel> channels = new HashMap<>();

    static synchronized Rooms get(Context c) {
        if (instance == null) instance = new Rooms(c.getApplicationContext());
        return instance;
    }

    private Rooms(Context c) { app = c; }

    // ------------------------------------------------------------------ byte ranges, [from, to) pairs in order

    static void add(List<long[]> list, long a, long b) {
        if (b <= a) return;
        long na = a, nb = b;
        int i = 0;
        while (i < list.size()) {
            long[] x = list.get(i);
            if (x[1] < na) { i++; continue; }
            if (x[0] > nb) break;
            na = Math.min(na, x[0]);
            nb = Math.max(nb, x[1]);
            list.remove(i);
        }
        list.add(i, new long[] { na, nb });
    }

    static long end(List<long[]> list, long pos) {
        for (long[] x : list) if (x[0] <= pos && pos < x[1]) return x[1];
        return pos;
    }

    static long total(List<long[]> list) {
        long t = 0;
        for (long[] x : list) t += x[1] - x[0];
        return t;
    }

    static JSONArray json(List<long[]> list) throws Exception {
        JSONArray a = new JSONArray();
        for (long[] x : list) { JSONArray p = new JSONArray(); p.put(x[0]); p.put(x[1]); a.put(p); }
        return a;
    }

    // ------------------------------------------------------------------ a guest's copy of the host's video

    final class RoomFile implements Relay.Growing {
        final File file;
        final String name;
        final long size;
        final List<long[]> have = new ArrayList<>();
        RandomAccessFile raf;
        FileChannel reader;
        long received;
        volatile long pos;            // where the player last read (or waits)
        volatile long blockedSince;   // the player is waiting for a piece since then (0: it isn't)
        volatile boolean closed;

        RoomFile(File dir, String name, long size) throws IOException {
            dir.mkdirs();
            this.name = name;
            this.size = size;
            file = new File(dir, name);
            raf = new RandomAccessFile(file, "rw");
            raf.setLength(size);        // sparse: pieces from far ahead don't need everything before them first
            reader = new RandomAccessFile(file, "r").getChannel();
        }

        synchronized void write(long off, byte[] b) throws IOException {
            if (closed) return;
            if (off < 0 || off + b.length > size) throw new IOException("That piece doesn't fit the video.");
            ByteBuffer bb = ByteBuffer.wrap(b);
            long p = off;
            while (bb.hasRemaining()) p += raf.getChannel().write(bb, p);
            add(have, off, off + b.length);
            received += b.length;
        }

        synchronized long haveTotal() { return total(have); }
        @Override public long size() { return size; }
        @Override public synchronized long runEnd(long p) { return total(have) >= size ? size : end(have, p); }
        @Override public FileChannel channel() { return reader; }
        @Override public void reading(long p, boolean waiting) {
            pos = p;
            if (!waiting) blockedSince = 0;
            else if (blockedSince == 0) blockedSince = System.currentTimeMillis();
        }
        @Override public boolean gone() { return closed; }
        @Override public long blockedSince() { return blockedSince; }

        void close() {
            synchronized (this) {
                closed = true;
                try { raf.close(); } catch (IOException ignored) { }
            }
            main.postDelayed(() -> {   // the player lets go of it a moment after closing
                try { reader.close(); } catch (IOException ignored) { }
                if (!file.delete()) Wlog.w(TAG, "couldn't delete the room copy");
            }, 1500);
        }
    }

    /** One of the phone's downloads, played for a room while it may still be coming down. */
    final class DownloadFile implements Relay.Growing {
        final Downloads d;
        final Downloads.Item it;
        final ParcelFileDescriptor pfd;
        final FileChannel ch;
        volatile long blockedSince;
        volatile boolean closed;

        DownloadFile(Downloads d, Downloads.Item it) throws IOException {
            this.d = d;
            this.it = it;
            pfd = d.openRead(it.uri);
            ch = new FileInputStream(pfd.getFileDescriptor()).getChannel();
        }

        @Override public long size() { return Math.max(0, it.size); }
        @Override public long runEnd(long p) { return d.runEnd(it, p); }
        @Override public FileChannel channel() { return ch; }
        @Override public void reading(long p, boolean waiting) {
            it.want = p;
            if (!waiting) blockedSince = 0;
            else if (blockedSince == 0) blockedSince = System.currentTimeMillis();
        }
        @Override public boolean gone() { return closed; }
        @Override public long blockedSince() { return blockedSince; }

        void close() {
            closed = true;
            main.postDelayed(() -> {
                try { ch.close(); } catch (IOException ignored) { }
                try { pfd.close(); } catch (IOException ignored) { }
            }, 1500);
        }
    }

    DownloadFile playing;   // the download a room's player is on

    // ------------------------------------------------------------------ the page's requests

    /** A pop quiz's picture of the room's film as it shows here: a small JPEG (base64), and where it is. */
    JSONObject snap(int width) throws Exception {
        JSONObject o = new JSONObject();
        o.put("ok", false);
        final PlayerActivity p = PlayerActivity.live;
        if (p == null || !p.room || p.isFinishing() || !p.started || p.mp == null || p.video == null) return o;
        final android.view.SurfaceView sv = videoSurface(p.video);
        if (sv == null || sv.getWidth() < 16 || sv.getHeight() < 16 || !sv.getHolder().getSurface().isValid()) return o;
        int bw = Math.max(160, Math.min(width > 0 ? width : 480, sv.getWidth()));
        int bh = Math.max(90, Math.round(sv.getHeight() * (float) bw / sv.getWidth()));
        final android.graphics.Bitmap bmp = android.graphics.Bitmap.createBitmap(bw, bh, android.graphics.Bitmap.Config.ARGB_8888);
        final CountDownLatch done = new CountDownLatch(1);
        final AtomicReference<Integer> res = new AtomicReference<>(-1);
        double t = Math.max(0, p.mp.getTime()) / 1000.0;
        main.post(() -> {
            try { android.view.PixelCopy.request(sv, bmp, r -> { res.set(r); done.countDown(); }, main); }
            catch (Exception e) { done.countDown(); }
        });
        if (!done.await(3, TimeUnit.SECONDS) || res.get() != android.view.PixelCopy.SUCCESS) { bmp.recycle(); return o; }
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        bmp.compress(android.graphics.Bitmap.CompressFormat.JPEG, 72, out);
        bmp.recycle();
        o.put("data", android.util.Base64.encodeToString(out.toByteArray(), android.util.Base64.NO_WRAP));
        o.put("t", t);
        o.put("ok", true);
        return o;
    }

    /** VLC's video surface inside its layout (not the subtitles one). */
    static android.view.SurfaceView videoSurface(android.view.View v) {
        if (v instanceof android.view.SurfaceView) {
            try { if ("surface_subtitles".equals(v.getResources().getResourceEntryName(v.getId()))) return null; } catch (Exception ignored) { }
            return (android.view.SurfaceView) v;
        }
        if (v instanceof android.view.ViewGroup) {
            android.view.ViewGroup g = (android.view.ViewGroup) v;
            for (int i = 0; i < g.getChildCount(); i++) { android.view.SurfaceView s = videoSurface(g.getChildAt(i)); if (s != null) return s; }
        }
        return null;
    }

    WebResourceResponse handle(String path, Uri u) {
        try {
            switch (path) {
                case "room/avail": return ok(avail(u.getQueryParameter("path")));
                case "room/duration": return ok(duration(u.getQueryParameter("path")));
                case "room/read": return read(u.getQueryParameter("path"), num(u, "off"), (int) num(u, "len"));
                case "room/fetch": return ok(fetch(u.getQueryParameter("link"), u.getQueryParameter("url"), u.getQueryParameter("name"), u.getQueryParameter("title")));
                case "room/open": return ok(open(u.getQueryParameter("name"), num(u, "size")));
                case "room/state": return ok(state());
                case "room/play": return ok(play(u.getQueryParameter("title"), u.getQueryParameter("label")));
                case "room/playlocal": return ok(playLocal(u.getQueryParameter("path")));
                case "room/leave": leave(); return ok(new JSONObject());
                case "room/social": {
                    final String kind = u.getQueryParameter("kind");
                    if ("voicehud".equals(kind)) Social.voiceHudOn = !"0".equals(u.getQueryParameter("on"));
                    if ("quiet".equals(kind)) Social.quiet = "1".equals(u.getQueryParameter("on"));
                    if ("danmaku".equals(kind)) Social.danmaku = !"0".equals(u.getQueryParameter("on"));
                    if ("voice".equals(kind)) Social.voiceList = u.getQueryParameter("text") == null ? "" : u.getQueryParameter("text");
                    if ("talkmode".equals(kind)) Social.talkOpen = "1".equals(u.getQueryParameter("on"));
                    if ("me".equals(kind)) { if (u.getQueryParameter("color") != null) Social.myColor = u.getQueryParameter("color"); Social.iAmHost = "1".equals(u.getQueryParameter("on")); }
                    final PlayerActivity p = PlayerActivity.live;
                    JSONObject o = new JSONObject();
                    o.put("open", p != null && p.room && !p.isFinishing());
                    if (p != null && !"danmaku".equals(kind) && !"me".equals(kind)) main.post(() -> { if (p.social != null) p.social.social(kind, u.getQueryParameter("name"), u.getQueryParameter("text"), u.getQueryParameter("what"), "1".equals(u.getQueryParameter("mine")), u.getQueryParameter("color")); });
                    return ok(o);
                }
                case "room/panel": {   // the room's page opens the side panel over the film (a pop quiz)
                    final String on = u.getQueryParameter("on"), tab = u.getQueryParameter("tab"), wide = u.getQueryParameter("wide");
                    final PlayerActivity p = PlayerActivity.live;
                    JSONObject o = new JSONObject();
                    o.put("open", p != null && p.room && !p.isFinishing());
                    if (p != null && p.room && on != null) main.post(() -> { if (p.social != null && !p.isFinishing()) p.social.panel("1".equals(on), tab, wide == null ? null : "1".equals(wide)); });
                    return ok(o);
                }
                case "room/snap": return ok(snap((int) num(u, "w")));
                case "room/log": { String lt = u.getQueryParameter("text"); Wlog.i("RDWaveRoom", lt == null ? "" : lt.length() > 300 ? lt.substring(0, 300) : lt); return ok(new JSONObject()); }
                case "room/cmd": return ok(cmd(u.getQueryParameter("cmd"), num(u, "t"), u.getQueryParameter("text")));
                case "resume": {
                    Downloads.Item it = item(u.getQueryParameter("path"));
                    Downloads.get(app).resume(it.id, null);
                    return ok(new JSONObject());
                }
                default: return MainActivity.text(404, "RD Wave on the phone can't do that.");
            }
        } catch (Problem p) {
            return MainActivity.text(400, p.getMessage());
        } catch (Exception e) {
            Wlog.w(TAG, path + ": " + e);
            String m = e.getMessage();
            return MainActivity.text(500, m != null && !m.isEmpty() ? m : "Something went wrong (" + e.getClass().getSimpleName() + ").");
        }
    }

    static final class Problem extends Exception { Problem(String m) { super(m); } }

    static double num(Uri u, String k) {
        String v = u.getQueryParameter(k);
        try { return v == null || v.isEmpty() ? 0 : Double.parseDouble(v); } catch (NumberFormatException e) { return 0; }
    }

    static WebResourceResponse ok(JSONObject o) {
        WebResourceResponse r = new WebResourceResponse("application/json", "utf-8", new ByteArrayInputStream(o.toString().getBytes(StandardCharsets.UTF_8)));
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        r.setResponseHeaders(h);
        return r;
    }

    Downloads.Item item(String path) throws Problem {
        if (path == null || !path.startsWith("dl:")) throw new Problem("That isn't one of RD Wave's downloads.");
        Downloads.Item it = Downloads.get(app).find(path.substring(3));
        if (it == null) throw new Problem("That download isn't on the phone any more.");
        return it;
    }

    /** The host's side: what of a download can be sent on. */
    JSONObject avail(String path) throws Exception {
        Downloads d = Downloads.get(app);
        Downloads.Item it = item(path);
        List<long[]> ranges = d.ranges(it);
        boolean done = "done".equals(it.state);
        long size = Math.max(0, it.size);
        JSONObject o = new JSONObject();
        o.put("size", size);
        o.put("avail", done ? size : end(ranges, 0));
        o.put("ranges", json(ranges));
        o.put("have", done ? size : total(ranges));
        o.put("speed", "downloading".equals(it.state) ? it.speed : 0);
        o.put("state", done ? "done" : "downloading".equals(it.state) || "queued".equals(it.state) ? "downloading" : "paused");
        return o;
    }

    /** How long the video runs, in seconds (0 until the phone can tell). */
    JSONObject duration(String path) throws Exception {
        JSONObject o = new JSONObject();
        o.put("duration", 0);
        Downloads.Item it = item(path);
        if (it.uri == null) return o;
        MediaMetadataRetriever mr = new MediaMetadataRetriever();
        ParcelFileDescriptor pfd = null;
        try {
            pfd = Downloads.get(app).openRead(it.uri);
            mr.setDataSource(pfd.getFileDescriptor());
            String ms = mr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION);
            if (ms != null && Long.parseLong(ms) > 0) o.put("duration", Long.parseLong(ms) / 1000.0);
        } catch (Exception e) {
            // not readable yet: the player says once it opens
        } finally {
            try { mr.release(); } catch (Exception ignored) { }
            if (pfd != null) try { pfd.close(); } catch (IOException ignored) { }
        }
        return o;
    }

    /** Up to len bytes at off of a download, only from what has arrived (the host sending to a guest). */
    WebResourceResponse read(String path, double offD, int len) throws Exception {
        RoomFile rf = room;
        if (rf != null && path != null && path.equals(rf.file.getAbsolutePath())) return readCopy(rf, (long) offD, len);
        Downloads d = Downloads.get(app);
        Downloads.Item it = item(path);
        long off = (long) offD;
        long end = d.runEnd(it, off);
        byte[] buf = new byte[0];
        if (off >= 0 && end > off && len > 0 && it.uri != null) {
            int n = (int) Math.min(Math.min(len, 4 << 20), end - off);
            buf = new byte[n];
            FileChannel ch;
            synchronized (readers) {
                ch = channels.get(it.uri);
                if (ch == null) {
                    ParcelFileDescriptor p = d.openRead(it.uri);
                    readers.put(it.uri, p);
                    ch = new FileInputStream(p.getFileDescriptor()).getChannel();
                    channels.put(it.uri, ch);
                }
            }
            ByteBuffer bb = ByteBuffer.wrap(buf);
            long at = off;
            while (bb.hasRemaining()) {
                int r = ch.read(bb, at);
                if (r <= 0) break;
                at += r;
            }
            if (bb.position() < n) buf = java.util.Arrays.copyOf(buf, bb.position());
        }
        WebResourceResponse r = new WebResourceResponse("application/octet-stream", null, new ByteArrayInputStream(buf));
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        r.setResponseHeaders(h);
        return r;
    }

    /** A guest's own copy, for sending on to someone slower in the room: only what has arrived. */
    WebResourceResponse readCopy(RoomFile rf, long off, int len) throws Exception {
        long end = rf.runEnd(off);
        byte[] buf = new byte[0];
        if (off >= 0 && end > off && len > 0) {
            int n = (int) Math.min(Math.min(len, 4 << 20), end - off);
            buf = new byte[n];
            ByteBuffer bb = ByteBuffer.wrap(buf);
            long at = off;
            while (bb.hasRemaining()) {
                int r = rf.reader.read(bb, at);
                if (r <= 0) break;
                at += r;
            }
            if (bb.position() < n) buf = java.util.Arrays.copyOf(buf, bb.position());
        }
        WebResourceResponse r = new WebResourceResponse("application/octet-stream", null, new ByteArrayInputStream(buf));
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "no-store");
        r.setResponseHeaders(h);
        return r;
    }

    static final Pattern RD_FILE = Pattern.compile("^https://[^/]*real-debrid\\.com/d/([A-Za-z0-9]+)/");

    /** Gets a room's video onto the phone (the host, or a guest with their own Real-Debrid): a download link
        (the page unrestricts Real-Debrid file links first) or a source's link, which may send it on to the file.
        "pending" when Real-Debrid hasn't got the file yet. */
    JSONObject fetch(String link, String url, String name, String title) throws Exception {
        if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) throw new Problem("That isn't a link that can be downloaded.");
        JSONObject o = new JSONObject();
        String target = url, fn = null;
        long size = -1;
        for (int hop = 0; ; hop++) {
            if (hop > 8) throw new Problem("Too many redirects.");
            URL u = new URL(target);
            Map<String, String> h = new HashMap<>();
            h.put("Range", "bytes=0-0");
            h.put("Accept-Encoding", "identity");
            Net.Response r = Net.request("GET", u, h, null, 30000);
            try {
                if (r.code >= 300 && r.code < 400 && r.header("location") != null) { target = new URL(u, r.header("location")).toString(); continue; }
                if (r.code != 200 && r.code != 206) throw new Problem("The source answered " + r.code + ".");
                String cr = r.header("content-range");
                int slash = cr == null ? -1 : cr.lastIndexOf('/');
                if (r.code == 206 && slash >= 0) try { size = Long.parseLong(cr.substring(slash + 1).trim()); } catch (NumberFormatException ignored) { }
                if (size <= 0 && r.code == 200) size = r.length;
                String cd = r.header("content-disposition");
                if (cd != null) {
                    Matcher m = Pattern.compile("filename\\*?=(?:UTF-8'')?\"?([^\";]+)\"?", Pattern.CASE_INSENSITIVE).matcher(cd);
                    if (m.find()) fn = Uri.decode(m.group(1));
                }
                break;
            } finally {
                r.close();
            }
        }
        String host = Uri.parse(target).getHost();
        // Torrentio answers with a short "downloading" clip of its own until Real-Debrid has the file
        if ((host != null && host.toLowerCase().contains("torrentio")) || (size > 0 && size < (30L << 20))) {
            o.put("pending", true);
            return o;
        }
        if (fn == null || fn.isEmpty()) fn = Uri.parse(target).getLastPathSegment();
        String file = fn != null && Downloads.isVideo(fn) ? fn : (name == null || name.isEmpty() ? "video.mkv" : name);
        String key = link;
        if (key == null || key.isEmpty()) {
            Matcher m = RD_FILE.matcher(target);
            key = m.find() ? "https://real-debrid.com/d/" + m.group(1) : target;
        }
        Downloads.Item it = Downloads.get(app).forRoom(target, file, key, title, size);
        Wlog.i(TAG, "getting " + it.name);
        o.put("path", "dl:" + it.id);
        o.put("name", it.name);
        o.put("size", it.size > 0 ? it.size : size);
        o.put("message", "done".equals(it.state) ? "It's already on your phone." : "Downloading to your phone for the room.");
        return o;
    }

    /** The guest's side: a new file for the host's video (any earlier one is let go). */
    JSONObject open(String name, double sizeD) throws Exception {
        long size = (long) sizeD;
        if (size <= 0 || size > (512L << 30)) throw new Problem("The host's video has no size.");
        File dir = new File(app.getFilesDir(), "room");
        synchronized (this) {
            leaveCopy();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) f.delete();
            long free = dir.getParentFile().getUsableSpace();
            if (free > 0 && free < size + (256L << 20))
                throw new Problem("There isn't room on your phone for the host's video: it needs " + Downloads.bytes(size) + " and has " + Downloads.bytes(free) + " free.");
            room = new RoomFile(dir, Downloads.safeName(name), size);
        }
        Wlog.i(TAG, "receiving " + room.name + " (" + Downloads.bytes(size) + ")");
        JSONObject o = new JSONObject();
        o.put("path", room.file.getAbsolutePath());
        return o;
    }

    /** Writes into the guest's copy open now, and only that one: a torrent filling it stops when the video changes. */
    Torrent.Sink sink() throws IOException {
        final RoomFile r = room;
        if (r == null) throw new IOException("Not in a room.");
        return new Torrent.Sink() {
            @Override
            public void write(long off, byte[] b, int n) throws Exception {
                if (room != r) throw new IOException("The room's video changed.");
                r.write(off, n == b.length ? b : java.util.Arrays.copyOf(b, n));
            }
        };
    }

    /** A piece of the host's video, from the page (base64, as the bridge carries text). */
    void write(double off, String b64) throws IOException {
        RoomFile r = room;
        if (r == null) return;
        r.write((long) off, android.util.Base64.decode(b64, android.util.Base64.DEFAULT));
    }

    /** The guest's copy: how much has come, and where the player needs it next. */
    JSONObject state() throws Exception {
        RoomFile r = room;
        JSONObject o = new JSONObject();
        if (r == null) { o.put("open", false); return o; }
        List<long[]> ranges;
        long have, received;
        synchronized (r) { ranges = new ArrayList<>(r.have); have = total(r.have); received = r.received; }
        PlayerActivity p = PlayerActivity.live;
        long pos = p != null && p.growing == r ? r.pos : 0;
        o.put("open", true);
        o.put("size", r.size);
        o.put("have", have);
        o.put("received", received);
        o.put("pos", pos);
        o.put("next", end(ranges, pos));
        o.put("ranges", json(ranges));
        return o;
    }

    /** Opens the player on the guest's copy, paused: the room starts everyone together. */
    JSONObject play(String title, String label) throws Exception {
        RoomFile r = room;
        if (r == null) throw new Problem("Not in a room.");
        String url = Relay.get().wrapGrowing(r, r.name);
        open(url, title == null || title.isEmpty() ? r.name : title, label, true, r);
        Wlog.i(TAG, "playing the host's video");
        return new JSONObject();
    }

    /** Opens the player on one of the phone's downloads for a room (the host, or a guest with their own Real-Debrid). */
    JSONObject playLocal(String path) throws Exception {
        Downloads d = Downloads.get(app);
        Downloads.Item it = item(path);
        if (it.uri == null) throw new Problem("That download hasn't started yet.");
        if (playing != null) { playing.close(); playing = null; }
        DownloadFile f = new DownloadFile(d, it);
        playing = f;
        String url = Relay.get().wrapGrowing(f, it.name);
        open(url, it.title.isEmpty() ? it.name : it.title, null, false, f);
        return new JSONObject();
    }

    void open(final String url, final String title, final String label, final boolean guest, final Relay.Growing g) throws Exception {
        final JSONObject more = new JSONObject();
        more.put("room", true);
        more.put("guest", guest);
        if (label != null) more.put("label", label);
        PlayerActivity.pendingGrowing = g;
        main.post(() -> {
            Intent i = new Intent(app, PlayerActivity.class);
            i.putExtra(PlayerActivity.EXTRA_URL, url);
            i.putExtra(PlayerActivity.EXTRA_TITLE, title);
            i.putExtra(PlayerActivity.EXTRA_SKIPS, "");
            i.putExtra(PlayerActivity.EXTRA_MORE, more.toString());
            i.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            MainActivity m = MainActivity.live;
            // a video of your own in its small window makes way: the room's video needs the whole screen
            if (PlayerActivity.handOver(i, m != null ? m.getTaskId() : -1, true)) return;
            if (m != null) m.startActivity(i);
            else { i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK); app.startActivity(i); }
        });
    }

    synchronized void leaveCopy() {
        RoomFile r = room;
        room = null;
        if (r != null) {
            Relay.forget(r);
            r.close();
        }
    }

    void leave() {
        PlayerActivity p = PlayerActivity.live;
        if (p != null && p.room) main.post(p::finish);
        leaveCopy();
        if (playing != null) { Relay.forget(playing); playing.close(); playing = null; }
        synchronized (readers) {
            for (FileChannel c : channels.values()) try { c.close(); } catch (IOException ignored) { }
            for (ParcelFileDescriptor f : readers.values()) try { f.close(); } catch (IOException ignored) { }
            channels.clear();
            readers.clear();
        }
        Wlog.i(TAG, "left");
    }

    /** The room tells the player what everyone is doing (play, pause, seek, rate, note, close) and hears where it is. */
    JSONObject cmd(final String cmd, final double t, final String text) throws Exception {
        final AtomicReference<JSONObject> out = new AtomicReference<>();
        final CountDownLatch done = new CountDownLatch(1);
        main.post(() -> {
            try {
                PlayerActivity p = PlayerActivity.live;
                JSONObject o;
                if (p == null || !p.room || p.isFinishing()) { o = new JSONObject(); o.put("open", false); }
                else {
                    if ("close".equals(cmd)) p.finish();
                    else if ("note".equals(cmd)) p.remoteNote(text);
                    else if (cmd != null && !cmd.isEmpty()) {
                        p.remote(cmd, t);
                        if (text != null && !text.isEmpty()) p.remoteNote(text);
                    }
                    o = p.roomState();
                }
                out.set(o);
            } catch (Exception e) {
                Wlog.w(TAG, "cmd: " + e);
            } finally {
                done.countDown();
            }
        });
        done.await(2, TimeUnit.SECONDS);
        JSONObject o = out.get();
        if (o == null) { o = new JSONObject(); o.put("open", false); }
        return o;
    }
}
