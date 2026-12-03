package com.syscoadaweh.nabil;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugin (floating assistant bubble over other apps).
        registerPlugin(BubblePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
