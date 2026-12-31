package com.echonad3.fitnesshub;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;

import org.junit.Test;

import java.io.File;
import java.io.FileOutputStream;

public class AppUpdaterPluginTest {
    @Test
    public void exposesBackgroundPreparationAlongsideLegacyUpdateActions() throws Exception {
        for (String action : new String[] { "prepare", "download", "getStatus", "install" }) {
            assertNotNull(action, AppUpdaterPlugin.class.getMethod(action, PluginCall.class)
                    .getAnnotation(PluginMethod.class));
        }
    }

    @Test
    public void automaticDownloadNeedsUnmeteredWifiAndRejectsMixedCellularVpn() {
        assertTrue(AppUpdaterPlugin.canPrepare(true, false, true));
        assertFalse(AppUpdaterPlugin.canPrepare(false, true, true));
        assertFalse(AppUpdaterPlugin.canPrepare(true, true, true));
        assertFalse(AppUpdaterPlugin.canPrepare(true, false, false));
        assertFalse(AppUpdaterPlugin.canPrepare(false, false, true));
    }

    @Test
    public void reuseIsIdempotentButADeliberateTapCanOverrideWaitingOrFailure() {
        for (boolean background : new boolean[] { true, false }) {
            assertTrue(AppUpdaterPlugin.reuse("ready", 82, 82, background));
            assertTrue(AppUpdaterPlugin.reuse("downloading", 82, 82, background));
            assertTrue(AppUpdaterPlugin.reuse("downloading", 0, 82, background));
            assertTrue(AppUpdaterPlugin.reuse("ready", 83, 82, background));
            assertFalse(AppUpdaterPlugin.reuse("ready", 81, 82, background));
            assertFalse(AppUpdaterPlugin.reuse("idle", 0, 82, background));
        }
        assertTrue(AppUpdaterPlugin.reuse("waiting", 82, 82, true));
        assertFalse(AppUpdaterPlugin.reuse("waiting", 82, 82, false));
        assertTrue(AppUpdaterPlugin.reuse("failed", 82, 82, true));
        assertFalse(AppUpdaterPlugin.reuse("failed", 82, 82, false));
        assertFalse(AppUpdaterPlugin.reuse("failed", 82, 83, true));
    }

    @Test
    public void versionedUpdatesMustMatchTheNewerBuildAndOfficialTag() {
        assertTrue(AppUpdaterPlugin.acceptsBuild(81, 82, 82));
        assertFalse(AppUpdaterPlugin.acceptsBuild(81, 83, 82));
        assertFalse(AppUpdaterPlugin.acceptsBuild(81, 81, 81));
        assertFalse(AppUpdaterPlugin.acceptsBuild(81, 80, 80));
        assertFalse(AppUpdaterPlugin.acceptsBuild(81, 80, 0));
        assertTrue(AppUpdaterPlugin.acceptsBuild(81, 81, 0));
        assertEquals("https://github.com/echoNad3/fitness_hub/releases/download/android-v82/app-debug.apk",
                AppUpdaterPlugin.releaseUrl(82));
        assertEquals("https://github.com/echoNad3/fitness_hub/releases/latest/download/app-debug.apk",
                AppUpdaterPlugin.releaseUrl(0));
    }

    @Test
    public void rejectsModifiedBytesEvenWhenABuildWasAlreadyValidated() throws Exception {
        File file = File.createTempFile("update", ".apk");
        String hash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        try (FileOutputStream stream = new FileOutputStream(file)) {
            stream.write(new byte[] { 'a', 'b', 'c' });
            assertTrue(AppUpdaterPlugin.matchesDigest(file, hash));
            stream.write('d');
            assertFalse(AppUpdaterPlugin.matchesDigest(file, hash));
        } finally {
            file.delete();
        }
    }
}
