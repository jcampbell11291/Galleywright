package io.github.jcampbell11291.galleywright.mobile;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.net.Uri;
import android.os.Bundle;
import android.provider.DocumentsContract;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Saving in a folder of the phone's shared storage, through Android's own
 * document provider. First make the folder Documents/Galley test.galley with a
 * project.json in it and open it in the app once, which gives the access this
 * needs. It empties that folder. Plain Instrumentation, so it needs no test libraries:
 * adb shell am instrument -w io.github.jcampbell11291.galleywright.mobile.test/io.github.jcampbell11291.galleywright.mobile.StorageTest
 */
public final class StorageTest extends Instrumentation {
    private static final String A = "01MAWCFJFN1PVV0TQC2VPDVE17";
    private static final String B = "01MAWCFJFMSMZ306T5Y7NJHVGY";
    private static final String DIR = "/sdcard/Documents/Galley test.galley";
    private static final String SCENE = "manuscript/" + A + ".json";
    private final StringBuilder log = new StringBuilder();

    @Override
    public void onCreate(Bundle b) {
        super.onCreate(b);
        start();
    }

    @Override
    public void onStart() {
        Bundle out = new Bundle();
        try {
            run();
            out.putString("stream", log + "ALL PASSED\n");
            finish(Activity.RESULT_OK, out);
        } catch (Throwable e) {
            out.putString("stream", log + "FAILED " + android.util.Log.getStackTraceString(e));
            finish(Activity.RESULT_CANCELED, out);
        }
    }

    private void run() throws Exception {
        shell("rm -rf '" + DIR + "'");
        shell("mkdir -p '" + DIR + "/manuscript'");
        put("project.json", "{}");
        put(SCENE, "old “é” 🕰");
        Context app = getTargetContext();
        String book = DocumentsContract.buildTreeDocumentUri("com.android.externalstorage.documents", "primary:Documents/Galley test.galley").toString();
        Books books = new Books(app);
        check("a picked book is kept", books.add(Uri.parse(book)).getString("name"), "Galley test.galley");
        check("and listed", books.list().getJSONObject(0).getString("id"), book);

        check("name", new PickedFolder(app.getContentResolver(), Uri.parse(book)).name(), "Galley test.galley");
        check("read", read(books, book, SCENE), "old “é” 🕰");
        check("a file that isn't there", new JSONArray(books.read(book, new JSONArray().put("manuscript/" + B + ".json")).toString()).isNull(0), true);

        String shorter = "new “ü”";
        check("save", books.save(book, SCENE, shorter, "old “é” 🕰").getBoolean("ok"), true);
        check("the shorter text leaves nothing of the longer", cat(SCENE), shorter);

        put(SCENE, "from the PC");
        JSONObject r = books.save(book, SCENE, "from the phone", shorter);
        check("a changed file is not written", r.getBoolean("ok"), false);
        check("and what it holds is told", r.getString("current"), "from the PC");
        check("and stays", cat(SCENE), "from the PC");

        // A sync app usually writes a new file and renames it over the old one.
        put("manuscript/tmp", "swapped in");
        shell("mv '" + DIR + "/manuscript/tmp' '" + DIR + "/" + SCENE + "'");
        check("a swapped file is read", read(books, book, SCENE), "swapped in");
        check("and saved", books.save(book, SCENE, "after the swap", "swapped in").getBoolean("ok"), true);
        check("in place", cat(SCENE), "after the swap");

        put("manuscript/" + B + ".json", "came later");
        check("a file that arrived later is found", read(books, book, "manuscript/" + B + ".json"), "came later");

        String snap = "snapshots/" + A + "/" + B + ".json";
        books.create(book, snap, "kept");
        check("a snapshot has its exact name, in new folders", cat(snap), "kept");
        refused("a snapshot is never written over", () -> books.create(book, snap, "again"));
        String snap2 = "snapshots/" + A + "/" + A + ".json";
        books.create(book, snap2, "second");
        check("a second goes beside it", cat(snap2), "second");
        check("no stray folders", shell("ls '" + DIR + "'").trim().replace("\n", " "), "manuscript project.json snapshots");

        // The app was stopped half way through writing.
        LocalFolder own = new LocalFolder(new File(app.getFilesDir(), "state"));
        String note = new JSONObject().put("book", book).put("path", SCENE).put("text", "the whole text").toString();
        own.overwrite("saving.json", note);
        put(SCENE, "the who");
        check("a save cut short is ended", read(books, book, SCENE), "the whole text");
        check("and its note is gone", own.read("saving.json"), null);
        own.overwrite("saving.json", note);
        put(SCENE, "another device's text");
        check("but not over someone else's text", read(books, book, SCENE), "another device's text");

        refused("project.json can't be saved", () -> books.save(book, "project.json", "x", "{}"));
        refused("nor a path outside the book", () -> books.read(book, new JSONArray().put("../x.json")));
        shell("rm '" + DIR + "/" + SCENE + "'");
        check("a deleted file isn't made again", books.save(book, SCENE, "x", "another device's text").isNull("current"), true);
        check("really", shell("ls '" + DIR + "/manuscript'").contains(A), false);
        books.forget(book);
        check("a book taken off the list is off it", books.list().length(), 0);
        shell("rm -rf '" + DIR + "'");
    }

    private interface Try {
        void run() throws Exception;
    }

    private void refused(String what, Try t) throws Exception {
        try {
            t.run();
        } catch (IOException e) {
            log.append("ok  ").append(what).append('\n');
            return;
        }
        throw new AssertionError(what);
    }

    private void check(String what, Object got, Object want) {
        if (!String.valueOf(got).equals(String.valueOf(want))) throw new AssertionError(what + ": got <" + got + ">, wanted <" + want + ">");
        log.append("ok  ").append(what).append('\n');
    }

    private static String read(Books b, String book, String path) throws Exception {
        return b.read(book, new JSONArray().put(path)).getString(0);
    }

    // Files are made and looked at from the shell: another program than the app, as a sync app is.
    private void put(String path, String text) throws IOException {
        StringBuilder s = new StringBuilder();
        for (byte b : text.getBytes(StandardCharsets.UTF_8)) s.append(String.format("\\x%02x", b));
        shell("printf '" + s + "' > '" + DIR + "/" + path + "'");
    }

    private String cat(String path) throws IOException {
        return shell("cat '" + DIR + "/" + path + "'");
    }

    private String shell(String cmd) throws IOException {
        // executeShellCommand splits on spaces and knows no quotes, so the command goes to sh by its input.
        android.os.ParcelFileDescriptor[] p = getUiAutomation().executeShellCommandRwe("sh");
        try (java.io.OutputStream in = new android.os.ParcelFileDescriptor.AutoCloseOutputStream(p[1])) {
            in.write((cmd + "\n").getBytes(StandardCharsets.UTF_8));
        }
        try (InputStream out = new FileInputStream(p[0].getFileDescriptor()); InputStream err = new FileInputStream(p[2].getFileDescriptor())) {
            String o = new String(out.readAllBytes(), StandardCharsets.UTF_8);
            String e = new String(err.readAllBytes(), StandardCharsets.UTF_8);
            if (!e.isEmpty()) throw new IOException(cmd + ": " + e);
            return o;
        }
    }
}
