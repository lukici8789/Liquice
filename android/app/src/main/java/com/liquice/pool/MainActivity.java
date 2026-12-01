package com.liquice.pool;

import android.annotation.TargetApi;
import android.app.AlertDialog;
import android.content.Intent;
import android.os.Build;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import com.getcapacitor.WebViewListener;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

public class MainActivity extends BridgeActivity {
    private static final long MAIN_FRAME_RETRY_DELAY_MS = 1_000L;
    private boolean recoveryDialogShown = false;
    private boolean rendererGone = false;
    private boolean recoveryRetryPending = false;
    private int mainFrameRetryCount = 0;
    private final Runnable mainFrameRetry = () -> {
        recoveryRetryPending = false;
        if (recoveryDialogShown || isFinishing() || isDestroyed() || getBridge() == null) {
            LiquiceLog.warn(
                "Skipped WebView main-frame retry because recovery is already active or the Activity is unavailable."
            );
            return;
        }
        LiquiceLog.info("Retrying WebView main-frame load after a transient failure.");
        getBridge().getWebView().reload();
    };

    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        LiquiceLog.initialize(this);
        LiquiceLog.info("MainActivity onCreate");
        registerPlugin(LiquiceOverlayPlugin.class);
        super.onCreate(savedInstanceState);
        getBridge().getWebView().setWebChromeClient(new LiquiceWebChromeClient(getBridge()));
        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @TargetApi(Build.VERSION_CODES.M)
            @Override
            public void onReceivedError(WebView webView, WebResourceRequest request, WebResourceError error) {
                boolean isMainFrame = request.isForMainFrame();
                LiquiceLog.error(
                    "WebView resource load failed: url=" + request.getUrl()
                        + ", errorCode=" + error.getErrorCode()
                        + ", description=" + error.getDescription()
                        + ", isForMainFrame=" + isMainFrame
                );
                if (isMainFrame) {
                    scheduleMainFrameRecovery("The main application document failed to load.");
                }
                super.onReceivedError(webView, request, error);
            }

            @TargetApi(Build.VERSION_CODES.M)
            @Override
            public void onReceivedHttpError(
                WebView webView,
                WebResourceRequest request,
                WebResourceResponse response
            ) {
                boolean isMainFrame = request.isForMainFrame();
                LiquiceLog.error(
                    "WebView HTTP error: url=" + request.getUrl()
                        + ", statusCode=" + response.getStatusCode()
                        + ", reason=" + response.getReasonPhrase()
                        + ", isForMainFrame=" + isMainFrame
                );
                if (isMainFrame) {
                    scheduleMainFrameRecovery(
                        "The main application document returned HTTP " + response.getStatusCode() + "."
                    );
                }
                super.onReceivedHttpError(webView, request, response);
            }

