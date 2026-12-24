package com.rdwave.app;

import android.content.Context;
import android.os.Build;
import android.util.Log;

import java.io.File;
import java.io.FileOutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * RD Wave's own log: what goes to Android's log also goes to files/log.txt, which outlives a crash or a restart,
 * so "Report a problem" has something to send. Never pass tokens or download links here.
 */
final class Wlog {
    private Wlog() { }

    private static File file;
    private static final List<String> early = new ArrayList<>();
    private static final SimpleDateFormat when = new SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.US);
    private static final long MAX = 512 * 1024;

    /** Called once from each entry point (page, player, downloads). Also writes crashes down before Android ends the app. */
    static synchronized void init(Context c) {
        if (file != null) return;
        file = new File(c.getApplicationContext().getFilesDir(), "log.txt");
        for (String l : early) write(l);
        early.clear();
        final Thread.UncaughtExceptionHandler before = Thread.getDefaultUncaughtExceptionHandler();
        Thread.setDefaultUncaughtExceptionHandler((t, e) -> {
            try { line("crash", "on " + t.getName() + ": " + Log.getStackTraceString(e)); } catch (Throwable ignored) { }
            if (before != null) before.uncaughtException(t, e);
        });
        line("app", "started RD Wave " + version(c) + " on Android " + Build.VERSION.RELEASE + " (" + Build.MANUFACTURER + " " + Build.MODEL + ")");
    }

    static String version(Context c) {
        try {
            android.content.pm.PackageInfo p = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return p.versionName + " (" + (Build.VERSION.SDK_INT >= 28 ? p.getLongVersionCode() : p.versionCode) + ")";
        } catch (Exception e) { return "?"; }
    }

    static int i(String tag, String m) { line(tag, m); return Log.i(tag, m); }
    static int d(String tag, String m) { return Log.d(tag, m); }
    static int w(String tag, String m) { line(tag, "warning: " + m); return Log.w(tag, m); }
    static int w(String tag, String m, Throwable e) { line(tag, "warning: " + m + " " + e); return Log.w(tag, m, e); }
    static int e(String tag, String m) { line(tag, "error: " + m); return Log.e(tag, m); }
    static int e(String tag, String m, Throwable e) { line(tag, "error: " + m + "\n" + Log.getStackTraceString(e)); return Log.e(tag, m, e); }

    static final java.util.regex.Pattern NAMED = java.util.regex.Pattern.compile("\\b(realdebrid|alldebrid|premiumize|debridlink|torbox|offcloud|putio|easydebrid|token|apikey|api_key|auth_token|access_token|refresh_token|authKey|password)=[^\\s|/&\"']{6,}", java.util.regex.Pattern.CASE_INSENSITIVE);
    static final java.util.regex.Pattern BEARER = java.util.regex.Pattern.compile("\\bBearer\\s+[A-Za-z0-9._\\-]{8,}", java.util.regex.Pattern.CASE_INSENSITIVE);
    static final java.util.regex.Pattern QUERY = java.util.regex.Pattern.compile("(https?://[^\\s?#\"']+)\\?[^\\s\"']*");
    static final java.util.regex.Pattern LINK = java.util.regex.Pattern.compile("(https?://[^\\s/\"']*real-debrid\\.com/d/)[^\\s/\"']+", java.util.regex.Pattern.CASE_INSENSITIVE);
    static final java.util.regex.Pattern KEYED = java.util.regex.Pattern.compile("(\\b(?:access_token|refresh_token|auth_token|api_key|apikey|authKey|token|password|secret)\"?\\s*[:=]\\s*\"?)[^\\s\"',;&|]{6,}", java.util.regex.Pattern.CASE_INSENSITIVE);
    static final java.util.regex.Pattern URLS = java.util.regex.Pattern.compile("(https?://[^\\s/\"']+)(/[^\\s\"']*)");
    static final java.util.regex.Pattern SEG = java.util.regex.Pattern.compile("(?<=/)[^/]{48,}(?=/)");

    /** The log goes into problem reports: whatever a caller passes, keys and the private parts of addresses
        (an addon's settings in its path, anything after a ?) never reach the file. */
    static String scrub(String s) {
        if (s == null) return s;
        // Android's JSON errors quote the whole text they were given ("… at character 12 of {…}"): a settings file, a list
        // of downloads with their links. Where it went wrong is enough.
        // (What follows the quoted text, the list of where in the code it happened, is kept; a "Caused by" further
        // down can quote it again, so every one is cut.)
        for (int from = 0, guard = 0; guard < 8; guard++) {
            int at = s.indexOf(" at character ", from);
            if (at < 0) break;
            int of = at + 14;
            while (of < s.length() && Character.isDigit(s.charAt(of))) of++;
            if (of > at + 14 && s.startsWith(" of ", of)) {
                int trace = s.indexOf("\n\tat ", of);
                s = s.substring(0, of) + (trace >= 0 ? s.substring(trace) : "");
            }
            from = of;
        }
        // and "Value {…} of type X cannot be converted to Y" quotes the value (which may itself say "Value": from the first)
        int conv = s.indexOf(" cannot be converted to ");
        if (conv > 0) {
            int val = s.indexOf("Value "), type = s.lastIndexOf(" of type ", conv);
            if (val >= 0 && val < conv && type > val) s = s.substring(0, val + 5) + s.substring(type);
        }
        if (s.indexOf('=') < 0 && s.indexOf(':') < 0 && !s.contains("earer")) return s;
        try {
            s = NAMED.matcher(s).replaceAll("$1=…");
            s = BEARER.matcher(s).replaceAll("Bearer …");
            s = QUERY.matcher(s).replaceAll("$1");
            s = LINK.matcher(s).replaceAll("$1…");
            s = KEYED.matcher(s).replaceAll("$1…");   // "access_token":"…", token: …, and what a value kept after a /
            // any long piece of an address's path (an addon's settings, wherever in the path they sit); the file name at its end stays
            java.util.regex.Matcher m = URLS.matcher(s);
            if (m.find()) {
                StringBuffer b = new StringBuffer();
                do m.appendReplacement(b, java.util.regex.Matcher.quoteReplacement(m.group(1) + SEG.matcher(m.group(2)).replaceAll("…")));
                while (m.find());
                m.appendTail(b);
                s = b.toString();
            }
        } catch (Exception ignored) { }
        return s;
    }

    private static synchronized void line(String tag, String m) {
        m = scrub(m);
        String t = tag.replaceFirst("^RDWave\\.?", "").toLowerCase(Locale.US);
        String l = when.format(new Date()) + " " + (t.isEmpty() ? "app" : t) + ": " + m + "\n";
        if (file == null) { if (early.size() < 200) early.add(l); return; }
        write(l);
    }

    private static void write(String l) {
        try {
            if (file.length() > MAX) {   // keep the newer half
                byte[] keep = tail(MAX / 2);
                try (FileOutputStream o = new FileOutputStream(file, false)) { o.write(keep); }
            }
            try (FileOutputStream o = new FileOutputStream(file, true)) { o.write(l.getBytes(StandardCharsets.UTF_8)); }
        } catch (Exception ignored) { }
    }

    private static byte[] tail(long n) throws Exception {
        try (RandomAccessFile r = new RandomAccessFile(file, "r")) {
            long len = r.length(), from = Math.max(0, len - n);
            byte[] b = new byte[(int) (len - from)];
            r.seek(from);
            r.readFully(b);
            return b;
        }
    }

    /** The newest part of the log, for a report. */
    static synchronized String recent(int bytes) {
        if (file == null || !file.exists()) return "";
        try {
            String s = new String(tail(bytes), StandardCharsets.UTF_8);
            int nl = s.indexOf('\n');
            return file.length() > bytes && nl >= 0 ? s.substring(nl + 1) : s;
        } catch (Exception e) { return ""; }
    }
}
