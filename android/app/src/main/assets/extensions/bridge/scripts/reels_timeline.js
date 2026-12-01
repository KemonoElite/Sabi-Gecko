/* Reels timeline: a seek bar on the reel that's playing, just under the
   creator's row (avatar, name, Follow), above the caption.
   Facebook's mobile Reels viewer has none. Drag it (or tap it) to jump;
   the time shows while dragging. Lives in a shadow root so Facebook's CSS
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
    .hit { position: fixed; height: 28px; touch-action: none; cursor: pointer; }
    .track { position: absolute; left: 12px; right: 12px; top: 50%; height: 3px; margin-top: -1.5px;
      border-radius: 2px; background: rgba(255,255,255,.35); transition: height .12s, margin-top .12s; }
    .fill { position: absolute; left: 0; top: 0; bottom: 0; width: 0; border-radius: 2px; background: #fff; }
    .knob { position: absolute; top: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%;
      background: #fff; box-shadow: 0 0 4px rgba(0,0,0,.5); opacity: 0; transition: opacity .12s; }
    .dragging .track { height: 6px; margin-top: -3px; }
    .dragging .knob { opacity: 1; }
    .time { position: absolute; bottom: 26px; left: 50%; transform: translateX(-50%);
      font: 600 13px/1 system-ui, sans-serif; color: #fff; background: rgba(0,0,0,.6);
      padding: 6px 10px; border-radius: 12px; white-space: nowrap; opacity: 0; transition: opacity .12s; }
    .dragging .time { opacity: 1; }
  </style>
  <div class="hit" part="hit"><div class="track"><div class="fill"></div><div class="knob"></div></div><div class="time"></div></div>`;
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
    fill.style.width = pct;
    knob.style.left = pct;
  };

  // Where the bar goes: just under the creator's row. That row is found by
  // its avatar, a small square picture near the bottom-left of the reel;
  // the row is everything level with it (name, Follow button). Text isn't
  // used, so it works in every language.
  const HIT = 28; // touch area height; the track sits in its middle
  const rowBottom = (v) => {
    const vr = v.getBoundingClientRect();
    const screenBottom = Math.min(vr.bottom, innerHeight);
    let avatar = null;
    for (const el of document.querySelectorAll("img, svg image, svg")) {
      const r = el.getBoundingClientRect();
      if (r.width < 24 || r.width > 80 || Math.abs(r.width - r.height) > 4) continue;
      if (r.left > vr.left + vr.width * 0.3 || r.top < innerHeight * 0.55) continue;
      if (r.bottom > innerHeight) continue;
      if (!avatar || r.top > avatar.top) avatar = r;
    }
    if (!avatar) return null;
    // Things level with the avatar (overlapping its middle) make up the row.
    const mid = (avatar.top + avatar.bottom) / 2;
    // Sample along that line rather than measuring every element on the page.
    let bottom = avatar.bottom;
    const seen = new Set();
    const x0 = Math.max(vr.left, 0);
    const x1 = Math.min(vr.right, innerWidth);
    for (let x = x0 + 4; x < x1; x += 16) {
      for (const el of document.elementsFromPoint(x, mid)) {
        if (seen.has(el) || el === host) continue;
        seen.add(el);
        const r = el.getBoundingClientRect();
        // Skip big layers (the video, full-screen wrappers).
        if (r.height > 80) continue;
        bottom = Math.max(bottom, r.bottom);
      }
    }
    return Math.min(bottom, screenBottom);
  };

  let barY = null; // track's y; null = not found yet
  const place = () => {
    const r = video.getBoundingClientRect();
    const left = Math.max(r.left, 0);
    const width = Math.min(r.right, innerWidth) - left;
    // Under the creator's row; if it can't be found, at the very bottom
    // (below the caption) rather than across the reel's buttons.
    const y = barY != null ? barY + 7 : innerHeight - HIT / 2 - 2;
    hit.style.left = `${left}px`;
    hit.style.width = `${width}px`;
    hit.style.top = `${Math.min(y, innerHeight - HIT / 2) - HIT / 2}px`;
  };

  const ratioAt = (clientX) => {
    const r = track.getBoundingClientRect();
    return r.width > 0 ? (clientX - r.left) / r.width : 0;
  };

  const seekTo = (clientX) => {
    if (!video || !isFinite(video.duration)) return;
    const ratio = Math.max(0, Math.min(1, ratioAt(clientX)));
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
    seekTo(e.clientX);
  });
  hit.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    e.stopPropagation();
    seekTo(e.clientX);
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
  const tick = (now) => {
    if (!isReelPage()) {
      host.style.display = "none";
      video = null;
      setTimeout(() => requestAnimationFrame(tick), 500);
      return;
    }
    if (!dragging && now - lastScan > 300) {
      video = currentVideo();
      barY = video ? rowBottom(video) : null;
      lastScan = now;
    }
    const usable = video && video.isConnected && isFinite(video.duration) && video.duration > 0;
    host.style.display = usable ? "block" : "none";
    if (usable) {
      if (!host.isConnected) document.documentElement.appendChild(host);
      place();
      if (!dragging) show(video.currentTime / video.duration);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})();