            @SuppressWarnings("deprecation")
            @Override
            public void onReceivedError(WebView webView, int errorCode, String description, String failingUrl) {
                boolean isMainFrame = failingUrl != null && failingUrl.equals(webView.getUrl());
                LiquiceLog.error(
                    "WebView legacy resource load failed: url=" + failingUrl
                        + ", errorCode=" + errorCode
                        + ", description=" + description
                        + ", isForMainFrame=" + isMainFrame + " (inferred from failingUrl on legacy callback)"
                );
                if (isMainFrame) {
                    scheduleMainFrameRecovery("The main application document failed to load.");
                }
                super.onReceivedError(webView, errorCode, description, failingUrl);
            }
        });
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                LiquiceLog.info("WebView loading started: " + webView.getUrl());
            }

            @Override
            public void onPageLoaded(WebView webView) {
                LiquiceLog.info("WebView loading completed: " + webView.getUrl());
            }

            @TargetApi(Build.VERSION_CODES.O)
            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                LiquiceLog.error(
                    "WebView renderer exited; crashed=" + detail.didCrash()
                        + ", priority=" + detail.rendererPriorityAtExit()
                );
                rendererGone = true;
                runOnUiThread(() ->
                    showWebViewRecoveryDialog("The WebView renderer stopped unexpectedly.")
                );
                return true;
            }
        });
        applyImmersiveMode();
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        LiquiceLog.info("MainActivity onWindowFocusChanged hasFocus=" + hasFocus);
        if (hasFocus) applyImmersiveMode();
    }

    @Override
    public void onResume() {
        super.onResume();
        LiquiceLog.info("MainActivity onResume");
        CaptureOverlayService.onHostVisibilityChanged(true);
        if (rendererGone && !recoveryDialogShown) {
            runOnUiThread(() -> showWebViewRecoveryDialog("The WebView renderer stopped unexpectedly."));
        }
    }

    @Override
    public void onPause() {
        LiquiceLog.info("MainActivity onPause; capture service remains active");
        CaptureOverlayService.onHostVisibilityChanged(false);
        super.onPause();
    }

    @Override
    public void onStop() {
        LiquiceLog.info("MainActivity onStop; capture service remains active");
        super.onStop();
    }

    @Override
    public void onDestroy() {
        LiquiceLog.info("MainActivity onDestroy");
        super.onDestroy();
    }

    @Override
    public void onTrimMemory(int level) {
        Runtime runtime = Runtime.getRuntime();
        LiquiceLog.warn(
            "MainActivity memory pressure; trimLevel=" + level
                + ", usedBytes=" + (runtime.totalMemory() - runtime.freeMemory())
                + ", maxBytes=" + runtime.maxMemory()
        );
        super.onTrimMemory(level);
    }

    @Override
    public void onLowMemory() {
        LiquiceLog.error("MainActivity received onLowMemory");
        super.onLowMemory();
    }

    private void applyImmersiveMode() {
        getWindow().getDecorView().setSystemUiVisibility(
            android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | android.view.View.SYSTEM_UI_FLAG_FULLSCREEN
                | android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        );
    }

    private void showWebViewRecoveryDialog(String message) {
        if (recoveryDialogShown || isFinishing() || isDestroyed()) return;
        recoveryDialogShown = true;
        new AlertDialog.Builder(this)
            .setTitle("LIQUICE needs recovery")
            .setMessage(message + "\nYou can export diagnostics before reloading the app.")
            .setCancelable(false)
            .setPositiveButton("Export logs", (dialog, which) -> {
                LiquiceLog.info("Native WebView recovery dialog opened diagnostics export");
                recoveryDialogShown = false;
                startActivity(new Intent(this, LogExportActivity.class));
            })
            .setNegativeButton("Reload", (dialog, which) -> {
                recoveryDialogShown = false;
                mainFrameRetryCount = 0;
                if (rendererGone) {
                    LiquiceLog.info("Recreating MainActivity because the WebView renderer exited.");
                    recreate();
                } else if (getBridge() != null) {
                    LiquiceLog.info("Reloading WebView after main-frame recovery retries were exhausted.");
                    getBridge().getWebView().reload();
                } else {
                    LiquiceLog.error("Unable to reload WebView because the Capacitor Bridge is unavailable.");
                }
            })
            .show();
    }

    private void scheduleMainFrameRecovery(String message) {
        if (recoveryDialogShown || recoveryRetryPending) return;
        if (mainFrameRetryCount >= 1) {
            LiquiceLog.error("WebView main-frame recovery retries exhausted: " + message);
            showWebViewRecoveryDialog(message + " One automatic retry was unsuccessful.");
            return;
        }
        mainFrameRetryCount++;
        recoveryRetryPending = true;
        LiquiceLog.warn(
            "Scheduling bounded WebView main-frame retry "
                + mainFrameRetryCount + " after " + MAIN_FRAME_RETRY_DELAY_MS + "ms: " + message
        );
        getBridge().getWebView().removeCallbacks(mainFrameRetry);
        getBridge().getWebView().postDelayed(mainFrameRetry, MAIN_FRAME_RETRY_DELAY_MS);
    }
}
