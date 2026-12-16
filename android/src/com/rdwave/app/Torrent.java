package com.rdwave.app;

import android.content.Context;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.UnknownHostException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Plays torrents directly, the way Stremio does, with no Real-Debrid: finds the people sharing a torrent
 * (its trackers, the DHT, and the peers they pass on), gets the file list from them, fetches the pieces in
 * the order the player reads them, checks each against the torrent's hashes and serves the file to the
 * player at http://127.0.0.1:port/hash/file/name. Pieces are kept in the app's cache folder (2 GB at most;
 * the oldest parts go first), and shared back with the peers it downloads from, as BitTorrent expects.
 * (A port of the Windows app's src/Torrent.cs.)
 */
final class Torrents {
    static final String TAG = "RDWave.Torrent";

    /** A failure the page shows as it is. */
    static final class Problem extends Exception {
        Problem(String m) { super(m); }
    }

    private static final Map<String, Torrent> all = new HashMap<>();
    private static Torrent.Dht dht;
    private static final byte[] peerId = makeId();
    private static volatile File root;

    private Torrents() { }

    static byte[] peerId() { return peerId; }

    static void log(String m) { Wlog.i(TAG, m); }

    static void spawn(Runnable fn, String name) {
        Thread t = new Thread(fn, name);
        t.setDaemon(true);
        t.start();
    }

    private static byte[] makeId() {
        byte[] id = "-RW0100-000000000000".getBytes(StandardCharsets.US_ASCII);
        byte[] r = new byte[12];
        new SecureRandom().nextBytes(r);
        for (int i = 0; i < 12; i++) id[8 + i] = (byte) ('0' + (r[i] & 0xff) % 10);
        return id;
    }

    private static File root(Context ctx) {
        if (root == null && ctx != null) root = new File(ctx.getCacheDir(), "torrents");
        return root;
    }

    static Torrent open(Context ctx, String hex, List<String> trackers) throws Exception {
        hex = hex == null ? "" : hex.trim().toLowerCase(Locale.ROOT);
        if (!hex.matches("[0-9a-f]{40}")) throw new Problem("That isn't a torrent RD Wave can open.");
        File base = root(ctx);
        if (base == null) throw new Problem("RD Wave has nowhere to keep the torrent.");
        final Torrent t;
        synchronized (all) {
            if (dht == null) dht = new Torrent.Dht();
            Torrent x = all.get(hex);
            if (x == null || x.isStopped()) {
                x = new Torrent(hex, new File(base, hex), trackers, dht);
                x.start();
                all.put(hex, x);
            } else x.addTrackers(trackers);
            x.touch();
            t = x;
        }
        // the others idle a minute stop, and old caches go: off the caller's thread
        spawn(new Runnable() {
            @Override
            public void run() { tidy(t); }
        }, "bt-tidy");
        return t;
    }

    static Torrent get(String hex) {
        String k = hex == null ? "" : hex.trim().toLowerCase(Locale.ROOT);
        synchronized (all) {
            Torrent t = all.get(k);
            return t != null && !t.isStopped() ? t : null;
        }
    }

    /** The page's torrent requests (feed is handled by the caller, which knows the room). */
    static JSONObject command(Context ctx, String cmd, JSONObject p) throws Exception {
        if (p == null) p = new JSONObject();
        root(ctx);
        String hash = p.optString("hash", "");
        if ("open".equals(cmd)) {
            List<String> tr = new ArrayList<>();
            JSONArray list = array(p.opt("tr"));
            if (list != null)
                for (int i = 0; i < list.length(); i++) {
                    Object x = list.opt(i);
                    if (x instanceof String) tr.add((String) x);
                }
            return open(ctx, hash, tr).status();
        }
        Torrent t = get(hash);
        if (t == null) throw new Problem("That torrent was closed. Open it again.");
        if ("status".equals(cmd)) return t.status();
        if ("select".equals(cmd)) return t.select(p.optInt("file", -1));
        if ("focus".equals(cmd)) {
            long pos = (long) p.optDouble("pos", 0);
            // what the room's copy has already (from the host): [[from, to], ...] in the file, not fetched again
            List<long[]> got = null;
            Object hv = p.opt("have");
            if (hv != null && hv != JSONObject.NULL && !(hv instanceof String && ((String) hv).isEmpty())) {
                got = new ArrayList<>();
                JSONArray arr = array(hv);
                if (arr != null)
                    for (int i = 0; i < arr.length(); i++) {
                        JSONArray x = arr.optJSONArray(i);
                        if (x == null || x.length() != 2) continue;
                        double a = x.optDouble(0), b = x.optDouble(1);
                        if (Double.isNaN(a) || Double.isNaN(b)) continue;
                        got.add(new long[] { (long) Math.rint(a), (long) Math.rint(b) });
                    }
            }
            t.focus(p.optInt("file", -1), pos, got);
            return t.status();
        }
        if ("stop".equals(cmd)) {
            t.stop();
            return new JSONObject();
        }
        throw new Problem("Unknown torrent request.");
    }

    /** A JSON array given as one, or as its text. */
    private static JSONArray array(Object o) {
        if (o instanceof JSONArray) return (JSONArray) o;
        if (o instanceof String && !((String) o).isEmpty()) {
            try { return new JSONArray((String) o); } catch (JSONException e) { return null; }
        }
        return null;
    }

    private static void tidy(Torrent t) {
        File trash;
        try {
            synchronized (all) {
                for (Torrent o : new ArrayList<>(all.values()))
                    if (o != t && !o.isStopped() && o.idle(60000)) o.stop();
                trash = prune();
            }
            if (trash != null) deleteTree(trash);
        } catch (Exception e) {
            // as the C#: tidying is best effort
        }
    }

    /** Keeps the caches of the two torrents used last; older ones go (moved aside here, deleted after, under all). */
    private static File prune() {
        File r = root;
        if (r == null || !r.isDirectory()) return null;
        Set<String> live = new HashSet<>();
        for (Map.Entry<String, Torrent> e : all.entrySet()) if (!e.getValue().isStopped()) live.add(e.getKey());
        File[] list = r.listFiles();
        if (list == null) return null;
        final Map<File, Long> when = new HashMap<>();
        List<File> dirs = new ArrayList<>();
        for (File d : list)
            if (d.isDirectory()) { dirs.add(d); when.put(d, d.lastModified()); }
        Collections.sort(dirs, (a, b) -> Long.compare(when.get(b), when.get(a)));
        File trash = new File(r.getParentFile(), "torrents-old");
        long now = System.currentTimeMillis();
        int kept = 0;
        for (File d : dirs) {
            if (live.contains(d.getName())) continue;
            if (kept++ < 1 && now - when.get(d) < 3L * 24 * 3600 * 1000) continue;
            trash.mkdirs();
            if (!d.renameTo(new File(trash, d.getName() + "." + System.nanoTime()))) deleteTree(d);
        }
        return trash.exists() ? trash : null;
    }

    static void deleteTree(File f) {
        File[] kids = f.listFiles();
        if (kids != null) for (File k : kids) deleteTree(k);
        f.delete();
    }
}

/** One torrent: its peers, pieces, cache and the player's link. */
final class Torrent {
    /** The room's copy of a file: (offset in the file, bytes, count). */
    interface Sink {
        void write(long off, byte[] b, int n) throws Exception;
    }

    static final int BLOCK = 16384;
    static final int UT_META_ID = 1, UT_PEX_ID = 2;
    static final String[] EXTRA = {
        "udp://tracker.opentrackr.org:1337/announce", "udp://open.demonii.com:1337/announce", "udp://open.stealth.si:80/announce",
        "udp://tracker.torrent.eu.org:451/announce", "udp://exodus.desync.com:6969/announce", "udp://explodie.org:6969/announce",
        "udp://tracker.openbittorrent.com:6969/announce", "udp://tracker.dler.org:6969/announce", "udp://opentracker.io:6969/announce",
        "udp://tracker.qu.ax:6969/announce", "http://tracker.opentrackr.org:1337/announce", "http://tracker.bt4g.com:2095/announce" };
    static final int MAX_PEERS = 60;
    private static final Pattern RANGE = Pattern.compile("bytes\\s*=\\s*(\\d*)\\s*-\\s*(\\d*)");
    private static final char[] HEX = "0123456789ABCDEF".toCharArray();

    final String hex;
    private final byte[] hash;
    private final File dir;
    private final Dht dht;
    private final byte[] myId = Torrents.peerId();
    private final Object gate = new Object();
    private long cacheLimit = 2L << 30;

    private volatile TorrentInfo info;
    private byte[] infoRaw;
    private byte[] metaBuf;
    private boolean[] metaGot;
    private long metaAsked;
    private boolean[] have;
    private int haveCount;
    private boolean haveDirty;
    private final Map<Integer, Piece> active = new HashMap<>();
    private volatile PieceStore store;
    private final Map<String, Cand> pool = new LinkedHashMap<>();
    private final List<Peer> peers = new ArrayList<>();
    private int connecting;
    private final List<Reader> readers = new ArrayList<>();
    private final List<Tracker> trackers = new ArrayList<>();
    private int selected = -1;
    private long lastPos = -1;
    private int[] prio = new int[0];
    private Set<Integer> urgent = new HashSet<>();
    private boolean prioDirty = true, moved;   // moved: something the player needs now is new (it jumped)
    private int prioCore;                      // prio's first entries: near the players, the file's ends, ahead (not the room's rest)
    private int called;                        // requests called off since the last log line about it
    private long calledAt;
    private long prioAt;
    private volatile long downBytes;
    private final AtomicLong upBytes = new AtomicLong();
    private long rateMark;
    private volatile double rate;
    private long lastUse = now(), lastReader = now(), dhtAt;
    private volatile boolean stopped;
    private ServerSocket http;
    private int port;
    private Reader focus;                      // the room's player, which reads its own copy (fed below)
    private int sinkFile = -1;
    private volatile Sink sink;                // the room's copy
    private long sinkAt;
    private Set<Integer> skip = new HashSet<>();   // pieces the room's copy has already (from the host)

    Torrent(String hex, File dir, Iterable<String> tr, Dht dht) {
        this.hex = hex;
        hash = new byte[20];
        for (int i = 0; i < 20; i++) hash[i] = (byte) Integer.parseInt(hex.substring(i * 2, i * 2 + 2), 16);
        this.dir = dir;
        this.dht = dht;
        addTrackers(tr);
        addTrackers(Arrays.asList(EXTRA));
    }

    boolean isStopped() { return stopped; }

    void addTrackers(Iterable<String> tr) {
        if (tr == null) return;
        synchronized (gate) {
            for (String u : tr) {
                String url = u == null ? "" : u.trim();
                String lo = url.toLowerCase(Locale.ROOT);
                if (!(lo.startsWith("udp://") || lo.startsWith("http://") || lo.startsWith("https://"))) continue;
                if (trackers.size() >= 40) continue;
                boolean dup = false;
                for (Tracker t : trackers) if (t.url.equals(url)) { dup = true; break; }
                if (dup) continue;
                Tracker k = new Tracker();
                k.url = url;
                trackers.add(k);
            }
        }
    }

    void start() throws IOException {
        dir.mkdirs();
        dir.setLastModified(System.currentTimeMillis());
        try {
            long free = dir.getUsableSpace();
            cacheLimit = Math.max(256L << 20, Math.min(2L << 30, free / 3));
        } catch (Exception e) { }
        try {
            File f = new File(dir, "info.bin");
            if (f.exists()) {
                byte[] raw = readAll(f);
                if (same(sha1(raw, raw.length), 0, hash, 0, 20)) setInfo(raw);
            }
        } catch (Exception e) { }
        http = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
        port = http.getLocalPort();
        Torrents.spawn(this::serveLoop, "bt-http");
        Torrents.spawn(this::tick, "bt-tick");
        TorrentInfo ti = info;
        Torrents.log("torrent: opening " + hex + (ti != null ? " (" + ti.name + ", from its cache)" : ""));
    }

    void touch() { synchronized (gate) { lastUse = now(); } }

    boolean idle(long span) {
        synchronized (gate) {
            long now = now();
            return readers.isEmpty() && sink == null && now - lastUse > span && now - lastReader > span;
        }
    }

    void stop() {
        synchronized (gate) {
            if (stopped) return;
            stopped = true;
        }
        try { if (http != null) http.close(); } catch (IOException e) { }
        List<Peer> ps;
        synchronized (gate) {
            ps = new ArrayList<>(peers);
            sink = null;
            gate.notifyAll();
        }
        for (Peer p : ps) p.close();
        saveHave();
        PieceStore st = store;
        if (st != null) st.close();
        TorrentInfo ti = info;
        Torrents.log("torrent: closed " + (ti != null ? ti.name : hex) + " (" + size(downBytes) + " fetched, " + size(upBytes.get()) + " shared)");
    }

    // ---------------------------------------------------------------- what the page asks

    JSONObject status() {
        try {
            synchronized (gate) {
                lastUse = now();
                JSONObject d = new JSONObject();
                d.put("hash", hex);
                d.put("peers", peers.size());
                d.put("known", pool.size());
                d.put("speed", (long) rate);
                TorrentInfo ti = info;
                d.put("meta", ti != null);
                if (ti != null) {
                    d.put("name", ti.name);
                    JSONArray files = new JSONArray();
                    for (TorrentFile f : ti.files) {
                        if (f.pad) continue;
                        JSONObject x = new JSONObject();
                        x.put("i", f.index);
                        x.put("path", f.path);
                        x.put("size", f.length);
                        files.put(x);
                    }
                    d.put("files", files);
                    if (selected >= 0) {
                        TorrentFile f = ti.files.get(selected);
                        d.put("file", selected);
                        d.put("size", f.length);
                        d.put("ready", contiguous(f, 0));
                        d.put("tail", f.length == 0 || have[pieceOf(f.offset + f.length - 1)]);
                        d.put("have", haveIn(f));
                    }
                }
                return d;
            }
        } catch (JSONException e) {
            throw new RuntimeException(e);
        }
    }

    /** Which file will play: it's fetched first from its start and end, and served at the link returned. */
    JSONObject select(int file) throws Exception {
        synchronized (gate) {
            TorrentInfo ti = info;
            if (ti == null) throw new Torrents.Problem("The torrent's file list hasn't come yet.");
            if (file < 0 || file >= ti.files.size() || ti.files.get(file).pad) throw new Torrents.Problem("That torrent has no such file.");
            selected = file;
            prioDirty = true;
            lastUse = now();
            TorrentFile f = ti.files.get(file);
            JSONObject d = new JSONObject();
            d.put("url", "http://127.0.0.1:" + port + "/" + hex + "/" + file + "/" + pct(baseName(f.path).getBytes(StandardCharsets.UTF_8)));
            d.put("name", baseName(f.path));
            d.put("size", f.length);
            fillAll();
            return d;
        }
    }

    /** The room's player is at pos of the file: fetch from there (it reads the room's copy, not the link). */
    void focus(int file, long pos, List<long[]> got) {
        synchronized (gate) {
            TorrentInfo ti = info;
            if (ti == null || file < 0 || file >= ti.files.size()) return;
            TorrentFile f = ti.files.get(file);
            selected = file;
            if (got != null) {
                // pieces whose part of the file the room's copy has in full: nothing to fetch there
                Set<Integer> sk = new HashSet<>();
                for (long[] g : got) {
                    long a = f.offset + Math.max(0, g[0]), b = f.offset + Math.min(f.length, g[1]);
                    if (b <= a) continue;
                    for (int i = pieceOf(a); i <= pieceOf(b - 1); i++) {
                        long ps = Math.max((long) i * ti.pieceLength, f.offset);
                        long pe = Math.min((long) i * ti.pieceLength + ti.pieceSize(i), f.offset + f.length);
                        if (ps >= a && pe <= b) sk.add(i);
                    }
                }
                if (!sk.equals(skip)) { skip = sk; prioDirty = true; }
            }
            if (focus == null) { focus = new Reader(); focus.virtual = true; readers.add(focus); }
            long p = f.offset + Math.max(0, Math.min(f.length - 1, pos));
            if (pieceOf(p) != pieceOf(focus.pos)) prioDirty = true;
            focus.pos = p;
            focus.end = f.offset + f.length;
            focus.touched = now();
            sinkAt = now();
            lastUse = now();
        }
        fillAll();
    }

    /** The room's copy of a file: every checked piece of it is written there as well (those here already, at once). */
    void feed(int file, Sink sink) throws Exception {
        final List<Integer> now = new ArrayList<>();
        synchronized (gate) {
            TorrentInfo ti = info;
            if (ti == null || file < 0 || file >= ti.files.size()) throw new Torrents.Problem("The torrent's file list hasn't come yet.");
            TorrentFile f = ti.files.get(file);
            sinkFile = file;
            this.sink = sink;
            sinkAt = now();
            selected = file;
            prioDirty = true;
            if (f.length > 0)
                for (int i = pieceOf(f.offset); i <= pieceOf(f.offset + f.length - 1); i++) if (have[i]) now.add(i);
        }
        Torrents.spawn(() -> {
            for (int i : now) {
                if (stopped) return;
                toSink(i, null);
            }
        }, "bt-feed");
    }

    // ---------------------------------------------------------------- the housekeeping, twice a second

    private void tick() {
        int n = 0;
        while (!stopped) {
            try { Thread.sleep(500); } catch (InterruptedException e) { return; }
            n++;
            try { housekeep(n); }
            catch (Exception ex) { Torrents.log("torrent: " + ex.getClass().getSimpleName() + " " + ex.getMessage()); }
        }
    }

    private void housekeep(int n) {
        long now = now();
        synchronized (gate) {
            if (n % 2 == 0) rates();
            timeouts(now);
            if (focus != null && now - focus.touched > 15000) { readers.remove(focus); focus = null; prioDirty = true; }
            if (sink != null && now - sinkAt > 120000) { sink = null; prioDirty = true; }   // the room went quiet
            if (info == null && metaBuf != null && now - metaAsked > 6000) for (Peer p : peers) askMeta(p);
        }
        fillAll();
        connect();
        if (n % 20 == 0) chokes();
        announce(now);
        int count;
        synchronized (gate) { count = peers.size(); }
        if (now - dhtAt > (count < 15 ? 45000 : 300000)) {
            dhtAt = now;
            dht.lookup(hash, this::addPeer, () -> stopped);
        }
        if (n % 20 == 0) evict();
        if (n % 60 == 0) saveHave();
        TorrentInfo ti = info;
        if (n % 120 == 0 && ti != null) Torrents.log("torrent: " + ti.name + " · " + count + " peers · " + size((long) rate) + "/s");
        if (idle(10 * 60000)) stop();
    }

    private void rates() {
        for (Peer p : peers) {
            long d = p.got - p.gotMark;
            p.gotMark = p.got;
            p.rate = p.rate * 0.6 + d * 0.4;
        }
        long dd = downBytes - rateMark;
        rateMark = downBytes;
        double r = rate * 0.6 + dd * 0.4;
        if (r < 1024) r = dd;
        rate = r;
    }

    private void timeouts(long now) {
        for (Peer p : peers) {
            // a write to it stuck for 30 s ends it (the C#'s SendTimeout)
            long w = p.writing;
            if (w != 0 && now - w > 30000) p.close();
            List<Long> late = null;
            for (Map.Entry<Long, Long> r : p.mine.entrySet()) {
                int pi = (int) (r.getKey() >> 32);
                long limit = urgent.contains(pi) ? 8000 : 30000;
                if (now - r.getValue() > limit) {
                    if (late == null) late = new ArrayList<>();
                    late.add(r.getKey());
                }
            }
            if (late == null) continue;
            for (long k : late) {
                int pi = (int) (k >> 32), bi = (int) k;
                unrequest(p, pi, bi);
                Piece pc = active.get(pi);
                if (pc != null) p.send(request(8, pi, bi * BLOCK, pc.blockLen(bi)));
                p.timeouts++;
            }
            if (p.timeouts > 12 && p.rate < 4096) p.close();
        }
    }

    // ---------------------------------------------------------------- peers

    void addPeer(InetSocketAddress ep) {
        if (ep == null || ep.getPort() <= 0 || !(ep.getAddress() instanceof Inet4Address)) return;
        byte[] a = ep.getAddress().getAddress();
        int a0 = a[0] & 0xff;
        if (a0 == 0 || a0 >= 224) return;
        String k = addrKey(ep);
        synchronized (gate) {
            if (pool.size() < 4000 && !pool.containsKey(k)) pool.put(k, new Cand(ep));
        }
    }

    private void connect() {
        List<Cand> go = new ArrayList<>();
        synchronized (gate) {
            int room = Math.min(MAX_PEERS - peers.size() - connecting, 30 - connecting);
            if (room <= 0) return;
            long now = now();
            for (Cand c : pool.values()) {
                if (go.size() >= room) break;
                if (c.busy || c.fails >= 5) continue;
                if (c.fails > 0 && now - c.tried < (30L << c.fails) * 1000) continue;
                if (c.fails == 0 && c.tried != 0 && now - c.tried < 60000) continue;
                c.busy = true;
                c.tried = now;
                connecting++;
                go.add(c);
            }
        }
        for (Cand c : go) Torrents.spawn(() -> runPeer(c), "bt-peer");
    }

    private void runPeer(Cand c) {
        final Peer p = new Peer(c);
        boolean registered = false;
        try {
            Socket tcp = new Socket();
            p.tcp = tcp;
            tcp.connect(c.ep, 5000);
            if (stopped) { tcp.close(); return; }
            tcp.setTcpNoDelay(true);
            tcp.setSoTimeout(15000);
            InputStream s = new BufferedInputStream(tcp.getInputStream(), 1 << 16);
            OutputStream os = tcp.getOutputStream();
            byte[] proto = "BitTorrent protocol".getBytes(StandardCharsets.US_ASCII);
            byte[] hs = new byte[68];
            hs[0] = 19;
            System.arraycopy(proto, 0, hs, 1, 19);
            hs[25] |= 0x10;   // the extension protocol: file lists and more peers
            System.arraycopy(hash, 0, hs, 28, 20);
            System.arraycopy(myId, 0, hs, 48, 20);
            os.write(hs, 0, 68);
            byte[] th = new byte[68];
            readFully(s, th, 68);
            if (th[0] != 19 || !same(th, 1, proto, 0, 19) || !same(th, 28, hash, 0, 20) || same(th, 48, myId, 0, 20)) return;
            p.ext = (th[25] & 0x10) != 0;
            p.net = os;
            Torrents.spawn(() -> writer(p), "bt-out");
            synchronized (gate) {
                if (stopped) return;
                connecting--;
                registered = true;
                peers.add(p);
            }
            if (p.ext) sendExtHandshake(p);
            synchronized (gate) { if (info != null && haveCount > 0) p.send(bitfield()); }
            p.send(msg(2));   // interested
            tcp.setSoTimeout(200000);
            loop(p, s);
        } catch (Exception e) {
            // the peer went away, or was never there
        } finally {
            synchronized (gate) {
                if (!registered) connecting--;
                peers.remove(p);
                release(p);
                c.busy = false;
                if (p.got == 0) c.fails++; else c.fails = 0;
            }
            p.close();
        }
    }

    private void writer(Peer p) {
        try {
            OutputStream os = new BufferedOutputStream(p.net, 1 << 16);
            while (true) {
                byte[] m = p.out.take();
                if (m == Peer.END) break;
                p.writing = now();
                os.write(m, 0, m.length);
                if (p.out.isEmpty()) os.flush();
                p.writing = 0;
                p.queued.addAndGet(-m.length);
            }
        } catch (Exception e) {
            // closed
        } finally {
            p.close();
        }
    }

    private void loop(Peer p, InputStream s) throws IOException {
        byte[] head = new byte[4];
        byte[] buf = new byte[BLOCK + 64];
        while (!stopped && !p.closed) {
            readFully(s, head, 4);
            int len = be32(head, 0);
            if (len == 0) continue;
            if (len < 0 || len > (4 << 20)) throw new IOException("message too long");
            if (len > buf.length) buf = new byte[len];
            readFully(s, buf, len);
            handle(p, buf[0] & 0xff, buf, 1, len - 1);
        }
    }

    private void handle(Peer p, int id, byte[] b, int o, int n) {
        switch (id) {
            case 0:
                synchronized (gate) { p.choking = true; release(p); }
                break;
            case 1:
                synchronized (gate) { p.choking = false; }
                fill(p);
                break;
            case 2:
                synchronized (gate) {
                    p.interested = true;
                    if (p.amChoking) {
                        int open = 0;
                        for (Peer x : peers) if (!x.amChoking) open++;
                        if (open < 4) { p.amChoking = false; p.send(msg(1)); }
                    }
                }
                break;
            case 3:
                synchronized (gate) { p.interested = false; }
                break;
            case 4:
                if (n >= 4) {
                    synchronized (gate) { p.setHave(be32(b, o), info); }
                    fill(p);
                }
                break;
            case 5: {
                byte[] raw = Arrays.copyOfRange(b, o, o + n);
                synchronized (gate) { p.setBitfield(raw, info); }
                fill(p);
                break;
            }
            case 6:
                if (n >= 12) upload(p, be32(b, o), be32(b, o + 4), be32(b, o + 8));
                break;
            case 7:
                if (n >= 8) got(p, be32(b, o), be32(b, o + 4), b, o + 8, n - 8);
                break;
            case 9:
                if (n >= 2) dht.addNode(new InetSocketAddress(p.ep().getAddress(), ((b[o] & 0xff) << 8) | (b[o + 1] & 0xff)));
                break;
            case 14:
                synchronized (gate) { p.haveAll = true; }
                fill(p);
                break;
            case 16:
                if (n >= 12) synchronized (gate) { unrequest(p, be32(b, o), be32(b, o + 4) / BLOCK); }
                break;
            case 20:
                if (n >= 1) extended(p, b[o] & 0xff, b, o + 1, n - 1);
                break;
            default:
                break;
        }
    }

    private void sendExtHandshake(Peer p) {
        Map<String, Object> m = new HashMap<>();
        m.put("ut_metadata", (long) UT_META_ID);
        m.put("ut_pex", (long) UT_PEX_ID);
        Map<String, Object> d = new HashMap<>();
        d.put("m", m);
        d.put("v", "RD Wave");
        d.put("reqq", 500L);
        synchronized (gate) { if (infoRaw != null) d.put("metadata_size", (long) infoRaw.length); }
        p.send(ext(0, d, null, 0, 0));
    }

    private void extended(Peer p, int eid, byte[] b, int o, int n) {
        byte[] body = Arrays.copyOfRange(b, o, o + n);
        int[] at = { 0 };
        Map<String, Object> d;
        try { d = Bencode.asDict(Bencode.decode(body, at, n)); }
        catch (Exception e) { return; }
        if (d == null) return;
        int end = at[0];
        if (eid == 0) {
            Map<String, Object> m = Bencode.dict(d, "m");
            synchronized (gate) {
                p.utMeta = (int) Bencode.num(m, "ut_metadata");
                p.utPex = (int) Bencode.num(m, "ut_pex");
                long reqq = Bencode.num(d, "reqq");
                if (reqq > 0) p.reqq = (int) Math.min(reqq, 500);
                p.metaSize = Bencode.num(d, "metadata_size");
                if (info == null && metaBuf == null && p.metaSize > 0 && p.metaSize < (16 << 20)) {
                    metaBuf = new byte[(int) p.metaSize];
                    metaGot = new boolean[(int) ((p.metaSize + 16383) / 16384)];
                }
                if (info == null) askMeta(p);
            }
            return;
        }
        if (eid == UT_META_ID) {
            long type = Bencode.num(d, "msg_type"), piece = Bencode.num(d, "piece");
            if (type == 0) {
                // they ask us for the file list
                synchronized (gate) {
                    if (p.utMeta <= 0) return;
                    Map<String, Object> r = new HashMap<>();
                    r.put("piece", piece);
                    if (infoRaw == null || piece < 0 || piece * 16384 >= infoRaw.length) {
                        r.put("msg_type", 2L);
                        p.send(ext(p.utMeta, r, null, 0, 0));
                        return;
                    }
                    r.put("msg_type", 1L);
                    r.put("total_size", (long) infoRaw.length);
                    int from = (int) piece * 16384;
                    p.send(ext(p.utMeta, r, infoRaw, from, Math.min(16384, infoRaw.length - from)));
                }
            } else if (type == 1) {
                byte[] whole = null;
                synchronized (gate) {
                    if (info != null || metaBuf == null || piece < 0 || piece >= metaGot.length || metaGot[(int) piece]) return;
                    int from = (int) piece * 16384;
                    int len = Math.min(16384, metaBuf.length - from);
                    if (n - end != len) return;
                    System.arraycopy(body, end, metaBuf, from, len);
                    metaGot[(int) piece] = true;
                    boolean every = true;
                    for (boolean g : metaGot) if (!g) { every = false; break; }
                    if (every) whole = metaBuf;
                }
                if (whole != null) {
                    if (same(sha1(whole, whole.length), 0, hash, 0, 20)) {
                        try { setInfo(whole); }
                        catch (Exception ex) {
                            Torrents.log("torrent: its file list can't be read: " + ex.getMessage());
                            synchronized (gate) { metaBuf = null; metaGot = null; }
                        }
                    } else synchronized (gate) { metaBuf = null; metaGot = null; }   // someone sent a wrong one: start over
                }
            }
            return;
        }
        if (eid == UT_PEX_ID) {
            byte[] added = Bencode.bytes(d, "added");
            if (added != null) for (InetSocketAddress ep : compact(added, 0, added.length)) addPeer(ep);
        }
    }

    /** Asks p for the parts of the file list still missing (under gate). */
    private void askMeta(Peer p) {
        if (info != null || metaBuf == null || p.utMeta <= 0 || p.metaSize != metaBuf.length) return;
        for (int i = 0; i < metaGot.length; i++) {
            if (metaGot[i]) continue;
            Map<String, Object> r = new HashMap<>();
            r.put("msg_type", 0L);
            r.put("piece", (long) i);
            p.send(ext(p.utMeta, r, null, 0, 0));
        }
        metaAsked = now();
    }

    private void setInfo(byte[] raw) {
        TorrentInfo ti = TorrentInfo.parse(raw);
        synchronized (gate) {
            if (info != null) return;
            infoRaw = raw;
            metaBuf = null;
            metaGot = null;
            have = new boolean[ti.pieceCount];
            store = new PieceStore(dir, ti.pieceLength);
            info = ti;
            loadHave(ti);
            for (Peer p : peers) p.apply(ti);
            prioDirty = true;
            gate.notifyAll();
        }
        try { writeAll(new File(dir, "info.bin"), raw); } catch (Exception e) { }
        int n = 0;
        for (TorrentFile f : ti.files) if (!f.pad) n++;
        Torrents.log("torrent: " + ti.name + " · " + n + " file(s), " + size(ti.total));
        fillAll();
    }

    private void chokes() {
        synchronized (gate) {
            List<Peer> keen = new ArrayList<>();
            for (Peer p : peers) if (p.interested) keen.add(p);
            Collections.sort(keen, (a, b) -> Double.compare(b.rate, a.rate));
            for (int i = 0; i < keen.size(); i++) {
                boolean unchoke = i < 4;
                Peer k = keen.get(i);
                if (unchoke == !k.amChoking) continue;
                k.amChoking = !unchoke;
                k.send(msg(unchoke ? 1 : 0));
            }
        }
    }

    // ---------------------------------------------------------------- pieces

    private int pieceOf(long pos) { return (int) (pos / info.pieceLength); }

    private void fillAll() {
        List<Peer> ps;
        synchronized (gate) {
            if (info != null) {
                prio();
                if (moved) { moved = false; preempt(); }
            }
            ps = new ArrayList<>(peers);
        }
        for (Peer p : ps) fill(p);
    }

    /** The player jumped: what each peer was still asked for elsewhere is called off when it has a part the
     *  player now waits for, so that comes next (a peer sends what it was asked for in order). */
    private void preempt() {
        // what's still wanted soon stays asked for (when the player only moved on, that's all of it)
        Set<Integer> soon = new HashSet<>();
        for (int i = 0; i < prioCore && i < prio.length; i++) soon.add(prio[i]);
        for (Peer p : peers) {
            if (p.closed || p.choking || p.mine.isEmpty()) continue;
            boolean helps = false;
            for (int pi : urgent) {
                if (have[pi] || !p.has(pi)) continue;
                Piece pc = active.get(pi);
                if (pc == null || (pc.free > 0 && !pc.checking)) { helps = true; break; }
            }
            if (!helps) continue;
            int n = 0;
            for (long k : new ArrayList<>(p.mine.keySet())) {
                int pi = (int) (k >> 32), bi = (int) k;
                Piece pc = active.get(pi);
                if (soon.contains(pi) || pc == null || bi >= pc.blocks) continue;
                unrequest(p, pi, bi);
                p.send(request(8, pi, bi * BLOCK, pc.blockLen(bi)));
                n++;
            }
            called += n;
            if (called > 0 && now() - calledAt > 10000) {
                Torrents.log("torrent: called off " + called + " request(s) no longer needed (a jump, or the room's copy got them)");
                called = 0;
                calledAt = now();
            }
        }
    }

    private void fill(Peer p) {
        synchronized (gate) {
            if (info == null || p.choking || p.closed || stopped) return;
            int max = p.depth();
            while (p.mine.size() < max) {
                long k = pick(p);
                if (k < 0) break;
                int pi = (int) (k >> 32), bi = (int) k;
                Piece pc = active.get(pi);
                pc.ask(bi, p);
                p.mine.put(k, now());
                p.send(request(6, pi, bi * BLOCK, pc.blockLen(bi)));
            }
        }
    }

    static long key(int pi, int bi) { return ((long) pi << 32) | (bi & 0xffffffffL); }

    /** The next block to ask p for: in the order the player needs them; a slow one again from a second peer when it's urgent. */
    private long pick(Peer p) {
        prio();
        long now = now();
        int[] list = prio;
        TorrentInfo ti = info;
        for (int pi : list) {
            if (have[pi] || !p.has(pi)) continue;
            Piece pc = active.get(pi);
            if (pc == null) { pc = new Piece(pi, ti.pieceSize(pi)); active.put(pi, pc); }
            if (pc.checking) continue;
            if (pc.free > 0)
                for (int bi = pc.cursor; bi < pc.blocks; bi++)
                    if (!pc.got[bi] && (pc.asked[bi] == null || pc.asked[bi].isEmpty())) return key(pi, bi);
            if (!urgent.contains(pi)) continue;
            for (int bi = 0; bi < pc.blocks; bi++) {
                List<Peer> a = pc.asked[bi];
                if (pc.got[bi] || a == null || a.isEmpty() || a.size() >= 3 || a.contains(p)) continue;
                if (now - pc.at[bi] > 2500) return key(pi, bi);
            }
        }
        return -1;
    }

    private long ahead(long fileLen) { return Math.min(Math.min(2L << 30, cacheLimit / 2), Math.max(300L << 20, fileLen / 6)); }

    /** Pieces in the order wanted: where each reader is (urgent), the file's start and end, then ahead of the readers. */
    private void prio() {
        long now = now();
        if (!prioDirty && now - prioAt < 1000) return;
        prioDirty = false;
        prioAt = now;
        TorrentInfo ti = info;
        int count = ti.pieceCount;
        boolean[] seen = new boolean[count];
        int[] list = new int[64];
        int len = 0;
        Set<Integer> hot = new HashSet<>();
        if (sink != null) for (int s : skip) if (s >= 0 && s < count) seen[s] = true;   // the room's copy has those already
        long pl = ti.pieceLength;
        List<Reader> rs = new ArrayList<>(readers);
        Collections.sort(rs, (a, b) -> Long.compare(b.touched, a.touched));
        int hotN = (int) Math.max(2, (8L << 20) / pl);
        for (Reader r : rs) {
            if (r.end <= r.pos) continue;
            int s = pieceOf(r.pos), e = Math.min(pieceOf(r.end - 1), s + hotN - 1);
            for (int i = s; i <= e; i++)
                if (i >= 0 && i < count && !seen[i]) {
                    seen[i] = true;
                    if (len == list.length) list = Arrays.copyOf(list, len * 2);
                    list[len++] = i;
                    hot.add(i);
                }
        }
        TorrentFile f = selected >= 0 ? ti.files.get(selected) : null;
        if (f != null && f.length > 0) {
            int fs = pieceOf(f.offset), fe = pieceOf(f.offset + f.length - 1);
            int headN = (int) Math.max(1, (4L << 20) / pl), tailN = (int) Math.max(1, (2L << 20) / pl);
            for (int i = fs; i <= Math.min(fe, fs + headN - 1); i++)
                if (!seen[i]) {
                    seen[i] = true;
                    if (len == list.length) list = Arrays.copyOf(list, len * 2);
                    list[len++] = i;
                    if (rs.isEmpty()) hot.add(i);
                }
            for (int i = Math.max(fs, fe - tailN + 1); i <= fe; i++)
                if (!seen[i]) {
                    seen[i] = true;
                    if (len == list.length) list = Arrays.copyOf(list, len * 2);
                    list[len++] = i;
                    if (rs.isEmpty()) hot.add(i);
                }
            long ahead = ahead(f.length);
            long[] starts;
            if (!rs.isEmpty()) {
                starts = new long[rs.size()];
                for (int i = 0; i < starts.length; i++) starts[i] = rs.get(i).pos;
            } else starts = new long[] { lastPos >= 0 ? lastPos : f.offset };
            for (long pos : starts) {
                long from = Math.max(pos, f.offset), to = Math.min(pos + ahead, f.offset + f.length);
                if (to <= from) continue;
                int s = pieceOf(from), e = Math.min(fe, pieceOf(to - 1));
                for (int i = s; i <= e; i++)
                    if (!seen[i]) {
                        seen[i] = true;
                        if (len == list.length) list = Arrays.copyOf(list, len * 2);
                        list[len++] = i;
                    }
            }
            prioCore = len;
            // the room's copy wants the whole file, a little at a time after what's ahead
            if (sink != null && sinkFile == selected)
                for (int i = fs; i <= fe; i++)
                    if (!seen[i]) {
                        seen[i] = true;
                        if (len == list.length) list = Arrays.copyOf(list, len * 2);
                        list[len++] = i;
                    }
        } else prioCore = len;
        // the player's spot changed (a jump, or its old connection closing after one): preempt looks again
        if (!hot.equals(urgent)) moved = true;
        prio = Arrays.copyOf(list, len);
        urgent = hot;
    }

    private void unrequest(Peer p, int pi, int bi) {
        long k = key(pi, bi);
        if (p.mine.remove(k) == null) return;
        Piece pc = active.get(pi);
        if (pc != null && bi >= 0 && bi < pc.blocks) pc.unask(bi, p);
    }

    /** All of p's requests are off (choked, or gone). */
    private void release(Peer p) {
        for (long k : p.mine.keySet()) {
            int pi = (int) (k >> 32), bi = (int) k;
            Piece pc = active.get(pi);
            if (pc != null && bi >= 0 && bi < pc.blocks) pc.unask(bi, p);
        }
        p.mine.clear();
    }

    private void got(Peer p, int pi, int begin, byte[] b, int o, int n) {
        Piece done = null;
        synchronized (gate) {
            p.got += n;
            downBytes += n;
            TorrentInfo ti = info;
            if (ti == null || pi < 0 || pi >= ti.pieceCount || begin < 0 || begin % BLOCK != 0) return;
            int bi = begin / BLOCK;
            unrequest(p, pi, bi);
            Piece pc = active.get(pi);
            if (have[pi] || pc == null || pc.checking || bi >= pc.blocks || n != pc.blockLen(bi) || pc.got[bi]) return;
            try { store.write(pi, begin, b, o, n); }
            catch (IOException e) { return; }
            boolean wasOpen = pc.asked[bi] == null || pc.asked[bi].isEmpty();
            pc.got[bi] = true;
            pc.count++;
            if (wasOpen) pc.free--;
            if (pc.asked[bi] != null) {
                for (Peer q : pc.asked[bi]) {
                    // the same block was asked of another peer as well: not needed from it now
                    q.mine.remove(key(pi, bi));
                    q.send(request(8, pi, begin, n));
                }
                pc.asked[bi].clear();
            }
            while (pc.cursor < pc.blocks && (pc.got[pc.cursor] || (pc.asked[pc.cursor] != null && !pc.asked[pc.cursor].isEmpty()))) pc.cursor++;
            if (pc.count == pc.blocks) { pc.checking = true; done = pc; }
        }
        if (done != null) check(done);
        fill(p);
    }

    private void check(Piece pc) {
        TorrentInfo ti = info;
        PieceStore st = store;
        byte[] buf = new byte[pc.size];
        boolean ok = st.read(pc.index, 0, buf, 0, pc.size) == pc.size && same(sha1(buf, pc.size), 0, ti.hashes, pc.index * 20, 20);
        List<Peer> tell = null;
        synchronized (gate) {
            if (ok) {
                if (!have[pc.index]) haveCount++;
                have[pc.index] = true;
                haveDirty = true;
                active.remove(pc.index);
                prioDirty = true;
                tell = new ArrayList<>(peers);
                gate.notifyAll();
            } else pc.reset();
        }
        if (tell == null) return;
        byte[] m = new byte[9];
        be32(m, 0, 5);
        m[4] = 4;
        be32(m, 5, pc.index);
        for (Peer p : tell) p.send(m);
        if (sink != null) toSink(pc.index, buf);
    }

    /** The part of piece i inside the room's file, written to the room's copy. */
    private void toSink(int i, byte[] data) {
        Sink w;
        TorrentFile f;
        TorrentInfo ti;
        synchronized (gate) {
            w = sink;
            ti = info;
            if (w == null || ti == null || sinkFile < 0) return;
            f = ti.files.get(sinkFile);
        }
        long ps = (long) i * ti.pieceLength, pe = ps + ti.pieceSize(i);
        long from = Math.max(ps, f.offset), to = Math.min(pe, f.offset + f.length);
        if (to <= from) return;
        if (data == null) {
            data = new byte[ti.pieceSize(i)];
            if (store.read(i, 0, data, 0, data.length) != data.length) return;
        }
        int n = (int) (to - from);
        byte[] part = data;
        if (from != ps) {
            part = new byte[n];
            System.arraycopy(data, (int) (from - ps), part, 0, n);
        }
        try {
            w.write(from - f.offset, part, n);
        } catch (Exception ex) {
            synchronized (gate) { if (sink == w) sink = null; }
            Torrents.log("torrent: the room's copy stopped taking pieces: " + ex.getMessage());
        }
    }

    private void upload(Peer p, int pi, int begin, int len) {
        if (len <= 0 || len > 131072) return;
        synchronized (gate) {
            TorrentInfo ti = info;
            if (p.amChoking || ti == null || pi < 0 || pi >= ti.pieceCount || !have[pi] || begin < 0 || (long) begin + len > ti.pieceSize(pi)) return;
            if (p.queued.get() > (2 << 20)) return;
        }
        byte[] m = new byte[13 + len];
        be32(m, 0, 9 + len);
        m[4] = 7;
        be32(m, 5, pi);
        be32(m, 9, begin);
        if (store.read(pi, begin, m, 13, len) != len) return;
        upBytes.addAndGet(len);
        p.send(m);
    }

    private long contiguous(TorrentFile f, long from) {
        if (f.length == 0) return 0;
        long pos = f.offset + from, end = f.offset + f.length;
        while (pos < end && have[pieceOf(pos)]) pos = (long) (pieceOf(pos) + 1) * info.pieceLength;
        return Math.min(end, pos) - f.offset - from;
    }

    private long haveIn(TorrentFile f) {
        if (f.length == 0) return 0;
        long n = 0;
        long pl = info.pieceLength;
        for (int i = pieceOf(f.offset); i <= pieceOf(f.offset + f.length - 1); i++)
            if (have[i]) n += Math.min((long) (i + 1) * pl, f.offset + f.length) - Math.max((long) i * pl, f.offset);
        return n;
    }

    // ---------------------------------------------------------------- the cache

    /** Over the limit: the parts furthest behind the player go first, then those furthest ahead. */
    private void evict() {
        synchronized (gate) {
            PieceStore st = store;
            TorrentInfo ti = info;
            if (st == null || ti == null) return;
            long size = st.size();
            if (size <= cacheLimit) return;
            long pl = ti.pieceLength;
            long min;
            if (!readers.isEmpty()) {
                min = Long.MAX_VALUE;
                for (Reader r : readers) min = Math.min(min, r.pos);
            } else min = lastPos >= 0 ? lastPos : 0;
            Set<Integer> keep = new HashSet<>();
            for (Reader r : readers)
                for (long at = Math.max(0, r.pos - (16L << 20)); at < Math.min(ti.total, r.pos + ahead(ti.total)); at += pl) keep.add(st.chunkOf(pieceOf(at)));
            if (selected >= 0) {
                TorrentFile f = ti.files.get(selected);
                keep.add(st.chunkOf(pieceOf(f.offset)));
                if (f.length > 0) keep.add(st.chunkOf(pieceOf(f.offset + f.length - 1)));
            }
            final long minChunk = st.chunkOf(pieceOf(min));
            List<Integer> chunks = st.chunks();
            Collections.sort(chunks, (a, b) -> Long.compare(a < minChunk ? a - minChunk : Integer.MAX_VALUE / 2 - a,
                                                            b < minChunk ? b - minChunk : Integer.MAX_VALUE / 2 - b));
            for (int c : chunks) {
                if (size <= cacheLimit * 9 / 10) break;
                if (keep.contains(c)) continue;
                size -= st.drop(c);
                for (int i = c * st.perChunk; i < Math.min(ti.pieceCount, (c + 1) * st.perChunk); i++) {
                    if (have[i]) { have[i] = false; haveCount--; haveDirty = true; }
                    Piece pc = active.get(i);
                    if (pc != null) {
                        for (Peer q : peers) for (int b = 0; b < pc.blocks; b++) q.mine.remove(key(i, b));
                        active.remove(i);
                    }
                }
                prioDirty = true;
            }
        }
    }

    private void loadHave(TorrentInfo ti) {
        try {
            File f = new File(dir, "have.bin");
            if (!f.exists()) return;
            byte[] raw = readAll(f);
            if (raw.length != (ti.pieceCount + 7) / 8) return;
            for (int i = 0; i < ti.pieceCount; i++)
                if ((((raw[i >> 3] & 0xff) >> (7 - (i & 7))) & 1) != 0 && store.has(store.chunkOf(i))) { have[i] = true; haveCount++; }
        } catch (Exception e) { }
    }

    private void saveHave() {
        byte[] raw;
        synchronized (gate) {
            if (info == null || !haveDirty) return;
            haveDirty = false;
            raw = bitsOf(have);
        }
        try {
            store.flush();
            writeAll(new File(dir, "have.bin"), raw);
        } catch (Exception e) { }
    }

    // ---------------------------------------------------------------- the player's link

    private void serveLoop() {
        while (!stopped) {
            Socket c;
            try { c = http.accept(); }
            catch (IOException e) {
                if (stopped || http.isClosed()) return;
                continue;
            }
            final Socket cc = c;
            Torrents.spawn(() -> serve(cc), "bt-serve");
        }
    }

    private void serve(Socket c) {
        Reader r = null;
        try {
            c.setTcpNoDelay(true);
            c.setSoTimeout(60000);   // for the request's head only
            InputStream in = new BufferedInputStream(c.getInputStream(), 8192);
            OutputStream s = c.getOutputStream();
            String req = readHead(in);
            if (req == null) return;
            c.setSoTimeout(0);
            String[] lines = req.split("\r\n", -1);
            String[] first = lines[0].split(" ", -1);
            if (first.length < 2) return;
            String method = first[0];
            if (method.equals("OPTIONS")) {
                writeText(s, "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Allow-Private-Network: true\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return;
            }
            String path = first[1];
            int q = path.indexOf('?');
            if (q >= 0) path = path.substring(0, q);
            String[] parts = path.split("/", -1);
            TorrentFile f = null;
            int idx = -1;
            synchronized (gate) {
                TorrentInfo ti = info;
                if (ti != null && parts.length >= 3 && parts[1].equals(hex)) {
                    try { idx = Integer.parseInt(parts[2].trim()); } catch (NumberFormatException e) { idx = -1; }
                    if (idx >= 0 && idx < ti.files.size()) f = ti.files.get(idx);
                }
            }
            if (f == null || (!method.equals("GET") && !method.equals("HEAD"))) {
                writeText(s, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return;
            }
            long size = f.length, from = 0, to = size - 1;
            boolean partial = false;
            for (String l : lines) {
                if (!l.regionMatches(true, 0, "Range:", 0, 6)) continue;
                Matcher m = RANGE.matcher(l);
                if (!m.find()) break;
                partial = true;
                if (m.group(1).length() > 0) {
                    from = Long.parseLong(m.group(1));
                    if (m.group(2).length() > 0) to = Math.min(size - 1, Long.parseLong(m.group(2)));
                } else if (m.group(2).length() > 0) from = Math.max(0, size - Long.parseLong(m.group(2)));
            }
            if (from >= size || from > to) {
                writeText(s, "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */" + size + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                return;
            }
            writeText(s, "HTTP/1.1 " + (partial ? "206 Partial Content" : "200 OK") + "\r\nContent-Type: " + mime(f.path)
                + "\r\nContent-Length: " + (to - from + 1) + "\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\n"
                + (partial ? "Content-Range: bytes " + from + "-" + to + "/" + size + "\r\n" : "") + "Connection: close\r\n\r\n");
            if (method.equals("HEAD")) return;
            Torrents.log("torrent: the player reads from " + (from >> 20) + " MB");
            r = new Reader();
            r.pos = f.offset + from;
            r.end = f.offset + to + 1;
            synchronized (gate) {
                readers.add(r);
                selected = idx;
                prioDirty = true;
                lastUse = now();
            }
            fillAll();
            TorrentInfo ti = info;
            PieceStore st = store;
            byte[] buf = new byte[1 << 18];
            long pos = r.pos;
            while (pos < r.end && !stopped) {
                int pi = pieceOf(pos);
                if (!await(pi, r, c, in)) break;
                int inPiece = (int) (pos - (long) pi * ti.pieceLength);
                int n = (int) Math.min(Math.min(buf.length, ti.pieceSize(pi) - inPiece), r.end - pos);
                if (st.read(pi, inPiece, buf, 0, n) != n) {
                    synchronized (gate) {
                        if (have[pi]) { have[pi] = false; haveCount--; prioDirty = true; }
                    }
                    continue;
                }
                s.write(buf, 0, n);
                pos += n;
                synchronized (gate) {
                    if (pieceOf(pos < r.end ? pos : r.end - 1) != pi) prioDirty = true;
                    r.pos = pos;
                    r.touched = now();
                }
            }
        } catch (Exception e) {
            // the player went away
        } finally {
            if (r != null)
                synchronized (gate) {
                    readers.remove(r);
                    lastPos = r.pos;
                    lastReader = now();
                    prioDirty = true;
                }
            try { c.close(); } catch (IOException e) { }
        }
    }

    /** Until piece pi is here (false: the player went away, or the torrent closed). */
    private boolean await(int pi, Reader r, Socket sock, InputStream in) {
        boolean kicked = false;
        while (true) {
            synchronized (gate) {
                if (have[pi]) return true;
                if (stopped) return false;
                r.touched = now();
                if (!kicked) {
                    kicked = true;
                    prioDirty = true;
                    prio();
                    if (moved) { moved = false; preempt(); }
                    for (Peer p : new ArrayList<>(peers)) fill(p);
                }
                try { gate.wait(1000); } catch (InterruptedException e) { return false; }
                if (have[pi]) return true;
            }
            if (gone(sock, in)) return false;
        }
    }

    /** Whether the player closed its end: readable with nothing to read. */
    private static boolean gone(Socket sock, InputStream in) {
        try {
            if (in.available() > 0) return false;
            sock.setSoTimeout(1);
            try { return in.read() < 0; }
            finally { sock.setSoTimeout(0); }
        } catch (SocketTimeoutException e) {
            return false;
        } catch (IOException e) {
            return true;
        }
    }

    private static String readHead(InputStream s) throws IOException {
        StringBuilder sb = new StringBuilder();
        int b, n = 0;
        while ((b = s.read()) >= 0 && n++ < 16384) {
            sb.append((char) b);
            int l = sb.length();
            if (l >= 4 && sb.charAt(l - 1) == '\n' && sb.charAt(l - 2) == '\r' && sb.charAt(l - 3) == '\n' && sb.charAt(l - 4) == '\r') return sb.toString();
        }
        return null;
    }

    private static void writeText(OutputStream s, String t) throws IOException {
        byte[] b = t.getBytes(StandardCharsets.US_ASCII);
        s.write(b, 0, b.length);
    }

    /** The last part of a path inside the torrent. */
    static String baseName(String p) {
        int i = p.lastIndexOf('/');
        return i >= 0 ? p.substring(i + 1) : p;
    }

    static String mime(String path) {
        String b = baseName(path);
        int dot = b.lastIndexOf('.');
        String e = dot >= 0 ? b.substring(dot).toLowerCase(Locale.ROOT) : "";
        switch (e) {
            case ".mkv": return "video/x-matroska";
            case ".mp4": case ".m4v": return "video/mp4";
            case ".webm": return "video/webm";
            case ".avi": return "video/x-msvideo";
            case ".ts": case ".m2ts": return "video/mp2t";
            case ".mov": return "video/quicktime";
            default: return "application/octet-stream";
        }
    }

    // ---------------------------------------------------------------- trackers

    private void announce(long now) {
        List<Tracker> due = new ArrayList<>();
        synchronized (gate) {
            for (Tracker t : trackers) if (!t.busy && now >= t.next) { t.busy = true; due.add(t); }
        }
        for (Tracker t : due) Torrents.spawn(() -> announceOne(t), "bt-tracker");
    }

    private void announceOne(Tracker t) {
        int[] interval = { 0 };
        try {
            long left;
            synchronized (gate) {
                TorrentInfo ti = info;
                left = ti != null ? Math.max(0, ti.total - (long) haveCount * ti.pieceLength) : 1L << 30;
            }
            List<InetSocketAddress> got = t.url.regionMatches(true, 0, "udp://", 0, 6)
                ? udp(t.url, left, !t.started, interval) : httpAnnounce(t.url, left, !t.started, interval);
            t.started = true;
            t.fails = 0;
            for (InetSocketAddress ep : got) addPeer(ep);
        } catch (Exception e) {
            t.fails++;
        } finally {
            synchronized (gate) {
                int few = peers.size() < 15 ? 240 : 1800;
                int wait = t.fails > 0 ? Math.min(3600, 60 << Math.min(t.fails, 6)) : Math.max(120, Math.min(interval[0] > 0 ? interval[0] : 1800, few));
                t.next = now() + wait * 1000L;
                t.busy = false;
            }
        }
    }

    private List<InetSocketAddress> udp(String url, long left, boolean started, int[] interval) throws IOException {
        String[] hp = hostPort(url);
        InetAddress addr = null;
        for (InetAddress a : InetAddress.getAllByName(hp[0])) if (a instanceof Inet4Address) { addr = a; break; }
        if (addr == null) throw new IOException("no address");
        InetSocketAddress ep = new InetSocketAddress(addr, Integer.parseInt(hp[1]));
        try (DatagramSocket c = new DatagramSocket()) {
            c.setSoTimeout(5000);
            byte[] conn = null;
            for (int attempt = 0; attempt < 2 && conn == null && !stopped; attempt++) {
                int tid = rand();
                byte[] q = new byte[16];
                be64(q, 0, 0x41727101980L);
                be32(q, 8, 0);
                be32(q, 12, tid);
                c.send(new DatagramPacket(q, q.length, ep));
                byte[] r = receive(c);
                if (r != null && r.length >= 16 && be32(r, 0) == 0 && be32(r, 4) == tid) conn = Arrays.copyOfRange(r, 8, 16);
            }
            if (conn == null) throw new IOException("no answer");
            for (int attempt = 0; attempt < 2 && !stopped; attempt++) {
                int tid = rand();
                byte[] a = new byte[98];
                System.arraycopy(conn, 0, a, 0, 8);
                be32(a, 8, 1);
                be32(a, 12, tid);
                System.arraycopy(hash, 0, a, 16, 20);
                System.arraycopy(myId, 0, a, 36, 20);
                be64(a, 56, downBytes);
                be64(a, 64, left);
                be64(a, 72, upBytes.get());
                be32(a, 80, started ? 2 : 0);
                be32(a, 84, 0);
                be32(a, 88, rand());
                be32(a, 92, 200);
                a[96] = 0x1a;
                a[97] = (byte) 0xe1;   // 6881: nothing listens, but some trackers want a port
                c.send(new DatagramPacket(a, a.length, ep));
                byte[] r = receive(c);
                if (r != null && r.length >= 20 && be32(r, 0) == 1 && be32(r, 4) == tid) {
                    interval[0] = be32(r, 8);
                    return compact(r, 20, r.length - 20);
                }
            }
            throw new IOException("no answer");
        }
    }

    private static byte[] receive(DatagramSocket c) {
        try {
            byte[] buf = new byte[65536];
            DatagramPacket p = new DatagramPacket(buf, buf.length);
            c.receive(p);
            return Arrays.copyOfRange(p.getData(), p.getOffset(), p.getOffset() + p.getLength());
        } catch (IOException e) {
            return null;
        }
    }

    /** Host and port of a tracker's link (by hand: hosts with "_" in them are fine here). */
    static String[] hostPort(String url) {
        int s = url.indexOf("://");
        String rest = s >= 0 ? url.substring(s + 3) : url;
        int e = rest.length();
        for (char ch : new char[] { '/', '?', '#' }) {
            int k = rest.indexOf(ch);
            if (k >= 0 && k < e) e = k;
        }
        String hp = rest.substring(0, e);
        int at = hp.lastIndexOf('@');
        if (at >= 0) hp = hp.substring(at + 1);
        String host = hp, port = "-1";
        if (hp.startsWith("[")) {
            int b = hp.indexOf(']');
            if (b > 0) {
                host = hp.substring(1, b);
                if (b + 1 < hp.length() && hp.charAt(b + 1) == ':') port = hp.substring(b + 2);
            }
        } else {
            int c = hp.lastIndexOf(':');
            if (c >= 0) { host = hp.substring(0, c); port = hp.substring(c + 1); }
        }
        return new String[] { host, port };
    }

    private List<InetSocketAddress> httpAnnounce(String url, long left, boolean started, int[] interval) throws IOException {
        String q = url + (url.contains("?") ? "&" : "?") + "info_hash=" + pct(hash) + "&peer_id=" + pct(myId)
            + "&port=6881&uploaded=" + upBytes.get() + "&downloaded=" + downBytes + "&left=" + left + "&compact=1&numwant=200"
            + (started ? "&event=started" : "");
        HttpURLConnection w = (HttpURLConnection) new URL(q).openConnection();
        try {
            w.setConnectTimeout(12000);
            w.setReadTimeout(12000);
            w.setRequestProperty("User-Agent", "RDWave/1.0");
            ByteArrayOutputStream m = new ByteArrayOutputStream();
            try (InputStream st = w.getInputStream()) {
                byte[] buf = new byte[16384];
                int k;
                while ((k = st.read(buf, 0, buf.length)) > 0 && m.size() < (1 << 20)) m.write(buf, 0, k);
            }
            Map<String, Object> d = Bencode.asDict(Bencode.decode(m.toByteArray()));
            if (d == null) throw new IOException("bad answer");
            interval[0] = (int) Bencode.num(d, "interval");
            Object ps = d.get("peers");
            if (ps == null) return new ArrayList<>();
            if (ps instanceof byte[]) return compact((byte[]) ps, 0, ((byte[]) ps).length);
            List<InetSocketAddress> list = new ArrayList<>();
            List<Object> l = Bencode.asList(ps);
            if (l != null)
                for (Object x : l) {
                    InetAddress ip = ipv4(Bencode.text(x, "ip"));
                    long port = Bencode.num(x, "port");
                    if (ip != null && port > 0 && port < 65536) list.add(new InetSocketAddress(ip, (int) port));
                }
            return list;
        } finally {
            w.disconnect();
        }
    }

    /** A dotted IPv4 address, without asking DNS (null when it isn't one). */
    private static InetAddress ipv4(String s) {
        if (s == null) return null;
        String[] p = s.trim().split("\\.", -1);
        if (p.length != 4) return null;
        byte[] a = new byte[4];
        try {
            for (int i = 0; i < 4; i++) {
                if (p[i].isEmpty() || p[i].length() > 3) return null;
                int v = Integer.parseInt(p[i]);
                if (v < 0 || v > 255) return null;
                a[i] = (byte) v;
            }
            return InetAddress.getByAddress(a);
        } catch (NumberFormatException | UnknownHostException e) {
            return null;
        }
    }

    /** Percent-encoding of everything but the unreserved characters. */
    static String pct(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) {
            char ch = (char) (x & 0xff);
            if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '_' || ch == '.' || ch == '~') sb.append(ch);
            else sb.append('%').append(HEX[(x >> 4) & 15]).append(HEX[x & 15]);
        }
        return sb.toString();
    }

    // ---------------------------------------------------------------- the wire

    static List<InetSocketAddress> compact(byte[] b, int o, int n) {
        List<InetSocketAddress> list = new ArrayList<>();
        for (int i = o; i + 6 <= o + n; i += 6) {
            try {
                InetAddress a = InetAddress.getByAddress(Arrays.copyOfRange(b, i, i + 4));
                list.add(new InetSocketAddress(a, ((b[i + 4] & 0xff) << 8) | (b[i + 5] & 0xff)));
            } catch (UnknownHostException e) { }
        }
        return list;
    }

    static String addrKey(InetSocketAddress ep) { return ep.getAddress().getHostAddress() + ":" + ep.getPort(); }

    private static byte[] msg(int id) {
        byte[] m = new byte[5];
        be32(m, 0, 1);
        m[4] = (byte) id;
        return m;
    }

    private static byte[] request(int id, int pi, int begin, int len) {
        byte[] m = new byte[17];
        be32(m, 0, 13);
        m[4] = (byte) id;
        be32(m, 5, pi);
        be32(m, 9, begin);
        be32(m, 13, len);
        return m;
    }

    private byte[] bitfield() {
        byte[] bits = bitsOf(have);
        byte[] m = new byte[5 + bits.length];
        be32(m, 0, 1 + bits.length);
        m[4] = 5;
        System.arraycopy(bits, 0, m, 5, bits.length);
        return m;
    }

    private static byte[] bitsOf(boolean[] h) {
        byte[] raw = new byte[(h.length + 7) / 8];
        for (int i = 0; i < h.length; i++) if (h[i]) raw[i >> 3] |= (byte) (0x80 >> (i & 7));
        return raw;
    }

    private static byte[] ext(int eid, Map<String, Object> d, byte[] extra, int eo, int en) {
        byte[] body = Bencode.encode(d);
        byte[] m = new byte[6 + body.length + en];
        be32(m, 0, 2 + body.length + en);
        m[4] = 20;
        m[5] = (byte) eid;
        System.arraycopy(body, 0, m, 6, body.length);
        if (en > 0) System.arraycopy(extra, eo, m, 6 + body.length, en);
        return m;
    }

    private static void readFully(InputStream s, byte[] b, int n) throws IOException {
        int got = 0;
        while (got < n) {
            int k = s.read(b, got, n - got);
            if (k <= 0) throw new EOFException("closed");
            got += k;
        }
    }

    static int be32(byte[] b, int o) {
        return ((b[o] & 0xff) << 24) | ((b[o + 1] & 0xff) << 16) | ((b[o + 2] & 0xff) << 8) | (b[o + 3] & 0xff);
    }

    static void be32(byte[] b, int o, int v) {
        b[o] = (byte) (v >> 24);
        b[o + 1] = (byte) (v >> 16);
        b[o + 2] = (byte) (v >> 8);
        b[o + 3] = (byte) v;
    }

    static void be64(byte[] b, int o, long v) {
        be32(b, o, (int) (v >> 32));
        be32(b, o + 4, (int) v);
    }

    static boolean same(byte[] a, int ao, byte[] b, int bo, int n) {
        for (int i = 0; i < n; i++) if (a[ao + i] != b[bo + i]) return false;
        return true;
    }

    static byte[] sha1(byte[] b, int n) {
        try {
            MessageDigest h = MessageDigest.getInstance("SHA-1");
            h.update(b, 0, n);
            return h.digest();
        } catch (NoSuchAlgorithmException e) {
            throw new RuntimeException(e);
        }
    }

    private static final AtomicInteger seed = new AtomicInteger((int) System.nanoTime());

    static int rand() { return seed.incrementAndGet() * 1103515245 + 12345; }

    static long now() { return System.currentTimeMillis(); }

    static String size(long b) {
        if (b <= 0) return "";
        double gb = b / 1073741824.0;
        if (gb >= 1) return String.format(Locale.US, gb >= 100 ? "%.0f" : "%.1f", gb) + " GB";
        double mb = b / 1048576.0;
        if (mb >= 1) return String.format(Locale.US, "%.0f", mb) + " MB";
        return Math.max(1, b / 1024) + " KB";
    }

    static byte[] readAll(File f) throws IOException {
        try (FileInputStream in = new FileInputStream(f)) {
            ByteArrayOutputStream m = new ByteArrayOutputStream((int) Math.max(0, Math.min(f.length(), 64L << 20)));
            byte[] buf = new byte[65536];
            int k;
            while ((k = in.read(buf)) > 0) m.write(buf, 0, k);
            return m.toByteArray();
        }
    }

    static void writeAll(File f, byte[] b) throws IOException {
        try (FileOutputStream out = new FileOutputStream(f)) { out.write(b); }
    }

    // ================================================================ the parts

    /** BitTorrent's data format: numbers are Long, strings byte[], lists List, dictionaries Map (keys as Latin-1). */
    static final class Bencode {
        private Bencode() { }

        static Object decode(byte[] b) { return decode(b, new int[] { 0 }, b.length); }

        static Object decode(byte[] b, int[] at, int end) {
            int i = at[0];
            if (i >= end) throw new IllegalArgumentException("bencoding ends early");
            byte c = b[i];
            if (c == 'i') {
                int e = indexOf(b, (byte) 'e', i, end);
                if (e < 0) throw new IllegalArgumentException("bad number");
                long v = Long.parseLong(new String(b, i + 1, e - i - 1, StandardCharsets.US_ASCII).trim());
                at[0] = e + 1;
                return v;
            }
            if (c == 'l') {
                at[0] = i + 1;
                List<Object> l = new ArrayList<>();
                while (at[0] < end && b[at[0]] != 'e') l.add(decode(b, at, end));
                at[0]++;
                return l;
            }
            if (c == 'd') {
                at[0] = i + 1;
                Map<String, Object> d = new HashMap<>();
                while (at[0] < end && b[at[0]] != 'e') {
                    Object k = decode(b, at, end);
                    if (!(k instanceof byte[])) throw new IllegalArgumentException("bad key");
                    d.put(new String((byte[]) k, StandardCharsets.ISO_8859_1), decode(b, at, end));
                }
                at[0]++;
                return d;
            }
            if (c >= '0' && c <= '9') {
                int colon = indexOf(b, (byte) ':', i, i + Math.min(12, end - i));
                if (colon < 0) throw new IllegalArgumentException("bad string");
                int n = Integer.parseInt(new String(b, i, colon - i, StandardCharsets.US_ASCII));
                if (n < 0 || (long) colon + 1 + n > end) throw new IllegalArgumentException("string runs past the end");
                byte[] s = Arrays.copyOfRange(b, colon + 1, colon + 1 + n);
                at[0] = colon + 1 + n;
                return s;
            }
            throw new IllegalArgumentException("bad bencoding");
        }

        private static int indexOf(byte[] b, byte x, int from, int to) {
            for (int i = from; i < to; i++) if (b[i] == x) return i;
            return -1;
        }

        static byte[] encode(Object o) {
            ByteArrayOutputStream m = new ByteArrayOutputStream();
            write(m, o);
            return m.toByteArray();
        }

        private static void put(ByteArrayOutputStream m, String s) {
            byte[] b = s.getBytes(StandardCharsets.US_ASCII);
            m.write(b, 0, b.length);
        }

        private static void write(ByteArrayOutputStream m, Object o) {
            if (o instanceof Integer || o instanceof Long) { put(m, "i" + ((Number) o).longValue() + "e"); return; }
            if (o instanceof String) o = ((String) o).getBytes(StandardCharsets.UTF_8);
            if (o instanceof byte[]) {
                byte[] bs = (byte[]) o;
                put(m, bs.length + ":");
                m.write(bs, 0, bs.length);
                return;
            }
            Map<String, Object> d = asDict(o);
            if (d != null) {
                put(m, "d");
                List<String> keys = new ArrayList<>(d.keySet());
                Collections.sort(keys);
                for (String k : keys) {
                    byte[] kb = k.getBytes(StandardCharsets.ISO_8859_1);
                    put(m, kb.length + ":");
                    m.write(kb, 0, kb.length);
                    write(m, d.get(k));
                }
                put(m, "e");
                return;
            }
            if (o instanceof Iterable) {
                put(m, "l");
                for (Object x : (Iterable<?>) o) write(m, x);
                put(m, "e");
                return;
            }
            throw new IllegalArgumentException("can't bencode " + o);
        }

        @SuppressWarnings("unchecked")
        static Map<String, Object> asDict(Object o) { return o instanceof Map ? (Map<String, Object>) o : null; }

        @SuppressWarnings("unchecked")
        static List<Object> asList(Object o) { return o instanceof List ? (List<Object>) o : null; }

        private static Object get(Object d, String k) {
            Map<String, Object> m = asDict(d);
            return m == null ? null : m.get(k);
        }

        static Map<String, Object> dict(Object d, String k) { return asDict(get(d, k)); }

        static byte[] bytes(Object d, String k) {
            Object v = get(d, k);
            return v instanceof byte[] ? (byte[]) v : null;
        }

        static long num(Object d, String k) {
            Object v = get(d, k);
            return v instanceof Long ? (Long) v : 0;
        }

        static String text(Object d, String k) {
            byte[] b = bytes(d, k);
            return b == null ? null : new String(b, StandardCharsets.UTF_8);
        }

        static List<Object> list(Object d, String k) { return asList(get(d, k)); }
    }

    static final class TorrentFile {
        int index;
        String path;
        long length;
        long offset;
        boolean pad;
    }

    /** A torrent's "info": its files and the hash of every piece. */
    static final class TorrentInfo {
        String name;
        long pieceLength;
        int pieceCount;
        byte[] hashes;
        long total;
        final List<TorrentFile> files = new ArrayList<>();

        static TorrentInfo parse(byte[] raw) {
            Map<String, Object> d = Bencode.asDict(Bencode.decode(raw));
            if (d == null) throw new IllegalArgumentException("no info");
            TorrentInfo t = new TorrentInfo();
            String name = Bencode.text(d, "name.utf-8");
            if (name == null) name = Bencode.text(d, "name");
            t.name = name != null ? name : "video";
            t.pieceLength = Bencode.num(d, "piece length");
            t.hashes = Bencode.bytes(d, "pieces");
            if (t.pieceLength <= 0 || t.pieceLength > (64L << 20) || t.hashes == null || t.hashes.length % 20 != 0) throw new IllegalArgumentException("bad pieces");
            t.pieceCount = t.hashes.length / 20;
            List<Object> files = Bencode.list(d, "files");
            long off = 0;
            if (files != null) {
                for (Object fo : files) {
                    long len = Bencode.num(fo, "length");
                    List<Object> parts = Bencode.list(fo, "path.utf-8");
                    if (parts == null) parts = Bencode.list(fo, "path");
                    String path;
                    if (parts == null) path = "file";
                    else {
                        StringBuilder sb = new StringBuilder();
                        for (int i = 0; i < parts.size(); i++) {
                            if (i > 0) sb.append('/');
                            Object p = parts.get(i);
                            if (p instanceof byte[]) sb.append(new String((byte[]) p, StandardCharsets.UTF_8));
                        }
                        path = sb.toString();
                    }
                    String attr = Bencode.text(fo, "attr");
                    if (attr == null) attr = "";
                    TorrentFile f = new TorrentFile();
                    f.index = t.files.size();
                    f.path = path;
                    f.length = len;
                    f.offset = off;
                    f.pad = attr.indexOf('p') >= 0 || path.contains("_____padding_file");
                    t.files.add(f);
                    off += len;
                }
            } else {
                TorrentFile f = new TorrentFile();
                f.path = t.name;
                f.length = Bencode.num(d, "length");
                f.offset = 0;
                t.files.add(f);
                off = f.length;
            }
            t.total = off;
            if (t.total <= 0 || (t.total + t.pieceLength - 1) / t.pieceLength != t.pieceCount) throw new IllegalArgumentException("pieces don't match the size");
            return t;
        }

        int pieceSize(int i) { return i == pieceCount - 1 ? (int) (total - pieceLength * (pieceCount - 1)) : (int) pieceLength; }
    }

    /** The pieces kept on disk, in files of about 32 MB, so parts far from the player can be let go. */
    static final class PieceStore {
        private final File dir;
        private final long pieceLen;
        final int perChunk;
        private final Map<Integer, RandomAccessFile> open = new HashMap<>();
        private final List<Integer> lru = new ArrayList<>();
        private final Map<Integer, Long> sizes = new HashMap<>();
        private boolean closed;

        PieceStore(File dir, long pieceLen) {
            this.dir = dir;
            this.pieceLen = pieceLen;
            perChunk = (int) Math.max(1, (32L << 20) / pieceLen);
            File[] fs = dir.listFiles();
            if (fs != null)
                for (File f : fs) {
                    String n = f.getName();
                    if (!f.isFile() || n.length() < 6 || !n.startsWith("c") || !n.endsWith(".part")) continue;
                    try { sizes.put(Integer.parseInt(n.substring(1, n.length() - 5)), f.length()); }
                    catch (NumberFormatException e) { }
                }
        }

        int chunkOf(int piece) { return piece / perChunk; }

        private File fileOf(int c) { return new File(dir, "c" + c + ".part"); }

        private RandomAccessFile get(int c, boolean create) throws IOException {
            RandomAccessFile fs = open.get(c);
            if (fs != null) {
                lru.remove(Integer.valueOf(c));
                lru.add(c);
                return fs;
            }
            File p = fileOf(c);
            if (!create && !p.exists()) return null;
            fs = new RandomAccessFile(p, "rw");
            open.put(c, fs);
            lru.add(c);
            if (lru.size() > 12) {
                int old = lru.remove(0);
                RandomAccessFile o = open.remove(old);
                try { if (o != null) o.close(); } catch (IOException e) { }
            }
            if (!sizes.containsKey(c)) sizes.put(c, fs.length());
            return fs;
        }

        synchronized void write(int piece, int begin, byte[] b, int o, int n) throws IOException {
            if (closed) throw new IOException("closed");
            int c = chunkOf(piece);
            RandomAccessFile fs = get(c, true);
            long at = (long) (piece % perChunk) * pieceLen + begin;
            fs.seek(at);
            fs.write(b, o, n);
            Long s = sizes.get(c);
            if (s == null || at + n > s) sizes.put(c, at + n);
        }

        /** The bytes read: n, or less when they aren't there (0 on a failure). */
        synchronized int read(int piece, int begin, byte[] b, int o, int n) {
            if (closed) return 0;
            try {
                RandomAccessFile fs = get(chunkOf(piece), false);
                if (fs == null) return 0;
                long at = (long) (piece % perChunk) * pieceLen + begin;
                if (at + n > fs.length()) return 0;
                fs.seek(at);
                int got = 0;
                while (got < n) {
                    int k = fs.read(b, o + got, n - got);
                    if (k <= 0) break;
                    got += k;
                }
                return got;
            } catch (IOException e) {
                return 0;
            }
        }

        synchronized boolean has(int chunk) { return sizes.containsKey(chunk); }

        synchronized long size() {
            long s = 0;
            for (long v : sizes.values()) s += v;
            return s;
        }

        synchronized List<Integer> chunks() { return new ArrayList<>(sizes.keySet()); }

        synchronized long drop(int c) {
            RandomAccessFile fs = open.remove(c);
            if (fs != null) {
                try { fs.close(); } catch (IOException e) { }
                lru.remove(Integer.valueOf(c));
            }
            Long s = sizes.remove(c);
            fileOf(c).delete();
            return s != null ? s : 0;
        }

        /** Writes go straight to the files (RandomAccessFile keeps no buffer of its own). */
        synchronized void flush() { }

        synchronized void close() {
            closed = true;
            for (RandomAccessFile fs : open.values()) {
                try { fs.close(); } catch (IOException e) { }
            }
            open.clear();
            lru.clear();
        }
    }

    static final class Cand {
        final InetSocketAddress ep;
        int fails;
        long tried;   // 0: never
        boolean busy;

        Cand(InetSocketAddress ep) { this.ep = ep; }
    }

    static final class Peer {
        static final byte[] END = new byte[0];   // the writer's last message

        final Cand cand;
        Socket tcp;
        OutputStream net;
        final LinkedBlockingQueue<byte[]> out = new LinkedBlockingQueue<>();
        final AtomicInteger queued = new AtomicInteger();
        volatile long writing;   // when the write going on now began (0: none)
        boolean ext, choking = true, interested, amChoking = true, haveAll;
        volatile boolean closed;
        boolean[] bits;
        private byte[] rawBits;
        private final List<Integer> early = new ArrayList<>();
        int utMeta, utPex, reqq = 250;
        long metaSize;
        final Map<Long, Long> mine = new HashMap<>();   // our requests: piece<<32|block -> when
        long got, gotMark;
        double rate;
        int timeouts;

        Peer(Cand c) { cand = c; }

        InetSocketAddress ep() { return cand.ep; }

        void send(byte[] m) {
            if (closed) return;
            queued.addAndGet(m.length);
            out.add(m);
        }

        void close() {
            if (closed) return;
            closed = true;
            out.add(END);
            try { if (tcp != null) tcp.close(); } catch (IOException e) { }
        }

        boolean has(int i) { return haveAll || (bits != null && i >= 0 && i < bits.length && bits[i]); }

        void setHave(int i, TorrentInfo info) {
            if (info == null) {
                if (early.size() < 100000) early.add(i);
                return;
            }
            if (bits == null) bits = new boolean[info.pieceCount];
            if (i >= 0 && i < bits.length) bits[i] = true;
        }

        void setBitfield(byte[] raw, TorrentInfo info) {
            if (info == null) { rawBits = raw; return; }
            bits = new boolean[info.pieceCount];
            for (int i = 0; i < bits.length && (i >> 3) < raw.length; i++) bits[i] = (((raw[i >> 3] & 0xff) >> (7 - (i & 7))) & 1) != 0;
        }

        /** What it said it has before the file list was known. */
        void apply(TorrentInfo info) {
            if (rawBits != null) setBitfield(rawBits, info);
            for (int i : early) setHave(i, info);
            rawBits = null;
            early.clear();
        }

        int depth() { return Math.max(8, Math.min(reqq, (int) (rate * 3 / 16384) + 8)); }
    }

    static final class Piece {
        final int index, size, blocks;
        final boolean[] got;
        final List<Peer>[] asked;
        final long[] at;
        int count, free, cursor;
        boolean checking;

        @SuppressWarnings("unchecked")
        Piece(int index, int size) {
            this.index = index;
            this.size = size;
            blocks = (size + 16383) / 16384;
            got = new boolean[blocks];
            asked = (List<Peer>[]) new List[blocks];
            at = new long[blocks];
            free = blocks;
        }

        int blockLen(int b) { return b == blocks - 1 ? size - b * 16384 : 16384; }

        private boolean open(int b) { return !got[b] && (asked[b] == null || asked[b].isEmpty()); }

        void ask(int b, Peer p) {
            if (asked[b] == null) asked[b] = new ArrayList<>(1);
            if (open(b)) { free--; at[b] = now(); }
            asked[b].add(p);
            while (cursor < blocks && !open(cursor)) cursor++;
        }

        /** p's request for block b is gone (answered elsewhere, timed out, choked, closed). */
        void unask(int b, Peer p) {
            if (asked[b] == null || !asked[b].remove(p)) return;
            if (open(b)) {
                free++;
                if (b < cursor) cursor = b;
            }
        }

        void reset() {
            for (int b = 0; b < blocks; b++) {
                got[b] = false;
                if (asked[b] != null) asked[b].clear();
            }
            count = 0;
            free = blocks;
            cursor = 0;
            checking = false;
        }
    }

    static final class Reader {
        long pos, end;
        long touched = now();
        boolean virtual;
    }

    static final class Tracker {
        String url;
        long next;   // 0: now
        int fails;
        boolean busy, started;
    }

    /** The BitTorrent DHT, read-only: asks the network's nodes, ever closer to a torrent's hash, who shares it. */
    static final class Dht {
        private static final String[] BOOT = { "router.bittorrent.com:6881", "dht.transmissionbt.com:6881", "router.utorrent.com:6881", "dht.libtorrent.org:25401", "dht.aelitis.com:6881" };

        private static final class Node {
            byte[] id;
            InetSocketAddress ep;
            int state;   // 0 new, 1 asked, 2 answered, 3 failed
            long sent;
            String tid;
        }

        private interface Reply {
            void on(Map<String, Object> d);
        }

        private final DatagramSocket sock;
        private final byte[] id = new byte[20];
        private final Map<String, Reply> waiting = new HashMap<>();
        private final Map<String, Node> good = new LinkedHashMap<>();
        private final AtomicInteger tids = new AtomicInteger();

        Dht() throws IOException {
            new SecureRandom().nextBytes(id);
            sock = new DatagramSocket(new InetSocketAddress(InetAddress.getByAddress(new byte[4]), 0));
            Torrents.spawn(this::recv, "bt-dht");
        }

        private static String tidKey(byte[] t) { return new String(t, StandardCharsets.ISO_8859_1); }

        private void recv() {
            byte[] buf = new byte[65536];
            while (true) {
                try {
                    DatagramPacket pk = new DatagramPacket(buf, buf.length);
                    sock.receive(pk);
                    byte[] b = Arrays.copyOfRange(pk.getData(), pk.getOffset(), pk.getOffset() + pk.getLength());
                    Map<String, Object> d = Bencode.asDict(Bencode.decode(b));
                    if (d == null) continue;
                    String y = Bencode.text(d, "y");
                    if (!"r".equals(y) && !"e".equals(y)) continue;   // a read-only node answers no questions
                    byte[] t = Bencode.bytes(d, "t");
                    if (t == null) continue;
                    String key = tidKey(t);
                    Reply cb;
                    synchronized (waiting) { cb = waiting.remove(key); }
                    if (cb != null) cb.on(d);
                } catch (Exception e) {
                    if (sock.isClosed()) return;
                }
            }
        }

        void addNode(InetSocketAddress ep) {
            synchronized (good) {
                String k = addrKey(ep);
                if (!good.containsKey(k) && good.size() < 2000) {
                    Node n = new Node();
                    n.ep = ep;
                    good.put(k, n);
                }
            }
        }

        void lookup(final byte[] target, final Consumer<InetSocketAddress> onPeer, final BooleanSupplier stop) {
            Torrents.spawn(() -> {
                try { doLookup(target, onPeer, stop); }
                catch (Exception ex) { Torrents.log("dht: " + ex.getMessage()); }
            }, "bt-lookup");
        }

        static int cmp(byte[] a, byte[] b, byte[] t) {
            if (a == null) return b == null ? 0 : -1;
            if (b == null) return 1;
            for (int i = 0; i < 20; i++) {
                int x = (a[i] ^ t[i]) & 0xff, y = (b[i] ^ t[i]) & 0xff;
                if (x != y) return x < y ? -1 : 1;
            }
            return 0;
        }

        private void doLookup(final byte[] target, final Consumer<InetSocketAddress> onPeer, BooleanSupplier stop) {
            final Object sync = new Object();
            final Map<String, Node> all = new LinkedHashMap<>();
            final int[] inflight = { 0 };
            synchronized (good) {
                List<Node> known = new ArrayList<>();
                for (Node g : good.values()) if (g.id != null) known.add(g);
                Collections.sort(known, (x, y) -> cmp(x.id, y.id, target));
                for (int i = 0; i < known.size() && i < 40; i++) {
                    Node g = known.get(i);
                    Node n = new Node();
                    n.id = g.id;
                    n.ep = g.ep;
                    all.put(addrKey(n.ep), n);
                }
                int k = 0;
                for (Node g : good.values()) {
                    if (g.id != null) continue;
                    if (k++ >= 10) break;
                    Node n = new Node();
                    n.ep = g.ep;
                    all.put(addrKey(n.ep), n);
                }
            }
            if (all.size() < 8)
                for (String b : BOOT) {
                    try {
                        String[] hp = b.split(":");
                        InetAddress a = null;
                        for (InetAddress x : InetAddress.getAllByName(hp[0])) if (x instanceof Inet4Address) { a = x; break; }
                        if (a == null) continue;
                        Node n = new Node();
                        n.ep = new InetSocketAddress(a, Integer.parseInt(hp[1]));
                        all.put(addrKey(n.ep), n);
                    } catch (Exception e) { }
                }
            long until = now() + 30000;
            int asked = 0;
            List<String> mine = new ArrayList<>();
            while (now() < until && !stop.getAsBoolean() && asked < 400) {
                List<Node> send = new ArrayList<>();
                synchronized (sync) {
                    long now = now();
                    for (Node n : all.values())
                        if (n.state == 1 && now - n.sent > 3000) {
                            n.state = 3;
                            inflight[0]--;
                            synchronized (waiting) { waiting.remove(n.tid); }
                        }
                    List<Node> live = new ArrayList<>();
                    for (Node n : all.values()) if (n.state != 3) live.add(n);
                    Collections.sort(live, (x, y) -> cmp(x.id, y.id, target));
                    int near = 0;
                    for (Node n : live) {
                        if (near++ >= 16) break;
                        if (n.state == 0 && inflight[0] + send.size() < 8) send.add(n);
                    }
                    if (send.isEmpty() && inflight[0] == 0) break;
                    for (Node n : send) {
                        n.state = 1;
                        n.sent = now;
                        inflight[0]++;
                        asked++;
                    }
                }
                for (Node n : send) {
                    final Node node = n;
                    byte[] t = new byte[2];
                    int k = tids.incrementAndGet();
                    t[0] = (byte) (k >> 8);
                    t[1] = (byte) k;
                    node.tid = tidKey(t);
                    synchronized (waiting) {
                        waiting.put(node.tid, d -> {
                            Map<String, Object> r = Bencode.dict(d, "r");
                            synchronized (sync) {
                                if (node.state != 1) return;
                                node.state = r != null ? 2 : 3;
                                inflight[0]--;
                                if (r != null) {
                                    byte[] nid = Bencode.bytes(r, "id");
                                    if (nid != null && nid.length == 20) {
                                        node.id = nid;
                                        synchronized (good) {
                                            Node g = new Node();
                                            g.id = nid;
                                            g.ep = node.ep;
                                            good.put(addrKey(node.ep), g);
                                        }
                                    }
                                    byte[] nodes = Bencode.bytes(r, "nodes");
                                    if (nodes != null)
                                        for (int i = 0; i + 26 <= nodes.length; i += 26) {
                                            byte[] ni = Arrays.copyOfRange(nodes, i, i + 20);
                                            List<InetSocketAddress> ep = compact(nodes, i + 20, 6);
                                            if (ep.isEmpty() || ep.get(0).getPort() == 0) continue;
                                            String key = addrKey(ep.get(0));
                                            if (!all.containsKey(key) && all.size() < 3000) {
                                                Node nn = new Node();
                                                nn.id = ni;
                                                nn.ep = ep.get(0);
                                                all.put(key, nn);
                                            }
                                        }
                                }
                                sync.notifyAll();
                            }
                            List<Object> values = r != null ? Bencode.list(r, "values") : null;
                            if (values != null)
                                for (Object v : values)
                                    if (v instanceof byte[] && ((byte[]) v).length == 6)
                                        for (InetSocketAddress ep : compact((byte[]) v, 0, 6)) onPeer.accept(ep);
                        });
                    }
                    mine.add(node.tid);
                    Map<String, Object> a = new HashMap<>();
                    a.put("id", id);
                    a.put("info_hash", target);
                    Map<String, Object> q = new HashMap<>();
                    q.put("a", a);
                    q.put("q", "get_peers");
                    q.put("t", t);
                    q.put("y", "q");
                    q.put("ro", 1L);
                    byte[] msg = Bencode.encode(q);
                    try { sock.send(new DatagramPacket(msg, msg.length, node.ep)); } catch (Exception e) { }
                }
                synchronized (sync) {
                    try { sync.wait(250); } catch (InterruptedException e) { break; }
                }
            }
            synchronized (waiting) { for (String t : mine) waiting.remove(t); }
        }
    }
}
