package com.syscoadaweh.nabil;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.ImageView;

/**
 * Floating assistant bubble over other apps (like a chat head). It shows only while the app itself
 * is not on screen; a tap opens the app straight on the voice assistant. Runs as a foreground
 * service (with a notification that has a stop button) so Android keeps it alive.
 * Turned on and off by the user from the app's settings (BubblePlugin).
 */
public class BubbleService extends Service {

    static final String PREFS = "nabil_bubble";
    static final String KEY_ENABLED = "enabled";
    static final String EXTRA_OPEN = "nabil.openAssistant";
    static final String ACTION_STOP = "com.syscoadaweh.nabil.BUBBLE_STOP";
    private static final String CHANNEL = "bubble";
    private static final int NOTIFICATION_ID = 7301;

    private static BubbleService instance;
    // False until the app shows a screen, so a bubble restarted by Android alone is visible.
    private static boolean appVisible = false;

    private WindowManager wm;
    private ImageView bubble;
    private WindowManager.LayoutParams params;

    static boolean canDraw(Context ctx) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.M || Settings.canDrawOverlays(ctx);
    }

    static boolean isEnabled(Context ctx) {
        return ctx.getSharedPreferences(PREFS, MODE_PRIVATE).getBoolean(KEY_ENABLED, false);
    }

    static void setEnabled(Context ctx, boolean on) {
        ctx.getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean(KEY_ENABLED, on).apply();
    }

    /** Start (from the app, while it is on screen) when the user turned the bubble on. */
    static void startIfEnabled(Context ctx) {
        if (!isEnabled(ctx) || !canDraw(ctx) || instance != null) return;
        Intent i = new Intent(ctx, BubbleService.class);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) ctx.startForegroundService(i);
            else ctx.startService(i);
        } catch (Exception ignored) {
            // Not allowed right now (e.g. started from the background): tried again next time the app opens.
        }
    }

    static void stop(Context ctx) {
        ctx.stopService(new Intent(ctx, BubbleService.class));
    }

    /** The app's own screen is visible: hide the bubble (the app has its own bubble inside). */
    static void setAppVisible(boolean visible) {
        appVisible = visible;
        if (instance != null) instance.refresh();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        wm = (WindowManager) getSystemService(WINDOW_SERVICE);
        goForeground();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            setEnabled(this, false);
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!isEnabled(this) || !canDraw(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        refresh();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        removeBubble();
        instance = null;
        super.onDestroy();
    }

    private void goForeground() {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "فقاعة المساعد", NotificationManager.IMPORTANCE_MIN);
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0);
        PendingIntent open = PendingIntent.getActivity(this, 1, openIntent(), piFlags);
        Intent stopI = new Intent(this, BubbleService.class).setAction(ACTION_STOP);
        PendingIntent stop = PendingIntent.getService(this, 2, stopI, piFlags);

        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        b.setSmallIcon(android.R.drawable.ic_btn_speak_now)
            .setContentTitle("فقاعة المساعد تعمل")
            .setContentText("اضغط الفقاعة لتسجيل عملية بالصوت")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(new Notification.Action.Builder(android.R.drawable.ic_menu_close_clear_cancel, "إيقاف الفقاعة", stop).build());
        Notification n = b.build();
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        } else {
            startForeground(NOTIFICATION_ID, n);
        }
    }

    private Intent openIntent() {
        Intent i = new Intent(this, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        i.putExtra(EXTRA_OPEN, true);
        return i;
    }

    private void refresh() {
        if (appVisible || !canDraw(this)) removeBubble();
        else addBubble();
    }

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private void addBubble() {
        if (bubble != null) return;
        bubble = new ImageView(this);
        GradientDrawable bg = new GradientDrawable();
        bg.setShape(GradientDrawable.OVAL);
        bg.setColor(Color.parseColor("#F4A100"));
        bg.setStroke(dp(2), Color.WHITE);
        bubble.setBackground(bg);
        bubble.setImageResource(R.drawable.ic_bubble_mic);
        int pad = dp(14);
        bubble.setPadding(pad, pad, pad, pad);
        bubble.setContentDescription("المساعد الصوتي");
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) bubble.setElevation(dp(6));

        int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
        int size = dp(60);
        params = new WindowManager.LayoutParams(size, size, type, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.START;
        DisplayMetrics dm = getResources().getDisplayMetrics();
        SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
        params.x = p.getInt("x", dm.widthPixels - size - dp(8));
        params.y = p.getInt("y", (int) (dm.heightPixels * 0.6));
        bubble.setOnTouchListener(new Drag());
        try {
            wm.addView(bubble, params);
        } catch (Exception e) {
            bubble = null;
        }
    }

    private void removeBubble() {
        if (bubble == null) return;
        try {
            wm.removeView(bubble);
        } catch (Exception ignored) {
            // already gone
        }
        bubble = null;
    }

    /** Drag to move (snaps to the nearest side), tap to open the assistant. */
    private class Drag implements View.OnTouchListener {
        private float downX, downY;
        private int startX, startY;
        private boolean moved;
        private final int slop = ViewConfiguration.get(BubbleService.this).getScaledTouchSlop();

        @Override
        public boolean onTouch(View v, MotionEvent e) {
            switch (e.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    downX = e.getRawX();
                    downY = e.getRawY();
                    startX = params.x;
                    startY = params.y;
                    moved = false;
                    return true;
                case MotionEvent.ACTION_MOVE: {
                    float dx = e.getRawX() - downX, dy = e.getRawY() - downY;
                    if (!moved && Math.abs(dx) + Math.abs(dy) > slop) moved = true;
                    if (moved && bubble != null) {
                        params.x = startX + Math.round(dx);
                        params.y = Math.max(0, startY + Math.round(dy));
                        wm.updateViewLayout(bubble, params);
                    }
                    return true;
                }
                case MotionEvent.ACTION_UP:
                    if (!moved) {
                        v.performClick();
                        startActivity(openIntent());
                    } else if (bubble != null) {
                        DisplayMetrics dm = getResources().getDisplayMetrics();
                        int size = bubble.getWidth();
                        params.x = params.x + size / 2 < dm.widthPixels / 2 ? dp(8) : dm.widthPixels - size - dp(8);
                        params.y = Math.min(params.y, dm.heightPixels - size - dp(48));
                        wm.updateViewLayout(bubble, params);
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit().putInt("x", params.x).putInt("y", params.y).apply();
                    }
                    return true;
                default:
                    return false;
            }
        }
    }
}
