package app.codepet.remote;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.net.Network;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import java.util.concurrent.TimeUnit;

public final class RemoteUpdateJob extends JobService {
    private static final int JOB_ID = 50182;
    private final Handler main = new Handler(Looper.getMainLooper());
    private JobParameters active;
    private Thread worker;

    static void schedule(Context context) {
        JobScheduler scheduler = context.getSystemService(JobScheduler.class);
        if (scheduler == null) return;
        try {
            if (scheduler.getPendingJob(JOB_ID) != null) return;
            scheduler.schedule(new JobInfo.Builder(JOB_ID, new ComponentName(context, RemoteUpdateJob.class))
                    .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
                    .setPeriodic(TimeUnit.HOURS.toMillis(6))
                    .setPersisted(true)
                    .build());
        } catch (IllegalStateException | SecurityException ignored) {
            // App-open and manual checks remain available when the system rejects the job.
        }
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        active = params;
        Network network = Build.VERSION.SDK_INT >= 28 ? params.getNetwork() : null;
        worker = new Thread(() -> {
            try {
                String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                RemoteAppUpdates.Apk apk = RemoteAppUpdates.latestApk(RemoteAppUpdates.fetchReleases(network), version);
                if (apk != null && !Thread.currentThread().isInterrupted()) RemoteApkCache.prepare(this, apk, network);
            } catch (Exception ignored) {
                // The periodic job retries at the next interval. The UI also supports manual retry.
            } finally {
                main.post(() -> {
                    if (active != params) return;
                    active = null;
                    worker = null;
                    jobFinished(params, false);
                });
            }
        }, "CodePet-BackgroundUpdate");
        worker.start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        if (active == params) {
            active = null;
            if (worker != null) worker.interrupt();
            worker = null;
        }
        return true;
    }
}
