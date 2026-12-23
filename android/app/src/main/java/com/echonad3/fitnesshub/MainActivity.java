package com.echonad3.fitnesshub;

import android.graphics.Color;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.appcompat.app.AlertDialog;

import androidx.core.view.WindowCompat;
import androidx.core.splashscreen.SplashScreen;

import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private volatile boolean keepLaunchSplash = true;
    private final Handler main = new Handler(Looper.getMainLooper());
    private AlertDialog startupError;
    private final Runnable startupTimeout = () -> {
        if (isFinishing() || isDestroyed()) return;
        keepLaunchSplash = false;
        // Hide WebView's technical network error while the user is offline.
        getBridge().getWebView().setAlpha(0f);
        startupError = new AlertDialog.Builder(this, androidx.appcompat.R.style.Theme_AppCompat_Dialog_Alert)
                .setTitle("Fitness Hub couldn’t open")
                .setMessage("The first download needs internet. Check your connection and retry. If it keeps failing, update Android System WebView and Chrome.")
                .setPositiveButton("Retry", (dialog, button) -> retryStartup())
                .setNegativeButton("Close", (dialog, button) -> finish())
                .setCancelable(false)
                .show();
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Install exactly once, before the Activity creates its first frame. Installing again from
        // a late-loading plugin can make Android rebuild/composite the icon during launch.
        SplashScreen launchSplash = SplashScreen.installSplashScreen(this);
        registerPlugin(RestAlarmPlugin.class);
        registerPlugin(AppHapticsPlugin.class);
        registerPlugin(AppUpdaterPlugin.class);
        registerPlugin(BackupFilesPlugin.class);
        registerPlugin(LaunchScreenPlugin.class);
        super.onCreate(savedInstanceState);
        LegacyWorkerClient.install(getBridge());

        main.postDelayed(startupTimeout, 15000);
        launchSplash.setKeepOnScreenCondition(() -> keepLaunchSplash);
        // The UI uses the same background, so remove the launch window directly instead of fading a
        // rasterized copy of it for the final 150 ms.
        launchSplash.setOnExitAnimationListener(splashScreenView -> splashScreenView.remove());

        // Draw edge-to-edge: let the WebView extend behind the status and navigation bars,
        // and make those bars transparent. The web layer pads its content using the CSS
        // env(safe-area-inset-*) values (viewport-fit=cover) so nothing is hidden underneath.
        WindowCompat.setDecorFitsSystemWindows(getWindow(), false);
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
    }

    private void retryStartup() {
        startupError = null;
        main.removeCallbacks(startupTimeout);
        main.postDelayed(startupTimeout, 15000);
        // Keep the original origin, including its IndexedDB and service worker.
        getBridge().getWebView().loadUrl(getBridge().getAppUrl());
    }

    void hideLaunchSplash() {
        runOnUiThread(() -> {
            main.removeCallbacks(startupTimeout);
            keepLaunchSplash = false;
            getBridge().getWebView().setAlpha(1f);
            if (startupError != null) startupError.dismiss();
            startupError = null;
        });
    }

    @Override
    public void onDestroy() {
        main.removeCallbacks(startupTimeout);
        if (startupError != null) startupError.dismiss();
        super.onDestroy();
    }
}
