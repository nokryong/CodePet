package app.codepet.remote;

import android.content.Context;
import android.os.Build;
import app.codepet.remote.mobile.Client;
import app.codepet.remote.mobile.Mobile;
import go.Seq;
import java.io.File;
import java.net.URI;
import java.util.Locale;
import java.util.concurrent.CopyOnWriteArraySet;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

public final class RemoteNodeManager {
    public interface StatusListener {
        void onStatusChanged(String statusJson);
    }

    private static volatile RemoteNodeManager instance;

    private final Context appContext;
    private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor();
    private final CopyOnWriteArraySet<StatusListener> listeners = new CopyOnWriteArraySet<>();

    private volatile Client client;
    private volatile boolean started;
    private volatile boolean closed;
    private volatile String lastStatusJson = "{\"state\":\"Starting\"}";
    private volatile String lastAuthUrl = "";
    private volatile String activeProxyHost = "";
    private volatile int activeProxyPort = 0;
    private volatile String activeProxyUrl = "";

    private RemoteNodeManager(Context context) {
        this.appContext = context.getApplicationContext();
    }

    public static RemoteNodeManager getInstance(Context context) {
        if (instance == null) {
            synchronized (RemoteNodeManager.class) {
                if (instance == null) {
                    instance = new RemoteNodeManager(context);
                }
            }
        }
        return instance;
    }

    public void addListener(StatusListener listener) {
        listeners.add(listener);
        listener.onStatusChanged(lastStatusJson);
    }

    public void removeListener(StatusListener listener) {
        listeners.remove(listener);
    }

    public String getLastStatusJson() {
        return lastStatusJson;
    }

    public String getActiveProxyUrl() {
        return activeProxyUrl;
    }

    public String getValidatedAuthUrl() {
        String url = lastAuthUrl;
        if (url == null || url.isEmpty()) return null;
        try {
            URI uri = URI.create(url);
            if ("https".equals(uri.getScheme()) && "login.tailscale.com".equals(uri.getHost())) {
                return url;
            }
        } catch (Exception ignored) {
        }
        return null;
    }

    public synchronized void ensureStarted() {
        if (started && !closed) return;
        started = true;
        closed = false;
        executor.execute(this::startNodeInternal);
    }

    private void startNodeInternal() {
        try {
            Seq.setContext(appContext);
            File stateDir = new File(appContext.getNoBackupFilesDir(), "codepet-tailnode");
            if (!stateDir.exists()) {
                //noinspection ResultOfMethodCallIgnored
                stateDir.mkdirs();
            }
            String hostname = buildHostname();
            client = Mobile.newClient(stateDir.getAbsolutePath(), hostname);
            schedulePoll(200);
        } catch (Exception error) {
            updateStatus(errorJson(error.getMessage()));
        }
    }

    private void schedulePoll(long delayMs) {
        if (closed) return;
        executor.schedule(this::pollStatusInternal, delayMs, TimeUnit.MILLISECONDS);
    }

    private void pollStatusInternal() {
        if (closed) return;
        Client current = client;
        if (current == null) return;
        long nextDelayMs = 1500;
        try {
            String raw = current.status();
            if (raw != null && !raw.isEmpty()) {
                JSONObject parsed = new JSONObject(raw);
                String state = parsed.optString("state", "Starting");
                String authUrl = parsed.optString("authUrl", "");
                lastAuthUrl = authUrl;
                // Do not leak raw login URL into WebView JS status unless needed; keep auth trigger in native.
                JSONObject safe = new JSONObject();
                safe.put("state", state);
                safe.put("needsLogin", "NeedsLogin".equals(state) && !authUrl.isEmpty());
                if (parsed.has("login")) safe.put("login", parsed.optString("login", ""));
                if (parsed.has("host")) safe.put("host", parsed.optString("host", ""));
                if (parsed.optJSONArray("peers") != null) safe.put("peers", parsed.optJSONArray("peers"));
                updateStatus(safe.toString());
                if ("Running".equals(state)) {
                    nextDelayMs = 5000;
                }
            }
        } catch (Exception error) {
            updateStatus(errorJson(error.getMessage()));
            nextDelayMs = 4000;
        }
        schedulePoll(nextDelayMs);
    }

    public String openProxyBlocking(String host, int port) {
        try {
            ensureStarted();
            // Wait briefly if node is still booting.
            long deadline = System.currentTimeMillis() + 15_000;
            while (client == null && !closed && System.currentTimeMillis() < deadline) {
                Thread.sleep(150);
            }
            Client current = client;
            if (current == null || closed) {
                return proxyErrorJson("원격 연결 모듈이 아직 준비되지 않았어요.");
            }
            synchronized (this) {
                if (!activeProxyUrl.isEmpty() && host.equals(activeProxyHost) && port == activeProxyPort) {
                    return proxyOkJson(activeProxyUrl);
                }
                String url = current.openProxy(host, port);
                activeProxyHost = host;
                activeProxyPort = port;
                activeProxyUrl = url;
                return proxyOkJson(url);
            }
        } catch (Exception error) {
            return proxyErrorJson(error.getMessage() != null ? error.getMessage() : "프록시를 열지 못했어요.");
        }
    }

    public synchronized void closeProxy(String host) {
        if (client == null || host == null || closed) return;
        if (host.equals(activeProxyHost)) {
            activeProxyHost = "";
            activeProxyPort = 0;
            activeProxyUrl = "";
        }
        client.closeProxy(host);
    }

    public void close() {
        closed = true;
        started = false;
        activeProxyUrl = "";
        activeProxyHost = "";
        activeProxyPort = 0;
        lastAuthUrl = "";
        executor.execute(() -> {
            Client current = client;
            client = null;
            if (current != null) {
                try {
                    current.close();
                } catch (Exception ignored) {
                }
            }
        });
    }

    private void updateStatus(String json) {
        if (json.equals(lastStatusJson)) return;
        lastStatusJson = json;
        for (StatusListener listener : listeners) {
            listener.onStatusChanged(json);
        }
    }

    private static String buildHostname() {
        String model = Build.MODEL != null ? Build.MODEL : "android";
        String cleaned = model.toLowerCase(Locale.ROOT).replaceAll("[^a-z0-9]+", "-").replaceAll("^-|-$", "");
        if (cleaned.isEmpty()) cleaned = "android";
        String host = "codepet-" + cleaned;
        return host.length() > 48 ? host.substring(0, 48).replaceAll("-$", "") : host;
    }

    private static String errorJson(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("state", "Error");
            obj.put("error", message != null ? message : "unknown_error");
            return obj.toString();
        } catch (Exception ignored) {
            return "{\"state\":\"Error\"}";
        }
    }

    private static String proxyOkJson(String url) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", true);
            obj.put("url", url);
            return obj.toString();
        } catch (Exception ignored) {
            return "{\"ok\":false}";
        }
    }

    private static String proxyErrorJson(String message) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("ok", false);
            obj.put("error", message);
            return obj.toString();
        } catch (Exception ignored) {
            return "{\"ok\":false}";
        }
    }
}
