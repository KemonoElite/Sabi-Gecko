//! Sabi Gecko's own Facebook ad blocker.
//!
//! uBlock Origin (bundled) blocks ad networks and trackers, but Facebook's
//! own ads are ordinary posts and reels served from Facebook itself, so no
//! filter list catches them reliably. This module decides how to recognise
//! them; `scripts/adblock.js` applies these rules in the page.
//!
//! The rules go to the page as JSON (`adblock_rules` command). The page
//! reports how many ads it hid (`ads_hidden`), which the settings screen shows.
//!
//! How an ad is recognised:
//! * **Mobile site, feed.** The post header carries a "Sponsored" label
//!   followed by Facebook's private-use glyph [`MARKS`]. Labels are matched as
//!   a whole word at the end of the text before the glyph, so "Read 󰞋" isn't
//!   mistaken for "Ad 󰞋".
//! * **Mobile site, reels.** A span whose whole text is a label.
//! * **Desktop site.** Ad links carry `attributionsrc` (the ad-attribution
//!   API) or point to "Why am I seeing this ad?"; the label may also be an
//!   element referenced by `aria-labelledby`, matched as a whole.

use crate::i18n::Strings;
use serde::Serialize;

/// "Sponsored" in the languages Facebook uses, from Nobook. Some entries are
/// fragments (`प`) or repeated words: that's how Facebook's mobile site
/// splits the label into spans, collected by Nobook's users.
const LABELS: &[&str] = &[
    "Sponsored", "Ad", "Gesponsert", "Sponsorlu", "Sponsorowane",
    "Ispoonsara godhameera", "Geborg", "Bersponsor", "Ditaja",
    "Disponsori", "Giisponsoran", "Sponzorováno", "Sponsoreret",
    "Publicidad", "May Sponsor", "Sponsorisée", "Sponsorisé", "Oipytyvôva",
    "Ɗaukar Nayin", "Sponzorirano", "Uterwa inkunga", "Sponsorizzato",
    "Imedhaminiwa", "Hirdetés", "Misy Mpiantoka", "Gesponsord",
    "Sponset", "Patrocinado", "Sponsorizat", "Sponzorované",
    "Sponsoroitu", "Sponsrat", "Được tài trợ", "Χορηγούμενη",
    "Спонсорирано", "Спонзорирано", "Ивээн тэтгэсэн", "Реклама",
    "Спонзорисано", "במימון", "سپانسرڈ", "دارای پشتیبانی مالی",
    "ስፖንሰር የተደረገ", "प्रायोजित", "ተደረገ", "प", "স্পনসর্ড",
    "ਪ੍ਰਯੋਜਿਤ", "પ્રાયોજિત", "ପ୍ରାୟୋଜିତ", "செய்யப்பட்ட செய்யப்பட்ட",
    "చేయబడినది చేయబడినది", "ಪ್ರಾಯೋಜಿಸಲಾಗಿದೆ", "ചെയ്‌തത് ചെയ്‌തത്",
    "ලද ලද ලද", "สนับสนุน สนับสนุน รับ สนับสนุน สนับสนุน",
    "ကြော်ငြာ ကြော်ငြာ", "ឧបត្ថម្ភ ឧបត្ថម្ភ ឧបត្ថម្ភ", "광고",
    "贊助", "赞助内容", "広告", "സ്‌പോൺസർ ചെയ്‌തത്",
    "Anzeige", "Peye", "Oglas",
];

/// The icon-font glyph Facebook's mobile site puts right after the label.
const MARKS: &[&str] = &["\u{f0788}"];

/// Characters that split the header line into parts ("Sponsored · 󰞋").
const SEPARATORS: &[char] = &['·', '•', '|', '∙', '⋅'];

