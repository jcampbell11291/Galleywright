package io.github.jcampbell11291.galleywright.mobile;

import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

/** A folder in the app's own storage: the sample book, and the journal of saves. */
final class LocalFolder implements Folder {
    private final File root;

    LocalFolder(File root) {
        this.root = root;
    }

    @Override
    public String read(String path) throws IOException {
        File f = new File(root, path);
        return f.isFile() ? new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8) : null;
    }

    @Override
    public void overwrite(String path, String text) throws IOException {
        File f = new File(root, path);
        Files.createDirectories(f.getParentFile().toPath());
        AtomicFile a = new AtomicFile(f);
        FileOutputStream out = a.startWrite();
        try {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            a.finishWrite(out);
        } catch (IOException e) {
            a.failWrite(out);
            throw e;
        }
    }

    @Override
    public void create(String path, String text) throws IOException {
        if (new File(root, path).exists()) throw new IOException("There is already a file called " + path);
        overwrite(path, text);
    }

    void delete(String path) {
        new File(root, path).delete();
    }
}
