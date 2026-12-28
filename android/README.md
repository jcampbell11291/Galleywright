# Galleywright for Android (early test)

A companion to the desktop app: open a book folder on the phone, open a scene, type, save. It has no page preview, export or planning tools.

- The page is in `src/mobile/` and shares the book format and the editor with the desktop app.
- The Android side (`app/`) is a WebView, file access and nothing more. It uses no libraries and asks for no permissions, the internet included.
- It reads `project.json` and the scenes. It writes scenes, and snapshots when a scene was changed in two places at once. It never writes `project.json`.
- It doesn't sync. The book folder on the phone has to be kept in step by something else.

## Build

Needs JDK 17 or later, the Android SDK (platform 36) and Gradle 8.14.

```
npm ci
npm run build:mobile
cd android && gradle assembleRelease
```

Set `GALLEY_ANDROID_KEY` (a keystore, alias `galleywright-test`) and `GALLEY_ANDROID_KEY_PASS` to sign with a lasting key. Without them the build uses the computer's debug key.

## Test

```
npx vitest run tests/unit/mobile-session.test.ts
npm run build:mobile && npx playwright test -c playwright.mobile.config.ts --trace off
```

The Java file handling has a test of its own, `StorageTest`, which runs on an emulator or a phone. How to run it is at the top of its file.
