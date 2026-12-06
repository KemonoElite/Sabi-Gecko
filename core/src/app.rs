//! The app's state and the commands the Android shell and the bridge
//! extension send. Every command returns a value for the caller plus a list
//! of [`Effect`]s: things only Android can do (save a file, colour the bars,
//! go back). The Kotlin side carries them out without deciding anything.

use crate::adblock;
use crate::color::{self, Rgba};
use crate::i18n::Strings;
use crate::media::{self, MediaError};
use crate::naming::{self, MediaInfo};
use crate::scripts;
use crate::settings::SettingsStore;
use crate::ui::{self, Back, BackAction, Overlay, PageBack, UiEvent};
use crate::urls::{self, Navigation};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// Where the app's own repo lives (settings footer).
pub const REPO_URL: &str = "https://github.com/KemonoElite/sabi-gecko";

/// What Android tells the core at start-up.
#[derive(Debug, Clone, Deserialize)]
pub struct Config {
    /// For settings.json.
    pub config_dir: PathBuf,
    /// For temporary download and clipboard files.
    pub cache_dir: PathBuf,
    pub identifier: String,
    pub version: String,
    /// BCP 47 tag, e.g. `de-DE`.
    #[serde(default)]
    pub locale: String,
    #[serde(default)]
    pub landscape: bool,
    #[serde(default)]
    pub smallest_width_dp: u32,
}

/// Something for the Android side to do.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Effect {
    /// Colour behind the status/navigation bars; hide them when immersive.
    SystemBars { color: i32, light: bool, immersive: bool },
    /// Which color scheme pages are told the user prefers: dark when
    /// AMOLED Black is on (it only works on Facebook's dark theme), else the
    /// phone's own setting.
    ColorScheme { dark: bool },
    /// Whether the app turns with the phone (`free`), or stays upright and
    /// only a full-screen video turns.
    Orientation { free: bool },
    /// Switch between Facebook's mobile and desktop site, sending `ua`.
    UserAgent { desktop: bool, ua: String },
    Reload,
    GoBack,
    Exit,
    /// Open in another app (browser, YouTube, …).
    OpenExternal { url: String },
    /// Show uBlock Origin's dashboard.
    OpenUblock,
    /// Show uBlock Origin's popup for the current page (as its toolbar
    /// button would in Firefox).
    OpenUblockPopup,
    Toast { text: String },
    /// Copy `path` into Downloads as `name`, then delete it; toast the result.
    SaveDownload { path: String, mime: String, name: String, ok: String, failed: String },
    /// Put the PNG at `path` on the clipboard; toast the result.
    CopyImage { path: String, ok: String, failed: String },
}

/// The answer to one command.
#[derive(Debug, Serialize)]
pub struct Reply {
    pub value: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub effects: Vec<Effect>,
}

impl Reply {
    fn ok(value: impl Serialize, effects: Vec<Effect>) -> Self {
        Reply { value: serde_json::to_value(value).unwrap_or(Value::Null), error: None, effects }
    }

    fn error(message: impl Into<String>) -> Self {
        Reply { value: Value::Null, error: Some(message.into()), effects: Vec::new() }
    }
}

pub struct App {
    settings: SettingsStore,
    cache_dir: PathBuf,
    identifier: String,
    version: String,
    strings: Strings,
    /// Tablet or landscape: desktop layout is forced on.
    auto_desktop: bool,
    /// Smallest width 600dp or more. Tablets always turn with the device.
    tablet: bool,
    /// Colour of Facebook's top bar, mirrored onto the system bars.
    theme: Mutex<Rgba>,
    overlay: Mutex<Overlay>,
    /// When the page last said "scrolled to top"; a quick second back press exits.
    exit_armed_at: Mutex<Option<Instant>>,
    /// Ads hidden since the app started, shown in settings.
    ads_hidden: AtomicU64,
}

#[derive(Deserialize)]
struct UrlArgs {
    url: String,
}

#[derive(Deserialize)]
struct KeyArgs {
    key: String,
}

#[derive(Deserialize)]
struct EventArgs {
    event: UiEvent,
}

#[derive(Deserialize)]
struct PageResultArgs {
    result: String,
    #[serde(default)]
    can_go_back: bool,
}

