// pinch_to_zoom.js: zooming works in the photo viewer, and leaving a zoomed
// photo never leaves the page zoomed in with zooming locked.
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const { JSDOM, VirtualConsole } = require("jsdom");

const SRC = process.argv[2] || path.join(__dirname, "../..");
const script = fs.readFileSync(path.join(SRC, "android/app/src/main/assets/extensions/bridge/scripts/pinch_to_zoom.js"), "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(name, { geckoHonoursReset }) {
  const dom = new JSDOM(`<!doctype html><html><head><title>Facebook</title></head><body></body></html>`, {
    url: "https://m.facebook.com/",
    runScripts: "outside-only",
    virtualConsole: new VirtualConsole(),
  });
  const w = dom.window;
  // A fake visual viewport: the user's zoom, which Gecko keeps unless the
  // viewport meta forces it back (only when geckoHonoursReset).
  const vv = new w.EventTarget();
  vv.scale = 1;
  w.visualViewport = vv;
  const meta = () => w.document.querySelector('meta[name="viewport"]').content;
  const pinch = (to) => {
    if (/user-scalable=no/.test(meta())) return false; // locked: the gesture does nothing
    vv.scale = to;
    vv.dispatchEvent(new w.Event("resize"));
    return true;
  };
  const go = (url) => {
    w.history.pushState({}, "", url);
    w.document.title = url; // Facebook updates the head on navigation
  };
  const settle = () => wait(500);

  w.eval(script);
  await settle();
  assert.match(meta(), /user-scalable=no/, "feed starts locked");
  assert.equal(pinch(2), false, "no zooming on the feed");

  go("/photo.php?fbid=1");
  await settle();
  assert.ok(pinch(3), "zooming works in the photo viewer");

  go("/story.php?id=1"); // back to the post, still zoomed
  if (geckoHonoursReset) {
    await wait(10);
    assert.match(meta(), /maximum-scale=1\.0/);
    vv.scale = 1; // Gecko applies the reset
    vv.dispatchEvent(new w.Event("resize"));
    await settle();
  } else {
    await settle();
    assert.ok(pinch(1), "the user can pinch back out");
    await settle();
  }
  assert.equal(vv.scale, 1);
  assert.match(meta(), /user-scalable=no/, "locked again once back at normal size");
  assert.equal(pinch(2), false);

  for (const url of ["/photo/?fbid=2", "/jane/photos/a.1/2/"]) {
    go(url);
    await settle();
    assert.ok(pinch(2), `zoom allowed on ${url}`);
    vv.scale = 1;
  }
  console.log("ok -", name);
  w.close();
}

(async () => {
  await run("leaving a zoomed photo when Gecko honours the reset", { geckoHonoursReset: true });
  await run("leaving a zoomed photo when Gecko keeps the zoom", { geckoHonoursReset: false });
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
