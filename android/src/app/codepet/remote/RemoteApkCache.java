package app.codepet.remote;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Network;
import android.os.Build;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Arrays;
import java.util.HashSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONObject;

final class RemoteApkCache {
    private static final Pattern CACHED_APK = Pattern.compile("([0-9.]+)-([0-9a-f]{64})\\.apk");

    private RemoteApkCache() {}

    static synchronized InputStream open(Context context, RemoteAppUpdates.Apk apk) throws Exception {
        return new FileInputStream(prepare(context, apk, null));
    }

    static synchronized File prepare(Context context, RemoteAppUpdates.Apk apk, Network network) throws Exception {
        if (Thread.currentThread().isInterrupted()) throw new IOException("Update download interrupted");
        File directory = new File(context.getCacheDir(), "remote-updates");
        if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException("Could not create update cache");
        File cached = new File(directory, apk.version + "-" + apk.hash + ".apk");
        if (cached.isFile() && cached.length() == apk.size) {
            try {
                verifyPackage(context, apk.version, cached);
                return cached;
            } catch (IOException ignored) {
                Files.delete(cached.toPath());
            }
        }
        File partial = File.createTempFile("incoming-", ".apk", directory);
        try {
            try (FileOutputStream destination = new FileOutputStream(partial)) {
                apk.downloadTo(destination, network);
            }
            verifyPackage(context, apk.version, partial);
            Files.move(partial.toPath(), cached.toPath(),
                    StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            File[] leftovers = directory.listFiles();
            if (leftovers != null) {
                for (File old : leftovers) {
                    if (old.isFile() && !old.equals(cached)) old.delete();
                }
            }
            return cached;
        } finally {
            partial.delete();
        }
    }

    static synchronized String cachedRelease(Context context, String installedVersion) throws Exception {
        File directory = new File(context.getCacheDir(), "remote-updates");
        File[] files = directory.listFiles();
        if (files == null) return null;
        for (File cached : files) {
            Matcher name = CACHED_APK.matcher(cached.getName());
            if (!name.matches() || !RemoteAppUpdates.isNewer(name.group(1), installedVersion)) continue;
            String version = name.group(1);
            verifyPackage(context, version, cached);
            JSONObject asset = new JSONObject()
                    .put("name", RemoteAppUpdates.apkName(version)).put("state", "uploaded")
                    .put("browser_download_url", RemoteAppUpdates.apkUrl(version))
                    .put("size", cached.length()).put("digest", "sha256:" + name.group(2));
            return new JSONArray().put(new JSONObject().put("tag_name", "v" + version)
                    .put("draft", false).put("prerelease", false)
                    .put("assets", new JSONArray().put(asset))).toString();
        }
        return null;
    }

    @SuppressWarnings("deprecation")
    private static void verifyPackage(Context context, String version, File apk) throws Exception {
        boolean signingInfo = Build.VERSION.SDK_INT >= 28;
        int flag = signingInfo ? PackageManager.GET_SIGNING_CERTIFICATES : PackageManager.GET_SIGNATURES;
        PackageManager manager = context.getPackageManager();
        PackageInfo installed = manager.getPackageInfo(context.getPackageName(), flag);
        PackageInfo archive = manager.getPackageArchiveInfo(apk.getAbsolutePath(), flag);
        if (archive == null || !context.getPackageName().equals(archive.packageName) ||
                !version.equals(archive.versionName) ||
                (signingInfo ? archive.getLongVersionCode() <= installed.getLongVersionCode()
                        : archive.versionCode <= installed.versionCode)) {
            throw new IOException("The APK is not a newer CodePet package");
        }
        Signature[] actual = signers(archive, signingInfo);
        Signature[] expected = signers(installed, signingInfo);
        if (actual == null || expected == null || actual.length == 0 ||
                !new HashSet<>(Arrays.asList(actual)).equals(new HashSet<>(Arrays.asList(expected)))) {
            throw new IOException("APK signing certificate does not match CodePet");
        }
    }

    @SuppressWarnings("deprecation")
    private static Signature[] signers(PackageInfo info, boolean signingInfo) {
        if (!signingInfo) return info.signatures;
        return info.signingInfo == null ? null : info.signingInfo.getApkContentsSigners();
    }
}
