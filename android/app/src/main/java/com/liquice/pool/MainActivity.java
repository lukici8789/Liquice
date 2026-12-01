package com.liquice.pool;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

public class MainActivity extends BridgeActivity {
    private boolean rendererRestartPending = false;

    @Override
    public void onCreate(android.os.Bundle savedInstanceState) {
        LiquiceLog.info("MainActivity onCreate");
        registerPlugin(LiquiceOverlayPlugin.class);
        super.onCreate(savedInstanceState);
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageStarted(WebView webView) {
                LiquiceLog.info("WebView loading started: " + webView.getUrl());
            }

            @Override
            public void onPageLoaded(WebView webView) {
                LiquiceLog.info("WebView loading completed: " + webView.getUrl());
            }

            @Override
            public void onReceivedError(WebView webView) {
                LiquiceLog.error("WebView resource load failed: " + webView.getUrl());
            }

            @Override
            public void onReceivedHttpError(WebView webView) {
                LiquiceLog.error("WebView HTTP error: " + webView.getUrl());
            }

            @Override
            public boolean onRenderProcessGone(WebView webView, RenderProcessGoneDetail detail) {
                LiquiceLog.error(
                    "WebView renderer exited; crashed=" + detail.didCrash()
                        + ", priority=" + detail.rendererPriorityAtExit()
                );
                if (!rendererRestartPending) {
                    rendererRestartPending = true;
                    runOnUiThread(() -> {
                        if (!isFinishing()) {
                            LiquiceLog.info("Recreating MainActivity after WebView renderer exit");
                            recreate();
                        }
                    });
                }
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

    private void applyImmersiveMode() {
        getWindow().getDecorView().setSystemUiVisibility(
            android.view.View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                | android.view.View.SYSTEM_UI_FLAG_FULLSCREEN
                | android.view.View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | android.view.View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        );
    }
}
