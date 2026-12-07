package app.codepet.remote;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;

final class RemoteAppUpdates {
    private static final String RELEASES = "https://api.github.com/repos/nokryong/CodePet/releases?per_page=20";
    private static final String DOWNLOAD_ROOT = "https://github.com/nokryong/CodePet/releases/download/v";
    private static final Pattern STABLE_VERSION = Pattern.compile("(?:0|[1-9][0-9]{0,8})(?:\\.(?:0|[1-9][0-9]{0,8})){2}");
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

    private RemoteAppUpdates() {}

    static String fetchReleases() throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(RELEASES).openConnection();
        try {
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(8000);
            connection.setReadTimeout(8000);
            connection.setRequestProperty("Accept", "application/vnd.github+json");
            connection.setRequestProperty("User-Agent", "CodePet-Android");
            if (connection.getResponseCode() != HttpsURLConnection.HTTP_OK) {
                throw new IOException("GitHub release lookup failed");
            }
            try (InputStream input = connection.getInputStream();
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] buffer = new byte[4096];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (output.size() + count > MAX_RESPONSE_BYTES) throw new IOException("Release response too large");
                    output.write(buffer, 0, count);
                }
                return output.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            connection.disconnect();
        }
    }

    static String downloadUrl(String version) {
        if (version == null || !STABLE_VERSION.matcher(version).matches()) return null;
        return DOWNLOAD_ROOT + version + "/CodePet-Remote-" + version + ".apk";
    }
}
