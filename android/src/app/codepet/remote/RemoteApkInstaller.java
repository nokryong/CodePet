package app.codepet.remote;

import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import java.io.InputStream;
import java.io.OutputStream;

public final class RemoteApkInstaller {
    private static final RemoteApkInstaller INSTANCE = new RemoteApkInstaller();
    private final Handler main = new Handler(Looper.getMainLooper());
    private MainActivity foreground;
    private String status = "idle";
    private boolean busy;
    private int sessionId = -1;
    private Intent confirmation;
    private String permissionVersion;
    private String permissionReleases;

    static RemoteApkInstaller get() {
        return INSTANCE;
    }

    void resume(MainActivity activity) {
        foreground = activity;
        sync();
        if (permissionVersion != null) {
            String version = permissionVersion;
            String releases = permissionReleases;
            permissionVersion = null;
            permissionReleases = null;
            start(version, releases, false);
        }
        showConfirmation();
    }

    void pause(MainActivity activity) {
        if (foreground == activity) foreground = null;
    }

    void sync() {
        if (foreground != null) foreground.dispatchAppInstallStatus(status);
    }

    void start(String version, String releases, boolean openSettings) {
        MainActivity activity = foreground;
        if (busy || permissionVersion != null) return;
        if (activity == null) {
            permissionVersion = version;
            permissionReleases = releases;
            return;
        }
        if (!activity.getPackageManager().canRequestPackageInstalls()) {
            setStatus("permission");
            if (openSettings) {
                permissionVersion = version;
                permissionReleases = releases;
                try {
                    activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                            Uri.parse("package:" + activity.getPackageName())));
                } catch (RuntimeException ignored) {
                    permissionVersion = null;
                    permissionReleases = null;
                    setStatus("failed");
                }
            }
            return;
        }
        busy = true;
        setStatus("downloading");
        Context context = activity.getApplicationContext();
        new Thread(() -> prepare(context, version, releases), "CodePet-UpdateInstall").start();
    }

    private void prepare(Context context, String version, String releases) {
        PackageInstaller installer = context.getPackageManager().getPackageInstaller();
        int id = -1;
        try {
            RemoteAppUpdates.Apk apk = RemoteAppUpdates.findApk(releases, version);
            try (InputStream staged = RemoteApkCache.open(context, apk)) {
                PackageInstaller.SessionParams params =
                        new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
                params.setAppPackageName(context.getPackageName());
                params.setSize(apk.size);
                if (Build.VERSION.SDK_INT >= 31) {
                    params.setRequireUserAction(PackageInstaller.SessionParams.USER_ACTION_REQUIRED);
                }
                id = installer.createSession(params);
                try (PackageInstaller.Session session = installer.openSession(id);
                     OutputStream output = session.openWrite("base.apk", 0, apk.size)) {
                    byte[] buffer = new byte[65536];
                    int count;
                    while ((count = staged.read(buffer)) != -1) output.write(buffer, 0, count);
                    session.fsync(output);
                }
            }
            int ready = id;
            main.post(() -> commit(context, installer, ready));
        } catch (Exception ignored) {
            if (id != -1) abandon(installer, id);
            main.post(() -> finish("failed"));
        }
    }

    private void commit(Context context, PackageInstaller installer, int id) {
        sessionId = id;
        Intent result = new Intent(context, ResultReceiver.class);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
        PendingIntent callback = PendingIntent.getBroadcast(context, id, result, flags);
        try (PackageInstaller.Session session = installer.openSession(id)) {
            setStatus("installing");
            session.commit(callback.getIntentSender());
        } catch (Exception ignored) {
            callback.cancel();
            abandon(installer, id);
            finish("failed");
        }
    }

    private void result(Intent intent) {
        if (intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID, -1) != sessionId || sessionId == -1) return;
        int state = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE);
        if (state == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            confirmation = installIntent(intent);
            if (confirmation == null) finish("failed");
            else showConfirmation();
        } else if (state == PackageInstaller.STATUS_SUCCESS) {
            finish("complete");
        } else {
            finish(state == PackageInstaller.STATUS_FAILURE_ABORTED ? "cancelled" : "failed");
        }
    }

    @SuppressWarnings("deprecation")
    private static Intent installIntent(Intent result) {
        return Build.VERSION.SDK_INT >= 33
                ? result.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class)
                : result.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    private void showConfirmation() {
        if (foreground == null || confirmation == null) return;
        Intent next = confirmation;
        confirmation = null;
        try {
            foreground.startActivity(next);
        } catch (RuntimeException ignored) {
            abandon(foreground.getPackageManager().getPackageInstaller(), sessionId);
            finish("failed");
        }
    }

    private static void abandon(PackageInstaller installer, int id) {
        try { installer.abandonSession(id); } catch (RuntimeException ignored) {}
    }

    private void finish(String next) {
        sessionId = -1;
        busy = false;
        confirmation = null;
        setStatus(next);
    }

    private void setStatus(String next) {
        status = next;
        sync();
    }

    public static final class ResultReceiver extends BroadcastReceiver {
        @Override
        public void onReceive(Context context, Intent intent) {
            get().result(intent);
        }
    }
}