/// Mobile feed: each post container, and the spans holding its header text.
/// From Nobook, where they're tested against Facebook's Chrome mobile site.
const MOBILE_FEED: &[(&str, &str)] = &[
    (
        r#"div[data-type="vscroller"] div[data-tracking-duration-id]:has(> div[data-focusable="true"] div[data-mcomponent*="TextArea"] .native-text > span)"#,
        ".native-text > span",
    ),
    (
        r#"div[data-status-bar-color] > div[data-mcomponent="MContainer"] > div[data-mcomponent="MContainer"]"#,
        r#"div[data-mcomponent="TextArea"] .native-text > span"#,
    ),
    (
        r#"div[data-mcomponent="MContainer"].m.bg-s3 div[data-mcomponent="MContainer"]"#,
        r#"div[data-mcomponent="TextArea"] .native-text > span"#,
    ),
];

/// Each reel on the mobile site.
const MOBILE_REEL: &str = "div.vertically-snappable";

/// Desktop site: links only ads have.
const DESKTOP_AD_LINKS: &[&str] = &[
    r#"a[attributionsrc*="privacy_sandbox"]"#,
    r#"a[attributionsrc*="/ads/"]"#,
    r#"a[href*="/ads/about"]"#,
    r#"a[href*="facebook.com/ads/"]"#,
];

/// Desktop site: what to hide around an ad. Feed posts first (not
/// `role="article"`: comments have it too); if none contains the ad (the
/// right column), the page climbs to the largest box that holds nothing but
/// ads.
const DESKTOP_UNITS: &[&str] = &[
    r#"div[data-pagelet^="FeedUnit"]"#,
    "div[aria-posinset]",
    "div.x1yztbdb.x1n2onr6.xh8yej3.x1ja2u2z",
];

/// Where the desktop climb stops.
const DESKTOP_STOPS: &str = r#"body, [role="main"], [role="feed"], [role="complementary"], [data-pagelet="RightRail"]"#;

/// Old desktop markup (basic Facebook), from Nobook.
const DESKTOP_LEGACY: &str = r#"div.sponsored_ad, article[data-ft*="sponsored_ad"]"#;

#[derive(Debug, Serialize)]
struct MobileFeed {
    container: &'static str,
    text: &'static str,
}

#[derive(Debug, Serialize)]
struct Placeholder {
    title: String,
    sub: String,
}

/// Everything `adblock.js` needs.
#[derive(Debug, Serialize)]
pub struct Rules {
    /// Lower-case, whitespace collapsed (see [`normalize`]).
    labels: Vec<String>,
    marks: &'static [&'static str],
    separators: String,
    mobile_feed: Vec<MobileFeed>,
    mobile_reel: &'static str,
    desktop_ad_links: String,
    desktop_units: String,
    desktop_stops: &'static str,
    desktop_legacy: &'static str,
    /// Shown in place of a blocked reel.
    placeholder: Placeholder,
}

pub fn rules(strings: &Strings) -> Rules {
    let mut labels: Vec<String> = LABELS.iter().map(|l| normalize(l)).collect();
    labels.sort();
    labels.dedup();
    Rules {
        labels,
        marks: MARKS,
        separators: SEPARATORS.iter().collect(),
        mobile_feed: MOBILE_FEED.iter().map(|&(container, text)| MobileFeed { container, text }).collect(),
        mobile_reel: MOBILE_REEL,
        desktop_ad_links: DESKTOP_AD_LINKS.join(", "),
        desktop_units: DESKTOP_UNITS.join(", "),
        desktop_stops: DESKTOP_STOPS,
        desktop_legacy: DESKTOP_LEGACY,
        placeholder: Placeholder { title: strings.get("ad_blocked_title").into(), sub: strings.get("ad_blocked_sub").into() },
    }
}

// ---- Matching ----------------------------------------------------------
// `adblock.js` does exactly this in the page. The functions below are the
// reference (only built for tests), and their tests are the spec for both.

