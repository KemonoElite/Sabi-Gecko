// Hides Facebook's own ads: sponsored posts in the feed, sponsored reels,
// and the ads in the desktop site's right column.
//
// uBlock Origin handles ad networks and trackers; these ads are ordinary
// Facebook posts, so they're recognised here instead. How to recognise them
// (labels, selectors) is decided by the Rust core (core/src/adblock.rs) and
// put in the page as window.SabiAdRules by content.js before this runs. The
// matching below mirrors is_feed_label / is_whole_label there, whose tests
// are the spec.
//
// Ads are hidden with a data attribute and one stylesheet, never by removing
// Facebook's elements, so Facebook's own code doesn't trip over them.
//
// content.js runs this as soon as the page starts (before scripts.js and the
// rest), so it can't rely on anything they define, and the page may not have
// a <head> or <body> yet.
(() => {
  "use strict";
  if (window.__sabiAdblock) return;
  const R = window.SabiAdRules;
  if (!R || !Array.isArray(R.labels)) return;
  window.__sabiAdblock = true;

  // ---- Matching (see core/src/adblock.rs) ----
  const LABELS = R.labels.slice();
  const LABEL_SET = new Set(LABELS);
  const SEP = new RegExp("[" + R.separators.replace(/[\\\]\[^-]/g, "\\$&") + "]");
  const INVISIBLE = /[​-‍⁠﻿]/g;

  const normalize = (text) =>
    String(text || "").replace(INVISIBLE, "").toLowerCase().split(/\s+/).filter(Boolean).join(" ");

  // Mobile feed header: the label is the last word(s) before the glyph.
  const isFeedLabel = (text) => {
    let cut = -1;
    for (const m of R.marks) {
      const i = text.indexOf(m);
      if (i >= 0 && (cut < 0 || i < cut)) cut = i;
    }
    if (cut < 0) return false;
    return text
      .slice(0, cut)
      .split(SEP)
      .map(normalize)
      .some((part) => part && LABELS.some((l) => part === l || part.endsWith(" " + l)));
  };

  // A label on its own (reels, desktop).
  const isWholeLabel = (text) => {
    let t = String(text || "");
    for (const m of R.marks) t = t.split(m).join(" ");
    const parts = t.split(SEP).map(normalize).filter(Boolean);
    return (
      parts.length > 0 &&
      parts.some((p) => LABEL_SET.has(p)) &&
      parts.every((p) => LABEL_SET.has(p) || [...p].length <= 1)
    );
  };

  // ---- Hiding ----
  const ATTR = "data-sabi-ad";
  const style = document.createElement("style");
  style.textContent = `
    [${ATTR}="post"] { display: none !important; }
    [${ATTR}="reel"] { position: relative !important; pointer-events: none !important; user-select: none !important; }
    [${ATTR}="reel"] > * { visibility: hidden !important; }
    [${ATTR}="reel"]::after {
      content: attr(data-sabi-ad-title) "\\A" attr(data-sabi-ad-sub);
      white-space: pre-line; position: absolute; inset: 0; z-index: 1;
      display: flex; align-items: center; justify-content: center; text-align: center;
      padding: 20px; box-sizing: border-box;
      background: linear-gradient(135deg, #1a1a1a 0%, #000 100%);
      color: #888; font: 600 16px/1.6 system-ui, -apple-system, Roboto, sans-serif;
    }`;
  const attachStyle = () => {
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  attachStyle();

  // Tells the app in small batches how many were hidden (settings shows it).
  let unreported = 0;
  let reportTimer = 0;
  const counted = () => {
    unreported++;
    if (reportTimer) return;
    reportTimer = setTimeout(() => {
      reportTimer = 0;
      const n = unreported;
      unreported = 0;
      try {
        window.AdblockBridge.onAdsHidden(n);
      } catch (_) {}
    }, 2000);
  };

  const mark = (el, kind) => {
    if (!el || el.hasAttribute(ATTR)) return false;
    el.setAttribute(ATTR, kind);
    counted();
    return true;
  };

  // ---- Mobile site ----
  const scanMobileFeed = () => {
    for (const { container, text } of R.mobile_feed) {
      let boxes;
      try {
        boxes = document.querySelectorAll(container);
      } catch (_) {
        continue; // a selector this engine doesn't support
      }
      for (const box of boxes) {
        if (box.hasAttribute(ATTR) || box.closest(`[${ATTR}]`)) continue;
        for (const span of box.querySelectorAll(text)) {
          if (isFeedLabel(span.textContent)) {
            mark(box, "post");
            break;
          }
        }
      }
    }
  };

  // A blocked reel: silence it, then move on to the next real one.
  const silence = (reel) => {
    for (const v of reel.querySelectorAll("video")) {
      try {
        v.muted = true;
        v.pause();
      } catch (_) {}
      v.addEventListener("play", () => v.pause());
    }
  };
  const skipPast = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting || entry.intersectionRatio <= 0.5) continue;
        skipPast.unobserve(entry.target);
        let next = entry.target.nextElementSibling;
        while (next && next.getAttribute(ATTR) === "reel") next = next.nextElementSibling;
        if (!next) continue;
        // As in Nobook: scroll to the next reel, then nudge past the snap point.
        setTimeout(() => {
          next.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
          setTimeout(() => window.scrollBy({ top: 100, behavior: "smooth" }), 200);
        }, 100);
      }
    },
    { threshold: 0.5 }
  );

  const scanReels = () => {
    for (const reel of document.querySelectorAll(R.mobile_reel)) {
      if (reel.hasAttribute(ATTR)) {
        silence(reel); // Facebook may have added the video since
        continue;
      }
      for (const span of reel.querySelectorAll("span")) {
        if (span.childElementCount === 0 && isWholeLabel(span.textContent)) {
          reel.setAttribute("data-sabi-ad-title", R.placeholder.title);
          reel.setAttribute("data-sabi-ad-sub", R.placeholder.sub);
          mark(reel, "reel");
          silence(reel);
          skipPast.observe(reel);
          break;
        }
      }
    }
  };

  // ---- Desktop site ----
  const isAdLink = (a) => {
    try {
      return a.matches(R.desktop_ad_links);
    } catch (_) {
      return false;
    }
  };

  // The feed post around an ad; otherwise the largest box holding only ads.
  const hideAround = (el) => {
    let unit = el.closest(R.desktop_units);
    if (unit) {
      for (let up = unit.parentElement && unit.parentElement.closest(R.desktop_units); up; up = up.parentElement && up.parentElement.closest(R.desktop_units)) {
        unit = up;
      }
      return mark(unit, "post");
    }
    let box = el;
    for (let i = 0; i < 12; i++) {
      const parent = box.parentElement;
      if (!parent || parent.matches(R.desktop_stops)) break;
      if ([...parent.querySelectorAll("a[href]")].some((a) => !isAdLink(a))) break;
      box = parent;
    }
    return mark(box, "post");
  };

  const labelledAsAd = (unit) => {
    for (const el of unit.querySelectorAll("[aria-labelledby]")) {
      const text = el
        .getAttribute("aria-labelledby")
        .split(/\s+/)
        .map((id) => {
          const ref = id && document.getElementById(id);
          return ref ? ref.textContent : "";
        })
        .join(" ");
      if (isWholeLabel(text)) return true;
    }
    for (const el of unit.querySelectorAll("a[aria-label], span[aria-label]")) {
      if (isWholeLabel(el.getAttribute("aria-label"))) return true;
    }
    return false;
  };

  const scanDesktop = () => {
    for (const el of document.querySelectorAll(R.desktop_legacy)) mark(el, "post");
    for (const a of document.querySelectorAll(R.desktop_ad_links)) {
      if (!a.closest(`[${ATTR}]`)) hideAround(a);
    }
    for (const unit of document.querySelectorAll(R.desktop_units)) {
      if (!unit.closest(`[${ATTR}]`) && labelledAsAd(unit)) hideAround(unit);
    }
  };

  // ---- Running ----
  // The desktop site marks its <html> (as isDesktopMode() in scripts.js
  // checks); asked on every scan, since this may run before scripts.js.
  const isDesktop = () => document.documentElement.id === "facebook";
  const scan = () => {
    try {
      attachStyle(); // in case it went in before <head> existed and was moved out
      if (isDesktop()) {
        scanDesktop();
      } else {
        scanMobileFeed();
        scanReels();
      }
    } catch (e) {
      console.warn("Sabi Gecko adblock:", e);
    }
  };

  // Facebook changes the page constantly; scan at most four times a second.
  // A change after a quiet spell is scanned straight away, before the page
  // paints, so a new ad isn't seen even briefly; changes during a burst wait
  // for the next slot.
  const GAP = 250;
  let lastScan = 0;
  let scanTimer = 0;
  const scanNow = () => {
    lastScan = Date.now();
    scan();
  };
  new MutationObserver(() => {
    if (scanTimer) return;
    const wait = lastScan + GAP - Date.now();
    if (wait <= 0) {
      scanNow();
      return;
    }
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanNow();
    }, wait);
  }).observe(document.documentElement, { childList: true, subtree: true });
  scanNow();
})();