#[derive(Deserialize)]
struct CountArgs {
    count: u64,
}

#[derive(Deserialize)]
struct ColorArgs {
    color: String,
}

#[derive(Deserialize)]
struct MediaArgs {
    data: String,
    #[serde(default)]
    mime: String,
    #[serde(default)]
    info: Option<MediaInfo>,
}

fn args<T: for<'de> Deserialize<'de>>(v: Value) -> Result<T, String> {
    serde_json::from_value(v).map_err(|e| format!("bad arguments: {e}"))
}

impl App {
    pub fn new(cfg: Config) -> Self {
        let tablet = cfg.smallest_width_dp >= 600;
        let settings = SettingsStore::load(&cfg.config_dir);
        // A phone held sideways only counts if the app turns with it;
        // otherwise it's about to be turned upright.
        let wide = tablet || (cfg.landscape && settings.get().rotate_with_device);
        settings.update(|s| s.apply_auto_desktop(wide));
        App {
            settings,
            cache_dir: cfg.cache_dir,
            identifier: cfg.identifier,
            version: cfg.version,
            strings: Strings::for_locale(&cfg.locale),
            auto_desktop: wide,
            tablet,
            theme: Mutex::new(Rgba::TRANSPARENT),
            overlay: Mutex::new(Overlay::Closed),
            exit_armed_at: Mutex::new(None),
            ads_hidden: AtomicU64::new(0),
        }
    }

    /// Runs one command. Never panics on bad input; errors come back in
    /// [`Reply::error`].
    pub fn handle(&self, cmd: &str, a: Value) -> Reply {
        let result = match cmd {
            "startup" => Ok(self.startup()),
            "classify" => args::<UrlArgs>(a).map(|a| self.classify(&a.url)),
            "page_started" => Ok(self.page_started()),
            "page_scripts" => Ok(Reply::ok(scripts::enabled(&self.settings.get()), vec![])),
            "adblock_rules" => Ok(Reply::ok(adblock::rules(&self.strings), vec![])),
            "ads_hidden" => args::<CountArgs>(a).map(|a| {
                // The page sends small batches; anything huge is a bug, not ads.
                self.ads_hidden.fetch_add(a.count.min(1000), Ordering::Relaxed);
                Reply::ok(Value::Null, vec![])
            }),
            "settings_open" => Ok(self.settings_open()),
            "settings_event" => args::<EventArgs>(a).map(|a| self.settings_event(a.event)),
            "back_pressed" => Ok(self.back_pressed()),
            "back_page_result" => args::<PageResultArgs>(a).map(|a| self.back_page_result(&a.result, a.can_go_back)),
            "theme_color" => args::<ColorArgs>(a).map(|a| self.theme_color(&a.color)),
            "save_media" => args::<MediaArgs>(a).map(|a| self.save_media(a)),
            "copy_image" => args::<MediaArgs>(a).map(|a| self.copy_image(&a.data)),
            // A translated message, for toasts the app shows itself.
            "text" => args::<KeyArgs>(a).map(|a| Reply::ok(self.t(&a.key), vec![])),
            _ => Err(format!("unknown command {cmd}")),
        };
        result.unwrap_or_else(Reply::error)
    }

    fn t(&self, key: &str) -> String {
        self.strings.get(key).to_owned()
    }

    fn overlay(&self) -> Overlay {
        *self.overlay.lock().unwrap()
    }

    fn bars(&self) -> Effect {
        let theme = *self.theme.lock().unwrap();
        // The settings screen keeps the bars visible even in immersive mode.
        let immersive = self.settings.get().immersive_mode && self.overlay() == Overlay::Closed;
        Effect::SystemBars { color: theme.to_argb(), light: theme.is_light(), immersive }
    }

    /// Changes what's open; returns the bars effect when that changes them.
    fn set_overlay(&self, next: Overlay) -> Vec<Effect> {
        let was = std::mem::replace(&mut *self.overlay.lock().unwrap(), next);
        if (was == Overlay::Closed) != (next == Overlay::Closed) { vec![self.bars()] } else { vec![] }
    }