/// Lower case, invisible characters removed, whitespace collapsed.
fn normalize(text: &str) -> String {
    let cleaned: String = text
        .chars()
        .filter(|c| !matches!(c, '\u{200b}' | '\u{200c}' | '\u{200d}' | '\u{2060}' | '\u{feff}'))
        .collect::<String>()
        .to_lowercase();
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

#[cfg(test)]
fn is_label(part: &str) -> bool {
    LABELS.iter().any(|l| normalize(l) == part)
}

/// A header line on the mobile feed: the label, then the glyph.
/// The label must be the last word(s) before the glyph in its part.
#[cfg(test)]
fn is_feed_label(text: &str) -> bool {
    let Some(before) = MARKS.iter().filter_map(|m| text.find(m).map(|i| &text[..i])).min_by_key(|s| s.len()) else {
        return false;
    };
    before.split(SEPARATORS).map(normalize).any(|part| {
        !part.is_empty() && LABELS.iter().map(|l| normalize(l)).any(|l| part == l || part.ends_with(&format!(" {l}")))
    })
}

/// A whole label on its own (reels, desktop): every part is either empty
/// or a glyph, and one is a label.
#[cfg(test)]
fn is_whole_label(text: &str) -> bool {
    let mut text = text.to_owned();
    for m in MARKS {
        text = text.replace(m, " ");
    }
    let parts: Vec<String> = text.split(SEPARATORS).map(normalize).filter(|p| !p.is_empty()).collect();
    !parts.is_empty() && parts.iter().any(|p| is_label(p))
        && parts.iter().all(|p| is_label(p) || p.chars().count() <= 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MARK: &str = "\u{f0788}";

    #[test]
    fn feed_labels_need_the_glyph() {
        assert!(is_feed_label(&format!("Sponsored {MARK}")));
        assert!(is_feed_label(&format!("Sponsored · {MARK}")));
        assert!(is_feed_label(&format!("Gesponsert{MARK}")));
        assert!(is_feed_label(&format!("광고 {MARK}")));
        assert!(!is_feed_label("Sponsored"));
    }

    #[test]
    fn feed_labels_are_whole_words() {
        assert!(is_feed_label(&format!("Ad {MARK}")));
        assert!(!is_feed_label(&format!("Read {MARK}")));
        assert!(!is_feed_label(&format!("Download {MARK}")));
        // Nobook's fragments still match at the end of a part.
        assert!(is_feed_label(&format!("किसी प {MARK}")));
        assert!(!is_feed_label(&format!("Just now · {MARK}")));
    }

    #[test]
    fn feed_labels_survive_facebook_noise() {
        assert!(is_feed_label(&format!("Spon\u{200b}sored\u{a0}{MARK}")));
        assert!(is_feed_label(&format!("SPONSORED {MARK}")));
    }

    #[test]
    fn whole_labels_for_reels() {
        assert!(is_whole_label("Sponsored"));
        assert!(is_whole_label(" Sponsored · "));
        assert!(is_whole_label(&format!("Patrocinado {MARK}")));
        assert!(!is_whole_label("This is not an ad"));
        assert!(!is_whole_label("Ad astra per aspera"));
        assert!(!is_whole_label("Sponsored by my mom lol"));
        assert!(!is_whole_label(""));
    }

    #[test]
    fn rules_are_complete_and_translated() {
        let r = serde_json::to_value(rules(&Strings::for_locale("de"))).unwrap();
        let labels = r["labels"].as_array().unwrap();
        assert!(labels.iter().any(|l| l == "sponsored"));
        assert!(labels.iter().all(|l| l.as_str().unwrap() == normalize(l.as_str().unwrap())));
        assert_eq!(r["marks"][0], MARK);
        assert_eq!(r["mobile_feed"].as_array().unwrap().len(), MOBILE_FEED.len());
        assert!(r["desktop_ad_links"].as_str().unwrap().contains("attributionsrc"));
        assert_eq!(r["placeholder"]["title"], "Werbung blockiert");
    }
}
