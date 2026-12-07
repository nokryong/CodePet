package app.codepet.remote;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONObject;

public final class RemoteConnectionService extends Service {
    public static final String CHANNEL_CONNECTION = "codepet_connection";
    public static final String CHANNEL_ALERTS = "codepet_alerts";

    public static final String ACTION_START = "app.codepet.remote.START";
    public static final String ACTION_UPDATE_STATE = "app.codepet.remote.UPDATE_STATE";
    public static final String ACTION_NOTIFY = "app.codepet.remote.NOTIFY";

    public static final String EXTRA_STATE = "state";
    public static final String EXTRA_TITLE = "title";
    public static final String EXTRA_BODY = "body";
    public static final String EXTRA_SESSION_ID = "sessionId";

    private static final int FOREGROUND_NOTIFICATION_ID = 1001;
    private static final AtomicInteger ALERT_ID_SEQ = new AtomicInteger(2000);

    private RemoteNodeManager nodeManager;
    private String currentConnectionState = "connecting";

    private final RemoteNodeManager.StatusListener nodeListener = (statusJson) -> {
        try {
            JSONObject obj = new JSONObject(statusJson);
            if ("NeedsLogin".equals(obj.optString("state"))) {
                updateForegroundNotification(getString(R.string.service_needs_login));
            }
        } catch (Exception ignored) {
        }
    };

    public static void start(Context context) {
        Intent intent = new Intent(context, RemoteConnectionService.class);
        intent.setAction(ACTION_START);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    public static void updateState(Context context, String state) {
        Intent intent = new Intent(context, RemoteConnectionService.class);
        intent.setAction(ACTION_UPDATE_STATE);
        intent.putExtra(EXTRA_STATE, state);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    public static void postAlert(Context context, String title, String body, String sessionId) {
        Intent intent = new Intent(context, RemoteConnectionService.class);
        intent.setAction(ACTION_NOTIFY);
        intent.putExtra(EXTRA_TITLE, title);
        intent.putExtra(EXTRA_BODY, body);
        intent.putExtra(EXTRA_SESSION_ID, sessionId);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            context.startForegroundService(intent);
        } else {
            context.startService(intent);
        }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannels();
        Notification notification = buildForegroundNotification(getString(R.string.service_connecting));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(FOREGROUND_NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(FOREGROUND_NOTIFICATION_ID, notification);
        }
        nodeManager = RemoteNodeManager.getInstance(this);
        nodeManager.addListener(nodeListener);
        nodeManager.ensureStarted();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null) {
            String action = intent.getAction();
            if (ACTION_UPDATE_STATE.equals(action)) {
                currentConnectionState = intent.getStringExtra(EXTRA_STATE);
                updateForegroundNotification(labelForState(currentConnectionState));
            } else if (ACTION_NOTIFY.equals(action)) {
                String title = intent.getStringExtra(EXTRA_TITLE);
                String body = intent.getStringExtra(EXTRA_BODY);
                String sessionId = intent.getStringExtra(EXTRA_SESSION_ID);
                showAlertNotification(title, body, sessionId);
            }
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        if (nodeManager != null) {
            nodeManager.removeListener(nodeListener);
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void ensureChannels() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        NotificationChannel conn = new NotificationChannel(
                CHANNEL_CONNECTION,
                getString(R.string.channel_connection_name),
                NotificationManager.IMPORTANCE_LOW
        );
        conn.setShowBadge(false);
        nm.createNotificationChannel(conn);

        NotificationChannel alerts = new NotificationChannel(
                CHANNEL_ALERTS,
                getString(R.string.channel_alerts_name),
                NotificationManager.IMPORTANCE_HIGH
        );
        nm.createNotificationChannel(alerts);
    }

    private String labelForState(String state) {
        if ("connected".equals(state)) return getString(R.string.service_connected);
        if ("reconnecting".equals(state)) return getString(R.string.service_reconnecting);
        if ("connecting".equals(state)) return getString(R.string.service_connecting);
        return getString(R.string.service_disconnected);
    }

    private Notification buildForegroundNotification(String statusText) {
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(
                this,
                0,
                launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        return new Notification.Builder(this, CHANNEL_CONNECTION)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(getString(R.string.app_name))
                .setContentText(statusText)
                .setOngoing(true)
                .setContentIntent(pi)
                .build();
    }

    private void updateForegroundNotification(String statusText) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        nm.notify(FOREGROUND_NOTIFICATION_ID, buildForegroundNotification(statusText));
    }

    private void showAlertNotification(String title, String body, String sessionId) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null) return;
        int id = ALERT_ID_SEQ.incrementAndGet();
        Intent launch = new Intent(this, MainActivity.class);
        launch.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        if (sessionId != null && !sessionId.isEmpty()) {
            launch.putExtra(EXTRA_SESSION_ID, sessionId);
        }
        PendingIntent pi = PendingIntent.getActivity(
                this,
                id,
                launch,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );
        Notification alert = new Notification.Builder(this, CHANNEL_ALERTS)
                .setSmallIcon(R.drawable.ic_notification)
                .setContentTitle(title != null && !title.isEmpty() ? title : getString(R.string.app_name))
                .setContentText(body != null ? body : "")
                .setAutoCancel(true)
                .setContentIntent(pi)
                .build();
        nm.notify(id, alert);
    }
}
