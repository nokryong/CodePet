package app.codepet.remote;

import android.net.Network;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Pattern;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONObject;

final class RemoteAppUpdates {
    private static final String RELEASES = "https://api.github.com/repos/nokryong/CodePet/releases?per_page=20";
    private static final String DOWNLOAD_ROOT = "https://github.com/nokryong/CodePet/releases/download/v";
    private static final Pattern STABLE_VERSION = Pattern.compile("(?:0|[1-9][0-9]{0,8})(?:\\.(?:0|[1-9][0-9]{0,8})){2}");
    private static final int MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
    private static final long MAX_APK_BYTES = 200 * 1024 * 1024;

    private RemoteAppUpdates() {}

    static String fetchReleases() throws IOException {
        return fetchReleases(null);
    }

    static String fetchReleases(Network network) throws IOException {
        HttpsURLConnection connection = open(new URL(RELEASES), network);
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
                    if (Thread.currentThread().isInterrupted()) throw new IOException("Update check interrupted");
                    if (output.size() + count > MAX_RESPONSE_BYTES) throw new IOException("Release response too large");
                    output.write(buffer, 0, count);
                }
                return output.toString(StandardCharsets.UTF_8.name());
            }
        } finally {
            connection.disconnect();
        }
    }

    private static HttpsURLConnection open(URL url, Network network) throws IOException {
        return (HttpsURLConnection) (network == null ? url.openConnection() : network.openConnection(url));
    }

    static Apk latestApk(String releases, String installedVersion) throws Exception {
        String latest = installedVersion;
        Apk selected = null;
        JSONArray list = new JSONArray(releases);
        for (int index = 0; index < list.length(); index++) {
            JSONObject release = list.optJSONObject(index);
            if (release == null) continue;
            String tag = release.optString("tag_name");
            if (!tag.startsWith("v")) continue;
            String version = tag.substring(1);
            if (!isNewer(version, latest)) continue;
            Apk candidate = apkFromRelease(release, version);
            if (candidate != null) {
                latest = version;
                selected = candidate;
            }
        }
        return selected;
    }

    static boolean isNewer(String version, String current) {
        if (version == null || current == null || !STABLE_VERSION.matcher(version).matches()) return false;
        int prerelease = current.indexOf('-');
        String stable = prerelease < 0 ? current : current.substring(0, prerelease);
        if (!STABLE_VERSION.matcher(stable).matches()) return false;
        String[] incoming = version.split("\\.");
        String[] installed = stable.split("\\.");
        for (int index = 0; index < incoming.length; index++) {
            int difference = Integer.compare(Integer.parseInt(incoming[index]), Integer.parseInt(installed[index]));
            if (difference != 0) return difference > 0;
        }
        return prerelease > 0;
    }

    static Apk findApk(String releases, String version) throws Exception {
        if (releases == null || version == null || !STABLE_VERSION.matcher(version).matches()) {
            throw new IOException("No stable release");
        }
        JSONArray list = new JSONArray(releases);
        for (int i = 0; i < list.length(); i++) {
            Apk apk = apkFromRelease(list.optJSONObject(i), version);
            if (apk != null) return apk;
        }
        throw new IOException("Official APK or its checksum is unavailable");
    }

    private static Apk apkFromRelease(JSONObject release, String version) throws IOException {
        if (release == null || !("v" + version).equals(release.optString("tag_name")) ||
                release.optBoolean("draft", true) || release.optBoolean("prerelease", true)) return null;
        JSONArray assets = release.optJSONArray("assets");
        if (assets == null) return null;
        String name = apkName(version);
        String url = apkUrl(version);
        for (int index = 0; index < assets.length(); index++) {
            JSONObject asset = assets.optJSONObject(index);
            if (asset == null || !name.equals(asset.optString("name")) ||
                    !"uploaded".equals(asset.optString("state")) ||
                    !url.equals(asset.optString("browser_download_url"))) continue;
            long size = asset.optLong("size", -1);
            String hash = asset.optString("digest");
            if (size > 0 && size <= MAX_APK_BYTES && hash.matches("sha256:[0-9a-f]{64}")) {
                return new Apk(new URL(url), version, size, hash.substring(7));
            }
        }
        return null;
    }

    static String apkName(String version) {
        return "CodePet-Remote-" + version + ".apk";
    }

    static String apkUrl(String version) {
        return DOWNLOAD_ROOT + version + "/" + apkName(version);
    }

    static final class Apk {
        final URL url;
        final String version;
        final long size;
        final String hash;

        Apk(URL url, String version, long size, String hash) {
            this.url = url;
            this.version = version;
            this.size = size;
            this.hash = hash;
        }

        void downloadTo(OutputStream output, Network network) throws IOException, NoSuchAlgorithmException {
            URL target = url;
            for (int redirects = 0; redirects <= 4; redirects++) {
                if (!"https".equals(target.getProtocol()) || target.getUserInfo() != null ||
                        (target.getPort() != -1 && target.getPort() != 443) ||
                        !("github.com".equals(target.getHost()) || "release-assets.githubusercontent.com".equals(target.getHost()) ||
                                "objects.githubusercontent.com".equals(target.getHost()))) {
                    throw new IOException("Unexpected APK download host");
                }
                HttpsURLConnection connection = open(target, network);
                try {
                    connection.setInstanceFollowRedirects(false);
                    connection.setConnectTimeout(10000);
                    connection.setReadTimeout(15000);
                    connection.setRequestProperty("Accept-Encoding", "identity");
                    int status = connection.getResponseCode();
                    if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308) {
                        String next = connection.getHeaderField("Location");
                        if (next == null || next.isEmpty()) throw new IOException("Missing release redirect");
                        target = new URL(target, next);
                        continue;
                    }
                    if (status != HttpsURLConnection.HTTP_OK) throw new IOException("APK download failed");
                    MessageDigest sha256 = MessageDigest.getInstance("SHA-256");
                    long received = 0;
                    try (InputStream input = connection.getInputStream()) {
                        byte[] buffer = new byte[65536];
                        int count;
                        while ((count = input.read(buffer)) != -1) {
                            if (Thread.currentThread().isInterrupted()) throw new IOException("APK download interrupted");
                            received += count;
                            if (received > size) throw new IOException("APK exceeded its advertised size");
                            sha256.update(buffer, 0, count);
                            output.write(buffer, 0, count);
                        }
                    }
                    StringBuilder actual = new StringBuilder(64);
                    for (byte value : sha256.digest()) {
                        actual.append(Character.forDigit((value >>> 4) & 15, 16));
                        actual.append(Character.forDigit(value & 15, 16));
                    }
                    if (received != size || !hash.contentEquals(actual)) throw new IOException("APK checksum mismatch");
                    return;
                } finally {
                    connection.disconnect();
                }
            }
            throw new IOException("Too many APK redirects");
        }
    }
}
