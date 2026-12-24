package com.rdwave.app;

import android.content.Context;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Posters and artwork for the page (/img?u=…), kept on the phone once fetched.
 * Some networks block the servers Cinemeta's artwork comes from (metahub.space, TMDB's image
 * server), so when one of those can't be reached the poster comes from IMDb's image server instead,
 * which is reachable there. Elsewhere nothing changes: the original loads as before.
 */
final class Images {
    static final long BLOCKED_FOR = 10 * 60 * 1000;
    static final Pattern METAHUB = Pattern.compile("^https://images\\.metahub\\.space/(poster|background|logo)/(small|medium|large)/(tt\\d+)/img$");

    static final Map<String, Long> down = new ConcurrentHashMap<>();       // host -> blocked until
    static final Set<String> up = Collections.newSetFromMap(new ConcurrentHashMap<String, Boolean>());
    static final Map<String, Object> gates = new HashMap<>();
    static final Map<String, String> imdb = new ConcurrentHashMap<>();     // tt id -> image address ("" = none)
    static final Map<String, Integer> bad = new ConcurrentHashMap<>();     // host -> pictures in a row that failed after it answered
    static volatile String lastNet;

    /** Back in the app. On another network than last time (Wi-Fi for mobile data, another Wi-Fi), the servers it
        couldn't reach get another try at once; on the same one, what it learned stands. */
    static void resumed() {
        new Thread(() -> {
            String now = network();
            if (now.equals(lastNet)) return;
            lastNet = now;
            down.clear();
            bad.clear();
        }, "rdwave-net").start();
    }

    /** This device's own addresses: they change with the network, and reading them needs no permission. */
    static String network() {
        StringBuilder b = new StringBuilder();
        try {
            java.util.Enumeration<java.net.NetworkInterface> all = java.net.NetworkInterface.getNetworkInterfaces();
            while (all != null && all.hasMoreElements()) {
                java.net.NetworkInterface n = all.nextElement();
                if (!n.isUp() || n.isLoopback()) continue;
                java.util.Enumeration<java.net.InetAddress> as = n.getInetAddresses();
                while (as.hasMoreElements()) b.append(n.getName()).append('=').append(as.nextElement().getHostAddress()).append(';');
            }
        } catch (Exception ignored) { }
        return b.toString();
    }

    private Images() { }

    static boolean allowed(String host) {
        return host.equals("images.metahub.space") || host.equals("episodes.metahub.space") || host.equals("image.tmdb.org");
    }

    static WebResourceResponse serve(Context ctx, String url) {
        try {
            URL u = new URL(url);
            if (!"https".equals(u.getProtocol()) || !allowed(u.getHost())) return miss();
            File dir = new File(ctx.getCacheDir(), "img");
            if (!dir.isDirectory() && !dir.mkdirs()) return miss();
            File f = new File(dir, sha1(url));
            if (f.length() > 0) return image(new FileInputStream(f));
            byte[] data = fetch(url);
            if (data == null) data = fallback(url);
            if (data == null) return miss();
            File tmp = new File(dir, f.getName() + ".tmp" + Thread.currentThread().getId());
            try (FileOutputStream o = new FileOutputStream(tmp)) { o.write(data); }
            if (!tmp.renameTo(f)) tmp.delete();
            return image(new ByteArrayInputStream(data));
        } catch (Exception e) {
            return miss();
        }
    }

    static WebResourceResponse image(java.io.InputStream in) {
        WebResourceResponse r = new WebResourceResponse("image/jpeg", null, in);
        Map<String, String> h = new HashMap<>();
        h.put("Cache-Control", "max-age=604800");
        r.setResponseHeaders(h);
        return r;
    }

    static WebResourceResponse miss() {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(404, "Not Found");
        return r;
    }

