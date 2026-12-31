package com.echonad3.fitnesshub;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;

import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** DownloadManager owns the transfer. Only an explicit install call can open Android UI. */
@CapacitorPlugin(name = "AppUpdater")
public class AppUpdaterPlugin extends Plugin {
    private static final String PREFS = "fitness_hub_updater";
    private static final String DOWNLOAD_ID = "download_id";
    private static final long ENQUEUE_FAILED = -2;
    private static final String LEGACY_FILE = "legacy_file";
    private static final String BUILD = "build";
    private static final String SHA256 = "sha256";
    private static final String AUTOMATIC = "automatic";
    private static final String APK_MIME = "application/vnd.android.package-archive";
    private static final String RELEASES = "https://github.com/echoNad3/fitness_hub/releases/";
    private static final String INVALID = "The downloaded update is invalid.";

    // Build zero is reserved for the original web client's unversioned manual request.
    static String releaseUrl(int build) {
        return RELEASES + (build == 0 ? "latest/download" : "download/android-v" + build) + "/app-debug.apk";
    }

    private static boolean validOptions(PluginCall call, boolean requireBuild) {
        if (requireBuild || call.getData().has(BUILD)) {
            if (call.getInt(BUILD, 0) <= 0) return false;
        }
        return !call.getData().has(SHA256)
                || (call.getInt(BUILD, 0) > 0 && call.getString(SHA256, "").matches("[a-f0-9]{64}"));
    }

    @PluginMethod
    public void prepare(PluginCall call) {
        startDownload(call, true);
    }

    @PluginMethod
    public void download(PluginCall call) {
        startDownload(call, false);
    }

    static boolean canPrepare(boolean wifi, boolean cellular, boolean unmetered) {
        return wifi && !cellular && unmetered;
    }

