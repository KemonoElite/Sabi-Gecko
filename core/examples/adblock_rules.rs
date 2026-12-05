//! Prints the ad blocker's rules as JSON, for the page tests in tests/page.
//! `cargo run -q -p sabi-core --example adblock_rules [locale]`
use sabi_core::app::{App, Config};

fn main() {
    let dir = std::env::temp_dir().join(format!("sabi-rules-{}", std::process::id()));
    let app = App::new(Config {
        config_dir: dir.join("config"),
        cache_dir: dir.join("cache"),
        identifier: "io.github.kemonoelite.sabigecko".into(),
        version: "0".into(),
        locale: std::env::args().nth(1).unwrap_or_else(|| "en".into()),
        landscape: false,
        smallest_width_dp: 400,
    });
    let reply = serde_json::to_value(app.handle("adblock_rules", serde_json::json!({}))).unwrap();
    println!("{}", reply["value"]);
    let _ = std::fs::remove_dir_all(dir);
}
