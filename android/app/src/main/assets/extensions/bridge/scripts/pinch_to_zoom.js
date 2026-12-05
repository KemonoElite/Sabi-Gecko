// Turns pinch-to-zoom off (runs when the "Pinch to zoom" setting is off),
// except in the photo viewer, where zooming into a picture stays possible.
//
// Gecko keeps the page's zoom when the zoom lock comes back on (Chrome zooms
// back out), so leaving a zoomed photo used to strand the page zoomed in
// with no way out. So the lock only goes back on once the page is at normal
// size; until then it first asks Gecko to reset the zoom, and failing that
// leaves zooming on so a pinch can bring it back.
(() => {
  "use strict";
  if (window.__sabiZoomLock) return;
  window.__sabiZoomLock = true;

  const LOCKED = "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no";
  // Asks for normal size while still letting the user pinch.
  const RESET = "width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=1.0, user-scalable=yes";
  const FREE = "width=device-width, initial-scale=1.0, minimum-scale=1.0, maximum-scale=10.0, user-scalable=yes";

  const vv = window.visualViewport;
  const scale = () => (vv && vv.scale) || 1;
  const zoomed = () => scale() > 1.01;

  // Facebook's photo viewer, mobile and desktop.
  const onPhoto = () => /\/(photo\.php|photo\/|photos\/)/.test(location.pathname + "/");

  const viewport = () => {
    let meta = document.querySelector('meta[name="viewport"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.name = "viewport";
      (document.head || document.documentElement).appendChild(meta);
    }
    return meta;
  };
  const set = (content) => {
    const meta = viewport();
    if (meta.content !== content) meta.content = content;
  };

  let resetTimer = 0;
  // The reset didn't take: zooming stays on until the user pinches out.
  let stranded = false;
  const apply = () => {
    if (onPhoto()) {
      clearTimeout(resetTimer);
      resetTimer = 0;
      stranded = false;
      set(FREE);
      return;
    }
    if (!zoomed()) {
      stranded = false;
      set(LOCKED);
      return;
    }
    if (stranded) {
      set(FREE);
      return;
    }
    // Left a zoomed photo: try a reset, then let the user pinch out if Gecko
    // kept the zoom. The lock returns when the page is back to normal size.
    if (resetTimer) return;
    set(RESET);
    resetTimer = setTimeout(() => {
      resetTimer = 0;
      if (zoomed() && !onPhoto()) stranded = true;
      apply();
    }, 400);
  };

  apply();
  // Facebook changes the page head (title, meta) on every in-app navigation.
  new MutationObserver(apply).observe(document.head || document.documentElement, { childList: true, subtree: true });
  window.addEventListener("popstate", apply);
  // Zoom changes: lock again once the user has pinched back out.
  if (vv) vv.addEventListener("resize", apply);
})();