    fn render(&self, overlay: Overlay) -> String {
        let settings = self.settings.get();
        ui::Screen {
            settings: &settings,
            auto_desktop: self.auto_desktop,
            tablet: self.tablet,
            strings: self.strings,
            identifier: &self.identifier,
            version: &self.version,
            ads_hidden: self.ads_hidden.load(Ordering::Relaxed),
        }
        .render(overlay)
    }

    fn startup(&self) -> Reply {
        let desktop = self.settings.get().desktop_layout;
        Reply::ok(
            json!({ "desktop": desktop, "user_agent": urls::user_agent(desktop), "home": urls::HOME_URL }),
            vec![self.bars(), self.color_scheme(), self.orientation()],
        )
    }

    fn orientation(&self) -> Effect {
        Effect::Orientation { free: self.tablet || self.settings.get().rotate_with_device }
    }

    fn color_scheme(&self) -> Effect {
        Effect::ColorScheme { dark: self.settings.get().amoled_black }
    }

    /// Whether a top-level navigation may load. External links are opened
    /// in another app instead.
    fn classify(&self, url: &str) -> Reply {
        let Ok(parsed) = url::Url::parse(url) else {
            return Reply::ok("deny", vec![]);
        };
        match urls::classify(&parsed) {
            Navigation::Allow => Reply::ok("allow", vec![]),
            Navigation::Block => Reply::ok("deny", vec![]),
            Navigation::OpenExternal(link) => Reply::ok("deny", vec![Effect::OpenExternal { url: link }]),
        }
    }

    /// A new page has none of our UI on it yet.
    fn page_started(&self) -> Reply {
        *self.exit_armed_at.lock().unwrap() = None;
        Reply::ok(Value::Null, self.set_overlay(Overlay::Closed))
    }

    fn settings_open(&self) -> Reply {
        let effects = self.set_overlay(Overlay::Main);
        Reply::ok(self.render(Overlay::Main), effects)
    }

    /// A tap on the settings screen. Returns the new HTML, or null to close it.
    fn settings_event(&self, event: UiEvent) -> Reply {
        let overlay = self.overlay();
        if overlay == Overlay::Closed {
            return Reply::ok(Value::Null, vec![]);
        }
        let mut effects = Vec::new();
        let next = match event {
            UiEvent::Toggle { key } => {
                let locked = (key == "desktop_layout" && self.auto_desktop) || (key == "rotate_with_device" && self.tablet);
                if !locked {
                    self.settings.update(|s| {
                        if let Some(on) = s.get(&key) {
                            s.set(&key, !on);
                        }
                    });
                }
                overlay
            }
            UiEvent::OpenFeed => Overlay::Feed,
            UiEvent::CloseFeed => Overlay::Main,
            UiEvent::Close => Overlay::Closed,
            UiEvent::About => {
                effects.push(Effect::OpenExternal { url: REPO_URL.into() });
                overlay
            }
            UiEvent::Ublock => {
                effects.push(Effect::OpenUblock);
                overlay
            }
            // The settings screen closes first: it sits on top of Facebook's
            // page, and uBlock Origin's element picker would pick it.
            UiEvent::UblockPopup => {
                effects.push(Effect::OpenUblockPopup);
                Overlay::Closed
            }
            UiEvent::Apply => {
                // New user agent and bars, then reload so the new set of
                // page scripts runs.
                *self.theme.lock().unwrap() = Rgba::TRANSPARENT;
                effects.extend(self.set_overlay(Overlay::Closed));
                effects.retain(|e| !matches!(e, Effect::SystemBars { .. }));
                effects.push(self.bars());
                let desktop = self.settings.get().desktop_layout;
                effects.push(Effect::UserAgent { desktop, ua: urls::user_agent(desktop).to_owned() });
                effects.push(self.color_scheme());
                effects.push(self.orientation());
                effects.push(Effect::Reload);
                return Reply::ok(Value::Null, effects);
            }
        };
        effects.extend(self.set_overlay(next));
        let html = (next != Overlay::Closed).then(|| self.render(next));
        Reply::ok(html, effects)
    }

