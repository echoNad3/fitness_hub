package com.echonad3.fitnesshub;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import org.junit.Test;

public class LegacyWorkerClientTest {
    private static final String ROOT = "https://echonad3.github.io/fitness_hub/";

    @Test
    public void recognizesThePublishedIndexWithOrWithoutACacheRevision() {
        assertTrue(LegacyWorkerClient.isIndex("GET", ROOT + "index.html?__WB_REVISION__=test"));
        assertTrue(LegacyWorkerClient.isIndex("GET", ROOT + "index.html"));
    }

    @Test
    public void leavesOtherRequestsAlone() {
        assertFalse(LegacyWorkerClient.isIndex("POST", ROOT + "index.html"));
        assertFalse(LegacyWorkerClient.isIndex("GET", ROOT + "assets/index.js"));
        assertFalse(LegacyWorkerClient.isIndex("GET", ROOT + "other/index.html"));
        assertFalse(LegacyWorkerClient.isIndex("GET", ROOT + "asset?next=" + ROOT + "index.html"));
        assertFalse(LegacyWorkerClient.isIndex("GET", "https://localhost/index.html"));
        assertFalse(LegacyWorkerClient.isIndex("GET", "https://echonad3.github.io.example/fitness_hub/index.html"));
    }
}
