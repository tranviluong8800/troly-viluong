package com.viluong.ai.business;

import android.Manifest;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.speech.RecognitionListener;
import android.speech.RecognitionService;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.util.Log;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Queue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Unified thread-safe Audio & Voice Coordinator for VĨ LƯƠNG Ai BUSINESS.
 *
 * Responsibilities:
 * 1. Own a single SpeechRecognizer instance across the entire app (no parallel SpeechRecognizer collisions).
 * 2. Coordinate Microphone (Wake Word & Active Command) and NotificationListenerService in parallel:
 *    - Incoming notifications NEVER stop an active microphone or restart SpeechRecognizer.
 *    - Notification speech waits safely in FIFO queue while assistant mic or assistant TTS is busy.
 * 3. Reuse a single shared TextToSpeech engine with AudioFocus + UtteranceProgressListener + watchdog.
 * 4. Prevent self-echo (pauses wake noise-gate / wake recognition while native or JS TTS is speaking),
 *    then cleanly restores wake listening state once TTS finishes.
 */
public final class AudioCoordinator implements TextToSpeech.OnInitListener {
    private static final String TAG = "AudioCoordinator";
    private static final long POST_TTS_ECHO_COOLDOWN_MS = 400L;
    private static final long JS_TTS_WATCHDOG_MS = 28000L;

    public enum MicMode {
        IDLE,
        WAKE_LISTENING,
        COMMAND_LISTENING
    }

    public enum TtsChannel {
        ASSISTANT,
        NOTIFICATION
    }

    public interface CommandSpeechCallback {
        void onReady();
        default void onBeginningOfSpeech() {}
        default void onRmsChanged(float rmsdB) {}
        void onPartial(String text);
        void onResult(String text);
        void onError(int errorCode);
        void onEnded();
    }

    public interface WakeWordCallback {
        void onWakeConfirmed(String transcript, String remainder);
        void onFinishedWithoutWake();
    }

    private static final class SpeechItem {
        final TtsChannel channel;
        final String text;
        final float volume01;
        final Runnable onFinished;

        SpeechItem(TtsChannel channel, String text, float volume01) {
            this(channel, text, volume01, null);
        }

        SpeechItem(TtsChannel channel, String text, float volume01, Runnable onFinished) {
            this.channel = channel;
            this.text = text;
            this.volume01 = volume01;
            this.onFinished = onFinished;
        }
    }

    private static volatile AudioCoordinator instance;

    private final Context appContext;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Queue<SpeechItem> assistantQueue = new ConcurrentLinkedQueue<>();
    private final Queue<SpeechItem> notificationQueue = new ConcurrentLinkedQueue<>();
    private final AtomicLong utteranceCounter = new AtomicLong(0L);
    private final AtomicLong commandSessionCounter = new AtomicLong(0L);
    private final AtomicLong wakeSessionCounter = new AtomicLong(0L);

    private volatile MicMode micMode = MicMode.IDLE;
    private volatile boolean commandMicBusy = false;
    private volatile boolean commandOwnedByBackgroundBubble = false;
    private volatile boolean wakeListenerPaused = false;
    private volatile boolean appInForeground = false;

    private SpeechRecognizer activeRecognizer;
    private Runnable activeWakeTimeoutRunnable;

    private TextToSpeech sharedTts;
    private volatile boolean ttsReady = false;
    private volatile boolean ttsInitializing = false;
    private volatile boolean nativeTtsSpeaking = false;
    private volatile boolean jsTtsSpeaking = false;
    private volatile TtsChannel activeTtsChannel = null;
    private volatile String activeUtteranceId = null;
    private volatile Runnable activeUtteranceOnFinished = null;
    private volatile boolean isReplayBatchActive = false;
    private volatile long lastTtsEndedAtMs = 0L;

    private Runnable activeTtsWatchdogRunnable;
    private Runnable jsTtsWatchdogRunnable;
    private AudioFocusRequest activeAudioFocusRequest;
    private PowerManager.WakeLock speechWakeLock;

    private AudioCoordinator(Context context) {
        this.appContext = context.getApplicationContext();
    }

    public static AudioCoordinator getInstance(Context context) {
        if (instance == null) {
            synchronized (AudioCoordinator.class) {
                if (instance == null) {
                    instance = new AudioCoordinator(context);
                }
            }
        }
        return instance;
    }

    // -------------------------------------------------------------------------
    // State Accessors & Lifecycle Hooks
    // -------------------------------------------------------------------------

    public MicMode getMicMode() {
        return micMode;
    }

    public boolean isCommandMicBusy() {
        return commandMicBusy || micMode == MicMode.COMMAND_LISTENING;
    }

    public boolean isNativeTtsSpeaking() {
        return nativeTtsSpeaking;
    }

    public boolean isJsTtsSpeaking() {
        return jsTtsSpeaking;
    }

    public boolean isAnyTtsSpeaking() {
        return nativeTtsSpeaking || jsTtsSpeaking;
    }

    public boolean isWakeListenerPaused() {
        return wakeListenerPaused;
    }

    public void setWakeListenerPaused(boolean paused) {
        this.wakeListenerPaused = paused;
        if (paused) {
            mainHandler.post(() -> {
                if (micMode == MicMode.WAKE_LISTENING) {
                    cancelWakeTimeoutOnMain();
                    destroyActiveRecognizerOnMain();
                    micMode = MicMode.IDLE;
                    scheduleDrainSpeechQueue();
                }
            });
        }
    }

