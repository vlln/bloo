package com.whalegirl.bloo;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String BASE_URL = "https://happy.paper2any.com/bloo/app/?surface=mobile";
    private static final int REQ_FILE_CHOOSER = 101;
    private static final int REQ_NOTIFICATIONS = 102;
    private static final int REQ_CAMERA = 103;

    private WebView webView;
    private LinearLayout errorOverlay;
    private BlooBridge bridge;
    private ValueCallback<Uri[]> fileCallback;
    private PermissionRequest pendingCameraRequest;
    private boolean pageLoaded = false;
    private String pendingShareText = null;
    private String currentUrl = BASE_URL;
    private String activeBaseUrl = BASE_URL;
    private int lastSafeTopDp = 0;
    private int lastSafeBottomDp = 0;

    @SuppressLint("SetJavaScriptEnabled")
    @SuppressWarnings("deprecation")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(Color.parseColor("#1E1E1E"));

        final float density = getResources().getDisplayMetrics().density;
        root.setOnApplyWindowInsetsListener((v, windowInsets) -> {
            int topPx;
            int navBottomPx;
            int imeBottomPx;
            if (Build.VERSION.SDK_INT >= 30) {
                Insets bars = windowInsets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                Insets ime = windowInsets.getInsets(WindowInsets.Type.ime());
                topPx = bars.top;
                navBottomPx = bars.bottom;
                imeBottomPx = ime.bottom;
            } else {
                topPx = windowInsets.getSystemWindowInsetTop();
                navBottomPx = windowInsets.getSystemWindowInsetBottom();
                imeBottomPx = 0;
            }
            lastSafeTopDp = Math.max(0, Math.round(topPx / density));
            if (imeBottomPx > navBottomPx) {
                v.setPadding(0, 0, 0, imeBottomPx);
                lastSafeBottomDp = 0;
            } else {
                v.setPadding(0, 0, 0, 0);
                lastSafeBottomDp = Math.max(0, Math.round(navBottomPx / density));
            }
            applySafeInsetsToWebView();
            return Build.VERSION.SDK_INT >= 30 ? WindowInsets.CONSUMED : windowInsets.consumeSystemWindowInsets();
        });

        String initialDebugUrl = getIntent() != null ? getIntent().getStringExtra("debug_url") : null;
        if (isDebuggableBuild() && isLoopbackHttpUrl(initialDebugUrl)) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#1E1E1E"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);
        settings.setUserAgentString(settings.getUserAgentString() + " BlooAndroid/1");

        bridge = new BlooBridge(this);
        webView.addJavascriptInterface(bridge, "BlooAndroid");

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileCallback != null) {
                    fileCallback.onReceiveValue(null);
                }
                fileCallback = callback;
                try {
                    Intent chooser = params.createIntent();
                    startActivityForResult(chooser, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    fileCallback = null;
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (request == null) return;
                Uri origin = request.getOrigin();
                String[] resources = request.getResources();
                boolean wantsVideo = false;
                if (resources != null) {
                    for (String res : resources) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                            wantsVideo = true;
                        } else {
                            request.deny();
                            return;
                        }
                    }
                }
                if (!wantsVideo || !isTrustedOrigin(origin)) {
                    request.deny();
                    return;
                }
                runOnUiThread(() -> {
                    if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                    } else {
                        if (pendingCameraRequest != null) {
                            pendingCameraRequest.deny();
                        }
                        pendingCameraRequest = request;
                        requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                    }
                });
            }
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri target = request != null ? request.getUrl() : null;
                if (target == null) return true;
                if (isTrustedOrigin(target)) {
                    return false;
                }
                String scheme = target.getScheme();
                if ("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, target));
                    } catch (Exception ignored) {
                        // No external browser available.
                    }
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageLoaded = true;
                errorOverlay.setVisibility(View.GONE);
                webView.setVisibility(View.VISIBLE);
                Uri loaded = url != null ? Uri.parse(url) : null;
                if (isTrustedOrigin(loaded)) {
                    view.evaluateJavascript("window.__BLOO_ANDROID__ = true;", null);
                    applySafeInsetsToWebView();
                    flushPendingShare();
                }
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    pageLoaded = false;
                    errorOverlay.setVisibility(View.VISIBLE);
                    webView.setVisibility(View.GONE);
                }
            }
        });

        errorOverlay = buildErrorOverlay();
        errorOverlay.setVisibility(View.GONE);

        root.addView(webView, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));
        root.addView(errorOverlay, new FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.MATCH_PARENT
        ));
        setContentView(root);

        requestNotificationPermission();
        if (bridge.isKeepaliveEnabled()) {
            try {
                startForegroundService(new Intent(this, BlooKeepaliveService.class));
            } catch (Exception ignored) {
                // Ignore if restricted.
            }
        }

        handleIntent(getIntent(), true);
    }

    private LinearLayout buildErrorOverlay() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#0E1116"));
        int pad = (int) (32 * getResources().getDisplayMetrics().density);
        box.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("无法连接 Bloo");
        title.setTextColor(Color.parseColor("#E6EDF3"));
        title.setTextSize(18f);
        title.setGravity(Gravity.CENTER);
        box.addView(title);

        TextView hint = new TextView(this);
        hint.setText("请检查网络后重试");
        hint.setTextColor(Color.parseColor("#8B949E"));
        hint.setTextSize(13f);
        hint.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams hintLp = new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        );
        hintLp.topMargin = (int) (8 * getResources().getDisplayMetrics().density);
        hintLp.bottomMargin = (int) (20 * getResources().getDisplayMetrics().density);
        box.addView(hint, hintLp);

        Button retry = new Button(this);
        retry.setText("重试");
        retry.setOnClickListener(v -> {
            errorOverlay.setVisibility(View.GONE);
            webView.setVisibility(View.VISIBLE);
            webView.loadUrl(currentUrl);
        });
        box.addView(retry);
        return box;
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIntent(intent, false);
    }

    private boolean isDebuggableBuild() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private boolean isLoopbackHttpUrl(String raw) {
        if (raw == null || raw.isEmpty() || raw.indexOf('\\') >= 0) return false;
        try {
            Uri uri = Uri.parse(raw);
            if (uri.getUserInfo() != null) return false;
            String scheme = uri.getScheme();
            String host = uri.getHost();
            int port = uri.getPort();
            if (!"http".equalsIgnoreCase(scheme) || port <= 0) return false;
            return "127.0.0.1".equals(host) || "localhost".equalsIgnoreCase(host);
        } catch (Exception ignored) {
            return false;
        }
    }

    private void handleIntent(Intent intent, boolean initialLoad) {
        String targetUrl = activeBaseUrl;
        if (intent != null) {
            String debugUrl = intent.getStringExtra("debug_url");
            if (isDebuggableBuild() && isLoopbackHttpUrl(debugUrl)) {
                int hashIdx = debugUrl.indexOf('#');
                activeBaseUrl = hashIdx >= 0 ? debugUrl.substring(0, hashIdx) : debugUrl;
                targetUrl = debugUrl;
                currentUrl = targetUrl;
                webView.loadUrl(targetUrl);
                return;
            }
            String action = intent.getAction();
            Uri data = intent.getData();
            if (Intent.ACTION_VIEW.equals(action) && data != null) {
                String sep = activeBaseUrl.contains("?") ? "&" : "?";
                String pair = data.getQueryParameter("pair");
                if (pair == null || pair.isEmpty()) {
                    String frag = data.getEncodedFragment();
                    if (frag != null && frag.contains("pair=")) {
                        targetUrl = activeBaseUrl + sep + "_t=" + System.currentTimeMillis() + "#" + frag;
                    }
                } else {
                    targetUrl = activeBaseUrl + sep + "_t=" + System.currentTimeMillis() + "#pair=" + Uri.encode(pair);
                }
                currentUrl = targetUrl;
                webView.loadUrl(targetUrl);
                return;
            }
            if (Intent.ACTION_SEND.equals(action)) {
                CharSequence shared = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                if (shared != null && shared.length() > 0) {
                    pendingShareText = shared.toString();
                }
            } else if (Intent.ACTION_PROCESS_TEXT.equals(action)) {
                CharSequence selected = intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT);
                if (selected != null && selected.length() > 0) {
                    pendingShareText = selected.toString();
                }
            }
        }

        if (initialLoad) {
            currentUrl = targetUrl;
            webView.loadUrl(targetUrl);
        } else {
            flushPendingShare();
        }
    }

    private void applySafeInsetsToWebView() {
        if (webView == null || !pageLoaded) return;
        String js = "document.documentElement.style.setProperty('--android-safe-top', '" + lastSafeTopDp + "px');"
            + "document.documentElement.style.setProperty('--android-safe-bottom', '" + lastSafeBottomDp + "px');";
        webView.evaluateJavascript(js, null);
    }

    private void flushPendingShare() {
        if (!pageLoaded || pendingShareText == null || pendingShareText.isEmpty()) return;
        String text = pendingShareText;
        pendingShareText = null;
        String quoted = JSONObject.quote(text);
        String js = "window.__blooPendingShare = " + quoted + "; "
            + "if (window.__blooReceiveShare) { delete window.__blooPendingShare; window.__blooReceiveShare(" + quoted + "); } "
            + "else { window.dispatchEvent(new CustomEvent('bloo:external-share', { detail: { text: " + quoted + " } })); }";
        webView.evaluateJavascript(js, null);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_FILE_CHOOSER && fileCallback != null) {
            Uri[] results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            fileCallback.onReceiveValue(results);
            fileCallback = null;
        }
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        webView.evaluateJavascript("(window.__blooAndroidBack && window.__blooAndroidBack()) ? '1' : '0'", value -> {
            if ("\"1\"".equals(value) || "1".equals(value)) {
                return;
            }
            if (webView.canGoBack()) {
                webView.goBack();
            } else {
                moveTaskToBack(true);
            }
        });
    }

    private boolean isTrustedOrigin(Uri origin) {
        if (origin == null) return false;
        String scheme = origin.getScheme();
        String host = origin.getHost();
        if (scheme == null || host == null) return false;
        boolean isHttp = "http".equalsIgnoreCase(scheme);
        boolean isHttps = "https".equalsIgnoreCase(scheme);
        if (!isHttp && !isHttps) return false;
        String lowerHost = host.toLowerCase();
        if (isHttps && "happy.paper2any.com".equals(lowerHost)) {
            return true;
        }
        if ("localhost".equals(lowerHost) || "127.0.0.1".equals(lowerHost) || "::1".equals(lowerHost) || "[::1]".equals(lowerHost)) {
            return true;
        }
        if (lowerHost.endsWith(".local")) return true;
        String[] parts = lowerHost.split("\\.");
        if (parts.length == 4) {
            try {
                int a = Integer.parseInt(parts[0]);
                int b = Integer.parseInt(parts[1]);
                int c = Integer.parseInt(parts[2]);
                int d = Integer.parseInt(parts[3]);
                if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) {
                    return false;
                }
                if (a == 10) return true;
                if (a == 192 && b == 168) return true;
                if (a == 172 && b >= 16 && b <= 31) return true;
                if (a == 100 && b >= 64 && b <= 127) return true;
            } catch (NumberFormatException ignored) {
                return false;
            }
        }
        return false;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA && pendingCameraRequest != null) {
            PermissionRequest req = pendingCameraRequest;
            pendingCameraRequest = null;
            boolean granted = grantResults != null && grantResults.length > 0
                && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) {
                req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            } else {
                req.deny();
            }
        }
    }

    @Override
    protected void onDestroy() {
        if (pendingCameraRequest != null) {
            pendingCameraRequest.deny();
            pendingCameraRequest = null;
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
