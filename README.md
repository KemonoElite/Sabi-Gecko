# Sabi Gecko

A lightweight Android app for Facebook, built on Mozilla's **GeckoView** engine
with **uBlock Origin** built in, and its logic written in **Rust**.

It's a separate project from [Sabi](https://github.com/KemonoElite/Sabi), which
uses Android's built-in WebView through Tauri. Sabi Gecko carries its own
browser engine, so it can run real browser extensions.

## How it fits together

```
core/                         Rust: everything that decides something
  src/app.rs                  commands + the "effects" Android carries out
  src/settings.rs, ui.rs      settings and the settings screen (rendered as HTML)
  src/urls.rs                 which links stay in the app, link cleaning
  src/naming.rs, media.rs     download names, MP4/PNG tags, clipboard images
  src/jni_api.rs              the two functions Kotlin calls
android/                      Kotlin shell around GeckoView
  app/src/main/java/…/        MainActivity, Effects, Prompts, Gecko, UblockActivity
  app/src/main/assets/extensions/
    bridge/                   Sabi Gecko's own built-in extension
      content.js              page bridges, settings screen, back button
      background.js           runs scripts/*.js in Facebook's page
      scripts/                page scripts: ad blocking, hiding reels/stories/…,
                              download and copy buttons, reels seek bar
    ublock/                   uBlock Origin (downloaded by CI, not committed)
fdroid/                       F-Droid repo config and app listing
icons/                        app icon (SVG master)
```

Every call goes the same way. The page or Android sends a command to the Rust
core (`Core.call("save_media", {...})`). The core returns a value plus a list
of effects, such as *save this file to Downloads*, *colour the bars*, *go back*
or *open this link in the browser*. The Kotlin side carries those out and
decides nothing itself.

Kotlin is only needed where Android requires it: GeckoView, the window and
system bars, MediaStore, the clipboard and file pickers.

## Building

GitHub Actions (`.github/workflows/android.yml`) does everything on each push:

1. tests the Rust core;
2. builds `libsabi_core.so` for arm64 with `cargo-ndk`;
3. downloads the newest uBlock Origin Firefox build from its GitHub releases
   and unpacks it into `assets/extensions/ublock/`;
4. builds the APK with Gradle, using the **newest GeckoView release**;
5. signs it. On a `vX.Y.Z` tag it also creates a release and updates the F-Droid repo.

The run summary shows the GeckoView and uBlock Origin versions and the APK size.

### Keeping it secure

GeckoView is a full browser engine, and Mozilla ships security fixes for it every
few weeks. Android's system WebView is updated by Google; this one isn't. **Tag a
new release regularly**, at least once a month, so users get the latest
GeckoView. Each build picks it up automatically.

### Signing

Add these repository secrets. Releases refuse to build without them, because
Android and F-Droid only install updates signed with the same key.

| Secret | Value |
|---|---|
| `KEYSTORE_FILE` | `base64 -w0 release.jks` |
| `KEYSTORE_PASSWORD` / `KEY_PASSWORD` | keystore and key passwords |
| `KEY_ALIAS` | key alias |

### Locally

Needs the Android SDK and NDK, Rust with `aarch64-linux-android`, `cargo-ndk`
and JDK 17. Gradle comes from the wrapper in `android/` (it downloads 9.6.1).

```sh
cargo ndk -t arm64-v8a --platform 26 -o android/app/src/main/jniLibs build --release -p sabi-core
gh release download -R gorhill/uBlock --pattern '*firefox*.xpi' -D /tmp/ublock
unzip -o /tmp/ublock/*.xpi -d android/app/src/main/assets/extensions/ublock
(cd android && ./gradlew assembleDebug)
```

## F-Droid repo

Same setup as Sabi's. Once the signing secrets are in place and the first tag
is pushed, set *Settings → Pages → Source* to the `gh-pages` branch. Then add
<https://kemonoelite.github.io/sabi-gecko/repo> in F-Droid, Droid-ify or Neo
Store. The fingerprint is on that page and in each release run's summary.

## Status

This is the first version. The Rust core and the extension are tested; the
Android app has only been checked against GeckoView's published API. The
first CI runs and the first install will be the real test. When something
on the page side fails, Sabi Gecko shows a toast starting with "Sabi Gecko:".
A screenshot of that toast is the quickest way to get it fixed.

Sabi Gecko tells Facebook it's Chrome (see `core/src/urls.rs`). Facebook
gives Firefox an older-style mobile site, and the page scripts (gear button,
download buttons, …) only know the one Chrome gets.

Settings: the gear button next to Facebook's own buttons, or long-press the
app icon and pick **Settings**, which works even if the gear is missing.

Not done yet: notifications, Messenger calls (camera/microphone are refused),
the per-site uBlock Origin popup (its full dashboard is under Settings).

## License

GPL-3.0, like Sabi and Nobook, which it started from. Bundles uBlock Origin
(GPL-3.0) and GeckoView (MPL-2.0).
