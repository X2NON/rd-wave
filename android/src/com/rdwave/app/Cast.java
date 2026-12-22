package com.rdwave.app;

import android.content.Context;
import android.content.res.AssetFileDescriptor;
import android.net.Uri;
import android.net.wifi.WifiManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Proxy;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeMap;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Play on TV, the phone's side (the PC's is Cast.cs). Samsung, LG, Sony, Philips and most other smart TVs play a
    video another device on the same Wi-Fi hands them (DLNA / UPnP "media renderer"). This finds them (SSDP), serves
    them the video from the phone (a download, or a link the phone fetches for them: plain http works on every TV, and
    a TV in mainland China can't reach Real-Debrid itself), and works their play, pause, jump and stop (SOAP). */
final class Cast {
    private Cast() { }

    static final String TAG = "RDWave.Cast";

    static final class Tv { String id, name, model, control, address; InetAddress local; }

    static final Map<String, Tv> tvs = new TreeMap<>();

    // ------------------------------------------------------------------ the page's calls

    /** find, play, cmd, state. The answer is JSON; {ok: false, error} when it didn't work. */
    static String command(Context c, String cmd, JSONObject p) {
        try {
            switch (cmd) {
                case "find": {
                    JSONArray a = new JSONArray();
                    for (Tv t : find(c, 3000)) a.put(new JSONObject().put("id", t.id).put("name", t.name).put("model", t.model));
                    return new JSONObject().put("tvs", a).toString();
                }
                case "play":
                    play(c, p);
                    return "{}";
                case "cmd":
                    command(c, p.optString("cmd"), p.optDouble("t", 0));
                    return "{}";
                case "state":
                    return status().toString();
                case "testAdd":
                    // test builds only: the emulator can't take part in the Wi-Fi's multicast search
                    if ((c.getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) == 0) throw new Problem("Unknown: " + cmd);
                    describe(p.getString("location"), InetAddress.getByName("127.0.0.1"));
                    testServeAs = p.optString("serveAs", null);
                    serve();
                    return "{}";
                default:
                    throw new Problem("Unknown: " + cmd);
            }
        } catch (Exception e) {
            if (!(e instanceof Problem)) Wlog.w(TAG, cmd + ": " + e);
            try { return new JSONObject().put("ok", false).put("error", e instanceof Problem ? e.getMessage() : "Something went wrong talking to the TV.").toString(); }
            catch (Exception x) { return "{\"ok\":false}"; }
        }
    }

    static final class Problem extends Exception { Problem(String m) { super(m); } }

    // ------------------------------------------------------------------ finding them

    static List<Tv> find(Context c, int ms) throws Exception {
        WifiManager wm = (WifiManager) c.getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        WifiManager.MulticastLock lock = wm == null ? null : wm.createMulticastLock("RDWave:cast");
        if (lock != null) { lock.setReferenceCounted(false); lock.acquire(); }
        try {
            List<String> seen = Collections.synchronizedList(new ArrayList<>());
            List<Thread> asks = new ArrayList<>();
            List<Thread> reads = Collections.synchronizedList(new ArrayList<>());
            for (InetAddress local : localAddresses()) {
                Thread t = new Thread(() -> search(local, ms, seen, reads), "cast search");
                t.start();
                asks.add(t);
            }
            if (asks.isEmpty()) throw new Problem("The phone isn't on a Wi-Fi network. Join the same Wi-Fi as the TV.");
            for (Thread t : asks) t.join(ms + 1000);
            for (Thread t : new ArrayList<>(reads)) t.join(4500);
            List<Tv> out;
            synchronized (tvs) { out = new ArrayList<>(tvs.values()); }
            Collections.sort(out, (a, b) -> a.name.compareToIgnoreCase(b.name));
            return out;
        } finally {
            if (lock != null) lock.release();
        }
    }

    static List<InetAddress> localAddresses() throws Exception {
        List<InetAddress> list = new ArrayList<>();
        for (NetworkInterface ni : Collections.list(NetworkInterface.getNetworkInterfaces())) {
            if (!ni.isUp() || ni.isLoopback() || ni.isVirtual() || !ni.supportsMulticast()) continue;
            String n = ni.getName();
            if (n.startsWith("rmnet") || n.startsWith("ccmni") || n.startsWith("tun") || n.startsWith("dummy") || n.startsWith("p2p")) continue;   // mobile data, VPNs
            for (InetAddress a : Collections.list(ni.getInetAddresses()))
                if (a instanceof Inet4Address && !a.isLoopbackAddress() && !a.isLinkLocalAddress()) list.add(a);
        }
        return list;
    }

    static void search(InetAddress local, int ms, List<String> seen, List<Thread> reads) {
        try (DatagramSocket u = new DatagramSocket(new InetSocketAddress(local, 0))) {
            InetAddress group = InetAddress.getByName("239.255.255.250");
            for (String st : new String[] { "urn:schemas-upnp-org:device:MediaRenderer:1", "urn:schemas-upnp-org:service:AVTransport:1" }) {
                byte[] ask = ("M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: " + st + "\r\nUSER-AGENT: Android UPnP/1.1 RDWave\r\n\r\n").getBytes(StandardCharsets.US_ASCII);
                u.send(new DatagramPacket(ask, ask.length, group, 1900));
                u.send(new DatagramPacket(ask, ask.length, group, 1900));   // UDP: once more, in case
            }
            long end = System.currentTimeMillis() + ms;
            byte[] buf = new byte[4096];
            while (System.currentTimeMillis() < end) {
                u.setSoTimeout((int) Math.max(50, end - System.currentTimeMillis()));
                DatagramPacket got = new DatagramPacket(buf, buf.length);
                try { u.receive(got); } catch (SocketTimeoutException e) { break; }
                Matcher m = Pattern.compile("(?im)^LOCATION:\\s*(\\S+)").matcher(new String(got.getData(), 0, got.getLength(), StandardCharsets.US_ASCII));
                if (!m.find()) continue;
                final String loc = m.group(1);
                synchronized (seen) { if (seen.contains(loc)) continue; seen.add(loc); }
                Thread t = new Thread(() -> describe(loc, local), "cast describe");
                reads.add(t);
                t.start();
            }
        } catch (Exception e) {
            Wlog.w(TAG, "searching: " + e);
        }
    }

    /** Reads a renderer's description: its name and where its controls are. */
    static void describe(String location, InetAddress local) {
        try {
            String xml = fetch(location, 4000);
            String dev = xml;
            Matcher dm = Pattern.compile("(?s)<deviceType>[^<]*MediaRenderer[^<]*</deviceType>(.*)").matcher(xml);
            if (dm.find()) dev = dm.group(1);
            String av = null;
            Matcher sm = Pattern.compile("(?s)<service>(.*?)</service>").matcher(xml);
            while (sm.find()) if (sm.group(1).contains("AVTransport")) { av = tag(sm.group(1), "controlURL"); break; }
            if (av == null) return;
            String base = tag(xml, "URLBase");
            URL b = new URL(base != null && !base.isEmpty() ? base : location);
            Tv t = new Tv();
            String udn = tag(dev, "UDN"), name = tag(dev, "friendlyName");
            t.id = udn != null && !udn.isEmpty() ? udn : location;
            t.name = name != null && !name.isEmpty() ? name : "TV at " + b.getHost();
            t.model = ((nz(tag(dev, "manufacturer")) + " " + nz(tag(dev, "modelName"))).trim());
            t.control = new URL(b, av.trim()).toString();
            t.address = b.getHost();
            t.local = local;
            synchronized (tvs) { tvs.put(t.id, t); }
        } catch (Exception e) {
            Wlog.w(TAG, "reading a TV's description: " + e.getClass().getSimpleName());
        }
    }

    static String nz(String s) { return s == null ? "" : s; }

    static String fetch(String url, int timeout) throws IOException {
        HttpURLConnection h = (HttpURLConnection) new URL(url).openConnection(Proxy.NO_PROXY);   // the TV is on this network: never through a proxy
        h.setConnectTimeout(timeout);
        h.setReadTimeout(timeout);
        try (InputStream in = h.getInputStream()) { return read(in); }
        finally { h.disconnect(); }
    }

    static String read(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream o = new java.io.ByteArrayOutputStream();
        byte[] b = new byte[8192];
        int n;
        while ((n = in.read(b)) > 0) o.write(b, 0, n);
        return new String(o.toByteArray(), StandardCharsets.UTF_8);
    }

    // ------------------------------------------------------------------ what's on the TV

    static volatile String testServeAs;   // test builds: where the stand-in TV reaches the phone
    static volatile Tv on;
    static volatile String onTitle;
    static volatile Item item;

    static void play(Context c, JSONObject p) throws Exception {
        Tv t;
        synchronized (tvs) { t = tvs.get(p.optString("tv")); }
        if (t == null) throw new Problem("That TV isn't there any more. Look for TVs again.");
        Item it = new Item();
        it.name = p.optString("name");
        String dl = p.optString("download");
        if (!dl.isEmpty()) {
            Downloads d = Downloads.get(c);
            Downloads.Item x = d.find(dl);
            if (x == null) throw new Problem("That download isn't there any more.");
            String src = d.playable(x);
            if (src == null) throw new Problem("There's nothing to play yet.");
            if (src.startsWith("content:") || src.startsWith("file:")) { it.uri = Uri.parse(src); it.size = x.size; }
            else it.url = src;
            if (it.name.isEmpty()) it.name = x.name;
        } else {
            it.url = p.optString("url");
            if (it.url.isEmpty()) throw new Problem("There's nothing to play.");
        }
        if (it.name.isEmpty()) it.name = "video.mkv";
        it.token = UUID.randomUUID().toString().replace("-", "");
        it.type = mime(it.name);
        it.app = c.getApplicationContext();
        serve();
        synchronized (items) {
            items.put(it.token, it);
            while (items.size() > 4) items.remove(items.keySet().iterator().next());
        }
        String title = p.optString("title", it.name);
        String media = "http://" + (testServeAs != null ? testServeAs : t.local.getHostAddress() + ":" + port) + "/v/" + it.token + "/" + Uri.encode(ascii(it.name));
        try { soap(t, "Stop", ""); } catch (Exception ignored) { }   // some TVs take a new video only when stopped
        soap(t, "SetAVTransportURI", "<CurrentURI>" + esc(media) + "</CurrentURI><CurrentURIMetaData>" + esc(didl(title, media, it.type)) + "</CurrentURIMetaData>");
        soap(t, "Play", "<Speed>1</Speed>");
        on = t; onTitle = title; item = it;
        DownloadService.cast(c, true, t.name);
        Wlog.i(TAG, (it.url != null ? "a link" : "a download") + " (" + it.type + ") to " + t.name + " (" + t.model + ")");
        final double start = p.optDouble("start", 0);
        if (start >= 5) {
            // the TV opens it first; a jump before it plays is ignored by many
            new Thread(() -> {
                for (int i = 0; i < 40 && on == t && item == it; i++) {
                    try {
                        Thread.sleep(500);
                        if ("PLAYING".equals(state(t))) { Thread.sleep(800); seek(start); return; }
                    } catch (Exception ignored) { }
                }
            }, "cast start").start();
        }
    }

    static void command(Context c, String cmd, double t) throws Exception {
        Tv tv = on;
        if (tv == null) throw new Problem("Nothing is playing on a TV.");
        switch (cmd) {
            case "pause": soap(tv, "Pause", ""); break;
            case "play": soap(tv, "Play", "<Speed>1</Speed>"); break;
            case "seek": seek(t); break;
            case "stop":
                try { soap(tv, "Stop", ""); } catch (Exception ignored) { }
                on = null; item = null;
                DownloadService.cast(c, false, null);
                Wlog.i(TAG, "stopped");
                break;
        }
    }

    static void seek(double sec) throws Exception {
        Tv tv = on;
        if (tv != null) soap(tv, "Seek", "<Unit>REL_TIME</Unit><Target>" + clock(Math.max(0, sec)) + "</Target>");
    }

    static JSONObject status() throws Exception {
        JSONObject o = new JSONObject();
        Tv tv = on;
        o.put("on", tv != null);
        if (tv == null) return o;
        o.put("tv", tv.name).put("id", tv.id).put("title", onTitle == null ? "" : onTitle);
        try {
            o.put("state", state(tv));
            String pos = soap(tv, "GetPositionInfo", "");
            o.put("t", seconds(tag(pos, "RelTime")));
            o.put("len", seconds(tag(pos, "TrackDuration")));
        } catch (Exception e) {
            o.put("state", "UNREACHABLE");
        }
        return o;
    }

    static String state(Tv tv) throws Exception { return nz(tag(soap(tv, "GetTransportInfo", ""), "CurrentTransportState")); }

    // ------------------------------------------------------------------ talking to the TV

    static String soap(Tv tv, String action, String args) throws Exception {
        String body = "<?xml version=\"1.0\" encoding=\"utf-8\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>" +
                "<u:" + action + " xmlns:u=\"urn:schemas-upnp-org:service:AVTransport:1\"><InstanceID>0</InstanceID>" + args + "</u:" + action + "></s:Body></s:Envelope>";
        byte[] b = body.getBytes(StandardCharsets.UTF_8);
        HttpURLConnection h;
        try {
            h = (HttpURLConnection) new URL(tv.control).openConnection(Proxy.NO_PROXY);
            h.setConnectTimeout(6000);
            h.setReadTimeout(6000);
            h.setRequestMethod("POST");
            h.setDoOutput(true);
            h.setFixedLengthStreamingMode(b.length);
            h.setRequestProperty("Content-Type", "text/xml; charset=\"utf-8\"");
            h.setRequestProperty("SOAPACTION", "\"urn:schemas-upnp-org:service:AVTransport:1#" + action + "\"");
            h.setRequestProperty("User-Agent", "Android UPnP/1.1 RDWave");
            try (OutputStream o = h.getOutputStream()) { o.write(b); }
        } catch (IOException e) {
            throw new Problem(tv.name + " isn't answering. Check it's on (not asleep) and on the same Wi-Fi.");
        }
        try {
            int code;
            try { code = h.getResponseCode(); }
            catch (IOException e) { throw new Problem(tv.name + " isn't answering. Check it's on (not asleep) and on the same Wi-Fi."); }
            if (code >= 400) {
                String why = null;
                try (InputStream e = h.getErrorStream()) { if (e != null) why = tag(read(e), "errorDescription"); } catch (Exception ignored) { }
                throw new Problem("The TV said no to " + action + (why != null ? " (" + why + ")" : " (" + code + ")"));
            }
            try (InputStream in = h.getInputStream()) { return read(in); }
        } finally {
            h.disconnect();
        }
    }

    static String tag(String xml, String name) {
        Matcher m = Pattern.compile("<(?:[a-zA-Z0-9]+:)?" + name + "[^>]*>([^<]*)<").matcher(xml == null ? "" : xml);
        return m.find() ? unesc(m.group(1).trim()) : null;
    }

    static String unesc(String s) { return s.replace("&lt;", "<").replace("&gt;", ">").replace("&quot;", "\"").replace("&apos;", "'").replace("&amp;", "&"); }
    static String esc(String s) { return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&apos;"); }

    static double seconds(String clock) {
        if (clock == null || clock.isEmpty() || clock.startsWith("NOT")) return 0;
        double s = 0;
        for (String p : clock.split("\\.")[0].split(":")) { int n = 0; try { n = Integer.parseInt(p.trim()); } catch (Exception ignored) { } s = s * 60 + n; }
        return s;
    }

    static String clock(double sec) {
        long s = (long) sec;
        return String.format(Locale.ROOT, "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60);
    }

    static String ascii(String name) {
        StringBuilder b = new StringBuilder();
        for (char ch : name.toCharArray()) b.append(ch < 128 && ch != '/' && ch != '\\' ? ch : '_');
        return b.toString();
    }

    static String mime(String name) {
        switch (Downloads.ext(name)) {
            case "mp4": case "m4v": return "video/mp4";
            case "avi": return "video/x-msvideo";
            case "ts": case "m2ts": return "video/mp2t";
            case "webm": return "video/webm";
            case "mov": return "video/quicktime";
            default: return "video/x-matroska";
        }
    }

    static final String FLAGS = "DLNA.ORG_OP=01;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000";

    /** The video's description, as TVs want it with the link (Samsung and LG are particular about it). */
    static String didl(String title, String url, String type) {
        return "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\" xmlns:dlna=\"urn:schemas-dlna-org:metadata-1-0/\">" +
                "<item id=\"1\" parentID=\"0\" restricted=\"1\"><dc:title>" + esc(title) + "</dc:title><upnp:class>object.item.videoItem.movie</upnp:class>" +
                "<res protocolInfo=\"http-get:*:" + type + ":" + FLAGS + "\">" + esc(url) + "</res></item></DIDL-Lite>";
    }

    // ------------------------------------------------------------------ serving the video to the TV

    static final class Item { String token, url, name, type; Uri uri; long size = -1; Context app; }
    static final Map<String, Item> items = new LinkedHashMap<>();
    static ServerSocket server;
    static int port;

    /** A small web server on the phone's network addresses, only for the videos handed to a TV (each behind a random token). */
    static synchronized void serve() throws IOException {
        if (server != null) return;
        server = new ServerSocket(0);
        port = server.getLocalPort();
        Wlog.i(TAG, "serving videos to TVs on port " + port);
        Wlog.d(TAG, "port:" + port);
        Thread th = new Thread(() -> {
            for (;;) {
                final Socket s;
                try { s = server.accept(); } catch (IOException e) { return; }
                new Thread(() -> handle(s), "cast serve").start();
            }
        }, "cast server");
        th.setDaemon(true);
        th.start();
    }

    static void handle(Socket s) {
        try (Socket c = s) {
            c.setTcpNoDelay(true);
            c.setSoTimeout(60000);
            InputStream in = new BufferedInputStream(c.getInputStream());
            String head = readHead(in);
            if (head == null) return;
            String[] first = head.split("\n")[0].trim().split(" ");
            if (first.length < 2) return;
            boolean headOnly = "HEAD".equals(first[0]);
            OutputStream out = c.getOutputStream();
            Matcher pm = Pattern.compile("^/v/([0-9a-f]{32})/").matcher(first[1]);
            Item it = null;
            if (pm.find()) synchronized (items) { it = items.get(pm.group(1)); }
            if (it == null) { reply(out, "404 Not Found", "text/plain", 0, null, false); return; }
            long from = 0, to = -1;
            Matcher rm = Pattern.compile("(?im)^Range:\\s*bytes=(\\d*)-(\\d*)").matcher(head);
            boolean ranged = rm.find() && !rm.group(1).isEmpty();
            if (ranged) { from = Long.parseLong(rm.group(1)); if (!rm.group(2).isEmpty()) to = Long.parseLong(rm.group(2)); }
            if (it.uri != null) fromFile(out, it, from, to, ranged, headOnly);
            else fromLink(out, it, from, to, ranged, headOnly);
        } catch (IOException ignored) {
            // the TV hung up (it often reads a little, then asks again from elsewhere)
        } catch (Exception e) {
            Wlog.w(TAG, "serving: " + e.getClass().getSimpleName());
        }
    }

    static String readHead(InputStream in) throws IOException {
        StringBuilder sb = new StringBuilder();
        int b, n = 0;
        while ((b = in.read()) >= 0 && n++ < 16384) {
            sb.append((char) b);
            int l = sb.length();
            if (l >= 4 && sb.charAt(l - 1) == '\n' && sb.charAt(l - 3) == '\n') return sb.toString();
        }
        return null;
    }

    static void reply(OutputStream out, String status, String type, long length, String range, boolean dlna) throws IOException {
        StringBuilder h = new StringBuilder();
        h.append("HTTP/1.1 ").append(status).append("\r\n");
        h.append("Content-Type: ").append(type).append("\r\n");
        h.append("Content-Length: ").append(length).append("\r\n");
        if (range != null) h.append("Content-Range: ").append(range).append("\r\n");
        h.append("Accept-Ranges: bytes\r\n");
        if (dlna) h.append("transferMode.dlna.org: Streaming\r\ncontentFeatures.dlna.org: ").append(FLAGS).append("\r\n");
        h.append("Connection: close\r\nServer: Android UPnP/1.1 RDWave\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.US_ASCII));
        out.flush();
    }

    static void fromFile(OutputStream out, Item it, long from, long to, boolean ranged, boolean headOnly) throws IOException {
        try (AssetFileDescriptor fd = it.app.getContentResolver().openAssetFileDescriptor(it.uri, "r")) {
            if (fd == null) { reply(out, "404 Not Found", "text/plain", 0, null, false); return; }
            long size = fd.getLength() >= 0 ? fd.getLength() : fd.getParcelFileDescriptor().getStatSize();
            if (size < 0) size = it.size;
            if (to < 0 || to >= size) to = size - 1;
            if (from >= size) { reply(out, "416 Range Not Satisfiable", it.type, 0, "bytes */" + size, true); return; }
            long len = to - from + 1;
            reply(out, ranged ? "206 Partial Content" : "200 OK", it.type, len, ranged ? "bytes " + from + "-" + to + "/" + size : null, true);
            if (headOnly) return;
            try (FileInputStream f = fd.createInputStream()) {
                f.getChannel().position(fd.getStartOffset() + from);
                copy(f, out, len);
            }
        }
    }

    static void fromLink(OutputStream out, Item it, long from, long to, boolean ranged, boolean headOnly) throws IOException {
        URL u = new URL(it.url);
        boolean local = "127.0.0.1".equals(u.getHost()) || "localhost".equals(u.getHost());
        HttpURLConnection h = (HttpURLConnection) (local ? u.openConnection(Proxy.NO_PROXY) : u.openConnection());   // the phone's own torrent player, or the internet
        h.setConnectTimeout(30000);
        h.setReadTimeout(60000);
        h.setRequestMethod(headOnly ? "HEAD" : "GET");
        if (ranged || from > 0 || to >= 0) h.setRequestProperty("Range", "bytes=" + from + "-" + (to >= 0 ? String.valueOf(to) : ""));
        try {
            int code;
            try { code = h.getResponseCode(); }
            catch (IOException e) { reply(out, "502 Bad Gateway", "text/plain", 0, null, false); return; }
            if (code >= 400) { reply(out, code + " Error", "text/plain", 0, null, false); return; }
            long len = h.getContentLengthLong();
            boolean partial = code == 206;
            reply(out, partial ? "206 Partial Content" : "200 OK", it.type, Math.max(0, len), partial ? h.getHeaderField("Content-Range") : null, true);
            if (headOnly) return;
            try (InputStream in = h.getInputStream()) { copy(in, out, len); }
        } finally {
            h.disconnect();
        }
    }

    static void copy(InputStream from, OutputStream to, long len) throws IOException {
        byte[] buf = new byte[1 << 16];
        long left = len < 0 ? Long.MAX_VALUE : len;
        while (left > 0) {
            int n = from.read(buf, 0, (int) Math.min(buf.length, left));
            if (n <= 0) break;
            to.write(buf, 0, n);
            left -= n;
        }
        to.flush();
    }
}
