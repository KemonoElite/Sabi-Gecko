/* Reels timeline: a seek bar along the bottom of the reel that's playing.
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
    .track { position: absolute; left: 12px; right: 12px; bottom: 10px; height: 3px;
      border-radius: 2px; background: rgba(255,255,255,.35); transition: height .12s, bottom .12s; }
    .fill { position: absolute; left: 0; top: 0; bottom: 0; width: 0; border-radius: 2px; background: #fff; }
    .knob { position: absolute; top: 50%; width: 12px; height: 12px; margin: -6px 0 0 -6px; border-radius: 50%;
      background: #fff; box-shadow: 0 0 4px rgba(0,0,0,.5); opacity: 0; transition: opacity .12s; }
    .dragging .track { height: 6px; bottom: 9px; }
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

  // Keep the bar on the bottom edge of the video's visible part.
  const place = () => {
    const r = video.getBoundingClientRect();
    const bottom = Math.min(r.bottom, innerHeight);
    const left = Math.max(r.left, 0);
    const width = Math.min(r.right, innerWidth) - left;
    hit.style.left = `${left}px`;
    hit.style.width = `${width}px`;
    hit.style.top = `${bottom - 28}px`;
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