    public boolean isAppInForeground() {
        return appInForeground;
    }

    public void setAppInForeground(boolean foreground) {
        this.appInForeground = foreground;
        if (!foreground) {
            // Stop foreground WebView command mic cleanly when backgrounded,
            // but NEVER interrupt an active FloatingBubbleService background command session or NotificationReaderService.
            if (!commandOwnedByBackgroundBubble) {
                stopCommandRecognition();
            }
            setJsTtsSpeaking(false);
        }
    }

    public boolean isBackgroundBubbleMicOwned() {
        return commandOwnedByBackgroundBubble && commandMicBusy;
    }

    public int getNotificationQueueSize() {
        return notificationQueue.size();
    }

    public int getAssistantQueueSize() {
        return assistantQueue.size();
    }

    public boolean isReplayBatchActive() {
        return isReplayBatchActive;
    }

    /**
     * Used by AiForegroundService's ambient noise-gate AudioRecord loop.
     * Suppresses wake mic while active command mic or ANY TTS (native/JS) is speaking
     * plus a short echo-cooldown window to prevent self-echo loops.
     */
    public boolean shouldSuppressWakeAudio() {
        if (wakeListenerPaused || commandMicBusy || micMode != MicMode.IDLE) {
            return true;
        }
        if (isAnyTtsSpeaking()) {
            return true;
        }
        long elapsedSinceTts = System.currentTimeMillis() - lastTtsEndedAtMs;
        return lastTtsEndedAtMs > 0L && elapsedSinceTts < POST_TTS_ECHO_COOLDOWN_MS;
    }

    /**
     * Synchronizes WebView SpeechSynthesis / HTMLAudio speaking state with native AudioCoordinator
     * so notification TTS waits politely until assistant WebView TTS finishes and wake mic won't echo.
     */
    public void setJsTtsSpeaking(boolean speaking) {
        mainHandler.post(() -> {
            if (jsTtsWatchdogRunnable != null) {
                mainHandler.removeCallbacks(jsTtsWatchdogRunnable);
                jsTtsWatchdogRunnable = null;
            }
            boolean changed = jsTtsSpeaking != speaking;
            jsTtsSpeaking = speaking;
            if (speaking) {
                if (nativeTtsSpeaking && activeTtsChannel == TtsChannel.NOTIFICATION) {
                    // Let active assistant voice take priority cleanly; keep remaining queued notifications intact
                    stopCurrentUtteranceOnlyOnMain();
                }
                jsTtsWatchdogRunnable = () -> {
                    if (jsTtsSpeaking) {
                        jsTtsSpeaking = false;
                        lastTtsEndedAtMs = System.currentTimeMillis();
                        scheduleDrainSpeechQueue();
                    }
                };
                mainHandler.postDelayed(jsTtsWatchdogRunnable, JS_TTS_WATCHDOG_MS);
            } else {
                lastTtsEndedAtMs = System.currentTimeMillis();
                if (changed) {
                    scheduleDrainSpeechQueue();
                }
            }
        });
    }

    // -------------------------------------------------------------------------
    // Unified TextToSpeech Engine & Priority/Notification Queue
    // -------------------------------------------------------------------------

    private void ensureTtsInitializedOnMain() {
        if (sharedTts != null && ttsReady) {
            return;
        }
        if (ttsInitializing) {
            return;
        }
        ttsInitializing = true;
        ttsReady = false;
        try {
            if (sharedTts != null) {
                try {
                    sharedTts.stop();
                    sharedTts.shutdown();
                } catch (Exception ignored) {
                }
            }
            sharedTts = new TextToSpeech(appContext, this);
        } catch (Exception e) {
            ttsInitializing = false;
            ttsReady = false;
            Log.e(TAG, "Failed to create TextToSpeech", e);
        }
    }

    @Override
    public void onInit(int status) {
        mainHandler.post(() -> {
            ttsInitializing = false;
            if (status == TextToSpeech.SUCCESS && sharedTts != null) {
                int res = sharedTts.setLanguage(new Locale("vi", "VN"));
                if (res == TextToSpeech.LANG_MISSING_DATA || res == TextToSpeech.LANG_NOT_SUPPORTED) {
                    res = sharedTts.setLanguage(Locale.getDefault());
                }
                ttsReady = res != TextToSpeech.LANG_MISSING_DATA && res != TextToSpeech.LANG_NOT_SUPPORTED;
                configureTtsEngineOnMain(sharedTts, TtsChannel.ASSISTANT);
                if (ttsReady) {
                    scheduleDrainSpeechQueue();
                }
            } else {
                ttsReady = false;
            }
        });
    }

    private float readEffectiveSpeechRate(TtsChannel channel) {
        SharedPreferences prefs = appContext.getSharedPreferences(NotificationReaderService.PREFS_NAME, Context.MODE_PRIVATE);
        String persona = prefs.getString(NotificationReaderService.KEY_TTS_PERSONA, "gentle_girl");
        float personaMultiplier = 1.0f;
        if ("stephen_chow".equals(persona)) {
            personaMultiplier = 1.06f;
        } else if ("kid_cheerful".equals(persona)) {
            personaMultiplier = 1.03f;
        }
        float userRate = prefs.getFloat(NotificationReaderService.KEY_TTS_SPEECH_RATE, 1.0f);
        userRate = Math.max(0.6f, Math.min(1.6f, userRate));
        boolean shareWithNotifications = prefs.getBoolean(NotificationReaderService.KEY_TTS_SHARE_RATE_NOTIF, true);
        float baseRate = (channel == TtsChannel.NOTIFICATION && !shareWithNotifications) ? 1.0f : userRate;
        return Math.max(0.6f, Math.min(1.8f, baseRate * personaMultiplier));
    }

