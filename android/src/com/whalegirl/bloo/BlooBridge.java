package com.whalegirl.bloo;

import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.view.View;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import java.util.concurrent.atomic.AtomicInteger;

public class BlooBridge {
    private static final String PREFS = "bloo_prefs";
    private static final String KEY_KEEPALIVE = "keepalive_enabled";
    private static final String MSG_CHANNEL_ID = "bloo_messages";
    private static final AtomicInteger NEXT_ID = new AtomicInteger(2000);

    private final Activity activity;
    private final Context ctx;

    public BlooBridge(Activity activity) {
        this.activity = activity;
        this.ctx = activity.getApplicationContext();
        ensureMessageChannel();
    }

    private void ensureMessageChannel() {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(MSG_CHANNEL_ID) == null) {
            NotificationChannel ch = new NotificationChannel(
                MSG_CHANNEL_ID,
                "Bloo 消息提醒",
                NotificationManager.IMPORTANCE_HIGH
            );
            ch.enableVibration(true);
            nm.createNotificationChannel(ch);
        }
    }

    @JavascriptInterface
    public void notify(String title, String body) {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        ensureMessageChannel();
        Intent launch = new Intent(ctx, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(ctx, 1, launch, piFlags);

        String safeTitle = title == null || title.trim().isEmpty() ? "Bloo" : title.trim();
        String safeBody = body == null ? "" : body.trim();
        Notification n = new Notification.Builder(ctx, MSG_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(safeTitle)
            .setContentText(safeBody)
            .setAutoCancel(true)
            .setContentIntent(pi)
            .build();
        nm.notify(NEXT_ID.incrementAndGet(), n);
    }

    @JavascriptInterface
    public boolean isKeepaliveEnabled() {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        return prefs.getBoolean(KEY_KEEPALIVE, false);
    }

    @JavascriptInterface
    public void setKeepalive(boolean enabled) {
        SharedPreferences prefs = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        prefs.edit().putBoolean(KEY_KEEPALIVE, enabled).apply();
        Intent svc = new Intent(ctx, BlooKeepaliveService.class);
        try {
            if (enabled) {
                ctx.startForegroundService(svc);
            } else {
                ctx.stopService(svc);
            }
        } catch (Exception ignored) {
            // Keep UI responsive even if OS temporarily restricts background start.
        }
    }

    @SuppressWarnings("deprecation")
    @JavascriptInterface
    public void setLightStatusBars(boolean light) {
        activity.runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= 30) {
                WindowInsetsController controller = activity.getWindow().getInsetsController();
                if (controller != null) {
                    int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                    controller.setSystemBarsAppearance(light ? mask : 0, mask);
                }
            } else {
                View decor = activity.getWindow().getDecorView();
                int flags = decor.getSystemUiVisibility();
                int lightFlags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
                decor.setSystemUiVisibility(light ? (flags | lightFlags) : (flags & ~lightFlags));
            }
        });
    }
}
