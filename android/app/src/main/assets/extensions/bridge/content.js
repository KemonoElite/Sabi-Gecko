// Runs at the start of every Facebook page, in the extension's own world
// (Facebook's scripts can't see this code). It:
//   * puts the four bridges the page scripts call (SettingsBridge,
//     ThemeBridge, DownloadBridge, ClipboardBridge) into the page,
//   * shows the settings screen that the Rust core renders,
//   * carries out back-button steps the core decides,
//   * asks for the page scripts to run once the page has loaded.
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

  // ---- Page scripts, once the page has loaded ----
  const injectScripts = async () => {
    const files = await call("page_scripts");
    const result = await browser.runtime.sendMessage({ inject: files });
    if (!result || !result.ok) throw new Error((result && result.error) || "no answer from background");
    // scripts.js defines isFeed() in the page; if it's missing, the scripts
    // were sent but didn't run there.
    let running = false;
    try {
      running = typeof page.isFeed === "function";
    } catch (_) {}
    if (!running) report("page scripts", `sent ${files.length} but they aren't running in the page`);
  };
  const whenLoaded = () => {
    quiet("page scripts", injectScripts());
    setTimeout(watchGear, 5000);
  };
  if (document.readyState === "complete") whenLoaded();
  else window.addEventListener("load", whenLoaded, { once: true });

  // ---- Backup settings button ----
  // scripts.js puts a gear next to Facebook's own buttons on the home feed,
  // found by Facebook's icons. If Facebook's page doesn't have that spot,
  // a small gear in the corner opens settings instead.
  const GEAR_ID = "custom-settings-btn"; // the one scripts.js adds
  const GEAR_SVG =
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="#fff"><path fill-rule="evenodd" clip-rule="evenodd" d="M9.586 2.586A2 2 0 0 1 11 2h2a2 2 0 0 1 2 2v.089l.473.196.063-.063a2.002 2.002 0 0 1 2.828 0l1.414 1.414a2 2 0 0 1 0 2.827l-.063.064.196.473H20a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2h-.089l-.196.473.063.063a2.002 2.002 0 0 1 0 2.828l-1.414 1.414a2 2 0 0 1-2.828 0l-.063-.063-.473.196V20a2 2 0 0 1-2 2h-2a2 2 0 0 1-2-2v-.089l-.473-.196-.063.063a2.002 2.002 0 0 1-2.828 0l-1.414-1.414a2 2 0 0 1 0-2.827l.063-.064L4.089 15H4a2 2 0 0 1-2-2v-2a2 2 0 0 1 2-2h.09l.195-.473-.063-.063a2 2 0 0 1 0-2.828l1.414-1.414a2 2 0 0 1 2.827 0l.064.063L9 4.089V4a2 2 0 0 1 .586-1.414ZM8 12a4 4 0 1 1 8 0 4 4 0 0 1-8 0Z"/></svg>';
  let backup = null;
  const setBackup = (on) => {
    if (on && !backup) {
      backup = document.createElement("div");
      backup.id = "__sabi_gear";
      backup.style.cssText = "all:initial;position:fixed;right:14px;bottom:18px;z-index:2147483646;";
      const root = backup.attachShadow({ mode: "closed" });
      root.innerHTML =
        '<button style="width:44px;height:44px;border:0;border-radius:50%;padding:0;display:flex;' +
        "align-items:center;justify-content:center;background:rgba(36,37,38,.72);" +
        'box-shadow:0 2px 6px rgba(0,0,0,.3);cursor:pointer" aria-label="Settings">' + GEAR_SVG + "</button>";
      root.querySelector("button").addEventListener("click", () => quiet("settings", call("settings_open").then(show)));
      (document.body || document.documentElement).appendChild(backup);
    } else if (!on && backup) {
      backup.remove();
      backup = null;
    }
  };
  const watchGear = () => {
    const check = () => {
      const home = location.pathname === "/" || location.pathname === "/home.php";
      const missing = home && !document.getElementById(GEAR_ID);
      setBackup(missing);
      if (missing) {
        // Tell the app once per session, to help fix the real gear.
        try {
          if (!sessionStorage.getItem("__sabi_gear_note")) {
            sessionStorage.setItem("__sabi_gear_note", "1");
            const ua = /Chrome\//.test(navigator.userAgent) ? "Chrome" : "Firefox";
            report("settings", `gear not placed on this layout (${ua} page); use the corner button`);
          }
        } catch (_) {}
      }
    };
    check();
    setInterval(check, 2000);
  };
})();
