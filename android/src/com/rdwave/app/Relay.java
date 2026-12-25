package com.rdwave.app;

import android.net.Uri;
import android.util.Log;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The player opens links through the phone itself: VLC asks 127.0.0.1, and this fetches the
 * file over several connections at once, IPv4 first. On some networks
 * each connection to Real-Debrid only gets so much speed, and VLC on its own uses one connection
 * and tries IPv6 first, which can lead nowhere. Seeking works as before: VLC asks for a new range.
 */
final class Relay {
    static final String TAG = "RDWaveRelay";

    private static Relay instance;
    static boolean debug;

    final ServerSocket server;
    final int port;
    final Map<String, Source> sources = new ConcurrentHashMap<>();
    final SecureRandom random = new SecureRandom();

    static synchronized Relay get() throws IOException {
        if (instance == null) instance = new Relay();
        return instance;
    }

    private Relay() throws IOException {
        server = new ServerSocket(0, 16, InetAddress.getByName("127.0.0.1"));
        port = server.getLocalPort();
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() { accept(); }
        }, "relay");
        t.setDaemon(true);
        t.start();
        Wlog.i(TAG, "listening on " + port);
    }

    // ------------------------------------------------------------------ files that fill while they play (watch together)

    /** A file that is still arriving: the player's reads wait for the bytes they need. */
    interface Growing {
        long size();
        /** Where the run of arrived bytes that includes pos ends (pos itself when pos hasn't arrived). */
        long runEnd(long pos);
        java.nio.channels.FileChannel channel();
        /** Where the player is reading, and whether it's waiting there. */
        void reading(long pos, boolean waiting);
        boolean gone();
        long blockedSince();
    }

    final Map<String, Growing> growing = new ConcurrentHashMap<>();
    final Map<Growing, Integer> gens = new ConcurrentHashMap<>();

    /** The address the player opens for a file that is still arriving. */
    String wrapGrowing(Growing g, String name) {
        String id = Long.toHexString(random.nextLong() & Long.MAX_VALUE);
        growing.put(id, g);
        return "http://127.0.0.1:" + port + "/g/" + id + "/" + Uri.encode(name == null || name.isEmpty() ? "video" : name);
    }

    static void forget(Growing g) {
        Relay r = instance;
        if (r == null) return;
        r.growing.values().removeIf(x -> x == g);
        r.gens.remove(g);
    }

    /** The player let go of a growing file: any read still waiting for it gives up. */
    static void release(Growing g) {
        Relay r = instance;
        if (r == null) return;
        synchronized (r.gens) {
            Integer old = r.gens.get(g);
            if (old != null) r.gens.put(g, old + 1);
        }
    }

    /** Serves a range of a growing file, waiting at any byte that hasn't arrived yet. A newer request for the
        same file (the player seeking) lets a waiting older one go. */
    void serveGrowing(Growing g, String method, String range, OutputStream out) throws IOException {
        long size = g.size();
        long from = 0, to = size - 1;
        boolean partial = false;
        if (range != null) {
            Matcher m = RANGE.matcher(range);
            if (m.find() && !(m.group(1).isEmpty() && m.group(2).isEmpty())) {
                partial = true;
                if (m.group(1).isEmpty()) from = Math.max(0, size - Long.parseLong(m.group(2)));
                else {
                    from = Long.parseLong(m.group(1));
                    if (!m.group(2).isEmpty()) to = Math.min(to, Long.parseLong(m.group(2)));
                }
            }
        }
        if (size <= 0 || from >= size || from > to) {
            Map<String, String> x = new HashMap<>();
            x.put("Content-Range", "bytes */" + size);
            head(out, 416, "Range Not Satisfiable", x, 0);
            return;
        }
        Map<String, String> x = new HashMap<>();
        x.put("Accept-Ranges", "bytes");
        if (partial) x.put("Content-Range", "bytes " + from + "-" + to + "/" + size);
        x.put("Content-Type", "application/octet-stream");
        head(out, partial ? 206 : 200, partial ? "Partial Content" : "OK", x, to - from + 1);
        if (method.equals("HEAD")) return;
        int gen;
        synchronized (gens) {
            Integer old = gens.get(g);
            gen = old == null ? 1 : old + 1;
            gens.put(g, gen);
        }
        java.nio.ByteBuffer bb = java.nio.ByteBuffer.allocate(256 << 10);
        long pos = from;
        long quietSince = 0;
        while (pos <= to) {
            if (g.gone()) return;
            long end = Math.min(g.runEnd(pos), to + 1);
            if (end <= pos) {
                Integer now = gens.get(g);
                if (now == null || now != gen) return;          // the player went elsewhere
                g.reading(pos, true);
                out.flush();
                if (quietSince == 0) quietSince = System.currentTimeMillis();
                if (System.currentTimeMillis() - quietSince > 30 * 60000) return;
                try { Thread.sleep(120); } catch (InterruptedException e) { return; }
                continue;
            }
            quietSince = 0;
            g.reading(pos, false);
            bb.clear();
            bb.limit((int) Math.min(bb.capacity(), end - pos));
            int n = g.channel().read(bb, pos);
            if (n <= 0) { try { Thread.sleep(50); } catch (InterruptedException e) { return; } continue; }
            out.write(bb.array(), 0, n);
            pos += n;
        }
        out.flush();
    }

    /** The address VLC should open instead of this link. */
    String wrap(String url) {
        String id = Long.toHexString(random.nextLong() & Long.MAX_VALUE);
        sources.put(id, new Source(url));
        String name = Uri.parse(url).getLastPathSegment();
        if (name == null || name.isEmpty()) name = "video";
        return "http://127.0.0.1:" + port + "/v/" + id + "/" + Uri.encode(name);
    }

    void accept() {
        while (true) {
            try {
                final Socket s = server.accept();
                Thread t = new Thread(new Runnable() {
                    @Override
                    public void run() { serve(s); }
                }, "relay-client");
                t.setDaemon(true);
                t.start();
            } catch (IOException e) {
                Wlog.w(TAG, "accept: " + e);
                return;
            }
        }
    }

    static final Pattern RANGE = Pattern.compile("bytes=(\\d*)-(\\d*)");

    void serve(Socket client) {
        try {
            client.setSoTimeout(30000);
            InputStream in = new BufferedInputStream(client.getInputStream());
            OutputStream out = new BufferedOutputStream(client.getOutputStream(), 65536);
            String first = Net.line(in);
            Map<String, String> h = new HashMap<>();
            for (String l = Net.line(in); !l.isEmpty(); l = Net.line(in)) {
                int c = l.indexOf(':');
                if (c > 0) h.put(l.substring(0, c).trim().toLowerCase(Locale.ROOT), l.substring(c + 1).trim());
            }
            String[] parts = first.split(" ");
            if (parts.length < 2) return;
            String method = parts[0], path = parts[1];
            Source src = null;
            if (path.startsWith("/g/")) {
                String rest = path.substring(3);
                int slash = rest.indexOf('/');
                Growing g = growing.get(slash >= 0 ? rest.substring(0, slash) : rest);
                if (g == null || !(method.equals("GET") || method.equals("HEAD"))) { head(out, 404, "Not Found", null, 0); return; }
                serveGrowing(g, method, h.get("range"), out);
                return;
            }
            if (path.startsWith("/v/")) {
                String rest = path.substring(3);
                int slash = rest.indexOf('/');
                src = sources.get(slash >= 0 ? rest.substring(0, slash) : rest);
            } else if (debug && path.startsWith("/t?u=")) {
                src = new Source(Uri.decode(path.substring(5)));   // test builds: relay any link, to measure it
            }
            if (src == null || !(method.equals("GET") || method.equals("HEAD"))) {
                head(out, 404, "Not Found", null, 0);
                return;
            }
            try {
                src.resolve();
            } catch (IOException e) {
                Wlog.w(TAG, "resolve: " + e);
                src.fault = explain(e);
                head(out, 502, "Bad Gateway", null, 0);
                return;
            }
            if (!src.ranges || src.size <= 0) {
                passThrough(src, method, h.get("range"), out);
                return;
            }
            long from = 0, to = src.size - 1;
            boolean partial = false;
            String range = h.get("range");
            if (range != null) {
                Matcher m = RANGE.matcher(range);
                if (m.find() && !(m.group(1).isEmpty() && m.group(2).isEmpty())) {
                    partial = true;
                    if (m.group(1).isEmpty()) from = Math.max(0, src.size - Long.parseLong(m.group(2)));
                    else {
                        from = Long.parseLong(m.group(1));
                        if (!m.group(2).isEmpty()) to = Math.min(to, Long.parseLong(m.group(2)));
                    }
                }
            }
            if (from >= src.size || from > to) {
                Map<String, String> x = new HashMap<>();
                x.put("Content-Range", "bytes */" + src.size);
                head(out, 416, "Range Not Satisfiable", x, 0);
                return;
            }
            Map<String, String> x = new HashMap<>();
            x.put("Accept-Ranges", "bytes");
            if (partial) x.put("Content-Range", "bytes " + from + "-" + to + "/" + src.size);
            if (src.type != null) x.put("Content-Type", src.type);
            head(out, partial ? 206 : 200, partial ? "Partial Content" : "OK", x, to - from + 1);
            if (method.equals("HEAD")) return;
            new Fetch(src, from, to).pipe(out);
        } catch (IOException e) {
            // VLC closed the connection (a seek, or the player closing): nothing to do.
        } catch (Exception e) {
            Wlog.w(TAG, "serve: " + e);
        } finally {
            Net.quiet(client);
        }
    }

    static void head(OutputStream out, int code, String reason, Map<String, String> extra, long length) throws IOException {
        StringBuilder sb = new StringBuilder();
        sb.append("HTTP/1.1 ").append(code).append(' ').append(reason).append("\r\n");
        if (extra != null) for (Map.Entry<String, String> e : extra.entrySet()) sb.append(e.getKey()).append(": ").append(e.getValue()).append("\r\n");
        sb.append("Content-Length: ").append(length).append("\r\nConnection: close\r\n\r\n");
        out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.flush();
    }

    /** For servers that don't take ranges: one connection, passed on as it comes. */
    static void passThrough(Source src, String method, String range, OutputStream out) throws IOException {
        Map<String, String> h = new HashMap<>();
        h.put("Accept-Encoding", "identity");
        if (range != null) h.put("Range", range);
        Net.Response r = Net.request(method, new URL(src.url), h, null, 30000);
        try {
            StringBuilder sb = new StringBuilder("HTTP/1.1 ").append(r.code).append(' ').append(r.reason.isEmpty() ? "OK" : r.reason).append("\r\n");
            for (String k : new String[] { "content-type", "content-length", "content-range", "accept-ranges" }) {
                String v = r.header(k);
                if (v != null) sb.append(k).append(": ").append(v).append("\r\n");
            }
            sb.append("Connection: close\r\n\r\n");
            out.write(sb.toString().getBytes(StandardCharsets.ISO_8859_1));
            byte[] buf = new byte[65536];
            int n;
            while ((n = r.body.read(buf)) > 0) out.write(buf, 0, n);
            out.flush();
        } finally {
            r.close();
        }
    }

    // ------------------------------------------------------------------ a link that stops answering

    /** Why a video can't be fetched just now. */
    static final class Trouble {
        boolean passing;            // the connection, or a busy server: worth trying again (else the link itself is gone)
        int code;                   // what the server answered, 0 when nothing did
        volatile String who;        // the service that can't be reached, once known
    }

    static final class Answered extends IOException {
        final int code;
        Answered(int code) { super("The server answered " + code); this.code = code; }
    }

    static Trouble explain(IOException e) {
        Trouble t = new Trouble();
        t.code = e instanceof Answered ? ((Answered) e).code : 0;
        t.passing = t.code == 0 || t.code >= 500 || t.code == 408 || t.code == 429;
        return t;
    }

    private static Source find(String wrapped) {
        Relay r = instance;
        if (r == null || wrapped == null) return null;
        String at = "http://127.0.0.1:" + r.port + "/v/";
        if (!wrapped.startsWith(at)) return null;
        String id = wrapped.substring(at.length());
        int slash = id.indexOf('/');
        return r.sources.get(slash >= 0 ? id.substring(0, slash) : id);
    }

    /** What is wrong with a link the player opened through here; null when nothing is known to be. */
    static Trouble trouble(String wrapped) {
        Source s = find(wrapped);
        return s == null ? null : s.fault;
    }

    /** Asks for the video again: the file itself, or a fresh way to it from the link it came from. True once it
        answers; the player can open its address again then. Not for the main thread. */
    static boolean again(String wrapped) {
        Source s = find(wrapped);
        if (s == null) return true;
        if (s.url != null) {
            Source same = new Source(s.url);
            try {
                same.resolve(10000);
                if (same.size == s.size) { s.fault = null; return true; }
            } catch (IOException ignored) { }
        }
        Source fresh = new Source(s.original);
        try {
            fresh.resolve(15000);
        } catch (IOException e) {
            Trouble t = explain(e), was = s.fault;
            t.who = was != null && was.who != null ? was.who : t.code == 0 ? whoIsAway(s.original) : null;
            s.fault = t;
            return false;
        }
        if (s.size > 0 && fresh.size != s.size) {
            // Some services answer with a short clip saying it didn't work: another file isn't this video come back.
            Trouble t = new Trouble();
            t.passing = true;
            s.fault = t;
            return false;
        }
        synchronized (s) { s.size = fresh.size; s.ranges = fresh.ranges; s.type = fresh.type; s.url = fresh.url; s.fault = null; }
        return true;
    }

    /** The name of the service a link starts at, if that is what can't be reached (null: it is reached, or not known). */
    private static String whoIsAway(String link) {
        try {
            URL u = new URL(link);
            String h = u.getHost().toLowerCase(Locale.ROOT);
            try { Net.request("HEAD", new URL(u, "/"), new HashMap<>(), null, 6000).close(); return null; }
            catch (IOException e) { return h.contains("torrentio") ? "Torrentio" : h.equals("real-debrid.com") || h.endsWith(".real-debrid.com") ? "Real-Debrid" : null; }
        } catch (Exception e) { return null; }
    }

    // ------------------------------------------------------------------ a link, resolved once

    static final class Source {
        final String original;
        volatile String url;
        volatile long size = -1;
        volatile boolean ranges;
        volatile boolean tails;     // the server ignores where a range ends: fewer, bigger requests
        String type;

        volatile Trouble fault;     // why the video last stopped coming (null: it comes)

        Source(String original) { this.original = original; }

        /** The file itself didn't answer. Even "gone" may only mean this way to it ran out, so a fresh one is asked for. */
        void lost(IOException e) {
            Trouble t = explain(e), was = fault;
            if (!original.equals(url)) t.passing = true;
            if (was != null) t.who = was.who;
            fault = t;
        }

        /** Follows redirects to the file itself and learns its size and whether it takes ranges. */
        synchronized void resolve() throws IOException {
            if (url != null) return;
            resolve(30000);
        }

        private void resolve(int ms) throws IOException {
            String target = original;
            for (int hop = 0; hop < 8; hop++) {
                URL u = new URL(target);
                Map<String, String> h = new HashMap<>();
                h.put("Range", "bytes=0-0");
                h.put("Accept-Encoding", "identity");
                Net.Response r = Net.request("GET", u, h, null, ms);
                try {
                    if (r.code >= 300 && r.code < 400 && r.header("location") != null) {
                        target = new URL(u, r.header("location")).toString();
                        continue;
                    }
                    if (r.code == 206) {
                        String cr = r.header("content-range");
                        int slash = cr == null ? -1 : cr.lastIndexOf('/');
                        if (slash >= 0) {
                            try { size = Long.parseLong(cr.substring(slash + 1).trim()); } catch (NumberFormatException ignored) { }
                        }
                        ranges = size > 0;
                    } else if (r.code == 200) {
                        size = r.length;
                        ranges = false;
                    } else {
                        throw new Answered(r.code);
                    }
                    type = r.header("content-type");
                    url = target;
                    return;
                } finally {
                    r.close();
                }
            }
            throw new IOException("Too many redirects.");
        }
    }

    // ------------------------------------------------------------------ one range: one connection, more if it's slow

    /** A stretch of the file a helper connection fetches ahead, readable while it fills. */
    static final class Seg {
        final long start;
        final byte[] buf;
        volatile int filled;
        volatile long moved = System.currentTimeMillis();   // when bytes last arrived
        volatile IOException failed;                         // set once it has given up
        volatile Net.Conn conn;

        Seg(long start, long end) { this.start = start; buf = new byte[(int) (end - start + 1)]; }

        /** Drops a connection that has gone quiet; the helper then carries on from where it got to. */
        void kick() {
            Net.Conn c = conn;
            if (c != null) c.close();
            moved = System.currentTimeMillis();
        }
    }

    static final class Fetch {
        static final long BOOST_BELOW = 2500 << 10;   // bytes/s: slower than this, add helper connections
        static final int HELPERS = 4;
        static final int SEG = 4 << 20;
        static final long STALL_MS = 8000;

        final Source src;
        final long from, to;
        final List<Net.Conn> all = new ArrayList<>();
        ExecutorService pool;
        final ThreadLocal<Net.Conn> mine = new ThreadLocal<>();
        volatile boolean stopped;

        Fetch(Source src, long from, long to) { this.src = src; this.from = from; this.to = to; }

        void pipe(OutputStream out) throws IOException {
            try {
                long pos = head(out);
                if (pos <= to) helped(out, pos);
                out.flush();
            } finally {
                stopped = true;
                if (pool != null) pool.shutdownNow();
                synchronized (all) {
                    for (Net.Conn c : all) c.close();
                }
            }
        }

        /**
         * Streams on one connection, like playing the link directly. Returns where it stopped: the end,
         * or earlier if the connection is slow, stalls or fails, and helper connections should take over.
         */
        Net.Conn keptConn;        // the first connection, still open when helpers take over: it carries on into their first stretch
        Net.Response kept;

        long head(OutputStream out) throws IOException {
            long pos = from;
            URL u = new URL(src.url);
            Net.Conn c;
            Net.Response r;
            try {
                c = track(new Net.Conn(u, 6000));
                Map<String, String> h = new HashMap<>();
                h.put("Range", "bytes=" + from + "-" + (to == src.size - 1 ? "" : String.valueOf(to)));
                h.put("Accept-Encoding", "identity");
                r = c.send("GET", u, h, null, false);
                if (r.code != 206 || Seg0.start(r.header("content-range")) != from) {
                    c.close();
                    return pos;
                }
                src.fault = null;
            } catch (IOException e) {
                return pos;
            }
            long readMs = 0;
            byte[] buf = new byte[65536];
            try {
                while (pos <= to) {
                    int n;
                    long t0 = System.currentTimeMillis();
                    try {
                        n = r.body.read(buf, 0, (int) Math.min(buf.length, to - pos + 1));
                    } catch (java.net.SocketTimeoutException e) {
                        Wlog.i(TAG, "boost: the connection stalled");
                        break;
                    } catch (IOException e) {
                        Wlog.i(TAG, "boost: the connection broke: " + e);
                        break;
                    }
                    if (n < 0) break;
                    readMs += System.currentTimeMillis() - t0;
                    out.write(buf, 0, n);   // fails only when VLC goes away (a seek, or closing): that ends everything
                    pos += n;
                    // Time spent waiting on the server only: VLC reading slowly (its buffer is full) isn't a slow link.
                    if (readMs > 4000 && to - pos > 2L * SEG && (pos - from) * 1000 / readMs < BOOST_BELOW) {
                        Wlog.i(TAG, "boost: one connection gave " + ((pos - from) * 1000 / readMs >> 10) + " KB/s");
                        keptConn = c;
                        kept = r;
                        return pos;
                    }
                }
            } finally {
                if (keptConn != c) c.close();
            }
            return pos;
        }

        /** From pos on: several connections fetch ahead, and VLC gets the bytes in order as they arrive. */
        void helped(OutputStream out, long pos) throws IOException {
            pool = Executors.newFixedThreadPool(HELPERS);
            ArrayDeque<Seg> ahead = new ArrayDeque<>();
            long next = pos;
            while (true) {
                while (ahead.size() < HELPERS * 2 && next <= to) {
                    final Seg s = new Seg(next, Math.min(to, next + (src.tails ? 3L * SEG / 2 : SEG) - 1));
                    final Net.Conn hc = keptConn;
                    final Net.Response hr = kept;
                    keptConn = null;
                    kept = null;
                    pool.submit(new Runnable() {
                        @Override
                        public void run() {
                            if (hr != null) carryOn(s, hc, hr);
                            fill(s);
                        }
                    });
                    ahead.add(s);
                    next += s.buf.length;
                }
                Seg s = ahead.poll();
                if (s == null) return;
                int w = 0;
                while (w < s.buf.length) {
                    int f = s.filled;
                    if (f > w) {
                        out.write(s.buf, w, f - w);
                        out.flush();
                        w = f;
                        continue;
                    }
                    if (s.failed != null) { src.lost(s.failed); throw s.failed; }
                    if (System.currentTimeMillis() - s.moved > STALL_MS) s.kick();
                    try { Thread.sleep(15); } catch (InterruptedException e) { throw new IOException("Stopped."); }
                }
            }
        }

        Net.Conn track(Net.Conn c) throws IOException {
            synchronized (all) {
                if (stopped) { c.close(); throw new IOException("Stopped."); }
                all.add(c);
            }
            return c;
        }

        /** The first connection keeps reading into the first stretch (no new connection to wait for); fill() finishes it if it breaks. */
        void carryOn(Seg s, Net.Conn c, Net.Response r) {
            s.conn = c;
            try {
                while (s.filled < s.buf.length && !stopped) {
                    int n = r.body.read(s.buf, s.filled, Math.min(65536, s.buf.length - s.filled));
                    if (n < 0) break;
                    s.filled += n;
                    s.moved = System.currentTimeMillis();
                }
            } catch (IOException ignored) {
                // fill() picks up from here on a new connection
            } finally {
                c.close();
            }
        }

        /** Fills a stretch, picking up where it left off after a dropped connection. */
        void fill(Seg s) {
            URL u;
            try { u = new URL(src.url); } catch (IOException e) { s.failed = e; return; }
            IOException last = null;
            for (int attempt = 0; attempt < 8 && !stopped && s.filled < s.buf.length; attempt++) {
                Net.Conn c = mine.get();
                long t0 = System.currentTimeMillis();
                try {
                    if (c == null || !c.fits(u)) {
                        c = track(new Net.Conn(u, 15000));
                        mine.set(c);
                    }
                    s.conn = c;
                    long a = s.start + s.filled, b = s.start + s.buf.length - 1;
                    Map<String, String> h = new HashMap<>();
                    h.put("Range", "bytes=" + a + "-" + b);
                    h.put("Accept-Encoding", "identity");
                    Net.Response r = c.send("GET", u, h, null, true);
                    if (r.code != 206 || Seg0.start(r.header("content-range")) != a) {
                        c.close();
                        mine.set(null);
                        last = new Answered(r.code);
                        Wlog.w(TAG, last.getMessage() + " for " + a + "-" + b);
                        if (r.code == 403 || r.code == 404 || r.code == 410) break;   // the link itself is gone
                        if (attempt > 0) src.lost(last);
                        pause(attempt);
                        continue;
                    }
                    long need = b - a + 1;
                    long t1 = System.currentTimeMillis();
                    while (s.filled < s.buf.length) {
                        int n = r.body.read(s.buf, s.filled, Math.min(65536, s.buf.length - s.filled));
                        if (n < 0) throw new java.io.EOFException("The connection ended early.");
                        s.filled += n;
                        s.moved = System.currentTimeMillis();
                        if (src.fault != null) src.fault = null;
                    }
                    // Servers that send past the end asked for (to the end of the file) can't take another request on this connection.
                    if (debug) Wlog.i(TAG, "stretch at " + (s.start >> 20) + " MB: " + (need >> 10) + " KB, set-up " + (t1 - t0) + " ms, then "
                            + (need * 1000 / Math.max(1, System.currentTimeMillis() - t1) >> 10) + " KB/s");
                    if (r.length > need) src.tails = true;
                    if (!r.reusable || r.length != need) {
                        c.close();
                        mine.set(null);
                    }
                    return;
                } catch (IOException e) {
                    last = e;
                    if (!stopped) Wlog.w(TAG, "fill " + s.start + "+" + s.filled + ", try " + (attempt + 1) + ": " + e);
                    if (c != null) c.close();
                    mine.set(null);
                    if (attempt > 0 && !stopped) src.lost(e);
                    pause(attempt);
                }
            }
            if (s.filled < s.buf.length) s.failed = last != null ? last : new IOException("Stopped.");
        }

        void pause(int attempt) {
            try { Thread.sleep(300L * (attempt + 1)); } catch (InterruptedException ignored) { stopped = true; }
        }
    }

    static final class Seg0 {
        static long start(String contentRange) {
            if (contentRange == null) return -1;
            Matcher m = Pattern.compile("bytes\\s+(\\d+)-").matcher(contentRange);
            return m.find() ? Long.parseLong(m.group(1)) : -1;
        }
    }
}
