package com.rdwave.app;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.util.Log;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Updates from inside the app: the page finds the newest release on GitHub and asks for it here. This downloads the
 * APK, checks it against the SHA-256 the release lists, and hands it to Android's installer, which asks the user to
 * confirm (and, the first time, to let RD Wave install apps). Android only accepts it if it's signed like this one.
 */
final class Updater {
    static final String TAG = "RDWaveUpdate";
    // Only APKs from RD Wave's own releases are ever installed.
    static final String RELEASES = "https://github.com/X2NON/rd-wave/releases/download/";
    static final String DONE = "com.rdwave.app.UPDATE_DONE";

    private static String state = "idle", error, version;
    private static long got, total;
    private static boolean hooked;
    private static int session = -1;          // the installer's session for this update
    private static Intent confirmAgain;       // the installer's question, to show again if it was left unanswered
    private static long installingAt;
    private static boolean copying;           // the downloaded file is being handed to the installer

    private Updater() { }

    static synchronized String state() {
        try {
            JSONObject j = new JSONObject();
            j.put("ok", true).put("state", state).put("got", got).put("total", total);
            if (version != null) j.put("version", version);
            if (error != null) j.put("error", error);
            return j.toString();
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    static boolean allowed(String url, boolean debug) {
        if (url == null) return false;
        if (url.startsWith(RELEASES) && !url.contains("..")) return true;
        return debug && (url.startsWith("http://127.0.0.1:") || url.startsWith("http://10.0.2.2:"));   // test builds: a stand-in server
    }

    static synchronized String start(Activity a, String url, String sha256, long size, String ver, boolean debug) {
        String sum = sha256 == null ? "" : sha256.trim().toLowerCase(Locale.ROOT);
        if (sum.startsWith("sha256:")) sum = sum.substring(7);
        if (!allowed(url, debug)) return fail("That isn't an RD Wave release.");
        if (!sum.matches("[0-9a-f]{64}")) return fail("The release doesn't say what the APK's checksum is, so it can't be checked.");
        if ("downloading".equals(state) || "verifying".equals(state)) return state();
        if ("installing".equals(state) && copying) return state();   // still handing the file to Android's installer
        if ("installing".equals(state)) {
            // Android's question was left open (Home, a call) and never answered: show it again rather than sit in "installing" for good
            PackageInstaller pi = a.getPackageManager().getPackageInstaller();
            PackageInstaller.SessionInfo si = null;
            try { if (session >= 0) si = pi.getSessionInfo(session); } catch (Exception ignored) { }
            if (si != null && confirmAgain != null) {
                try { a.startActivity(new Intent(confirmAgain)); return state(); }
                catch (Exception e) { Wlog.w(TAG, "asking again: " + e); }
            } else if (si != null && System.currentTimeMillis() - installingAt < 20000) return state();   // Android is still getting to it
            if (si != null) try { pi.abandonSession(session); } catch (Exception ignored) { }
            session = -1; confirmAgain = null;   // Android dropped it: from the start
        }
        state = "downloading"; error = null; got = 0; total = Math.max(0, size); version = ver;
        final String want = sum;
        final Context app = a.getApplicationContext();
        hook(app);
        new Thread(() -> run(app, url, want, size), "rdwave-update").start();
        return state();
    }

    private static String fail(String why) {
        try { return new JSONObject().put("ok", false).put("error", why).toString(); } catch (Exception e) { return "{\"ok\":false}"; }
    }

    private static synchronized void set(String s, String err) { state = s; error = err; }

    private static void run(Context c, String url, String want, long size) {
        File dir = new File(c.getCacheDir(), "update");
        File apk = new File(dir, "RDWave-" + System.nanoTime() + ".apk");   // its own file: a second try never writes over this one
        try {
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > 3600000L) f.delete();   // left by a run that was killed
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            String at = url;
            Net.Response r = null;
            for (int hop = 0; hop < 6; hop++) {   // GitHub sends release files from its download servers
                r = Net.request("GET", new URL(at), null, null, 60000);
                if (r.code / 100 != 3) break;
                String next = r.header("location");
                r.close();
                r = null;
                if (next == null) throw new IOException("GitHub sent nowhere to download from.");
                at = new URL(new URL(at), next).toString();
                if (!at.startsWith("https://") && !at.startsWith("http://127.0.0.1:") && !at.startsWith("http://10.0.2.2:")) throw new IOException("The download went somewhere unsafe.");
            }
            if (r == null || r.code != 200) throw new IOException("GitHub answered " + (r == null ? "with too many redirects" : r.code + " " + r.reason));
            if (r.length > 0) synchronized (Updater.class) { total = r.length; }
            try (InputStream in = r.body; OutputStream out = new FileOutputStream(apk)) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) {
                    out.write(buf, 0, n);
                    md.update(buf, 0, n);
                    synchronized (Updater.class) { got += n; }
                    if (got > (400L << 20)) throw new IOException("The download is far bigger than the app.");
                }
            }
            set("verifying", null);
            StringBuilder have = new StringBuilder();
            for (byte b : md.digest()) have.append(String.format(Locale.ROOT, "%02x", b));
            if (size > 0 && apk.length() != size) throw new IOException("The download came out the wrong size. Try again.");
            if (!have.toString().equals(want)) throw new IOException("The download doesn't match the release's checksum, so it wasn't installed. Try again.");
            synchronized (Updater.class) { state = "installing"; error = null; installingAt = System.currentTimeMillis(); confirmAgain = null; copying = true; }
            install(c, apk);
        } catch (Exception e) {
            Wlog.w(TAG, "update failed", e);
            String m = e.getMessage();
            // its own reasons end in a full stop; anything else is the connection's
            set("error", m != null && m.endsWith(".") ? m : "Couldn't download the update (" + (m != null ? m : e.toString()) + ").");
        } finally {
            synchronized (Updater.class) { copying = false; }
            apk.delete();   // the installer has its own copy by now: 100 MB doesn't stay behind in the cache
        }
    }

    /** Android's installer takes it from here: it asks the user, then replaces this app (and closes it). */
    private static void install(Context c, File apk) throws IOException {
        PackageInstaller pi = c.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams p = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        p.setAppPackageName(c.getPackageName());
        if (Build.VERSION.SDK_INT >= 31) p.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
        int id = pi.createSession(p);
        synchronized (Updater.class) { session = id; }
        try (PackageInstaller.Session s = pi.openSession(id)) {
            try (InputStream in = new FileInputStream(apk); OutputStream out = s.openWrite("RDWave.apk", 0, apk.length())) {
                byte[] buf = new byte[1 << 16];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                s.fsync(out);
            }
            int flags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 31 ? PendingIntent.FLAG_MUTABLE : 0);
            Intent done = new Intent(DONE).setPackage(c.getPackageName());
            s.commit(PendingIntent.getBroadcast(c, id, done, flags).getIntentSender());
            synchronized (Updater.class) { installingAt = System.currentTimeMillis(); }   // Android has it from here: the wait for its question starts now
        }
    }

    /** The installer's question opens Android's own screen: never one of this app's, and it carries no access to files. */
    private static boolean safe(Context c, Intent in) {
        try {
            in.setFlags(in.getFlags() & ~(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                    | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION));
            String mine = c.getPackageName();
            if (mine.equals(in.getPackage()) || (in.getComponent() != null && mine.equals(in.getComponent().getPackageName()))) return false;
            android.content.pm.ResolveInfo ri = c.getPackageManager().resolveActivity(in, 0);
            return ri == null || ri.activityInfo == null || !mine.equals(ri.activityInfo.packageName);
        } catch (Exception e) { return false; }
    }

    /** What the installer says: it needs the user to confirm (shown at once), or it's done, or it failed. */
    private static synchronized void hook(Context app) {
        if (hooked) return;
        hooked = true;
        BroadcastReceiver r = new BroadcastReceiver() {
            @Override
            public void onReceive(Context c, Intent i) {
                int st = i.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
                // Before Android 13 any app can send this broadcast: there, only the installer's word about this very update counts
                synchronized (Updater.class) {
                    // an update that was given up on (asked again, started over) still reports its end: that isn't this one's
                    int about = i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1);
                    if (about != -1 && about != session) { Wlog.i(TAG, "an installer message about an earlier try: ignored"); return; }
                    if (Build.VERSION.SDK_INT < 33 && (!"installing".equals(state) || i.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != session)) {
                        Wlog.w(TAG, "ignored an installer message that isn't about this update");
                        return;
                    }
                }
                if (st == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = i.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null && safe(c, confirm)) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        synchronized (Updater.class) { confirmAgain = new Intent(confirm); }
                        c.startActivity(confirm);
                    }
                    set("installing", null);
                } else if (st == PackageInstaller.STATUS_SUCCESS) {
                    set("done", null);
                } else if (st == PackageInstaller.STATUS_FAILURE_ABORTED) {
                    set("error", "The update was cancelled. Tap Update to try again.");
                } else {
                    String msg = i.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                    set("error", st == PackageInstaller.STATUS_FAILURE_CONFLICT || st == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE
                        ? "Android wouldn't install it over this copy (it's signed differently). Uninstall RD Wave, then install the new APK from GitHub."
                        : "Android couldn't install the update" + (msg != null ? ": " + msg : "."));
                }
            }
        };
        IntentFilter f = new IntentFilter(DONE);
        if (Build.VERSION.SDK_INT >= 33) app.registerReceiver(r, f, Context.RECEIVER_NOT_EXPORTED);
        else app.registerReceiver(r, f);
    }
}