    private static List<String> splitSpeechChunks(String rawText) {
        List<String> chunks = new ArrayList<>();
        if (rawText == null) return chunks;
        String normalized = rawText.replace("\r\n", "\n").replaceAll("[ \\t]+", " ").trim();
        if (normalized.isEmpty()) return chunks;

        int engineMax = 3900;
        try {
            int sysMax = TextToSpeech.getMaxSpeechInputLength();
            if (sysMax > 400) {
                engineMax = sysMax - 80;
            }
        } catch (Exception ignored) {
        }
        // Keep chunks compact (~320 chars) so TTS starts fast, breathes naturally, and never stalls on long messages.
        final int maxLen = Math.min(320, engineMax);
        if (normalized.length() <= maxLen) {
            chunks.add(normalized);
            return chunks;
        }

        int cursor = 0;
        final int total = normalized.length();
        while (cursor < total) {
            while (cursor < total && Character.isWhitespace(normalized.charAt(cursor))) {
                cursor++;
            }
            if (cursor >= total) break;

            int remaining = total - cursor;
            if (remaining <= maxLen) {
                String tail = normalized.substring(cursor).trim();
                if (!tail.isEmpty()) chunks.add(tail);
                break;
            }

            int end = cursor + maxLen;
            int splitAt = -1;
            int minPreferred = cursor + (maxLen / 3);

            // 1. Prefer newline or sentence boundary (. ! ? … ;)
            for (int i = end; i >= minPreferred; i--) {
                char c = normalized.charAt(i - 1);
                if (c == '\n' || c == '.' || c == '!' || c == '?' || c == '…' || c == ';') {
                    splitAt = i;
                    break;
                }
            }
            // 2. Fallback to clause boundary (, :)
            if (splitAt == -1) {
                for (int i = end; i >= minPreferred; i--) {
                    char c = normalized.charAt(i - 1);
                    if (c == ',' || c == ':') {
                        splitAt = i;
                        break;
                    }
                }
            }
            // 3. Fallback to word whitespace so no word is chopped in half
            if (splitAt == -1) {
                for (int i = end; i > cursor; i--) {
                    if (Character.isWhitespace(normalized.charAt(i - 1))) {
                        splitAt = i;
                        break;
                    }
                }
            }
            // 4. Hard cap only for a single unbroken token > maxLen (e.g. URL/hash)
            if (splitAt == -1 || splitAt <= cursor) {
                splitAt = end;
            }

            String piece = normalized.substring(cursor, splitAt).trim();
            if (!piece.isEmpty()) {
                chunks.add(piece);
            }
            cursor = splitAt;
        }
        return chunks;
    }

    private boolean isPhoneCallInProgress() {
        try {
            AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return false;
            int mode = am.getMode();
            return mode == AudioManager.MODE_RINGTONE
                || mode == AudioManager.MODE_IN_CALL
                || mode == AudioManager.MODE_IN_COMMUNICATION;
        } catch (Exception ignored) {
            return false;
        }
    }

