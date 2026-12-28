package io.github.jcampbell11291.galleywright.mobile;

import java.io.IOException;

/** A book's files. Paths use forward slashes, from the book's folder. */
interface Folder {
    /** The file's text, or null if there is no such file. */
    String read(String path) throws IOException;

    /** Replace the text of a file that is there. */
    void overwrite(String path, String text) throws IOException;

    /** Write a new file, making the folders it is in. */
    void create(String path, String text) throws IOException;
}
