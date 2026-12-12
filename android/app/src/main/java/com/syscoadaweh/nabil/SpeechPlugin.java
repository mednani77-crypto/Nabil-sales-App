package com.syscoadaweh.nabil;

import android.Manifest;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.ArrayList;

/**
 * Speech to text that keeps listening until Nabil taps stop. Android's recogniser ends by itself
 * after a short silence; here it is started again at once and the pieces are joined, so pauses
 * while he thinks do not cut the sentence.
 * Events: "partial" {text} while he speaks, "end" {text, error?} once when the session ends.
 */
@CapacitorPlugin(name = "Speech", permissions = { @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone") })
public class SpeechPlugin extends Plugin {

    private final Handler main = new Handler(Looper.getMainLooper());
    private SpeechRecognizer recognizer;
    private String language = "ar-SA";
    /** Keep listening (restart after each pause). */
    private boolean active = false;
    /** A session runs from start until the "end" event; the id guards delayed callbacks. */
    private boolean session = false;
    private int sessionId = 0;
    private String committed = "";
    private String current = "";
    private int failures = 0;

    @PluginMethod
    public void available(PluginCall call) {
        JSObject r = new JSObject();
        r.put("available", SpeechRecognizer.isRecognitionAvailable(getContext()));
        call.resolve(r);
    }

    @PluginMethod
    public void start(PluginCall call) {
        language = call.getString("language", "ar-SA");
        if (getPermissionState("microphone") != PermissionState.GRANTED) {
            requestPermissionForAlias("microphone", call, "micPermission");
            return;
        }
        begin(call);
    }

    @PermissionCallback
    private void micPermission(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) begin(call);
        else call.reject("permission");
    }

    /** Stop listening; the "end" event brings the whole text. */
    @PluginMethod
    public void stop(PluginCall call) {
        main.post(() -> {
            if (!session) {
                call.resolve();
                return;
            }
            active = false;
            final int id = sessionId;
            try {
                if (recognizer != null) recognizer.stopListening();
                else finish(null);
            } catch (Exception ignored) {
                finish(null);
            }
            // If the recogniser does not answer, end with what was heard so far.
            main.postDelayed(() -> {
                if (id == sessionId) finish(null);
            }, 2500);
            call.resolve();
        });
    }

    private void begin(PluginCall call) {
        main.post(() -> {
            if (!SpeechRecognizer.isRecognitionAvailable(getContext())) {
                call.reject("unavailable");
                return;
            }
            destroyRecognizer();
            committed = "";
            current = "";
            failures = 0;
            sessionId++;
            session = true;
            active = true;
            listenAgain();
            call.resolve();
        });
    }

    private Intent intent() {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, language);
        i.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        i.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        i.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, getContext().getPackageName());
        // Hints (some phones honour them): wait longer before deciding he finished.
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 6000L);
        i.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 6000L);
        return i;
    }

    private void listenAgain() {
        if (!active) return;
        try {
            if (recognizer == null) {
                recognizer = SpeechRecognizer.createSpeechRecognizer(getContext());
                recognizer.setRecognitionListener(new Listener());
            }
            recognizer.startListening(intent());
        } catch (Exception e) {
            restart(true, 600);
        }
    }

    private void restart(boolean fresh, long delay) {
        final int id = sessionId;
        main.postDelayed(() -> {
            if (!active || id != sessionId) return;
            if (fresh) destroyRecognizer();
            else if (recognizer != null) recognizer.cancel();
            listenAgain();
        }, delay);
    }

    private void destroyRecognizer() {
        if (recognizer == null) return;
        try {
            recognizer.cancel();
            recognizer.destroy();
        } catch (Exception ignored) {
            // gone
        }
        recognizer = null;
    }

    private String fullText() {
        String t = committed;
        if (!current.isEmpty()) t = t.isEmpty() ? current : t + " " + current;
        return t;
    }

    private void emitPartial() {
        JSObject r = new JSObject();
        r.put("text", fullText());
        notifyListeners("partial", r);
    }

    /** Ends the session once: sends the whole text (and why it stopped, if not by Nabil). */
    private void finish(String error) {
        if (!session) return;
        session = false;
        active = false;
        sessionId++;
        JSObject r = new JSObject();
        r.put("text", fullText());
        if (error != null) r.put("error", error);
        committed = "";
        current = "";
        destroyRecognizer();
        notifyListeners("end", r);
    }

    private static String best(Bundle b) {
        if (b == null) return "";
        ArrayList<String> m = b.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        return m != null && !m.isEmpty() && m.get(0) != null ? m.get(0).trim() : "";
    }

    private class Listener implements RecognitionListener {
        @Override
        public void onReadyForSpeech(Bundle params) {}

        @Override
        public void onBeginningOfSpeech() {}

        @Override
        public void onRmsChanged(float rmsdB) {}

        @Override
        public void onBufferReceived(byte[] buffer) {}

        @Override
        public void onEndOfSpeech() {}

        @Override
        public void onEvent(int eventType, Bundle params) {}

        @Override
        public void onPartialResults(Bundle partial) {
            String p = best(partial);
            if (!p.isEmpty()) {
                current = p;
                emitPartial();
            }
        }

        @Override
        public void onResults(Bundle results) {
            String r = best(results);
            if (r.isEmpty()) r = current;
            if (!r.isEmpty()) committed = committed.isEmpty() ? r : committed + " " + r;
            current = "";
            failures = 0;
            emitPartial();
            if (active) restart(false, 80);
            else finish(null);
        }

        @Override
        public void onError(int code) {
            if (code == SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS) {
                finish("permission");
                return;
            }
            if (!active) {
                finish(null);
                return;
            }
            boolean network = code == SpeechRecognizer.ERROR_NETWORK || code == SpeechRecognizer.ERROR_NETWORK_TIMEOUT || code == SpeechRecognizer.ERROR_SERVER;
            if (network || code == SpeechRecognizer.ERROR_CLIENT || code == SpeechRecognizer.ERROR_RECOGNIZER_BUSY) failures++;
            if (failures > 4) {
                finish(network ? "network" : "failed");
                return;
            }
            // Silence (no match / timeout) is normal here: just listen again.
            boolean fresh = code == SpeechRecognizer.ERROR_CLIENT || code == SpeechRecognizer.ERROR_RECOGNIZER_BUSY || network;
            restart(fresh, fresh ? 400 : 80);
        }
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        // Leaving the app: release the microphone and keep what was said.
        main.post(() -> finish(null));
    }

    @Override
    protected void handleOnDestroy() {
        super.handleOnDestroy();
        destroyRecognizer();
    }
}
