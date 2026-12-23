package com.echonad3.fitnesshub;

import android.net.Uri;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import androidx.webkit.WebViewFeature;

import com.getcapacitor.Bridge;
import com.getcapacitor.WebViewLocalServer;
import com.getcapacitor.WebViewListener;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;

// Before document-start scripts, Capacitor inserts the bridge into HTML responses.
// Workbox fetches index.html as */*, so its cached copy would otherwise lack every plugin.
final class LegacyWorkerClient extends ServiceWorkerClient {
    private static final String APP = "https://echonad3.github.io/fitness_hub/";
    private final WebViewLocalServer server;

    static void install(Bridge bridge) {
        if (!APP.equals(bridge.getAppUrl()) || !bridge.getConfig().isResolveServiceWorkerRequests()
                || WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return;
        LegacyWorkerClient client = new LegacyWorkerClient(bridge.getLocalServer());
        ServiceWorkerController.getInstance().setServiceWorkerClient(client);
        bridge.addWebViewListener(new WebViewListener() {
            private boolean checked;

            @Override
            public void onPageLoaded(WebView view) {
                if (checked || !APP.equals(view.getUrl())) return;
                checked = true;
                view.evaluateJavascript("location.href === " + JSONObject.quote(APP)
                        + " && !!navigator.serviceWorker?.controller && !window.Capacitor?.PluginHeaders",
                        missing -> {
                            if ("true".equals(missing) && APP.equals(view.getUrl())) client.repairOldIndex(view);
                        });
            }
        });
    }

    private LegacyWorkerClient(WebViewLocalServer server) {
        this.server = server;
    }

    static boolean isIndex(String method, String url) {
        int query = url.indexOf('?');
        return "GET".equals(method) && (APP + "index.html").equals(query < 0 ? url : url.substring(0, query));
    }

    // An upgrade can start offline with an unmodified v81 Workbox document.
    // Reuse Capacitor's own HTML injection and reload once, before the next bundle
    // registers its plugins. Leave other cached assets and all workout stores alone.
    private void repairOldIndex(WebView view) {
        ByteArrayInputStream head = new ByteArrayInputStream("<head>".getBytes(StandardCharsets.UTF_8));
        try (BufferedReader reader = new BufferedReader(new InputStreamReader(
                server.getJavaScriptInjectedStream(head), StandardCharsets.UTF_8))) {
            String injected = reader.lines().collect(Collectors.joining("\n"));
            if (!injected.contains("<script")) return;
            String repair = """
                    (async (app, head) => {
                      if (location.href !== app || window.Capacitor?.PluginHeaders) return
                      const name = 'workbox-precache-v2-' + app
                      if (!await caches.has(name)) return
                      const cache = await caches.open(name)
                      const index = app + 'index.html'
                      for (const key of await cache.keys()) {
                        if (!key.url.startsWith(index + '?__WB_REVISION__=')) continue
                        const original = await cache.match(key)
                        if (!original?.ok || original.url !== index) continue
                        const html = await original.text()
                        if (!html.includes('<head>') || html.includes('PluginHeaders')) continue
                        const headers = new Headers(original.headers)
                        headers.delete('content-encoding')
                        headers.delete('content-length')
                        await cache.put(key, new Response(html.replace('<head>', () => head), {headers}))
                        if (location.href === app) location.reload()
                        return
                      }
                    })
                    """;
            view.evaluateJavascript(repair + "(" + JSONObject.quote(APP) + "," + JSONObject.quote(injected) + ")", null);
        } catch (IOException ignored) {
            // The normal startup timeout still offers Retry.
        }
    }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
        if (!isIndex(request.getMethod(), request.getUrl().toString())) return server.shouldInterceptRequest(request);
        return server.shouldInterceptRequest(new WebResourceRequest() {
            public Uri getUrl() { return request.getUrl(); }
            public boolean isForMainFrame() { return request.isForMainFrame(); }
            public boolean isRedirect() { return request.isRedirect(); }
            public boolean hasGesture() { return request.hasGesture(); }
            public String getMethod() { return request.getMethod(); }
            public Map<String, String> getRequestHeaders() {
                Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
                headers.putAll(request.getRequestHeaders());
                headers.put("Accept", "text/html");
                return headers;
            }
        });
    }
}
