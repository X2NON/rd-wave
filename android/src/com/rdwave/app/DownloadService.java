package com.rdwave.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

/**
 * Keeps RD Wave running while it downloads (screen off, app in the background), holding the CPU and
 * Wi-Fi awake, with the progress in the notifications. Downloads does the work; this only keeps it alive.
 */
public class DownloadService extends Service {
    static final String CHANNEL = "downloads", DONE_CHANNEL = "downloaded";
    static final int ID = 7;
    static volatile DownloadService live;
    static String lastTitle = "Starting the download", lastLine = "";
    static int lastPct = -1;

    PowerManager.WakeLock wake;
    WifiManager.WifiLock wifi;

    static void start(Context c) {
        if (live != null) return;
        try {
            c.startForegroundService(new Intent(c, DownloadService.class));
        } catch (Exception e) {
            // Android won't start it from the background; it starts next time RD Wave is open
            Wlog.w(Downloads.TAG, "service: " + e);
        }
    }

    static volatile boolean inRoom;   // watching together: stays up between downloads too

    /** In a room (or not any more): the room's traffic keeps going with the screen off. */
    static void room(Context c, boolean on) {
        if (inRoom == on) return;
        inRoom = on;
        if (on) {
            if (live == null) { lastTitle = "Watching together"; lastLine = "In a room"; lastPct = -1; }
            start(c);
        } else {
            boolean busy;
            Downloads d = Downloads.get(c);
            synchronized (d) { busy = d.run != null; }
            if (!busy) finish();
        }
    }

    static volatile boolean casting;   // playing on a TV: the phone serves it the video, so it stays up

    /** Playing on a TV (or not any more): the phone keeps serving the TV with the screen off. */
    static void cast(Context c, boolean on, String tv) {
        if (casting == on) return;
        casting = on;
        if (on) {
            if (live == null) { lastTitle = "Playing on " + tv; lastLine = "Keep the phone on the same Wi-Fi"; lastPct = -1; }
            start(c);
        } else {
            boolean busy;
            Downloads d = Downloads.get(c);
            synchronized (d) { busy = d.run != null; }
            if (!busy) finish();
        }
    }

    static void finish() {
        if (inRoom || casting) return;
        DownloadService s = live;
        if (s != null) s.stopSelf();
    }

    static void progress(String title, String line, int pct, int waiting) {
        lastTitle = title;
        lastLine = line + (waiting > 0 ? "  ·  " + waiting + " more waiting" : "");
        lastPct = pct;
        DownloadService s = live;
        if (s != null) s.nm().notify(ID, s.build());
    }

    static void finished(String title, int id) {
        DownloadService s = live;
        if (s == null) return;
        channels(s);
        Notification n = new Notification.Builder(s, DONE_CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle(title)
                .setContentText("Downloaded. It's in RD Wave's Downloads, ready to watch offline.")
                .setContentIntent(open(s))
                .setAutoCancel(true)
                .build();
        s.nm().notify(1000 + (id & 0xffff), n);
    }

    NotificationManager nm() { return (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE); }

    static void channels(Context c) {
        NotificationManager m = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (m.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Downloading", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Progress of files RD Wave is downloading to the phone");
            ch.setShowBadge(false);
            m.createNotificationChannel(ch);
        }
        if (m.getNotificationChannel(DONE_CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(DONE_CHANNEL, "Downloaded", NotificationManager.IMPORTANCE_DEFAULT);
            ch.setDescription("When a download is finished");
            m.createNotificationChannel(ch);
        }
    }

    static PendingIntent open(Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    Notification build() {
        Notification.Builder b = new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle(lastTitle)
                .setContentText(lastLine)
                .setContentIntent(open(this))
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setCategory(Notification.CATEGORY_PROGRESS);
        b.setProgress(100, Math.max(0, lastPct), lastPct < 0);
        return b.build();
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Wlog.init(this);
        live = this;
        channels(this);
        try {
            if (Build.VERSION.SDK_INT >= 29) startForeground(ID, build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            else startForeground(ID, build());
        } catch (Exception e) {
            Wlog.w(Downloads.TAG, "foreground: " + e);
        }
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "RDWave:download");
        wake.setReferenceCounted(false);
        wake.acquire(12 * 3600 * 1000L);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        if (wm != null) {
            wifi = wm.createWifiLock(Build.VERSION.SDK_INT >= 29 ? WifiManager.WIFI_MODE_FULL_HIGH_PERF : WifiManager.WIFI_MODE_FULL, "RDWave:download");
            wifi.setReferenceCounted(false);
            wifi.acquire();
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // started again by Android after it closed the app mid-download: pick up the waiting ones
        Downloads.get(this).kick();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (live == this) live = null;
        try { if (wake != null && wake.isHeld()) wake.release(); } catch (Exception ignored) { }
        try { if (wifi != null && wifi.isHeld()) wifi.release(); } catch (Exception ignored) { }
        stopForeground(true);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
