// Runs scripts.js + adblock.js against mock Facebook markup in jsdom, with the
// rules the Rust core actually produces:
//
//   cargo run -q -p sabi-core --example adblock_rules > tests/page/rules.json
//   cargo run -q -p sabi-core --example adblock_rules de > tests/page/rules_de.json
//   (cd tests/page && npm ci && npm test)
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { JSDOM, VirtualConsole } = require("jsdom");

const SRC = process.argv[2] || path.join(__dirname, "../..");
const scripts = path.join(SRC, "android/app/src/main/assets/extensions/bridge/scripts");
const RULES = JSON.parse(fs.readFileSync(path.join(__dirname, "rules.json"), "utf8"));
const M = "\u{f0788}";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// `alone`: adblock.js without scripts.js, as content.js starts it while the
// page is still loading. `before` runs on the page first.
async function run(name, { desktop = false, html, check, rules = RULES, alone = false, before }) {
  // Errors from adblock.js fail the test; scripts.js's observers complain
  // after the window is closed, which is only this harness.
  const errors = [];
  const vc = new VirtualConsole();
  vc.on("jsdomError", (e) => {
    if (String(e.stack || e).includes("adblock.js")) errors.push(e);
  });
  const dom = new JSDOM(
    `<!doctype html><html${desktop ? ' id="facebook"' : ""}><head></head><body>${html}</body></html>`,
    { url: desktop ? "https://www.facebook.com/" : "https://m.facebook.com/", runScripts: "outside-only", pretendToBeVisual: true, virtualConsole: vc }
  );
  const w = dom.window;
  const observed = [];
  w.IntersectionObserver = class {
    constructor(cb) { this.cb = cb; }
    observe(el) { observed.push(el); }
    unobserve() {}
  };
  w.HTMLElement.prototype.scrollIntoView = function () {};
  w.HTMLMediaElement.prototype.pause = function () { this.__paused = true; };
  const reported = [];
  w.AdblockBridge = { onAdsHidden: (n) => reported.push(n) };
  if (rules) w.SabiAdRules = rules;
  if (before) before(w);
  if (!alone) w.eval(fs.readFileSync(path.join(scripts, "scripts.js"), "utf8") + "\n//# sourceURL=scripts.js");
  w.eval(fs.readFileSync(path.join(scripts, "adblock.js"), "utf8") + "\n//# sourceURL=adblock.js");
  await check({ w, d: w.document, reported, observed, ad: (id) => w.document.getElementById(id).getAttribute("data-sabi-ad") });
  await wait(300);
  assert.deepEqual(errors, [], "adblock.js threw");
  console.log("ok -", name);
  w.close();
}

// Mobile feed post, Nobook's second container config.
const mPost = (id, header) => `
  <div data-mcomponent="MContainer" id="${id}">
    <div data-mcomponent="TextArea"><div class="native-text"><span>Jane Doe</span></div></div>
    <div data-mcomponent="TextArea"><div class="native-text"><span>${header}</span></div></div>
    <div data-mcomponent="TextArea"><div class="native-text"><span>Post text that mentions an ad 󰞋 maybe</span></div></div>
  </div>`;
// Nobook's first config (uses :has()).
const vPost = (id, header) => `
  <div data-tracking-duration-id="1" id="${id}">
    <div data-focusable="true"><div data-mcomponent="TextArea"><div class="native-text"><span>${header}</span></div></div></div>
  </div>`;

