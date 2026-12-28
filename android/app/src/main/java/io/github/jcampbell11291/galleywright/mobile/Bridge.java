package io.github.jcampbell11291.galleywright.mobile;

import android.net.Uri;
import android.webkit.JavascriptInterface;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/** What the page can ask of the phone. Its other half is src/mobile/files.ts. */
final class Bridge {
    private final MainActivity on;
    private final Books books;
    /** File work, one thing at a time and off the screen's thread. */
    private final ExecutorService work = Executors.newSingleThreadExecutor();
    private int picking = -1;

    private interface Job {
        Object run() throws Exception;
    }

    Bridge(MainActivity on) {
        this.on = on;
        this.books = new Books(on.getApplicationContext());
    }

    @JavascriptInterface
    public void call(int id, String method, String args) {
        if (method.equals("pick")) {
            on.runOnUiThread(() -> {
                if (picking >= 0) picked(null);
                picking = id;
                if (!on.pickFolder()) {
                    picking = -1;
                    reply(id, "This phone has no app for choosing folders.", null);
                }
            });
            return;
        }
        answer(id, () -> {
            JSONObject a = new JSONObject(args);
            switch (method) {
                case "books":
                    return books.list();
                case "forget":
                    books.forget(a.getString("book"));
                    return null;
                case "read":
                    return books.read(a.getString("book"), a.getJSONArray("paths"));
                case "save":
                    return books.save(a.getString("book"), a.getString("path"), a.getString("text"), a.getString("expected"));
                case "create":
                    books.create(a.getString("book"), a.getString("path"), a.getString("text"));
                    return null;
                default:
                    throw new IllegalArgumentException("Unknown call " + method);
            }
        });
    }

    @JavascriptInterface
    public boolean dark() {
        return on.isDark();
    }

    @JavascriptInterface
    public void bars(String color, boolean dark) {
        on.runOnUiThread(() -> on.setBars(color, dark));
    }

    @JavascriptInterface
    public void exit() {
        on.runOnUiThread(on::finish);
    }

    /** The folder the writer chose, or null if they backed out. On the screen's thread. */
    void picked(Uri tree) {
        int id = picking;
        picking = -1;
        if (id < 0) return;
        if (tree == null) reply(id, null, null);
        else answer(id, () -> books.add(tree));
    }

    void close() {
        // What is already being saved still finishes.
        work.shutdown();
    }

    private void answer(int id, Job job) {
        work.execute(() -> {
            try {
                reply(id, null, job.run());
            } catch (Exception e) {
                String m = e.getMessage();
                reply(id, m == null ? e.getClass().getSimpleName() : m, null);
            }
        });
    }

    private void reply(int id, String error, Object value) {
        // In an array, so every kind of value is written as proper JSON.
        String js = new JSONArray().put(id).put(error == null ? JSONObject.NULL : error).put(value == null ? JSONObject.NULL : value).toString();
        on.runOnUiThread(() -> on.run("__reply(..." + js + ")"));
    }
}