    private void configureTtsEngineOnMain(TextToSpeech engine, TtsChannel channel) {
        if (engine == null) return;
        try {
            AudioAttributes attrs = new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                .build();
            engine.setAudioAttributes(attrs);
        } catch (Exception ignored) {
        }

        SharedPreferences prefs = appContext.getSharedPreferences(NotificationReaderService.PREFS_NAME, Context.MODE_PRIVATE);
        String persona = prefs.getString(NotificationReaderService.KEY_TTS_PERSONA, "gentle_girl");
        float pitch = 1.08f;
        if ("northern_standard".equals(persona)) {
            pitch = 1.0f;
        } else if ("deep_male".equals(persona)) {
            pitch = 0.85f;
        } else if ("stephen_chow".equals(persona)) {
            pitch = 1.18f;
        } else if ("kid_cheerful".equals(persona)) {
            pitch = 1.35f;
        }
        float effectiveRate = readEffectiveSpeechRate(channel);
        try {
            engine.setPitch(pitch);
            engine.setSpeechRate(effectiveRate);
        } catch (Exception ignored) {
        }

        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override
            public void onStart(String utteranceId) {
                if (utteranceId != null && utteranceId.equals(activeUtteranceId)) {
                    nativeTtsSpeaking = true;
                }
            }

            @Override
            public void onDone(String utteranceId) {
                mainHandler.post(() -> {
                    if (utteranceId != null && utteranceId.equals(activeUtteranceId)) {
                        finishActiveUtteranceOnMain();
                    }
                });
            }

            @Override
            @Deprecated
            public void onError(String utteranceId) {
                onError(utteranceId, TextToSpeech.ERROR);
            }

            @Override
            public void onError(String utteranceId, int errorCode) {
                mainHandler.post(() -> {
                    if (utteranceId == null || utteranceId.equals(activeUtteranceId)) {
                        try {
                            engine.stop();
                        } catch (Exception ignored) {
                        }
                        finishActiveUtteranceOnMain();
                    }
                });
            }

            @Override
            public void onStop(String utteranceId, boolean interrupted) {
                // Handled explicitly when stopping intentionally
            }
        });
    }

    private void finishActiveUtteranceOnMain() {
        clearTtsWatchdogOnMain();
        TtsChannel endedChannel = activeTtsChannel;
        Runnable doneCb = activeUtteranceOnFinished;
        activeUtteranceId = null;
        activeUtteranceOnFinished = null;
        nativeTtsSpeaking = false;
        activeTtsChannel = null;
        lastTtsEndedAtMs = System.currentTimeMillis();

        if (doneCb != null) {
            try {
                doneCb.run();
            } catch (Exception ignored) {
            }
        }
        if (endedChannel == TtsChannel.ASSISTANT) {
            FloatingBubbleService.onNativeAssistantTtsStateChanged(false, "");
        }

        if (assistantQueue.isEmpty() && notificationQueue.isEmpty()) {
            isReplayBatchActive = false;
            abandonAudioFocus();
            releaseSpeechWakeLock();
        } else {
            scheduleDrainSpeechQueue();
        }
    }

    private void stopCurrentUtteranceOnlyOnMain() {
        clearTtsWatchdogOnMain();
        Runnable doneCb = activeUtteranceOnFinished;
        activeUtteranceId = null;
        activeUtteranceOnFinished = null;
        nativeTtsSpeaking = false;
        activeTtsChannel = null;
        if (sharedTts != null) {
            try {
                sharedTts.stop();
            } catch (Exception ignored) {
            }
        }
        if (doneCb != null) {
            try {
                doneCb.run();
            } catch (Exception ignored) {
            }
        }
        lastTtsEndedAtMs = System.currentTimeMillis();
    }

    public void stopAllTts() {
        mainHandler.post(() -> {
            assistantQueue.clear();
            notificationQueue.clear();
            isReplayBatchActive = false;
            stopCurrentUtteranceOnlyOnMain();
            abandonAudioFocus();
            releaseSpeechWakeLock();
        });
    }

    public void stopNotificationTtsOnly() {
        mainHandler.post(() -> {
            notificationQueue.clear();
            isReplayBatchActive = false;
            if (nativeTtsSpeaking && activeTtsChannel == TtsChannel.NOTIFICATION) {
                stopCurrentUtteranceOnlyOnMain();
                if (assistantQueue.isEmpty()) {
                    abandonAudioFocus();
                    releaseSpeechWakeLock();
                } else {
                    scheduleDrainSpeechQueue();
                }
            }
        });
    }

    public void enqueueAssistantSpeech(String text, boolean interruptCurrent) {
        enqueueAssistantSpeech(text, interruptCurrent, null);
    }

    public void enqueueAssistantSpeech(String text, boolean interruptCurrent, Runnable onFinished) {
        if (text == null || text.trim().isEmpty()) {
            if (onFinished != null) mainHandler.post(onFinished);
            return;
        }
        final String cleanText = text.trim();
        mainHandler.post(() -> {
            if (interruptCurrent) {
                assistantQueue.clear();
                if (nativeTtsSpeaking) {
                    stopCurrentUtteranceOnlyOnMain();
                }
            }
            float vol01 = readConfiguredVolume01();
            List<String> chunks = splitSpeechChunks(cleanText);
            for (int i = 0; i < chunks.size(); i++) {
                Runnable cb = (i == chunks.size() - 1) ? onFinished : null;
                assistantQueue.offer(new SpeechItem(TtsChannel.ASSISTANT, chunks.get(i), vol01, cb));
            }
            scheduleDrainSpeechQueue();
        });
    }

    public void enqueueNotificationSpeech(String text, boolean interruptReplayBatch) {
        if (text == null || text.trim().isEmpty()) return;
        final String cleanText = text.trim();
        mainHandler.post(() -> {
            if (interruptReplayBatch && isReplayBatchActive) {
                notificationQueue.clear();
                isReplayBatchActive = false;
                if (nativeTtsSpeaking && activeTtsChannel == TtsChannel.NOTIFICATION) {
                    stopCurrentUtteranceOnlyOnMain();
                }
            }
            float vol01 = readConfiguredVolume01();
            List<String> chunks = splitSpeechChunks(cleanText);
            for (String chunk : chunks) {
                notificationQueue.offer(new SpeechItem(TtsChannel.NOTIFICATION, chunk, vol01));
            }
            // Do NOT stop command MicMode or SpeechRecognizer when notification arrives!
            // If mic is currently busy, chunks wait sequentially in notificationQueue and speak completely when mic ends.
            scheduleDrainSpeechQueue();
        });
    }

    public void replayNotificationBatchTenTimes(String text) {
        if (text == null || text.trim().isEmpty()) return;
        final String cleanText = text.trim();
        mainHandler.post(() -> {
            notificationQueue.clear();
            isReplayBatchActive = true;
            if (nativeTtsSpeaking && activeTtsChannel == TtsChannel.NOTIFICATION) {
                stopCurrentUtteranceOnlyOnMain();
            }
            float vol01 = readConfiguredVolume01();
            List<String> chunks = splitSpeechChunks(cleanText);
            for (int i = 0; i < 10; i++) {
                for (String chunk : chunks) {
                    notificationQueue.offer(new SpeechItem(TtsChannel.NOTIFICATION, chunk, vol01));
                }
            }
            scheduleDrainSpeechQueue();
        });
    }

    public void scheduleDrainSpeechQueue() {
        mainHandler.post(this::drainSpeechQueueOnMain);
    }

    private void drainSpeechQueueOnMain() {
        if (nativeTtsSpeaking || jsTtsSpeaking) {
            return;
        }
        // Do not start TTS output while user command mic is actively recording/listening
        if (commandMicBusy || micMode == MicMode.COMMAND_LISTENING) {
            return;
        }
        // Do not talk over an active ringtone or phone call; retry briefly until call ends.
        if (isPhoneCallInProgress()) {
            if (!assistantQueue.isEmpty() || !notificationQueue.isEmpty()) {
                mainHandler.postDelayed(this::scheduleDrainSpeechQueue, 1500L);
            }
            return;
        }

        SpeechItem next = assistantQueue.poll();
        if (next == null) {
            // Wait if wake recognizer window (brief ~5s window) is actively listening so TTS doesn't collide
            if (micMode == MicMode.WAKE_LISTENING) {
                return;
            }
            next = notificationQueue.poll();
        }

        if (next == null) {
            isReplayBatchActive = false;
            abandonAudioFocus();
            releaseSpeechWakeLock();
            return;
        }

        if (sharedTts == null || !ttsReady) {
            requeueFront(next);
            ensureTtsInitializedOnMain();
            return;
        }

        speakItemOnMain(next);
    }

    private void requeueFront(SpeechItem item) {
        Queue<SpeechItem> target = item.channel == TtsChannel.ASSISTANT ? assistantQueue : notificationQueue;
        Queue<SpeechItem> temp = new ConcurrentLinkedQueue<>();
        temp.offer(item);
        temp.addAll(target);
        target.clear();
        target.addAll(temp);
    }

    private void speakItemOnMain(SpeechItem item) {
        clearTtsWatchdogOnMain();
        requestSpeechAudioFocus();
        configureTtsEngineOnMain(sharedTts, item.channel);
        acquireSpeechWakeLock();

        try {
            sharedTts.stop();
        } catch (Exception ignored) {
        }

        String uttId = (item.channel == TtsChannel.ASSISTANT ? "vl_ai_" : "vl_notif_")
            + utteranceCounter.incrementAndGet()
            + "_"
            + System.currentTimeMillis();
        activeUtteranceId = uttId;
        activeUtteranceOnFinished = item.onFinished;
        activeTtsChannel = item.channel;
        nativeTtsSpeaking = true;

        if (item.channel == TtsChannel.ASSISTANT) {
            FloatingBubbleService.onNativeAssistantTtsStateChanged(true, item.text);
        }

        Bundle params = new Bundle();
        params.putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, item.volume01);
        params.putString(TextToSpeech.Engine.KEY_PARAM_UTTERANCE_ID, uttId);

        int result = TextToSpeech.ERROR;
        try {
            result = sharedTts.speak(item.text, TextToSpeech.QUEUE_FLUSH, params, uttId);
        } catch (Exception e) {
            Log.e(TAG, "sharedTts.speak exception", e);
        }

        if (result != TextToSpeech.SUCCESS) {
            activeUtteranceId = null;
            activeUtteranceOnFinished = null;
            nativeTtsSpeaking = false;
            activeTtsChannel = null;
            ttsReady = false;
            ttsInitializing = false;
            ensureTtsInitializedOnMain();
            requeueFront(item);
            mainHandler.postDelayed(this::scheduleDrainSpeechQueue, 450L);
            return;
        }

        float effectiveRate = readEffectiveSpeechRate(item.channel);
        long estimatedMs = (long) ((item.text.length() * 145.0) / Math.max(0.6f, effectiveRate)) + 6000L;
        long timeoutMs = Math.max(12000L, Math.min(48000L, estimatedMs));
        activeTtsWatchdogRunnable = () -> {
            if (uttId.equals(activeUtteranceId) && nativeTtsSpeaking) {
                Log.w(TAG, "TTS utterance watchdog triggered for " + uttId);
                try {
                    if (sharedTts != null) sharedTts.stop();
                } catch (Exception ignored) {
                }
                finishActiveUtteranceOnMain();
            }
        };
        mainHandler.postDelayed(activeTtsWatchdogRunnable, timeoutMs);
    }

    private float readConfiguredVolume01() {
        try {
            SharedPreferences prefs = appContext.getSharedPreferences(NotificationReaderService.PREFS_NAME, Context.MODE_PRIVATE);
            int volPct = prefs.getInt(NotificationReaderService.KEY_TTS_VOLUME, 90);
            return Math.max(0.15f, Math.min(1.0f, volPct / 100f));
        } catch (Exception ignored) {
            return 0.9f;
        }
    }

    private void clearTtsWatchdogOnMain() {
        if (activeTtsWatchdogRunnable != null) {
            mainHandler.removeCallbacks(activeTtsWatchdogRunnable);
            activeTtsWatchdogRunnable = null;
        }
    }

    private void requestSpeechAudioFocus() {
        try {
            AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                if (activeAudioFocusRequest == null) {
                    AudioAttributes attrs = new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build();
                    activeAudioFocusRequest = new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
                        .setAudioAttributes(attrs)
                        .setAcceptsDelayedFocusGain(false)
                        .setWillPauseWhenDucked(false)
                        .build();
                }
                am.requestAudioFocus(activeAudioFocusRequest);
            } else {
                am.requestAudioFocus(null, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK);
            }
        } catch (Exception ignored) {
        }
    }

    private void abandonAudioFocus() {
        try {
            AudioManager am = (AudioManager) appContext.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) return;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && activeAudioFocusRequest != null) {
                am.abandonAudioFocusRequest(activeAudioFocusRequest);
            }
        } catch (Exception ignored) {
        }
    }

    private void acquireSpeechWakeLock() {
        try {
            if (speechWakeLock == null) {
                PowerManager pm = (PowerManager) appContext.getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    speechWakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ViLuongAI::CoordinatorTtsLock");
                }
            }
            if (speechWakeLock != null) {
                speechWakeLock.acquire(20000L);
            }
        } catch (Exception ignored) {
        }
    }

    private void releaseSpeechWakeLock() {
        if (speechWakeLock != null) {
            try {
                if (speechWakeLock.isHeld()) {
                    speechWakeLock.release();
                }
            } catch (Exception ignored) {
            }
        }
    }

    // -------------------------------------------------------------------------
    // Unified Single-Instance SpeechRecognizer (Wake Word & Active Command)
    // -------------------------------------------------------------------------

    public void startCommandRecognition(CommandSpeechCallback callback) {
        startCommandRecognitionInternal(callback, false);
    }

    public void startBackgroundCommandRecognition(CommandSpeechCallback callback) {
        startCommandRecognitionInternal(callback, true);
    }

    private void startCommandRecognitionInternal(CommandSpeechCallback callback, boolean ownedByBackgroundBubble) {
        mainHandler.post(() -> {
            if (appContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                if (callback != null) callback.onError(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS);
                return;
            }
            if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
                if (callback != null) callback.onError(SpeechRecognizer.ERROR_CLIENT);
                return;
            }

            // User actively pressed Mic or triggered wake session:
            // Stop wake recognizer cleanly and pause notification TTS (barge-in), preserving unread queue.
            cancelWakeTimeoutOnMain();
            wakeSessionCounter.incrementAndGet();
            if (nativeTtsSpeaking) {
                stopCurrentUtteranceOnlyOnMain();
            }

            // Duck background music/video in other apps while assistant listens
            requestSpeechAudioFocus();

            commandMicBusy = true;
            commandOwnedByBackgroundBubble = ownedByBackgroundBubble;
            micMode = MicMode.COMMAND_LISTENING;
            final long sessionId = commandSessionCounter.incrementAndGet();

            destroyActiveRecognizerOnMain();

            try {
                activeRecognizer = createPlatformSpeechRecognizerOnMain();
                activeRecognizer.setRecognitionListener(new RecognitionListener() {
                    private boolean terminated = false;

                    private boolean isStale() {
                        return terminated || commandSessionCounter.get() != sessionId;
                    }

                    @Override
                    public void onReadyForSpeech(Bundle params) {
                        if (!isStale() && callback != null) {
                            callback.onReady();
                        }
                    }

                    @Override
                    public void onBeginningOfSpeech() {
                        if (!isStale() && callback != null) {
                            callback.onBeginningOfSpeech();
                        }
                    }

                    @Override
                    public void onRmsChanged(float rmsdB) {
                        if (!isStale() && callback != null) {
                            callback.onRmsChanged(rmsdB);
                        }
                    }

                    @Override
                    public void onBufferReceived(byte[] buffer) {}

                    @Override
                    public void onEndOfSpeech() {}

                    @Override
                    public void onError(int error) {
                        if (isStale()) return;
                        terminated = true;
                        destroyActiveRecognizerOnMain();
                        commandMicBusy = false;
                        commandOwnedByBackgroundBubble = false;
                        micMode = MicMode.IDLE;
                        if (callback != null) {
                            callback.onError(error);
                        }
                        if (!nativeTtsSpeaking && assistantQueue.isEmpty() && notificationQueue.isEmpty()) {
                            abandonAudioFocus();
                        }
                        scheduleDrainSpeechQueue();
                    }

                    @Override
                    public void onResults(Bundle results) {
                        if (isStale()) return;
                        terminated = true;
                        destroyActiveRecognizerOnMain();
                        commandMicBusy = false;
                        commandOwnedByBackgroundBubble = false;
                        micMode = MicMode.IDLE;
                        ArrayList<String> matches = results != null
                            ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        String text = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
                        if (callback != null) {
                            callback.onResult(text);
                            callback.onEnded();
                        }
                        if (!nativeTtsSpeaking && assistantQueue.isEmpty() && notificationQueue.isEmpty()) {
                            abandonAudioFocus();
                        }
                        scheduleDrainSpeechQueue();
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        if (isStale() || callback == null) return;
                        ArrayList<String> matches = partialResults != null
                            ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        if (matches != null && !matches.isEmpty()) {
                            callback.onPartial(matches.get(0));
                        }
                    }

                    @Override
                    public void onEvent(int eventType, Bundle params) {}
                });

                Intent recIntent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                recIntent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, appContext.getPackageName());
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN");
                recIntent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                recIntent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                recIntent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, 1800L);
                recIntent.putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, 1500L);
                activeRecognizer.startListening(recIntent);
            } catch (Exception e) {
                destroyActiveRecognizerOnMain();
                commandMicBusy = false;
                commandOwnedByBackgroundBubble = false;
                micMode = MicMode.IDLE;
                abandonAudioFocus();
                if (callback != null) {
                    callback.onError(SpeechRecognizer.ERROR_CLIENT);
                }
                scheduleDrainSpeechQueue();
            }
        });
    }

    public void stopCommandRecognition() {
        stopCommandRecognitionInternal(false);
    }

    public void stopBackgroundCommandRecognition() {
        stopCommandRecognitionInternal(true);
    }

    private void stopCommandRecognitionInternal(boolean onlyIfBackgroundBubble) {
        mainHandler.post(() -> {
            if (onlyIfBackgroundBubble && !commandOwnedByBackgroundBubble) {
                return;
            }
            commandSessionCounter.incrementAndGet();
            boolean wasCommand = commandMicBusy || micMode == MicMode.COMMAND_LISTENING;
            commandMicBusy = false;
            commandOwnedByBackgroundBubble = false;
            if (micMode == MicMode.COMMAND_LISTENING) {
                destroyActiveRecognizerOnMain();
                micMode = MicMode.IDLE;
            }
            if (wasCommand) {
                if (!nativeTtsSpeaking && assistantQueue.isEmpty() && notificationQueue.isEmpty()) {
                    abandonAudioFocus();
                }
                scheduleDrainSpeechQueue();
            }
        });
    }

    public void startWakeRecognitionWindow(long timeoutMs, WakeWordCallback callback) {
        mainHandler.post(() -> {
            if (shouldSuppressWakeAudio()
                || !AiForegroundService.lockScreenAssistantEnabled
                || appContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED
                || !SpeechRecognizer.isRecognitionAvailable(appContext)) {
                if (callback != null) callback.onFinishedWithoutWake();
                return;
            }

            micMode = MicMode.WAKE_LISTENING;
            final long wakeId = wakeSessionCounter.incrementAndGet();
            final boolean[] finished = new boolean[]{false};

            cancelWakeTimeoutOnMain();
            activeWakeTimeoutRunnable = () -> {
                if (!finished[0] && wakeSessionCounter.get() == wakeId) {
                    finished[0] = true;
                    destroyActiveRecognizerOnMain();
                    micMode = MicMode.IDLE;
                    if (callback != null) callback.onFinishedWithoutWake();
                    scheduleDrainSpeechQueue();
                }
            };

            destroyActiveRecognizerOnMain();

            try {
                activeRecognizer = createPlatformSpeechRecognizerOnMain();
                activeRecognizer.setRecognitionListener(new RecognitionListener() {
                    private void checkCandidate(String text, boolean isFinal) {
                        if (finished[0] || wakeSessionCounter.get() != wakeId || text == null || text.trim().isEmpty()) {
                            return;
                        }
                        if (AiForegroundService.isExactWakeWord(text)) {
                            String remainder = AiForegroundService.extractAfterWakeWord(text);
                            if (AiForegroundService.isEndConversationCommand(remainder)) {
                                return;
                            }
                            finished[0] = true;
                            cancelWakeTimeoutOnMain();
                            destroyActiveRecognizerOnMain();
                            micMode = MicMode.IDLE;
                            if (callback != null) callback.onWakeConfirmed(text, remainder);
                        } else if (isFinal) {
                            finished[0] = true;
                            cancelWakeTimeoutOnMain();
                            destroyActiveRecognizerOnMain();
                            micMode = MicMode.IDLE;
                            if (callback != null) callback.onFinishedWithoutWake();
                            scheduleDrainSpeechQueue();
                        }
                    }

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
                    public void onError(int error) {
                        if (!finished[0] && wakeSessionCounter.get() == wakeId) {
                            finished[0] = true;
                            cancelWakeTimeoutOnMain();
                            destroyActiveRecognizerOnMain();
                            micMode = MicMode.IDLE;
                            if (callback != null) callback.onFinishedWithoutWake();
                            scheduleDrainSpeechQueue();
                        }
                    }

                    @Override
                    public void onResults(Bundle results) {
                        ArrayList<String> matches = results != null
                            ? results.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        String text = (matches != null && !matches.isEmpty()) ? matches.get(0) : "";
                        checkCandidate(text, true);
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        ArrayList<String> matches = partialResults != null
                            ? partialResults.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                            : null;
                        if (matches != null && !matches.isEmpty()) {
                            checkCandidate(matches.get(0), false);
                        }
                    }

                    @Override
                    public void onEvent(int eventType, Bundle params) {}
                });

                Intent recIntent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                recIntent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, appContext.getPackageName());
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN");
                recIntent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
                recIntent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                activeRecognizer.startListening(recIntent);
                mainHandler.postDelayed(activeWakeTimeoutRunnable, timeoutMs);
            } catch (Exception e) {
                finished[0] = true;
                cancelWakeTimeoutOnMain();
                destroyActiveRecognizerOnMain();
                micMode = MicMode.IDLE;
                if (callback != null) callback.onFinishedWithoutWake();
                scheduleDrainSpeechQueue();
            }
        });
    }

    public void startSystemRecognitionBridge(Intent recognizerIntent, RecognitionListener delegateListener) {
        mainHandler.post(() -> {
            if (appContext.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                if (delegateListener != null) delegateListener.onError(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS);
                return;
            }
            if (!SpeechRecognizer.isRecognitionAvailable(appContext)) {
                if (delegateListener != null) delegateListener.onError(SpeechRecognizer.ERROR_CLIENT);
                return;
            }

            cancelWakeTimeoutOnMain();
            if (nativeTtsSpeaking) {
                stopCurrentUtteranceOnlyOnMain();
            }

            commandMicBusy = true;
            micMode = MicMode.COMMAND_LISTENING;
            final long sessionId = commandSessionCounter.incrementAndGet();
            destroyActiveRecognizerOnMain();

            try {
                activeRecognizer = createPlatformSpeechRecognizerOnMain();
                activeRecognizer.setRecognitionListener(new RecognitionListener() {
                    private boolean terminated = false;

                    private boolean isStale() {
                        return terminated || commandSessionCounter.get() != sessionId;
                    }

                    @Override
                    public void onReadyForSpeech(Bundle params) {
                        if (!isStale() && delegateListener != null) delegateListener.onReadyForSpeech(params);
                    }

                    @Override
                    public void onBeginningOfSpeech() {
                        if (!isStale() && delegateListener != null) delegateListener.onBeginningOfSpeech();
                    }

                    @Override
                    public void onRmsChanged(float rmsdB) {
                        if (!isStale() && delegateListener != null) delegateListener.onRmsChanged(rmsdB);
                    }

                    @Override
                    public void onBufferReceived(byte[] buffer) {
                        if (!isStale() && delegateListener != null) delegateListener.onBufferReceived(buffer);
                    }

                    @Override
                    public void onEndOfSpeech() {
                        if (!isStale() && delegateListener != null) delegateListener.onEndOfSpeech();
                    }

                    @Override
                    public void onError(int error) {
                        if (isStale()) return;
                        terminated = true;
                        destroyActiveRecognizerOnMain();
                        commandMicBusy = false;
                        micMode = MicMode.IDLE;
                        if (delegateListener != null) delegateListener.onError(error);
                        scheduleDrainSpeechQueue();
                    }

                    @Override
                    public void onResults(Bundle results) {
                        if (isStale()) return;
                        terminated = true;
                        destroyActiveRecognizerOnMain();
                        commandMicBusy = false;
                        micMode = MicMode.IDLE;
                        if (delegateListener != null) delegateListener.onResults(results);
                        scheduleDrainSpeechQueue();
                    }

                    @Override
                    public void onPartialResults(Bundle partialResults) {
                        if (!isStale() && delegateListener != null) delegateListener.onPartialResults(partialResults);
                    }

                    @Override
                    public void onEvent(int eventType, Bundle params) {
                        if (!isStale() && delegateListener != null) delegateListener.onEvent(eventType, params);
                    }
                });

                Intent recIntent = recognizerIntent != null
                    ? new Intent(recognizerIntent)
                    : new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                if (!recIntent.hasExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL)) {
                    recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                }
                if (!recIntent.hasExtra(RecognizerIntent.EXTRA_LANGUAGE)) {
                    recIntent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "vi-VN");
                }
                activeRecognizer.startListening(recIntent);
            } catch (Exception e) {
                destroyActiveRecognizerOnMain();
                commandMicBusy = false;
                micMode = MicMode.IDLE;
                if (delegateListener != null) delegateListener.onError(SpeechRecognizer.ERROR_CLIENT);
                scheduleDrainSpeechQueue();
            }
        });
    }

    /**
     * Resolves an external system RecognitionService component so this app NEVER binds
     * to its own ViLuongRecognitionService when selected as the Android Default Assistant.
     */
    private SpeechRecognizer createPlatformSpeechRecognizerOnMain() {
        try {
            PackageManager pm = appContext.getPackageManager();
            List<ResolveInfo> services = pm.queryIntentServices(
                new Intent(RecognitionService.SERVICE_INTERFACE),
                0
            );
            String myPkg = appContext.getPackageName();
            ComponentName googleFallback = null;
            ComponentName firstExternal = null;

            if (services != null) {
                for (ResolveInfo info : services) {
                    if (info == null || info.serviceInfo == null) continue;
                    String pkg = info.serviceInfo.packageName;
                    String name = info.serviceInfo.name;
                    if (pkg == null || name == null || pkg.equals(myPkg)) {
                        continue;
                    }
                    ComponentName candidate = new ComponentName(pkg, name);
                    if (firstExternal == null) {
                        firstExternal = candidate;
                    }
                    if ("com.google.android.tts".equals(pkg)
                        || "com.google.android.googlequicksearchbox".equals(pkg)
                        || "com.google.android.as".equals(pkg)) {
                        googleFallback = candidate;
                        break;
                    }
                }
            }
            ComponentName chosen = googleFallback != null ? googleFallback : firstExternal;
            if (chosen != null) {
                return SpeechRecognizer.createSpeechRecognizer(appContext, chosen);
            }
        } catch (Exception ignored) {
        }
        return SpeechRecognizer.createSpeechRecognizer(appContext);
    }

    private void cancelWakeTimeoutOnMain() {
        if (activeWakeTimeoutRunnable != null) {
            mainHandler.removeCallbacks(activeWakeTimeoutRunnable);
            activeWakeTimeoutRunnable = null;
        }
    }

    private void destroyActiveRecognizerOnMain() {
        if (activeRecognizer != null) {
            try {
                activeRecognizer.cancel();
            } catch (Exception ignored) {
            }
            try {
                activeRecognizer.destroy();
            } catch (Exception ignored) {
            }
            activeRecognizer = null;
        }
    }
}