    /// The Android back button, first step. The value goes to the page.
    fn back_pressed(&self) -> Reply {
        let armed = *self.exit_armed_at.lock().unwrap();
        match ui::back_pressed(self.overlay(), armed, Instant::now()) {
            Back::Show(Overlay::Closed) => Reply::ok(BackAction::CloseSettings, self.set_overlay(Overlay::Closed)),
            Back::Show(next) => {
                let effects = self.set_overlay(next);
                Reply::ok(BackAction::Render { html: self.render(next) }, effects)
            }
            Back::Page => Reply::ok(BackAction::AskPage, vec![]),
            Back::Exit => Reply::ok(BackAction::Nothing, vec![Effect::Exit]),
        }
    }

    /// Second step: what the page's `backHandlerNB()` returned.
    fn back_page_result(&self, result: &str, can_go_back: bool) -> Reply {
        let effects = match ui::page_result(result, can_go_back) {
            PageBack::Scrolling => {
                *self.exit_armed_at.lock().unwrap() = Some(Instant::now());
                vec![]
            }
            PageBack::Exit => vec![Effect::Exit],
            PageBack::History => vec![Effect::GoBack],
            PageBack::Done => vec![],
        };
        Reply::ok(BackAction::Nothing, effects)
    }

    fn theme_color(&self, color: &str) -> Reply {
        let Some(c) = color::parse(color) else { return Reply::ok(Value::Null, vec![]) };
        let changed = std::mem::replace(&mut *self.theme.lock().unwrap(), c) != c;
        Reply::ok(Value::Null, if changed { vec![self.bars()] } else { vec![] })
    }

