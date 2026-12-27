package io.github.jcampbell11291.galleywright.mobile;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import java.io.ByteArrayOutputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;

/** A folder the writer picked, reached through Android's own file access. */
final class PickedFolder implements Folder {
    private final ContentResolver files;
    private final Uri tree;
    /** What is in each folder looked at so far: names to document ids. */
    private final Map<String, Map<String, String>> seen = new HashMap<>();

    PickedFolder(ContentResolver files, Uri tree) {
        this.files = files;
        this.tree = tree;
    }

    String name() throws IOException {
        Uri u = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        try (Cursor c = files.query(u, new String[] {Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (RuntimeException e) {
            throw unreachable(e);
        }
        throw unreachable(null);
    }

    @Override
    public String read(String path) throws IOException {
        // A sync app may have replaced the file since the folder was listed, so look twice.
        for (int i = 0; ; i++) {
            String id = find(path, i > 0);
            if (id == null) {
                if (i > 0) return null;
                continue;
            }
            try (InputStream in = files.openInputStream(uri(id))) {
                if (in == null) throw new FileNotFoundException(path);
                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] b = new byte[16384];
                for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            } catch (FileNotFoundException | IllegalArgumentException e) {
                if (i > 0) return null;
            } catch (SecurityException e) {
                throw unreachable(e);
            }
        }
    }

    @Override
    public void overwrite(String path, String text) throws IOException {
        String id = find(path, false);
        if (id == null) throw new FileNotFoundException("The file " + path + " isn’t there any more.");
        put(id, text);
    }

    @Override
    public void create(String path, String text) throws IOException {
        int cut = path.lastIndexOf('/');
        String dir = cut < 0 ? "" : path.substring(0, cut);
        String name = path.substring(cut + 1);
        String parent = makeDirs(dir);
        if (list(dir, parent, true).containsKey(name)) throw new IOException("There is already a file called " + path);
        put(add(dir, parent, name, "application/json"), text);
    }

    private void put(String id, String text) throws IOException {
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        try (ParcelFileDescriptor fd = files.openFileDescriptor(uri(id), "wt")) {
            if (fd == null) throw new IOException("The file couldn’t be opened for writing.");
            try (FileOutputStream out = new FileOutputStream(fd.getFileDescriptor())) {
                out.write(bytes);
                out.flush();
                try {
                    fd.getFileDescriptor().sync();
                } catch (IOException e) {
                    // Some providers hand out a pipe, which can't be synced. The save is read back anyway.
                }
            }
        } catch (RuntimeException e) {
            throw unreachable(e);
        }
    }

    private String makeDirs(String dir) throws IOException {
        String at = DocumentsContract.getTreeDocumentId(tree);
        if (dir.isEmpty()) return at;
        String path = "";
        for (String part : dir.split("/")) {
            String next = list(path, at, false).get(part);
            if (next == null) next = list(path, at, true).get(part);
            at = next != null ? next : add(path, at, part, Document.MIME_TYPE_DIR);
            path = path.isEmpty() ? part : path + "/" + part;
        }
        return at;
    }

    private String add(String dir, String parent, String name, String type) throws IOException {
        try {
            Uri made = DocumentsContract.createDocument(files, uri(parent), type, name);
            if (made == null) throw new IOException("Couldn’t make " + name + " in the book’s folder.");
            seen.remove(dir);
            String id = DocumentsContract.getDocumentId(made);
            // Android may change a name it is given, and the desktop app goes by the name.
            if (!id.equals(list(dir, parent, true).get(name))) {
                DocumentsContract.deleteDocument(files, made);
                seen.remove(dir);
                throw new IOException("Android wouldn’t make a file called " + name + " in the book’s folder.");
            }
            return id;
        } catch (RuntimeException e) {
            throw unreachable(e);
        }
    }

    private String find(String path, boolean fresh) throws IOException {
        String at = DocumentsContract.getTreeDocumentId(tree);
        String dir = "";
        for (String part : path.split("/")) {
            at = list(dir, at, fresh).get(part);
            if (at == null) return null;
            dir = dir.isEmpty() ? part : dir + "/" + part;
        }
        return at;
    }

    private Map<String, String> list(String dir, String id, boolean fresh) throws IOException {
        Map<String, String> kids = fresh ? null : seen.get(dir);
        if (kids != null) return kids;
        kids = new HashMap<>();
        Uri u = DocumentsContract.buildChildDocumentsUriUsingTree(tree, id);
        try (Cursor c = files.query(u, new String[] {Document.COLUMN_DISPLAY_NAME, Document.COLUMN_DOCUMENT_ID}, null, null, null)) {
            if (c == null) throw unreachable(null);
            while (c.moveToNext()) kids.put(c.getString(0), c.getString(1));
        } catch (RuntimeException e) {
            throw unreachable(e);
        }
        seen.put(dir, kids);
        return kids;
    }

    private Uri uri(String id) {
        return DocumentsContract.buildDocumentUriUsingTree(tree, id);
    }

    private static IOException unreachable(Exception e) {
        return new IOException("The book’s folder can’t be reached. If it was moved or renamed, open it again.", e);
    }
}
