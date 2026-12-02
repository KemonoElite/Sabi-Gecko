/* Reels timeline: an upright seek bar on the right of the reel that's
   playing, in the free space between Sabi's download button and Facebook's
   Like button (start at the top, end at the bottom). The bottom of a reel
   changes with every caption, so the bar stays out of it.
   Facebook's mobile Reels viewer has none. Drag it (or tap it) to jump;
   the time shows beside it while dragging. Lives in a shadow root so Facebook's CSS
   can't touch it, and swallows its own touches so a drag on the bar doesn't
   swipe to the next reel. */
(() => {
  if (window.__sabiTimeline) return;
  window.__sabiTimeline = true;

  const isReelPage = () => /\/(reel|reels)(\/|$)/.test(location.pathname);

  // The reel being watched: the video covering most of the screen.
  const currentVideo = () => {
    let best = null;
    let bestArea = 0;
    for (const v of document.querySelectorAll("video")) {
      if (v.controls) continue; // has its own controls
      const r = v.getBoundingClientRect();
      const w = Math.min(r.right, innerWidth) - Math.max(r.left, 0);
      const h = Math.min(r.bottom, innerHeight) - Math.max(r.top, 0);
      const area = w > 0 && h > 0 ? w * h : 0;
      if (area > bestArea) {
        best = v;
        bestArea = area;
      }
    }
    // Ignore small inline videos; a reel fills most of the screen.
    return bestArea > innerWidth * innerHeight * 0.3 ? best : null;
  };

  // Is something (a menu, sheet or dialog) covering the reel at (x, y)?
  // Facebook's own buttons over a reel are see-through layers; a menu has a
  // solid background, or is a dialog that doesn't contain the reel.
  const coveredAt = (media, x, y) => {
    for (const d of document.querySelectorAll('[role="dialog"], [aria-modal="true"]')) {
      if (d.contains(media)) continue;
      const r = d.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight &&
          getComputedStyle(d).visibility !== "hidden") return true;
    }
    for (const el of document.elementsFromPoint(x, y)) {
      if (el === media || el.contains(media)) return false;
      if (el.id === "__sabi_timeline" || el.id === "sabi-global-downloader") continue;
      const m = getComputedStyle(el).backgroundColor.match(/rgba?\(([^)]+)\)/);
      if (!m) continue;
      const parts = m[1].split(",");
      if ((parts.length > 3 ? parseFloat(parts[3]) : 1) > 0.6) return true;
    }
    return false;
  };

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, "0")}`;
  };

  // ---- The bar ----
  const host = document.createElement("div");
  host.id = "__sabi_timeline";
  host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483645;display:none;";
  const root = host.attachShadow({ mode: "closed" });
  root.innerHTML = `<style>
    .hit { position: fixed; width: 32px; touch-action: none; cursor: pointer; }
    .track { position: absolute; top: 0; bottom: 0; left: 50%; width: 3px; margin-left: -1.5px;
      border-radius: 2px; background: rgba(255,255,255,.35); box-shadow: 0 0 3px rgba(0,0,0,.35);
      transition: width .12s, margin-left .12s; }
    .fill { position: absolute; left: 0; right: 0; top: 0; height: 0; border-radius: 2px; background: #fff; }
    .knob { position: absolute; left: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%;
      background: #fff; box-shadow: 0 0 4px rgba(0,0,0,.5); opacity: 0; transition: opacity .12s; }
    .dragging .track { width: 6px; margin-left: -3px; }
    .dragging .knob { opacity: 1; }
    .time { position: absolute; right: 38px; transform: translateY(-50%);
      font: 600 13px/1 system-ui, sans-serif; color: #fff; background: rgba(0,0,0,.6);
      padding: 6px 10px; border-radius: 12px; white-space: nowrap; opacity: 0; transition: opacity .12s; }
    .dragging .time { opacity: 1; }
  </style>
  <div class="hit"><div class="track"><div class="fill"></div><div class="knob"></div></div><div class="time"></div></div>`;
  const hit = root.querySelector(".hit");
  const track = root.querySelector(".track");
  const fill = root.querySelector(".fill");
  const knob = root.querySelector(".knob");
  const time = root.querySelector(".time");

  let video = null;
  let dragging = false;
  let wasPlaying = false;

  const show = (ratio) => {
    const pct = `${Math.max(0, Math.min(1, ratio)) * 100}%`;
    fill.style.height = pct;
    knob.style.top = pct;
    time.style.top = pct;
  };

  // Where the bar goes: the column of buttons on the right of the reel.
  // Its top is just under Sabi's download button; its bottom just above the
  // first of Facebook's buttons in that column (Like). Both are found by
  // position, not text, so it works in every language.
  const GAP = 14;
  const place = (v) => {
    const vr = v.getBoundingClientRect();
    const right = Math.min(vr.right, innerWidth);
    const visTop = Math.max(vr.top, 0);
    const visBottom = Math.min(vr.bottom, innerHeight);
    let x = right - 34; // column centre if nothing better is found
    let top = visTop + (visBottom - visTop) * 0.2;
    let bottom = visTop + (visBottom - visTop) * 0.62;

    const dl = document.getElementById("sabi-global-downloader");
    const dr = dl && dl.getBoundingClientRect();
    if (dr && dr.width > 0 && dr.left > right - 140) {
      x = dr.left + dr.width / 2;
      top = dr.bottom + GAP;
    }
    // Walk down the column to the first button below the bar's top.
    for (let y = top + 24; y < visBottom - 8; y += 8) {
      const el = document.elementsFromPoint(x, y).find((e) => {
        if (e === host || e === v || e.tagName === "VIDEO") return false;
        const r = e.getBoundingClientRect();
        return r.width > 12 && r.width <= 100 && r.height > 12 && r.height <= 100;
      });
      if (el) {
        const r = el.getBoundingClientRect();
        bottom = r.top - GAP;
        x = r.left + r.width / 2;
        break;
      }
    }
    if (bottom - top < 60) bottom = top + 60;
    hit.style.left = `${x - 16}px`;
    hit.style.top = `${top}px`;
    hit.style.height = `${bottom - top}px`;
  };

  const ratioAt = (clientY) => {
    const r = track.getBoundingClientRect();
    return r.height > 0 ? (clientY - r.top) / r.height : 0;
  };

  const seekTo = (clientY) => {
    if (!video || !isFinite(video.duration)) return;
    const ratio = Math.max(0, Math.min(1, ratioAt(clientY)));
    video.currentTime = ratio * video.duration;
    show(ratio);
    time.textContent = `${fmt(ratio * video.duration)} / ${fmt(video.duration)}`;
  };

  // Touches on the bar belong to the bar, not to Facebook's swipe handling.
  const swallow = (e) => e.stopPropagation();
  for (const type of ["touchstart", "touchmove", "touchend", "mousedown", "click"]) {
    hit.addEventListener(type, swallow, { passive: true });
  }
  hit.addEventListener("pointerdown", (e) => {
    if (!video) return;
    e.stopPropagation();
    e.preventDefault();
    dragging = true;
    wasPlaying = !video.paused;
    video.pause();
    hit.setPointerCapture?.(e.pointerId);
    hit.classList.add("dragging");
    seekTo(e.clientY);
  });
  hit.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    e.stopPropagation();
    seekTo(e.clientY);
  });
  const endDrag = (e) => {
    if (!dragging) return;
    e.stopPropagation();
    dragging = false;
    hit.classList.remove("dragging");
    if (wasPlaying && video) video.play().catch(() => {});
  };
  hit.addEventListener("pointerup", endDrag);
  hit.addEventListener("pointercancel", endDrag);

  // ---- Follow the reel on screen ----
  // Every frame on Reels (so the bar moves smoothly), twice a second elsewhere.
  let lastScan = -Infinity;
  let covered = false;
  const tick = (now) => {
    if (!isReelPage()) {
      host.style.display = "none";
      video = null;
      setTimeout(() => requestAnimationFrame(tick), 500);
      return;
    }
    const scan = !dragging && now - lastScan > 300;
    if (scan) {
      video = currentVideo();
      lastScan = now;
    }
    let usable = video && video.isConnected && isFinite(video.duration) && video.duration > 0;
    if (usable && scan) {
      place(video);
      // Hide under menus and sheets opened over the reel.
      const r = hit.getBoundingClientRect();
      covered = coveredAt(video, r.left + r.width / 2, r.top + r.height / 2);
    }
    if (covered && !dragging) usable = false;
    host.style.display = usable ? "block" : "none";
    if (usable) {
      if (!host.isConnected) document.documentElement.appendChild(host);
      // Placing walks the page, so only when scanning; the bar doesn't move
      // in between.
      if (!hit.style.height) place(video);
      if (!dragging) show(video.currentTime / video.duration);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();
