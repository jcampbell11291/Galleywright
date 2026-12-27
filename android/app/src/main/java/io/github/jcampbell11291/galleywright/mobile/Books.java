package io.github.jcampbell11291.galleywright.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.UriPermission;
import android.net.Uri;
import java.io.File;
import java.io.IOException;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The books the writer opened, and safe saving in them. Used from one thread only. */
final class Books {
    private static final String SAMPLE = "local:sample";
    private static final String ID = "[0-9A-HJKMNP-TV-Z]{26}";
    /** The only files this app has any business with. */
    private static final Pattern READS = Pattern.compile("project\\.json|manuscript/" + ID + "\\.json");
    private static final Pattern SAVES = Pattern.compile("manuscript/" + ID + "\\.json");
    private static final Pattern CREATES = Pattern.compile("snapshots/" + ID + "/" + ID + "\\.json");
    private static final Pattern CREATES_SAMPLE = Pattern.compile(READS.pattern() + "|" + CREATES.pattern());
    private static final int KEEP = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;
    private static final String JOURNAL = "saving.json";

    private final Context app;
    private final LocalFolder own;
    private final Map<String, Folder> open = new HashMap<>();

    Books(Context app) {
        this.app = app;
        this.own = new LocalFolder(new File(app.getFilesDir(), "state"));
    }

    private Folder folder(String book) {
        return open.computeIfAbsent(book, (b) -> b.equals(SAMPLE) ? new LocalFolder(new File(app.getFilesDir(), "sample")) : new PickedFolder(app.getContentResolver(), Uri.parse(b)));
    }

    JSONArray list() throws JSONException {
        JSONArray out = new JSONArray();
        for (UriPermission p : app.getContentResolver().getPersistedUriPermissions()) {
            if (!p.isWritePermission()) continue;
            String name;
            try {
                name = new PickedFolder(app.getContentResolver(), p.getUri()).name();
            } catch (IOException e) {
                continue; // on a card that is out, or deleted
            }
            out.put(new JSONObject().put("id", p.getUri().toString()).put("name", name));
        }
        return out;
    }

    /** The writer picked this folder. It is kept only if it is a book. */
    JSONObject add(Uri tree) throws IOException, JSONException {
        PickedFolder f = new PickedFolder(app.getContentResolver(), tree);
        String name = f.name();
        if (f.read("project.json") == null)
            throw new IOException("“" + name + "” isn’t a Galleywright book. Choose the folder whose name ends in .galley.");
        app.getContentResolver().takePersistableUriPermission(tree, KEEP);
        open.put(tree.toString(), f);
        return new JSONObject().put("id", tree.toString()).put("name", name);
    }

    void forget(String book) {
        open.remove(book);
        app.getContentResolver().releasePersistableUriPermission(Uri.parse(book), KEEP);
    }

    JSONArray read(String book, JSONArray paths) throws IOException, JSONException {
        finishLast();
        Folder f = folder(book);
        JSONArray out = new JSONArray();
        for (int i = 0; i < paths.length(); i++) {
            String text = f.read(allowed(paths.getString(i), READS));
            out.put(text == null ? JSONObject.NULL : text);
        }
        return out;
    }

    JSONObject save(String book, String path, String text, String expected) throws IOException, JSONException {
        finishLast();
        Folder f = folder(book);
        String now = f.read(allowed(path, SAVES));
        if (!expected.equals(now)) return new JSONObject().put("ok", false).put("current", now == null ? JSONObject.NULL : now);
        // Android can't swap a finished file into a picked folder in one step, so what
        // is being written is noted first. If the app dies half way, finishLast() ends it.
        own.overwrite(JOURNAL, new JSONObject().put("book", book).put("path", path).put("text", text).toString());
        f.overwrite(path, text);
        if (!text.equals(f.read(path))) throw new IOException("The scene didn’t save whole. It will be tried again.");
        own.delete(JOURNAL);
        return new JSONObject().put("ok", true);
    }

    void create(String book, String path, String text) throws IOException {
        folder(book).create(allowed(path, book.equals(SAMPLE) ? CREATES_SAMPLE : CREATES), text);
    }

    /** End a save that was cut short, if the file still holds the start of it and nothing else. */
    private void finishLast() throws IOException, JSONException {
        String note = own.read(JOURNAL);
        if (note == null) return;
        JSONObject j = new JSONObject(note);
        Folder f = folder(j.getString("book"));
        String path = allowed(j.getString("path"), SAVES);
        String text = j.getString("text");
        String now;
        try {
            now = f.read(path);
            if (now != null && !now.equals(text) && cutShort(now, text)) f.overwrite(path, text);
        } catch (IOException e) {
            return; // that folder can't be reached now; the note waits
        }
        own.delete(JOURNAL);
    }

    static boolean cutShort(String now, String whole) {
        // A letter cut in half at the end reads as one or more replacement characters.
        int end = now.length();
        while (end > 0 && now.charAt(end - 1) == '\uFFFD') end--;
        return whole.startsWith(now.substring(0, end));
    }

    private static String allowed(String path, Pattern which) throws IOException {
        if (!which.matcher(path).matches()) throw new IOException("This app doesn’t use the file " + path);
        return path;
    }
}