    fn save_media(&self, a: MediaArgs) -> Reply {
        let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs() as i64);
        let named = naming::describe(&a.info.unwrap_or_default(), now);
        let tags = media::Tags {
            title: named.title.as_deref(),
            author: named.author.as_deref(),
            description: named.description.as_deref(),
            keywords: &named.tags,
        };
        let result = (|| -> Result<Effect, MediaError> {
            let file = media::prepare_download(&a.data, &a.mime, tags)?;
            let (path, _) = media::write_temp(&self.cache_dir.join("downloads"), "", &file)?;
            if media::is_mp4(file.extension) {
                media::tag_video(&path, tags);
            }
            Ok(Effect::SaveDownload {
                path: path.to_string_lossy().into_owned(),
                mime: file.mime,
                name: format!("{}.{}", named.stem, file.extension),
                ok: self.t("saved_to_downloads"),
                failed: self.t("failed_to_save_file"),
            })
        })();
        match result {
            Ok(effect) => Reply::ok(Value::Null, vec![effect]),
            Err(e) => Reply::ok(Value::Null, vec![Effect::Toast { text: self.t(e.message_key(false)) }]),
        }
    }

    fn copy_image(&self, data: &str) -> Reply {
        let dir = self.cache_dir.join("clipboard_images");
        media::remove_older_than(&dir, Duration::from_secs(3600));
        let result = media::prepare_clipboard(data).and_then(|file| media::write_temp(&dir, "clipboard_", &file));
        match result {
            Ok((path, _)) => Reply::ok(
                Value::Null,
                vec![Effect::CopyImage {
                    path: path.to_string_lossy().into_owned(),
                    ok: self.t("image_copied_to_clipboard"),
                    failed: self.t("failed_to_copy_image"),
                }],
            ),
            Err(e) => Reply::ok(Value::Null, vec![Effect::Toast { text: self.t(e.message_key(true)) }]),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    fn app(landscape: bool) -> (App, PathBuf) {
        let dir = std::env::temp_dir().join(format!(
            "sabi-core-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let cfg = Config {
            config_dir: dir.join("config"),
            cache_dir: dir.join("cache"),
            identifier: "io.github.kemonoelite.sabigecko".into(),
            version: "0.1.0".into(),
            locale: "en-US".into(),
            landscape,
            smallest_width_dp: 400,
        };
        (App::new(cfg), dir)
    }

    fn call(app: &App, cmd: &str, a: Value) -> Value {
        serde_json::to_value(app.handle(cmd, a)).unwrap()
    }

    #[test]
    fn startup_reports_layout_and_bars() {
        let (a, dir) = app(false);
        let r = call(&a, "startup", json!({}));
        assert_eq!(r["value"]["desktop"], false);
        assert!(r["value"]["user_agent"].as_str().unwrap().contains("Mobile Safari"));
        assert_eq!(r["effects"][0]["type"], "system_bars");
        assert_eq!(r["effects"][1]["type"], "color_scheme");
        assert_eq!(r["effects"][1]["dark"], false);
        assert_eq!(r["effects"][2], json!({"type": "orientation", "free": false}));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn phone_held_sideways_only_forces_desktop_when_the_app_rotates() {
        // Upright-only (the default): it's about to be turned upright.
        let (b, dir) = app(true);
        assert_eq!(call(&b, "startup", json!({}))["value"]["desktop"], false);
        drop(b);
        // Turning with the phone: sideways means the desktop layout, as before.
        std::fs::write(dir.join("config/settings.json"), r#"{"rotate_with_device": true}"#).unwrap();
        let cfg = Config {
            config_dir: dir.join("config"),
            cache_dir: dir.join("cache"),
            identifier: "id".into(),
            version: "0.1.0".into(),
            locale: "en-US".into(),
            landscape: true,
            smallest_width_dp: 400,
        };
        let c = App::new(cfg);
        let r = call(&c, "startup", json!({}));
        assert_eq!(r["value"]["desktop"], true);
        assert_eq!(r["effects"][2], json!({"type": "orientation", "free": true}));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn rotate_with_device_toggle_and_tablets() {
        let (a, _) = app(false);
        call(&a, "settings_open", json!({}));
        let r = call(&a, "settings_event", json!({"event": {"type": "toggle", "key": "rotate_with_device"}}));
        assert!(r["value"].as_str().unwrap().contains(r#"data-key="rotate_with_device" role="switch" aria-checked="true""#));
        let r = call(&a, "settings_event", json!({"event": {"type": "apply"}}));
        assert!(r["effects"].as_array().unwrap().contains(&json!({"type": "orientation", "free": true})));

        // Tablets always turn: the switch shows on, greyed out, and stays put.
        let dir = std::env::temp_dir().join(format!("sabi-core-tablet-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let t = App::new(Config {
            config_dir: dir.join("config"),
            cache_dir: dir.join("cache"),
            identifier: "id".into(),
            version: "0.1.0".into(),
            locale: "en-US".into(),
            landscape: false,
            smallest_width_dp: 800,
        });
        assert_eq!(call(&t, "startup", json!({}))["effects"][2]["free"], true);
        call(&t, "settings_open", json!({}));
        let html = call(&t, "settings_event", json!({"event": {"type": "toggle", "key": "rotate_with_device"}}))["value"].as_str().unwrap().to_owned();
        assert!(html.contains(r#"data-key="rotate_with_device" role="switch" aria-checked="true" aria-disabled="true""#));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn classify_links() {
        let (a, _) = app(false);
        assert_eq!(call(&a, "classify", json!({"url": "https://m.facebook.com/x"}))["value"], "allow");
        let r = call(&a, "classify", json!({"url": "https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2F%3Ffbclid%3D1"}));
        assert_eq!(r["value"], "deny");
        assert_eq!(r["effects"][0], json!({"type": "open_external", "url": "https://example.com/"}));
    }

    #[test]
    fn settings_flow_and_apply() {
        let (a, _) = app(false);
        let r = call(&a, "settings_open", json!({}));
        assert!(r["value"].as_str().unwrap().contains("data-event=\"ublock\""));
        let r = call(&a, "settings_event", json!({"event": {"type": "toggle", "key": "desktop_layout"}}));
        assert!(r["value"].as_str().unwrap().contains(r#"data-key="desktop_layout" role="switch" aria-checked="true""#));
        let r = call(&a, "settings_event", json!({"event": {"type": "ublock"}}));
        assert_eq!(r["effects"][0]["type"], "open_ublock");
        assert!(r["value"].is_string(), "the dashboard opens over settings, which stay open");
        let r = call(&a, "settings_event", json!({"event": {"type": "apply"}}));
        assert!(r["value"].is_null());
        let types: Vec<_> = r["effects"].as_array().unwrap().iter().map(|e| e["type"].as_str().unwrap().to_owned()).collect();
        assert_eq!(types, ["system_bars", "user_agent", "color_scheme", "orientation", "reload"]);
        assert_eq!(r["effects"][1]["desktop"], true);
        assert!(r["effects"][1]["ua"].as_str().unwrap().contains("Windows NT"));
    }

    #[test]
    fn ublock_popup_closes_settings_first() {
        let (a, _) = app(false);
        assert!(call(&a, "settings_open", json!({}))["value"].as_str().unwrap().contains(r#"data-event="ublock_popup""#));
        let r = call(&a, "settings_event", json!({"event": {"type": "ublock_popup"}}));
        assert!(r["value"].is_null(), "settings close so the picker sees Facebook's page");
        let types: Vec<_> = r["effects"].as_array().unwrap().iter().map(|e| e["type"].as_str().unwrap().to_owned()).collect();
        assert_eq!(types, ["open_ublock_popup", "system_bars"]);
        // Back now goes to the page, not to a settings screen that's gone.
        assert_eq!(call(&a, "back_pressed", json!({}))["value"]["do"], "ask_page");
    }

    #[test]
    fn back_button_flow() {
        let (a, _) = app(false);
        call(&a, "settings_open", json!({}));
        assert_eq!(call(&a, "back_pressed", json!({}))["value"]["do"], "close_settings");
        assert_eq!(call(&a, "back_pressed", json!({}))["value"]["do"], "ask_page");
        let r = call(&a, "back_page_result", json!({"result": "false", "can_go_back": true}));
        assert_eq!(r["effects"][0]["type"], "go_back");
        call(&a, "back_page_result", json!({"result": "scrolling"}));
        let r = call(&a, "back_pressed", json!({}));
        assert_eq!(r["effects"][0]["type"], "exit");
    }

    #[test]
    fn page_scripts_follow_settings() {
        let (a, _) = app(false);
        let files = call(&a, "page_scripts", json!({}))["value"].clone();
        assert_eq!(files[0], "scripts.js");
        assert!(files.as_array().unwrap().iter().any(|f| f == "reels_timeline.js"));
    }

    #[test]
    fn adblock_rules_and_counter() {
        let (a, _) = app(false);
        let rules = call(&a, "adblock_rules", json!({}))["value"].clone();
        assert!(rules["labels"].as_array().unwrap().iter().any(|l| l == "sponsored"));
        assert_eq!(rules["placeholder"]["title"], "Ad blocked");
        call(&a, "ads_hidden", json!({"count": 3}));
        call(&a, "ads_hidden", json!({"count": 2}));
        let html = call(&a, "settings_open", json!({}))["value"].as_str().unwrap().to_owned();
        assert!(html.contains("5 hidden"));
        assert!(call(&a, "ads_hidden", json!({}))["error"].is_string());
    }

    #[test]
    fn save_media_names_and_hands_over_a_file() {
        let (a, dir) = app(false);
        let png = {
            let mut out = std::io::Cursor::new(Vec::new());
            image::RgbaImage::new(2, 2).write_to(&mut out, image::ImageFormat::Png).unwrap();
            out.into_inner()
        };
        let data = format!("data:image/png;base64,{}", base64::engine::general_purpose::STANDARD.encode(png));
        let r = call(&a, "save_media", json!({"data": data, "mime": "image/png", "info": {"author": "Jane Doe", "title": "Sunset #sky less"}}));
        let e = &r["effects"][0];
        assert_eq!(e["type"], "save_download");
        assert_eq!(e["name"], "Jane Doe - Sunset.png");
        assert!(std::path::Path::new(e["path"].as_str().unwrap()).is_file());
        assert_eq!(e["ok"], "Saved to Downloads");
        let r = call(&a, "save_media", json!({"data": "nope", "mime": "image/png"}));
        assert_eq!(r["effects"][0]["type"], "toast");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn text_is_translated() {
        let (a, _) = app(false);
        assert_eq!(call(&a, "text", json!({"key": "not_supported"}))["value"], a.t("not_supported"));
        assert_ne!(a.t("not_supported"), "not_supported");
    }

    #[test]
    fn bad_input_is_an_error_not_a_panic() {
        let (a, _) = app(false);
        assert!(call(&a, "nope", json!({}))["error"].as_str().unwrap().contains("unknown command"));
        assert!(call(&a, "classify", json!({}))["error"].as_str().unwrap().contains("bad arguments"));
    }
}
