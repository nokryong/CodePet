package app.codepet.remoteprobe;

import android.app.Activity;
import android.app.Instrumentation;
import android.os.Bundle;
import android.os.SystemClock;
import app.codepet.remote.mobile.Client;
import app.codepet.remote.mobile.Mobile;
import go.Seq;
import java.io.File;
import java.net.URI;
import org.json.JSONObject;

public final class Probe extends Instrumentation {
    @Override public void onCreate(Bundle args) {
        super.onCreate(args);
        start();
    }

    @Override public void onStart() {
        Bundle result = new Bundle();
        String state = "unknown";
        Client client = null;
        try {
            Seq.setContext(getTargetContext());
            File stateDir = new File(getTargetContext().getNoBackupFilesDir(), "probe-node");
            client = Mobile.newClient(stateDir.getAbsolutePath(), "codepet-android-probe");
            long deadline = SystemClock.elapsedRealtime() + 45_000;
            while (SystemClock.elapsedRealtime() < deadline) {
                JSONObject status = new JSONObject(client.status());
                state = status.getString("state");
                String auth = status.optString("authUrl");
                if (state.equals("NeedsLogin") && !auth.isEmpty()) {
                    URI url = URI.create(auth);
                    if (!"https".equals(url.getScheme()) || !"login.tailscale.com".equals(url.getHost())) {
                        throw new IllegalStateException("Unexpected device authorization origin");
                    }
                    client.close();
                    client = null;
                    result.putString("codepet_probe", "NeedsLogin");
                    finish(Activity.RESULT_OK, result);
                    return;
                }
                SystemClock.sleep(500);
            }
            result.putString("state", state);
        } catch (Exception error) {
            // Report the failure category without accidentally logging a login URL.
            result.putString("reason", error.getClass().getSimpleName());
            if (error.getMessage() != null && error.getMessage().contains("permission denied")) {
                result.putString("category", "permission_denied");
            }
        } finally {
            if (client != null) {
                try { client.close(); } catch (Exception ignored) {}
            }
        }
        finish(Activity.RESULT_CANCELED, result);
    }
}
