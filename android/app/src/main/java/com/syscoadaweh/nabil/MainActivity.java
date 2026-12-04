package com.syscoadaweh.nabil;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // The app's own plugins: the assistant bubble over other apps, and speech to text that
        // keeps listening until Nabil taps stop.
        registerPlugin(BubblePlugin.class);
        registerPlugin(SpeechPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
