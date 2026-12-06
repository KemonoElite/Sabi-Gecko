// Runs at the start of every Facebook page, in the extension's own world
// (Facebook's scripts can't see this code). It:
//   * puts the bridges the page scripts call (SettingsBridge, ThemeBridge,
//     DownloadBridge, ClipboardBridge, AdblockBridge) into the page,
//   * shows the settings screen that the Rust core renders,
//   * carries out back-button steps the core decides,
//   * starts the ad blocker (scripts/adblock.js) as the page starts,
//   * asks for the other page scripts to run once the page has loaded.
// Everything is decided by the Rust core. Requests go to the app over one
// native port (runtime.connectNative) as { id, cmd, args } and come back as
// { id, reply: { value, error, effects } }; the app also sends back-button
// steps down the same port.
"use strict";

(() => {
  const host = location.hostname;
  if (!/(^|\.)(facebook|messenger)\.com$/i.test(host) || /^(l|lm)\./i.test(host)) return;
  if (window.top !== window) return;

  const APP = "sabi";
  const page = window.wrappedJSObject; // Facebook's side of the window

  // ---- The port to the app ----
  let port = null;
  let nextId = 1;
  const pending = new Map();
  let onBack = () => {}; // set below
  const onPortMessage = (msg) => {
    if (!msg) return;
    if (msg.event === "back") {
      quiet("back", Promise.resolve().then(() => onBack(msg.action)));
      return;
    }
    const waiter = msg.id && pending.get(msg.id);
    if (!waiter) return;
    pending.delete(msg.id);
    const reply = msg.reply;
    if (reply && reply.error) waiter.reject(new Error(reply.error));
    else waiter.resolve(reply ? reply.value : null);
  };
  const ensurePort = () => {
    if (port) return port;
    const p = browser.runtime.connectNative(APP);
    p.onMessage.addListener(onPortMessage);
    p.onDisconnect.addListener(() => {
      if (port === p) port = null;
      for (const waiter of pending.values()) waiter.reject(new Error("app disconnected"));
      pending.clear();
    });
    port = p;
    return p;
  };

  /** Sends a command to the core; resolves to its value. */
  const call = (cmd, args) =>
    new Promise((resolve, reject) => {
      const id = nextId++;
      pending.set(id, { resolve, reject });
      try {
        ensurePort().postMessage({ id, cmd, args: args || {} });
      } catch (e) {
        pending.delete(id);
        reject(e);
      }
    });
  /** Reports a problem to the app (shown as a toast while Sabi Gecko is new). */
  const report = (where, e) => {
    try {
      ensurePort().postMessage({ cmd: "log", args: { where, message: String((e && e.message) || e) } });
    } catch (_) {}
  };
  const quiet = (where, p) => p.catch((e) => report(where, e));

  // ---- Settings screen: the core renders it, this mounts it ----
  let screen = null;
  const hide = () => {
    if (screen) screen.el.remove();
    screen = null;
  };
  const show = (html) => {
    if (!html) return hide();
    if (!screen) {
      const el = document.createElement("div");
      el.id = "__sabi_settings";
      el.style.cssText = "all:initial;";
      const root = el.attachShadow({ mode: "closed" });
      root.addEventListener("click", (e) => {
        const target = e.target.closest("[data-event]");
        if (!target || (target.dataset.self && e.target !== target)) return;
        const event = { type: target.dataset.event };
        if (target.dataset.key) event.key = target.dataset.key;
        quiet("settings", call("settings_event", { event }).then(show));
      });
      (document.body || document.documentElement).appendChild(el);
      screen = { el, root };
    }
    screen.root.innerHTML = html;
  };

  // ---- The bridges the page scripts call ----
  const toText = (v) => (v === undefined || v === null ? "" : String(v));
  const exportBridge = (name, methods) => {
    const obj = new page.Object();
    for (const [key, fn] of Object.entries(methods)) exportFunction(fn, obj, { defineAs: key });
    Object.defineProperty(page, name, { value: obj, writable: false, configurable: false });
  };
  exportBridge("SettingsBridge", {
    onSettingsToggle: () => {
      quiet("settings", call("settings_open").then(show));
    },
  });
  exportBridge("ThemeBridge", {
    onThemeColorChanged: (color) => {
      const c = toText(color);
      if (c && c !== "null") quiet("theme", call("theme_color", { color: c }));
    },
  });
  exportBridge("DownloadBridge", {
    // `about` ({ author, title }) comes from download_content.js; the core
    // names the file from it.
    downloadBase64File: (data, mime, about) => {
      const info = {
        author: toText(about && about.author),
        title: toText(about && about.title),
        pageTitle: document.title || "",
        tzOffsetMin: new Date().getTimezoneOffset(),
      };
      quiet("download", call("save_media", { data: toText(data), mime: toText(mime), info }));
    },
  });
  exportBridge("ClipboardBridge", {
    copyImageToClipboard: (data) => {
      quiet("clipboard", call("copy_image", { data: toText(data) }));
    },
  });

  exportBridge("AdblockBridge", {
    // adblock.js reports hidden ads in batches; settings shows the total.
    onAdsHidden: (count) => {
      const n = Math.floor(Number(count));
      if (n > 0) quiet("adblock", call("ads_hidden", { count: n }));
    },
  });

  // ---- Back button: the app forwards the core's first step here ----
  onBack = async (action) => {
    if (!action) return;
    if (action.do === "render") return show(action.html);
    if (action.do === "close_settings") return hide();
    if (action.do === "ask_page") {
      // backHandlerNB() comes from scripts.js: it closes Facebook's own
      // dialogs or scrolls the feed to the top.
      let result = "false";
      try {
        if (typeof page.backHandlerNB === "function") result = String(page.backHandlerNB());
      } catch (_) {}
      await call("back_page_result", { result });
    }
  };
  // Connect now, so the app can send back-button steps from the start.
  try {
    ensurePort();
  } catch (_) {}

  // ---- Page scripts ----
  // Which ones run is decided by the core from the settings; asked once.
  let wanted = null;
  const pageScripts = () => wanted || (wanted = call("page_scripts"));
  const inject = async (files, early = false) => {
    const result = await browser.runtime.sendMessage({ inject: files, early });
    if (!result || !result.ok) throw new Error((result && result.error) || "no answer from background");
  };

  // The ad blocker starts now, while the page is still arriving, so ads in
  // the first screenful are hidden before they're seen. It reads its rules
  // (from the core) from window.SabiAdRules.
  const provideAdRules = async () => {
    const rules = await call("adblock_rules");
    if (!rules || "SabiAdRules" in page) return;
    Object.defineProperty(page, "SabiAdRules", {
      value: cloneInto(rules, page),
      writable: false,
      configurable: false,
    });
  };
  const startAdblock = async () => {
    if (!(await pageScripts()).includes("adblock.js")) return false;
    await provideAdRules();
    await inject(["adblock.js"], true);
    return true;
  };
  // If this fails (the page navigated away mid-load, say), it's tried
  // again with the other scripts below, which report any error.
  const adblockStarted = startAdblock().catch(() => false);

  // The rest once the page has loaded (they expect Facebook's page to be
  // there). adblock.js is only sent again if it didn't start above.
  const injectScripts = async () => {
    const all = await pageScripts();
    const early = await adblockStarted;
    const files = all.filter((f) => f !== "adblock.js" || !early);
    // Without rules adblock.js does nothing; the other scripts still run.
    if (files.includes("adblock.js")) await provideAdRules().catch((e) => report("adblock", e));
    await inject(files);
    // scripts.js defines isFeed() in the page; if it's missing, the scripts
    // were sent but didn't run there.
    let running = false;
    try {
      running = typeof page.isFeed === "function";
    } catch (_) {}
    if (!running) report("page scripts", `sent ${files.length} but they aren't running in the page`);
    else if (all.includes("adblock.js") && !page.__sabiAdblock) report("adblock", "the ad blocker didn't start");
  };
  const whenLoaded = () => {
    quiet("page scripts", injectScripts());
    setTimeout(checkGear, 5000);
  };
  if (document.readyState === "complete") whenLoaded();
  else window.addEventListener("load", whenLoaded, { once: true });

  // ---- Settings gear check ----
  // scripts.js puts a gear next to Facebook's own buttons on the home feed.
  // There's no floating backup button (it covered Facebook's own buttons
  // whenever the header scrolled away); long-pressing the app icon opens
  // settings instead. If the gear never shows on the feed, say so once,
  // to help fix it.
  const GEAR_ID = "custom-settings-btn"; // the one scripts.js adds
  const checkGear = () => {
    const home = location.pathname === "/" || location.pathname === "/home.php";
    if (!home || window.scrollY > 50 || document.getElementById(GEAR_ID)) return;
    try {
      if (sessionStorage.getItem("__sabi_gear_note")) return;
      sessionStorage.setItem("__sabi_gear_note", "1");
    } catch (_) {
      return;
    }
    const ua = /Chrome\//.test(navigator.userAgent) ? "Chrome" : "Firefox";
    report("settings", `gear not placed on this layout (${ua} page); long-press the app icon for Settings`);
  };
})();
