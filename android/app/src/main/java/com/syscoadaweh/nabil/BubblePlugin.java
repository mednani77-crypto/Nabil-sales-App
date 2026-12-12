package com.syscoadaweh.nabil;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Bridge between the app and the floating bubble over other apps (BubbleService).
 *  - status / setEnabled / requestPermission: the settings switch.
 *  - takeLaunch + "open" event: the app was opened by tapping the bubble → show the assistant.
 * The bubble hides while the app is on screen and shows again when the app goes to the background.
 */
@CapacitorPlugin(name = "Bubble")
public class BubblePlugin extends Plugin {

    private boolean pendingOpen = false;

    @Override
    public void load() {
        Intent i = getActivity().getIntent();
        if (i != null && i.getBooleanExtra(BubbleService.EXTRA_OPEN, false)) {
            pendingOpen = true;
            i.removeExtra(BubbleService.EXTRA_OPEN);
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        r.put("enabled", BubbleService.isEnabled(getContext()));
        r.put("canDraw", BubbleService.canDraw(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void setEnabled(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        BubbleService.setEnabled(getContext(), on);
        if (on) BubbleService.startIfEnabled(getContext());
        else BubbleService.stop(getContext());
        status(call);
    }

    /** Opens Android's "display over other apps" page for this app. */
    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(getContext())) {
            Intent i = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    /** True once if the app was opened from the bubble. */
    @PluginMethod
    public void takeLaunch(PluginCall call) {
        JSObject r = new JSObject();
        r.put("open", pendingOpen);
        pendingOpen = false;
        call.resolve(r);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        if (intent != null && intent.getBooleanExtra(BubbleService.EXTRA_OPEN, false)) {
            pendingOpen = true;
            notifyListeners("open", new JSObject());
        }
    }

    @Override
    protected void handleOnStart() {
        super.handleOnStart();
        BubbleService.setAppVisible(true);
    }

    @Override
    protected void handleOnResume() {
        super.handleOnResume();
        // Start here, while the app is on screen (Android does not allow it from the background).
        BubbleService.startIfEnabled(getContext());
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        BubbleService.setAppVisible(false);
    }
}
