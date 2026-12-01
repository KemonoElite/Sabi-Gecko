//! Which page scripts run. The scripts themselves are files in the bridge
//! extension (`android/app/src/main/assets/extensions/bridge/scripts/`); the
//! extension asks the core for this list after each page load.

use crate::settings::Settings;

struct Script {
    file: &'static str,
    enabled: fn(&Settings) -> bool,
}

/// `scripts.js` defines helpers the others use, so it goes first.
const SCRIPTS: &[Script] = &[
    Script { file: "scripts.js", enabled: |_| true },
    Script { file: "adblock.js", enabled: |s| s.remove_ads },
    Script { file: "download_content.js", enabled: |s| s.download_content },
    Script { file: "copy_to_clipboard.js", enabled: |s| s.copy_to_clipboard },
    Script { file: "reels_timeline.js", enabled: |s| s.reels_timeline },
    Script { file: "sticky_navbar.js", enabled: |s| s.sticky_navbar },
    // This script *disables* pinch-to-zoom, so it runs when zoom is off.
    Script { file: "pinch_to_zoom.js", enabled: |s| !s.pinch_to_zoom },
    Script { file: "amoled_black.js", enabled: |s| s.amoled_black },
    Script { file: "hide_suggested.js", enabled: |s| s.hide_suggested },
    Script { file: "hide_reels.js", enabled: |s| s.hide_reels },
    Script { file: "hide_stories.js", enabled: |s| s.hide_stories },
    Script { file: "hide_pymk.js", enabled: |s| s.hide_people_you_may_know },
    Script { file: "hide_groups.js", enabled: |s| s.hide_groups },
];

/// File names of the scripts to run, in order.
pub fn enabled(settings: &Settings) -> Vec<&'static str> {
    SCRIPTS.iter().filter(|s| (s.enabled)(settings)).map(|s| s.file).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn picks_scripts_from_settings() {
        let s = Settings { remove_ads: false, hide_reels: true, pinch_to_zoom: true, ..Default::default() };
        let files = enabled(&s);
        assert_eq!(files[0], "scripts.js");
        assert!(files.contains(&"hide_reels.js"));
        assert!(!files.contains(&"adblock.js"));
        assert!(!files.contains(&"pinch_to_zoom.js"));
    }

    #[test]
    fn every_script_exists_in_the_extension() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../android/app/src/main/assets/extensions/bridge/scripts");
        for s in SCRIPTS {
            assert!(dir.join(s.file).is_file(), "missing {}", s.file);
        }
    }
}