    private static boolean onWifi(Context context) {
        // Since Android 7 the DownloadManager Wi-Fi flag alone just means unmetered.
        // A VPN can advertise Wi-Fi, mobile or both. Never route around the VPN.
        ConnectivityManager connectivity = context.getSystemService(ConnectivityManager.class);
        if (connectivity == null) return false;
        NetworkCapabilities caps = connectivity.getNetworkCapabilities(connectivity.getActiveNetwork());
        return caps != null && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                && !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_CAPTIVE_PORTAL)
                && canPrepare(caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI),
                        caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR),
                        caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED));
    }

    static boolean reuse(String status, long existing, int requested, boolean automatic) {
        if ("idle".equals(status)) return false;
        if (requested > 0 && existing > requested) return true;
        if (existing > 0 && requested > 0 && existing != requested) return false;
        if ("downloading".equals(status)) return true;
        if ("ready".equals(status)) return requested > 0;
        // Don't restart a failed transfer every time Home appears.
        return automatic && existing == requested;
    }

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private void startDownload(PluginCall call, boolean automatic) {
        if (!releaseUrl(0).equals(call.getString("url")) || !validOptions(call, automatic)) {
            call.reject("The update request is not trusted.");
            return;
        }

        Context context = getContext();
        DownloadManager manager = context.getSystemService(DownloadManager.class);
        if (manager == null) {
            call.reject("Download service unavailable.");
            return;
        }

        int build = call.getInt(BUILD, 0);
        SharedPreferences prefs = preferences();
        try {
            if (build > 0 && build <= version(context.getPackageManager().getPackageInfo(context.getPackageName(), 0))) {
                call.resolve(result("idle", 0, null));
                return;
            }
            int previous = prefs.getInt(BUILD, 0);
            long id = prefs.getLong(DOWNLOAD_ID, -1);
            if (previous > build && build > 0) {
                call.resolve(readStatus(manager, prefs));
                return;
            }
            String digest = call.getString(SHA256);
            if (build == previous && build > 0) {
                String saved = prefs.getString(SHA256, null);
                if (saved != null && digest != null && !saved.equals(digest)) {
                    call.resolve(result("failed", 0, "The release checksum changed.", build));
                    return;
                }
                if (saved != null) digest = saved;
                else if (digest != null) prefs.edit().putString(SHA256, digest).apply();
            }

            if (id >= 0 || id == ENQUEUE_FAILED) {
                JSObject state = readStatus(manager, prefs);
                long existing = state.optLong(BUILD, previous);
                if (reuse(state.getString("status"), existing, build, automatic)) {
                    if (build > 0 && previous == 0) {
                        // Adopt the legacy filename, but require the newly supplied metadata.
                        prefs.edit().putInt(BUILD, build).putString(SHA256, digest).apply();
                        state = readStatus(manager, prefs);
                    }
                    call.resolve(state);
                    return;
                }
            }

            boolean waitForWifi = automatic && !onWifi(context);
            if (waitForWifi && id < 0 && previous == build) {
                call.resolve(result("waiting", 0, null, build));
                return;
            }
            if (id >= 0) manager.remove(id);
            // Keep the intended release while waiting for the next prepare on Wi-Fi.
            prefs.edit().putLong(DOWNLOAD_ID, waitForWifi ? -1 : ENQUEUE_FAILED)
                    .putInt(BUILD, build).putString(SHA256, digest)
                    .putBoolean(LEGACY_FILE, build == 0).putBoolean(AUTOMATIC, automatic).apply();
            if (waitForWifi) {
                call.resolve(result("waiting", 0, null, build));
                return;
            }

            File file = updateFile(prefs);
            if (file.exists() && !file.delete()) {
                call.reject("Could not replace the previous update file.");
                return;
            }
            DownloadManager.Request request = new DownloadManager.Request(Uri.parse(releaseUrl(build)))
                    .setTitle("Fitness Hub update")
                    .setDescription("Downloading the latest build")
                    .setMimeType(APK_MIME)
                    .setAllowedOverMetered(!automatic)
                    .setAllowedOverRoaming(false)
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE)
                    .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, file.getName());
            if (automatic) request.setAllowedNetworkTypes(DownloadManager.Request.NETWORK_WIFI);
            long nextId = manager.enqueue(request);
            prefs.edit().putLong(DOWNLOAD_ID, nextId).apply();
            call.resolve(readStatus(manager, prefs));
        } catch (Exception error) {
            call.reject("Could not start the update download.", error);
        }
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        // A pre-upgrade Workbox document on old WebViews may only expose the original
        // bridge methods. Plain status polls must never enqueue a transfer.
        if (Boolean.TRUE.equals(call.getBoolean("prepare"))) {
            prepare(call);
            return;
        }
        DownloadManager manager = getContext().getSystemService(DownloadManager.class);
        if (manager == null) {
            call.reject("Download service unavailable.");
            return;
        }
        call.resolve(readStatus(manager, preferences()));
    }

    @PluginMethod
    public void install(PluginCall call) {
        install(call, false);
    }

    @ActivityCallback
    private void installPermissionCallback(PluginCall call, ActivityResult activityResult) {
        // Recheck the file off the UI thread after the trip to Android Settings.
        if (call != null) execute(() -> install(call, true));
    }

    private void install(PluginCall call, boolean afterSettings) {
        SharedPreferences prefs = preferences();
        Context context = getContext();
        File file = updateFile(prefs);
        int target = call.getInt(BUILD, 0);
        int saved = prefs.getInt(BUILD, 0);
        String digest = call.getString(SHA256);
        String pinned = prefs.getString(SHA256, null);
        if (!validOptions(call, false) || (saved > 0 && target > 0 && target != saved)
                || (digest != null && pinned != null && !digest.equals(pinned))) {
            call.resolve(result("failed", 0, INVALID, target));
            return;
        }
        long build = verifiedBuild(file, target > 0 ? target : saved, digest != null ? digest : pinned);
        if (build <= 0 || (afterSettings && !file.getName().equals(call.getString("permissionFile")))) {
            call.resolve(result("failed", 0, INVALID, target));
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.getPackageManager().canRequestPackageInstalls()) {
            if (afterSettings) {
                call.resolve(result("permission-required", 100, "Allow installs from Fitness Hub to continue.", build));
                return;
            }
            Intent settings = new Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName())
            );
            try {
                call.getData().put("permissionFile", file.getName());
                startActivityForResult(call, settings, "installPermissionCallback");
            } catch (Exception error) {
                call.resolve(result("permission-required", 100, "Allow installs from Fitness Hub in Android settings.", build));
            }
            return;
        }

        try {
            Uri uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", file);
            Intent intent = new Intent(Intent.ACTION_VIEW)
                    .setDataAndType(uri, APK_MIME)
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            call.resolve(result("installing", 100, null, build));
        } catch (Exception error) {
            call.resolve(result("failed", 100, "Android's installer is unavailable.", build));
        }
    }

    private JSObject readStatus(DownloadManager manager, SharedPreferences prefs) {
        long id = prefs.getLong(DOWNLOAD_ID, -1);
        int build = prefs.getInt(BUILD, 0);
        boolean automatic = prefs.getBoolean(AUTOMATIC, false);
        if (id == ENQUEUE_FAILED) return result("failed", 0, "Could not start the download.", build);
        if (id < 0) {
            return automatic && build > 0 ? result("waiting", 0, null, build) : result("idle", 0, null);
        }
        DownloadManager.Query query = new DownloadManager.Query().setFilterById(id);
        try (Cursor cursor = manager.query(query)) {
            if (cursor == null || !cursor.moveToFirst()) {
                return result("idle", 0, null);
            }
            int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
            long downloaded = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
            long total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
            int progress = total > 0 ? (int) Math.min(100, Math.round((downloaded * 100.0) / total)) : 0;

            if (status == DownloadManager.STATUS_SUCCESSFUL) {
                long verified = verifiedBuild(updateFile(prefs), build, prefs.getString(SHA256, null));
                return verified > 0 ? result("ready", 100, null, verified) : result("failed", 0, INVALID, build);
            }
            if (status == DownloadManager.STATUS_FAILED) {
                int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                return result("failed", progress, "Download failed (" + reason + ").", build);
            }
            boolean queued = status == DownloadManager.STATUS_PAUSED
                    && cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON))
                    == DownloadManager.PAUSED_QUEUED_FOR_WIFI;
            if (automatic && (queued || !onWifi(getContext()))) {
                return result("waiting", progress, null, build);
            }
            return result("downloading", progress, null, build);
        } catch (Exception error) {
            return result("failed", 0, "Could not read download progress.", build);
        }
    }

    private File updateFile(SharedPreferences prefs) {
        Context context = getContext();
        File directory = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        int build = prefs.getInt(BUILD, 0);
        // Keep the legacy name, but don't let a cancelled Wi-Fi job delete a new manual transfer.
        String suffix = prefs.getBoolean(LEGACY_FILE, true) ? ""
                : "-" + build + (prefs.getBoolean(AUTOMATIC, false) ? "-wifi" : "");
        return new File(directory != null ? directory : context.getFilesDir(), "fitness-hub-update" + suffix + ".apk");
    }

    static boolean acceptsBuild(long installed, long archive, int target) {
        return target == 0 ? archive >= installed : archive == target && archive > installed;
    }

    static boolean matchesDigest(File file, String expected) {
        try (FileInputStream input = new FileInputStream(file)) {
            MessageDigest hash = MessageDigest.getInstance("SHA-256");
            byte[] buffer = new byte[32768];
            int count;
            while ((count = input.read(buffer)) != -1) hash.update(buffer, 0, count);
            StringBuilder hex = new StringBuilder(64);
            for (byte value : hash.digest()) {
                hex.append(Character.forDigit((value & 0xff) >>> 4, 16));
                hex.append(Character.forDigit(value & 0xf, 16));
            }
            return expected.contentEquals(hex);
        } catch (IOException | NoSuchAlgorithmException error) {
            return false;
        }
    }

    @SuppressWarnings("deprecation")
    private static long version(PackageInfo info) {
        return Build.VERSION.SDK_INT >= Build.VERSION_CODES.P ? info.getLongVersionCode() : info.versionCode;
    }

    private long verifiedBuild(File file, int target, String digest) {
        Context context = getContext();
        if (!file.isFile() || file.length() == 0 || (digest != null && !matchesDigest(file, digest))) return -1;
        PackageManager packageManager = context.getPackageManager();
        int flags = Build.VERSION.SDK_INT >= Build.VERSION_CODES.P
                ? PackageManager.GET_SIGNING_CERTIFICATES
                : PackageManager.GET_SIGNATURES;
        PackageInfo archive = packageManager.getPackageArchiveInfo(file.getAbsolutePath(), flags);
        if (archive == null || !context.getPackageName().equals(archive.packageName)) return -1;
        try {
            PackageInfo installed = packageManager.getPackageInfo(context.getPackageName(), flags);
            return acceptsBuild(version(installed), version(archive), target) && signaturesMatch(installed, archive)
                    ? version(archive) : -1;
        } catch (PackageManager.NameNotFoundException error) {
            return -1;
        }
    }

    @SuppressWarnings("deprecation")
    private static boolean signaturesMatch(
            PackageInfo installed,
            PackageInfo archive
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            if (installed.signingInfo == null || archive.signingInfo == null) {
                return false;
            }
            return sameSignatures(
                    installed.signingInfo.getApkContentsSigners(),
                    archive.signingInfo.getApkContentsSigners()
            );
        }

        return sameSignatures(installed.signatures, archive.signatures);
    }

    private static boolean sameSignatures(Signature[] installedSigners, Signature[] archiveSigners) {
        if (installedSigners == null || archiveSigners == null ||
                installedSigners.length == 0 || installedSigners.length != archiveSigners.length) {
            return false;
        }
        for (Signature installedSigner : installedSigners) {
            boolean found = false;
            for (Signature archiveSigner : archiveSigners) {
                if (installedSigner.equals(archiveSigner)) {
                    found = true;
                    break;
                }
            }
            if (!found) {
                return false;
            }
        }
        return true;
    }

    private static JSObject result(String status, int progress, String detail) {
        return result(status, progress, detail, -1L);
    }

    private static JSObject result(String status, int progress, String detail, long build) {
        JSObject result = new JSObject();
        result.put("status", status);
        result.put("progress", progress);
        if (detail != null) {
            result.put("detail", detail);
        }
        if (build > 0) {
            result.put("build", build);
        }
        return result;
    }
}
