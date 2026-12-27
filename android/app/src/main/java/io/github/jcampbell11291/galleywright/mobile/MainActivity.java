package io.github.jcampbell11291.galleywright.mobile;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.window.OnBackInvokedDispatcher;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Map;

/** One screen holding the page, which is packed in the app. Nothing is loaded from anywhere else. */
public final class MainActivity extends Activity {
    // Google keeps this name for pages packed in an app; it is never looked up on the internet.
    private static final String HOST = "appassets.androidplatform.net";
    private static final int PICK = 1;
    private static final Map<String, String> TYPES = Map.of("html", "text/html", "js", "text/javascript", "css", "text/css", "woff2", "font/woff2");

    private FrameLayout frame;
    private WebView web;
    private Bridge bridge;

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        frame = new FrameLayout(this);
        web = new WebView(this);
        frame.addView(web, new FrameLayout.LayoutParams(-1, -1));
        setContentView(frame);
        getWindow().setDecorFitsSystemWindows(false);
        setBars(isDark() ? "#000000" : "#f4f4f6", isDark());

        // Keep the page clear of the bars, the camera and the keyboard here, so it works the same in every WebView version.
        int types = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime();
        frame.setOnApplyWindowInsetsListener((v, in) -> {
            Insets i = in.getInsets(types);
            v.setPadding(i.left, i.top, i.right, i.bottom);
            return new WindowInsets.Builder(in)
                    .setInsets(WindowInsets.Type.systemBars(), Insets.NONE)
                    .setInsets(WindowInsets.Type.displayCutout(), Insets.NONE)
                    .setInsets(WindowInsets.Type.ime(), Insets.NONE)
                    .build();
        });

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setBlockNetworkLoads(true);
        web.setOverScrollMode(View.OVER_SCROLL_NEVER);
        web.setBackgroundColor(Color.TRANSPARENT);
        web.setWebViewClient(new Pages());
        bridge = new Bridge(this);
        web.addJavascriptInterface(bridge, "GalleyNative");
        web.loadUrl("https://" + HOST + "/index.html");

        if (Build.VERSION.SDK_INT >= 33)
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, () -> event("back"));
    }

    /** Serves the page from the app, and nothing else. */
    private final class Pages extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
            String path = r.getUrl().getPath();
            if (HOST.equals(r.getUrl().getHost()) && path != null && !path.contains("..")) {
                try {
                    String type = TYPES.get(path.substring(path.lastIndexOf('.') + 1));
                    if (type != null) return new WebResourceResponse(type, type.startsWith("text/") ? "utf-8" : null, getAssets().open("www" + path));
                } catch (IOException e) {
                    // not packed: the empty answer below
                }
            }
            return new WebResourceResponse("text/plain", "utf-8", 404, "Not found", Map.of(), new ByteArrayInputStream(new byte[0]));
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
            return true;
        }

        @Override
        public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
            // Android stopped the page, usually for memory. Start it again; drafts put back what was typed.
            frame.removeView(web);
            web.destroy();
            web = null;
            recreate();
            return true;
        }
    }

    void run(String js) {
        if (web != null) web.evaluateJavascript(js, null);
    }

    private void event(String name) {
        run("window.__event && __event('" + name + "')");
    }

    boolean isDark() {
        return (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES;
    }

    /** The page's color behind the status bar and the keyboard's edge, with icons that show on it. */
    void setBars(String color, boolean dark) {
        try {
            frame.setBackgroundColor(Color.parseColor(color.length() == 4 ? "#" + color.charAt(1) + color.charAt(1) + color.charAt(2) + color.charAt(2) + color.charAt(3) + color.charAt(3) : color));
        } catch (IllegalArgumentException e) {
            return;
        }
        WindowInsetsController c = frame.getWindowInsetsController();
        int light = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
        if (c != null) c.setSystemBarsAppearance(dark ? 0 : light, light);
    }

    boolean pickFolder() {
        try {
            startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), PICK);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        if (request == PICK) bridge.picked(result == RESULT_OK && data != null ? data.getData() : null);
    }

    @Override
    public void onConfigurationChanged(Configuration c) {
        super.onConfigurationChanged(c);
        event(isDark() ? "dark" : "light");
    }

    /** Before Android 13; later ones use the callback above. */
    @SuppressWarnings("deprecation")
    @SuppressLint("GestureBackNavigation")
    @Override
    public void onBackPressed() {
        event("back");
    }

    @Override
    protected void onPause() {
        // The page isn't paused with the app, so the save this starts can end.
        event("pause");
        super.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        event("resume");
    }

    @Override
    protected void onDestroy() {
        bridge.close();
        if (web != null) {
            frame.removeView(web);
            web.destroy();
            web = null;
        }
        super.onDestroy();
    }
}
