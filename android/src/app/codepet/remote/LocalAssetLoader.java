package app.codepet.remote;

import android.content.res.AssetManager;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.Locale;

public final class LocalAssetLoader {
    public static final String APP_HOST = "appassets.androidplatform.net";
    public static final String APP_ORIGIN = "https://" + APP_HOST;
    public static final String ENTRY_URL = APP_ORIGIN + "/assets/index.html";

    private final AssetManager assets;

    public LocalAssetLoader(AssetManager assets) {
        this.assets = assets;
    }

    public boolean isAppAssetUrl(Uri uri) {
        return uri != null && "https".equals(uri.getScheme()) && APP_HOST.equals(uri.getHost());
    }

    public WebResourceResponse intercept(Uri uri) {
        if (!isAppAssetUrl(uri)) return null;
        String path = uri.getPath();
        if (path == null || path.isEmpty() || "/".equals(path)) {
            path = "/assets/index.html";
        }
        String assetPath;
        if (path.startsWith("/assets/")) {
            assetPath = path.substring("/assets/".length());
        } else if ("/ui-messages.js".equals(path) || "/ui-i18n.js".equals(path) || "/tool-approval-select.js".equals(path)) {
            assetPath = path.substring(1);
        } else {
            return notFound();
        }
        if (assetPath.isEmpty() || assetPath.contains("..") || assetPath.contains("\\") || assetPath.startsWith("/")) {
            return notFound();
        }
        try {
            InputStream stream = assets.open(assetPath);
            WebResourceResponse response = new WebResourceResponse(mimeType(assetPath), "UTF-8", stream);
            response.setResponseHeaders(Collections.singletonMap("Cache-Control", "no-store"));
            return response;
        } catch (IOException ignored) {
            return notFound();
        }
    }

    private static WebResourceResponse notFound() {
        return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                404,
                "Not Found",
                Collections.singletonMap("Cache-Control", "no-store"),
                new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8))
        );
    }

    private static String mimeType(String path) {
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".html")) return "text/html";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".js")) return "application/javascript";
        if (lower.endsWith(".json")) return "application/json";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".webp")) return "image/webp";
        return "application/octet-stream";
    }
}
