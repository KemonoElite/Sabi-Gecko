// Runs at the start of every Facebook page, in the extension's own world
// (Facebook's scripts can't see this code). It:
//   * puts the four bridges the page scripts call (SettingsBridge,
//     ThemeBridge, DownloadBridge, ClipboardBridge) into the page,
//   * shows the settings screen that the Rust core renders,
//   * carries out back-button steps the core decides,
//   * asks for the page scripts to run once the page has loaded.
// Everything is decided by the Rust core; requests go to the app with
// runtime.sendNativeMessage and come back as { value, error, effects }.
"use strict";

(() => {
  const host = location.hostname;
  if (!/(^|\.)(facebook|messenger)\.com$/i.test(host) || /^(l|lm)\./i.test(host)) return;
  if (window.top !== window) return;

  const APP = "sabi";
  const page = window.wrappedJSObject; // Facebook's side of the window

  /** Sends a command to the core; resolves to its value. */
  const call = async (cmd, args) => {
    const reply = await browser.runtime.sendNativeMessage(APP, { cmd, args: args || {} });
    if (reply && reply.error) throw new Error(reply.error);
    return reply ? reply.value : null;
  };
  /** Reports a problem to the app (shown as a toast while Sabi Gecko is new). */
  const report = (where, e) =>
    browser.runtime.sendNativeMessage(APP, { cmd: "log", args: { where, message: String((e && e.message) || e) } }).catch(() => {});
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
  const onBack = async (action) => {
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
  let port = null;
  const connect = () => {
    try {
      port = browser.runtime.connectNative(APP);
      port.onMessage.addListener((msg) => {
        if (msg && msg.event === "back") quiet("back", onBack(msg.action));
      });
      port.onDisconnect.addListener(() => (port = null));
    } catch (e) {
      report("port", e);
    }
  };
  connect();

  // ---- Page scripts, once the page has loaded ----
  const injectScripts = async () => {
    const files = await call("page_scripts");
    const result = await browser.runtime.sendMessage({ inject: files });
    if (!result || !result.ok) throw new Error((result && result.error) || "no answer from background");
  };
  const whenLoaded = () => quiet("page scripts", injectScripts());
  if (document.readyState === "complete") whenLoaded();
  else window.addEventListener("load", whenLoaded, { once: true });
})();
