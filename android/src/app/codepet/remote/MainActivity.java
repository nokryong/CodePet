package app.codepet.remote;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Process;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import java.util.Arrays;
import java.util.LinkedHashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int REQ_NOTIFICATIONS = 101;
    private static final int REQ_CAMERA = 102;
    private static final int REQ_IMAGES = 103;
    private static final int REQ_MARKDOWN = 104;
    private String pendingMarkdown;
    private static final String[] IMAGE_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif"};
    private static final String[] ATTACHMENT_TYPES = {"image/png", "image/jpeg", "image/webp", "image/gif",
            "text/*", "application/json", "application/javascript", "application/xml", "application/octet-stream"};
    private boolean textAttachmentsAllowed;

    private boolean supportedAttachment(String type) {
        return type != null && (Arrays.asList(IMAGE_TYPES).contains(type) ||
                (textAttachmentsAllowed && (type.startsWith("text/") || Arrays.asList(ATTACHMENT_TYPES).contains(type))));
    }

    private WebView webView;
    private FrameLayout root;
    private volatile boolean systemNight;
    private LocalAssetLoader assetLoader;
    private RemoteNodeManager nodeManager;
    private PermissionRequest pendingCameraRequest;
    private ValueCallback<Uri[]> pendingImageSelection;
    private String pendingOpenRoomId;
    private boolean pageReady;
    private final AtomicBoolean checkingUpdate = new AtomicBoolean();
    private final RemoteApkInstaller apkInstaller = RemoteApkInstaller.get();
    private String updateReleases;

    private final RemoteNodeManager.StatusListener tailnetListener = (statusJson) ->
            runOnUiThread(() -> dispatchTailnetStatus(statusJson));

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        assetLoader = new LocalAssetLoader(getAssets());
        nodeManager = RemoteNodeManager.getInstance(this);
        pendingOpenRoomId = extractSessionId(getIntent());

        systemNight = isNightMode(getResources().getConfiguration());
        root = new FrameLayout(this);
        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        if (Build.VERSION.SDK_INT >= 35) {
            getWindow().setDecorFitsSystemWindows(false);
            root.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets safe = insets.getInsets(WindowInsets.Type.systemBars()
                        | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        applySystemBars(systemNight);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);

        webView.addJavascriptInterface(new AndroidBridge(), "CodePetAndroid");
        webView.setWebViewClient(new RemoteWebViewClient());
        webView.setWebChromeClient(new RemoteWebChromeClient());

        requestNotificationPermissionIfNeeded();
        RemoteConnectionService.start(this);
        RemoteUpdateJob.schedule(this);
        nodeManager.addListener(tailnetListener);

        webView.loadUrl(LocalAssetLoader.ENTRY_URL);
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String roomId = extractSessionId(intent);
        if (roomId != null && !roomId.isEmpty()) {
            if (pageReady) openRoomInWebView(roomId);
            else pendingOpenRoomId = roomId;
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        apkInstaller.resume(this);
        if (webView != null) {
            webView.onResume();
            if (pageReady) {
                webView.evaluateJavascript("window.codepetRemote?.reconnect?.(); window.codepetRemote?.checkAppUpdate?.()", null);
            }
        }
    }

    @Override
    protected void onPause() {
        apkInstaller.pause(this);
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (nodeManager != null) {
            nodeManager.removeListener(tailnetListener);
        }
        if (pendingCameraRequest != null) {
            pendingCameraRequest.deny();
            pendingCameraRequest = null;
        }
        finishImageSelection(null);
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    @SuppressWarnings("deprecation")
    @Override
    public void onBackPressed() {
        if (webView != null && pageReady) {
            webView.evaluateJavascript("window.codepetRemote && window.codepetRemote.goBack ? window.codepetRemote.goBack() : false", value -> {
                if (!"true".equals(value)) {
                    // Keep the app alive in background so connection and notifications stay active.
                    moveTaskToBack(true);
                }
            });
            return;
        }
        moveTaskToBack(true);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_CAMERA && pendingCameraRequest != null) {
            PermissionRequest req = pendingCameraRequest;
            pendingCameraRequest = null;
            boolean granted = grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED;
            if (granted) req.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else req.deny();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_MARKDOWN) {
            final String markdown = pendingMarkdown;
            pendingMarkdown = null;
            final Uri destination = data == null ? null : data.getData();
            if (resultCode == RESULT_OK && markdown != null && destination != null &&
                    "content".equals(destination.getScheme())) {
                new Thread(() -> {
                    try (java.io.OutputStream out = getContentResolver().openOutputStream(destination, "wt")) {
                        if (out == null) throw new java.io.IOException();
                        out.write(markdown.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                    } catch (Exception failed) {
                        runOnUiThread(() -> android.widget.Toast.makeText(MainActivity.this,
                                "CodePet: file save failed", android.widget.Toast.LENGTH_LONG).show());
                    }
                }, "CodePet-Markdown").start();
            }
            return;
        }
        if (requestCode != REQ_IMAGES || pendingImageSelection == null) return;
        if (resultCode != RESULT_OK || data == null) {
            finishImageSelection(null);
            return;
        }
        Set<Uri> selected = new LinkedHashSet<>();
        if (data.getData() != null) selected.add(data.getData());
        ClipData clips = data.getClipData();
        if (clips != null) {
            for (int index = 0; index < clips.getItemCount(); index++) {
                selected.add(clips.getItemAt(index).getUri());
            }
        }
        try {
            for (Uri uri : selected) {
                if (uri == null || !"content".equals(uri.getScheme()) ||
                        checkUriPermission(uri, Process.myPid(), Process.myUid(), Intent.FLAG_GRANT_READ_URI_PERMISSION)
                                != PackageManager.PERMISSION_GRANTED ||
                        !supportedAttachment(getContentResolver().getType(uri))) {
                    finishImageSelection(null);
                    return;
                }
            }
        } catch (RuntimeException ignored) {
            finishImageSelection(null);
            return;
        }
        finishImageSelection(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
    }

    private void finishImageSelection(Uri[] images) {
        ValueCallback<Uri[]> pending = pendingImageSelection;
        pendingImageSelection = null;
        if (pending != null) pending.onReceiveValue(images);
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
                requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_NOTIFICATIONS);
            }
        }
    }

    private void dispatchTailnetStatus(String statusJson) {
        if (!pageReady || webView == null || statusJson == null) return;
        String quoted = JSONObject.quote(statusJson);
        webView.evaluateJavascript("window.codepetRemote && window.codepetRemote.onTailnetStatus(" + quoted + ")", null);
    }

    void dispatchAppInstallStatus(String status) {
        if (!pageReady || webView == null || isDestroyed()) return;
        webView.evaluateJavascript("window.codepetRemote?.onAppInstallStatus(" + JSONObject.quote(status) + ")", null);
    }

    private void openRoomInWebView(String roomId) {
        if (!pageReady || webView == null || roomId == null || roomId.isEmpty()) return;
        String quoted = JSONObject.quote(roomId);
        webView.evaluateJavascript("window.codepetRemote && window.codepetRemote.openRoom(" + quoted + ")", null);
    }

    private static String extractSessionId(Intent intent) {
        return intent != null ? intent.getStringExtra(RemoteConnectionService.EXTRA_SESSION_ID) : null;
    }

    private final class RemoteWebViewClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            return assetLoader.intercept(request.getUrl());
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (assetLoader.isAppAssetUrl(uri)) return false;
            if (uri != null && "https".equals(uri.getScheme())) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {
                }
            }
            return true;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            if (url == null || !assetLoader.isAppAssetUrl(Uri.parse(url))) return;
            pageReady = true;
            dispatchTailnetStatus(nodeManager.getLastStatusJson());
            apkInstaller.sync();
            webView.evaluateJavascript("window.codepetRemote?.checkAppUpdate?.()", null);
            if (pendingOpenRoomId != null) {
                String target = pendingOpenRoomId;
                pendingOpenRoomId = null;
                openRoomInWebView(target);
            }
        }
    }

    private final class RemoteWebChromeClient extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            String url = view.getUrl();
            int mode = params.getMode();
            if (view != webView || url == null || !assetLoader.isAppAssetUrl(Uri.parse(url)) ||
                    (mode != FileChooserParams.MODE_OPEN && mode != FileChooserParams.MODE_OPEN_MULTIPLE) ||
                    pendingImageSelection != null) {
                callback.onReceiveValue(null);
                return true;
            }
            textAttachmentsAllowed = Arrays.asList(params.getAcceptTypes()).contains("text/*");
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                    .addCategory(Intent.CATEGORY_OPENABLE)
                    .setType(textAttachmentsAllowed ? "*/*" : "image/*")
                    .putExtra(Intent.EXTRA_MIME_TYPES, textAttachmentsAllowed ? ATTACHMENT_TYPES : IMAGE_TYPES)
                    .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, mode == FileChooserParams.MODE_OPEN_MULTIPLE)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            pendingImageSelection = callback;
            try {
                startActivityForResult(intent, REQ_IMAGES);
            } catch (RuntimeException ignored) {
                finishImageSelection(null);
            }
            return true;
        }

        @Override
        public void onPermissionRequest(PermissionRequest request) {
            Uri origin = request.getOrigin();
            if (!assetLoader.isAppAssetUrl(origin)) {
                request.deny();
                return;
            }
            boolean wantsVideo = false;
            for (String res : request.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                    wantsVideo = true;
                    break;
                }
            }
            if (!wantsVideo) {
                request.deny();
                return;
            }
            runOnUiThread(() -> {
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    if (pendingCameraRequest != null) pendingCameraRequest.deny();
                    pendingCameraRequest = request;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                }
            });
        }
    }

    // uiMode is handled in place (no recreate), so tell the page when the device switches light/dark.
    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        boolean night = isNightMode(newConfig);
        if (night == systemNight) return;
        systemNight = night;
        if (pageReady && webView != null) {
            webView.evaluateJavascript("window.codepetRemote?.onSystemTheme?.()", null);
        } else {
            applySystemBars(night);
        }
    }

    private static boolean isNightMode(Configuration config) {
        return (config.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    // Match the status/navigation bars and inset padding to the page background.
    @SuppressWarnings("deprecation")
    private void applySystemBars(boolean dark) {
        int color = dark ? 0xFF181818 : 0xFFFFFFFF;
        if (root != null) root.setBackgroundColor(color);
        Window window = getWindow();
        window.setStatusBarColor(color);
        window.setNavigationBarColor(color);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                int mask = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                        | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
                controller.setSystemBarsAppearance(dark ? 0 : mask, mask);
            }
        } else {
            View decor = window.getDecorView();
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(dark ? flags & ~light : flags | light);
        }
    }

    private final class AndroidBridge {
        @JavascriptInterface
        public void saveMarkdown(String name, String markdown) {
            if (markdown == null || name == null) return;
            runOnUiThread(() -> {
                if (isDestroyed() || !pageReady || pendingMarkdown != null || webView.getUrl() == null ||
                        !assetLoader.isAppAssetUrl(Uri.parse(webView.getUrl()))) return;
                Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("text/markdown").putExtra(Intent.EXTRA_TITLE, new java.io.File(name).getName());
                pendingMarkdown = markdown;
                try { startActivityForResult(intent, REQ_MARKDOWN); }
                catch (android.content.ActivityNotFoundException unavailable) { pendingMarkdown = null; }
            });
        }

        @JavascriptInterface
        public boolean isSystemDark() {
            return systemNight;
        }

        @JavascriptInterface
        public void setSystemBarsDark(boolean dark) {
            runOnUiThread(() -> {
                if (!isDestroyed()) applySystemBars(dark);
            });
        }

        @JavascriptInterface
        public void checkAppUpdate() {
            if (!checkingUpdate.compareAndSet(false, true)) return;
            new Thread(() -> {
                String currentVersion = "";
                String releases = null;
                try {
                    currentVersion = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                    releases = RemoteAppUpdates.fetchReleases();
                } catch (Exception ignored) {
                    try {
                        releases = RemoteApkCache.cachedRelease(getApplicationContext(), currentVersion);
                    } catch (Exception invalidCache) {
                        // The UI shows a retryable error without exposing network or file details.
                    }
                }
                String received = releases;
                String args = JSONObject.quote(currentVersion) + "," + (received == null ? "null" : JSONObject.quote(received));
                runOnUiThread(() -> {
                    updateReleases = received;
                    checkingUpdate.set(false);
                    if (pageReady && webView != null && !isDestroyed()) {
                        webView.evaluateJavascript("window.codepetRemote?.onAppUpdate(" + args + ")", null);
                    }
                });
            }, "CodePet-UpdateCheck").start();
        }

        @JavascriptInterface
        public void installAppUpdate(String version, boolean openSettings) {
            runOnUiThread(() -> {
                String url = webView == null ? null : webView.getUrl();
                if (pageReady && url != null && assetLoader.isAppAssetUrl(Uri.parse(url)) && updateReleases != null) {
                    apkInstaller.start(version, updateReleases, openSettings);
                }
            });
        }

        @JavascriptInterface
        public String getDeviceName() {
            return Build.MODEL != null && !Build.MODEL.isEmpty() ? Build.MODEL : "Android";
        }

        @JavascriptInterface
        public String getTailnetStatus() {
            return nodeManager.getLastStatusJson();
        }

        @JavascriptInterface
        public void openTailnetLogin() {
            String url = nodeManager.getValidatedAuthUrl();
            if (url == null) return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {
                }
            });
        }

        @JavascriptInterface
        public String getLoopbackBaseUrl() {
            return nodeManager.getActiveProxyUrl();
        }

        @JavascriptInterface
        public String connectTailnet(String host, int port) {
            return nodeManager.openProxyBlocking(host, port);
        }

        @JavascriptInterface
        public void disconnectTailnet(String host) {
            nodeManager.closeProxy(host);
        }

        @JavascriptInterface
        public void notify(String title, String body, String sessionId) {
            RemoteConnectionService.postAlert(MainActivity.this, title, body, sessionId);
        }

        @JavascriptInterface
        public void onConnectionState(String state) {
            RemoteConnectionService.updateState(MainActivity.this, state);
        }
    }
}