(async () => {
  await run("mobile feed: header labels, not text that happens to end in ad", {
    html: `<div data-status-bar-color="#fff"><div data-mcomponent="MContainer">
      ${mPost("ad1", `Sponsored · ${M}`).replace(/<span>Post text[^<]*<\/span>/, "<span>Buy now</span>")}
      ${mPost("ok1", `2h · ${M}`).replace(/<span>Post text[^<]*<\/span>/, "<span>Nice day</span>")}
      ${mPost("ok2", `Read ${M}`).replace(/<span>Post text[^<]*<\/span>/, "<span>Nice day</span>")}
      ${mPost("ok3", "Sponsored").replace(/<span>Post text[^<]*<\/span>/, "<span>no glyph</span>")}
    </div></div>`,
    async check({ ad, d, reported }) {
      assert.equal(ad("ad1"), "post");
      assert.equal(ad("ok1"), null);
      assert.equal(ad("ok2"), null);
      assert.equal(ad("ok3"), null);
      assert.equal(d.defaultView.getComputedStyle(d.getElementById("ad1")).display, "none");
      await wait(2100);
      assert.deepEqual(reported, [1]);
    },
  });

  await run("mobile feed: posts added later are caught", {
    html: `<div data-status-bar-color="#fff"><div data-mcomponent="MContainer" id="feed"></div></div>`,
    async check({ d, ad }) {
      d.getElementById("feed").insertAdjacentHTML("beforeend", mPost("late", `Sponsored ${M}`).replace(/<span>Post text[^<]*<\/span>/, ""));
      await wait(400);
      assert.equal(ad("late"), "post");
    },
  });

  await run("mobile feed: :has() config", {
    html: `<div data-type="vscroller">${vPost("v1", `Sponsored ${M}`)}${vPost("v2", `Yesterday ${M}`)}</div>`,
    async check({ ad }) {
      assert.equal(ad("v1"), "post");
      assert.equal(ad("v2"), null);
    },
  });

  await run("reels: sponsored reel replaced, captions mentioning ads kept", {
    html: `<div id="reels">
      <div class="vertically-snappable" id="r1"><video></video><span>Cool clip</span></div>
      <div class="vertically-snappable" id="r2"><video></video><div><span>Brand</span><span>Sponsored</span></div></div>
      <div class="vertically-snappable" id="r3"><span>This is not an ad</span></div>
      <div class="vertically-snappable" id="r4"><span>Ad astra</span></div>
    </div>`,
    async check({ ad, d, observed }) {
      assert.equal(ad("r1"), null);
      assert.equal(ad("r2"), "reel");
      assert.equal(ad("r3"), null);
      assert.equal(ad("r4"), null);
      const r2 = d.getElementById("r2");
      assert.equal(r2.getAttribute("data-sabi-ad-title"), "Ad blocked");
      assert.ok(r2.querySelector("video").muted && r2.querySelector("video").__paused);
      assert.deepEqual(observed.map((e) => e.id), ["r2"]);
      assert.ok(r2.children.length === 2, "Facebook's elements are left in place");
    },
  });

  await run("desktop: attributionsrc ad post hidden, ordinary posts kept", {
    desktop: true,
    html: `<div role="feed">
      <div aria-posinset="1" id="p1"><a href="/jane">Jane</a><a href="https://brand.example/" attributionsrc="/privacy_sandbox/comet/register/source/?x">Shop</a></div>
      <div aria-posinset="2" id="p2"><a href="/john">John</a><a href="/photo/1">Photo</a></div>
      <div aria-posinset="3" id="p3"><a href="/x">X</a><span aria-labelledby=":r1:">?</span></div>
      <div aria-posinset="4" id="p4"><a href="/y">Y</a><span aria-labelledby=":r2:">?</span></div>
    </div>
    <div style="display:none"><span id=":r1:">Sponsored</span><span id=":r2:">Shared with Public</span></div>`,
    async check({ ad }) {
      assert.equal(ad("p1"), "post");
      assert.equal(ad("p2"), null);
      assert.equal(ad("p3"), "post");
      assert.equal(ad("p4"), null);
    },
  });

  await run("desktop: right column ads hidden as one block", {
    desktop: true,
    html: `<div data-pagelet="RightRail"><div id="col">
      <div id="sponsored"><h3>Sponsored</h3>
        <div id="ad1"><a href="https://a.example/" attributionsrc="/privacy_sandbox/x"><img alt=""></a><a href="https://a.example/" attributionsrc="/privacy_sandbox/x">A</a></div>
        <div id="ad2"><a href="https://b.example/" attributionsrc="/privacy_sandbox/y">B</a></div>
      </div>
      <div id="birthdays"><a href="/events/birthdays">Birthdays</a></div>
    </div></div>`,
    async check({ ad }) {
      assert.equal(ad("sponsored"), "post");
      assert.equal(ad("birthdays"), null);
    },
  });

  await run("desktop: legacy markup", {
    desktop: true,
    html: `<article id="a" data-ft='{"sponsored_ad":1}'>x</article><article id="b">y</article>`,
    async check({ ad }) {
      assert.equal(ad("a"), "post");
      assert.equal(ad("b"), null);
    },
  });

  await run("early start: before scripts.js and before <head>, feed arrives later", {
    alone: true,
    html: "",
    before(w) {
      w.document.head.remove();
      w.document.body.remove();
    },
    async check({ w, d, ad }) {
      assert.equal(typeof w.isDesktopMode, "undefined", "scripts.js hasn't run");
      assert.ok(d.querySelector("style"), "the stylesheet went in without a <head>");
      const body = d.createElement("body");
      d.documentElement.appendChild(body);
      body.innerHTML = `<div data-status-bar-color="#fff"><div data-mcomponent="MContainer">${mPost("early", `Sponsored · ${M}`)}${mPost("fine", `1h · ${M}`)}</div></div>`;
      await wait(300);
      assert.equal(ad("early"), "post");
      assert.equal(ad("fine"), null);
      assert.equal(d.defaultView.getComputedStyle(d.getElementById("early")).display, "none");
    },
  });

  await run("early start on the desktop site: told apart by <html id>, not scripts.js", {
    alone: true,
    desktop: true,
    html: `<div role="feed" id="feed"></div>`,
    async check({ d, ad }) {
      d.getElementById("feed").innerHTML = `<div aria-posinset="1" id="dp"><a href="https://shop.example/" attributionsrc="/privacy_sandbox/x">Shop</a></div>`;
      await wait(300);
      assert.equal(ad("dp"), "post");
    },
  });

  await run("an ad after a quiet spell is hidden before the page paints", {
    html: `<div data-status-bar-color="#fff"><div data-mcomponent="MContainer" id="feed"></div></div>`,
    async check({ d, ad }) {
      await wait(300); // quiet spell since the first scan
      d.getElementById("feed").insertAdjacentHTML("beforeend", mPost("now", `Sponsored ${M}`));
      await Promise.resolve(); // MutationObserver callbacks run as microtasks, before any paint
      assert.equal(ad("now"), "post");
      // A burst right after is still caught, in the next slot.
      d.getElementById("feed").insertAdjacentHTML("beforeend", mPost("burst", `Sponsored ${M}`));
      await wait(300);
      assert.equal(ad("burst"), "post");
    },
  });

  await run("no rules: does nothing and doesn't throw", {
    rules: null,
    html: `<div class="vertically-snappable" id="r"><span>Sponsored</span></div>`,
    async check({ ad, w }) {
      assert.equal(ad("r"), null);
      assert.equal(w.__sabiAdblock, undefined);
    },
  });

  await run("German rules: translated placeholder", {
    rules: JSON.parse(fs.readFileSync(path.join(__dirname, "rules_de.json"), "utf8")),
    html: `<div class="vertically-snappable" id="r"><span>Gesponsert</span></div>`,
    async check({ ad, d }) {
      assert.equal(ad("r"), "reel");
      assert.equal(d.getElementById("r").getAttribute("data-sabi-ad-title"), "Werbung blockiert");
    },
  });
  console.log("all done");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