    /** Whether this network reaches the host; the first request finds out, the rest wait for its answer. */
    static boolean reachable(String host) {
        Long until = down.get(host);
        if (until != null && until > System.currentTimeMillis()) return false;
        if (up.contains(host)) return true;
        Object gate;
        synchronized (gates) {
            gate = gates.get(host);
            if (gate == null) gates.put(host, gate = new Object());
        }
        synchronized (gate) {
            until = down.get(host);
            if (until != null && until > System.currentTimeMillis()) return false;
            if (up.contains(host)) return true;
            try {
                Net.dial(host, 443, true, 8000).close();
                up.add(host);
                return true;
            } catch (IOException e) {
                down.put(host, System.currentTimeMillis() + BLOCKED_FOR);
                return false;
            }
        }
    }

    /** The image itself, following redirects; null if it isn't there or its server can't be reached. */
    static byte[] fetch(String url) {
        String target = url;
        for (int hop = 0; hop < 5; hop++) {
            URL u;
            try { u = new URL(target); } catch (IOException e) { return null; }
            if (!reachable(u.getHost())) return null;
            Net.Response r = null;
            try {
                r = Net.request("GET", u, null, null, 12000);
                if (r.code >= 300 && r.code < 400 && r.header("location") != null) {
                    target = new URL(u, r.header("location")).toString();
                    continue;
                }
                if (r.code != 200) return null;
                String type = r.header("content-type");
                if (type != null && !type.startsWith("image/")) return null;
                byte[] got = Net.readAll(r.body, 8 << 20);
                bad.remove(u.getHost());
                return got;
            } catch (IOException e) {
                // one picture that failed isn't a server that can't be reached: the next one asks again (reachable() decides).
                // A server that answers the knock and then sends nothing, twice running, is left alone for a minute:
                // otherwise every poster on the page waits out its own 12 seconds.
                String host = u.getHost();
                up.remove(host);
                Integer n = bad.get(host);
                if (n != null && n >= 1) { bad.remove(host); down.put(host, System.currentTimeMillis() + 60000); }
                else bad.put(host, 1);
                return null;
            } finally {
                if (r != null) r.close();
            }
        }
        return null;
    }

    /** IMDb's own poster for a metahub poster (or background) address. */
    static byte[] fallback(String url) {
        Matcher m = METAHUB.matcher(url);
        if (!m.matches() || m.group(1).equals("logo")) return null;
        String img = imdbImage(m.group(3));
        if (img == null) return null;
        int w = m.group(1).equals("background") ? 1280 : m.group(2).equals("large") ? 900 : m.group(2).equals("medium") ? 600 : 400;
        int at = img.lastIndexOf("._V1_");
        if (at > 0) img = img.substring(0, at) + "._V1_QL80_UX" + w + "_.jpg";
        return fetch(img);
    }

    static String imdbImage(String tt) {
        String known = imdb.get(tt);
        if (known != null) return known.isEmpty() ? null : known;
        Net.Response r = null;
        try {
            r = Net.request("GET", new URL("https://v3.sg.media-imdb.com/suggestion/x/" + tt + ".json"), null, null, 12000);
            if (r.code != 200) return null;
            JSONArray d = new JSONObject(new String(Net.readAll(r.body, 1 << 20), StandardCharsets.UTF_8)).optJSONArray("d");
            String found = "";
            if (d != null) for (int i = 0; i < d.length(); i++) {
                JSONObject e = d.optJSONObject(i);
                if (e == null || !tt.equals(e.optString("id"))) continue;
                JSONObject pic = e.optJSONObject("i");
                if (pic != null) found = pic.optString("imageUrl", "");
                break;
            }
            imdb.put(tt, found);
            return found.isEmpty() ? null : found;
        } catch (Exception e) {
            return null;
        } finally {
            if (r != null) r.close();
        }
    }

    static String sha1(String s) throws Exception {
        byte[] h = MessageDigest.getInstance("SHA-1").digest(s.getBytes(StandardCharsets.UTF_8));
        StringBuilder sb = new StringBuilder();
        for (byte b : h) sb.append(String.format("%02x", b));
        return sb.toString();
    }
}
