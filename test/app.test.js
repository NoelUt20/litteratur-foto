// Drives the real app in a phone-sized browser with a fake camera and a bad connection.
const test = require("node:test"), assert = require("node:assert"), http = require("http"), fs = require("fs"), path = require("path");
const { chromium } = require("playwright"), fake = require("./fake-google.js");
const ROOT = path.join(__dirname, ".."), TYPES = { ".js": "text/javascript", ".css": "text/css", ".html": "text/html", ".png": "image/png", ".webmanifest": "application/json" };
let server, browser, base;
test.before(async () => {
  server = http.createServer((q, s) => {
    const f = path.join(ROOT, q.url.split("?")[0].replace(/\/$/, "/index.html"));
    fs.readFile(f, (e, b) => { s.writeHead(e ? 404 : 200, { "Content-Type": TYPES[path.extname(f)] || "text/plain" }); s.end(b); });
  }).listen(0);
  base = `http://localhost:${server.address().port}/`;
  browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
});
test.after(async () => { await browser.close(); server.close(); });

// mode(i) decides what happens to request number i: "ok", "drop" (never arrives), "lost" (arrives, answer lost), "html"
async function phone(g, mode = () => "ok") {
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, permissions: ["camera"] });
  const state = { mode, n: 0, delay: 20 };
  await ctx.route("https://script.google.com/**", async (r) => {
    const m = state.mode(state.n++);
    if (m === "drop") return r.abort();
    await new Promise((x) => setTimeout(x, state.delay));
    if (m === "html") return r.fulfill({ status: 200, contentType: "text/html", headers: { "access-control-allow-origin": "*" }, body: "<html>error" });
    const out = g.post(r.request().postData());
    if (m === "lost") return r.abort().catch(() => {});
    await r.fulfill({ contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(out) }).catch(() => {});
  });
  // Remembers in which order photos were stored, to compare with the document.
  await ctx.addInitScript(() => {
    window.__order = JSON.parse(localStorage.getItem("order") || "[]");
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (v, ...k) { if (this.name === "data") { window.__order.push(v.id); localStorage.setItem("order", JSON.stringify(window.__order)); } return put.call(this, v, ...k); };
  });
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { ctx, page, state, errors };
}
const connect = async (p, g) => { await p.goto(base); await p.fill("#link", g.link()); await p.click("#connectGo"); await p.waitForSelector("#connect", { state: "hidden" }); await p.waitForFunction(() => document.querySelector("#video").readyState >= 2 && document.querySelector("#camOff").hidden); };
const strip = (p, k) => p.waitForFunction((k) => document.querySelectorAll("#strip button").length === k, k);
const done = (p, k) => p.waitForFunction((k) => document.querySelectorAll("#strip .sent").length === k && document.querySelectorAll("#strip button").length === k, k, { timeout: 60000 });
const settledAt = (p, k) => p.waitForFunction((k) => document.querySelector("#status").textContent === `✓ ${k} in the document`, k, { timeout: 60000 });
const left = (p) => p.evaluate(() => new Promise((res) => { const r = indexedDB.open("litteratur"); r.onsuccess = () => { const t = r.result.transaction(["photos", "data"]), a = t.objectStore("photos").count(), b = t.objectStore("data").count(); t.oncomplete = () => res([a.result, b.result]); }; }));
const arrivedOnce = async (g, page, k) => { const ids = g.ids().flat(); assert.equal(ids.length, k); assert.equal(new Set(ids).size, k); assert.deepEqual(ids, await page.evaluate(() => window.__order)); assert.deepEqual(await left(page), [0, 0]); };

test("fast tapping: every photo arrives, once, in order", async () => {
  const g = fake(), { page, errors, ctx } = await phone(g);
  await connect(page, g);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) document.querySelector("#shutter").click(); });
  await strip(page, 12); await done(page, 12);
  await arrivedOnce(g, page, 12);
  for (const im of g.images()) assert.deepEqual([...im.blob.subarray(0, 2), ...im.blob.subarray(-2)], [255, 216, 255, 217]);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("a very bad connection: nothing lost, nothing doubled", async () => {
  const g = fake(), kinds = ["ok", "lost", "drop", "html", "lost", "ok"];
  const { page, ctx } = await phone(g, (i) => (i === 0 ? "ok" : kinds[i % 6]));
  await connect(page, g);
  for (let i = 0; i < 8; i++) { await page.click("#shutter"); await strip(page, i + 1); }
  await done(page, 8);
  await arrivedOnce(g, page, 8);
  await ctx.close();
});

test("app closed while sending, then opened offline and online again", async () => {
  const g = fake(), { page, ctx, state } = await phone(g);
  await connect(page, g);
  await page.waitForFunction(async () => (await navigator.serviceWorker.ready).active?.state === "activated");
  state.delay = 8000;
  for (let i = 0; i < 5; i++) { await page.click("#shutter"); await strip(page, i + 1); }
  await page.close();
  state.mode = () => "drop";
  server.closeAllConnections();
  await ctx.setOffline(true);
  const p2 = await ctx.newPage();
  await p2.goto(base); await strip(p2, 5);
  await p2.waitForFunction(() => document.querySelector("#camOff").hidden);
  await p2.click("#shutter"); await strip(p2, 6);
  await p2.waitForFunction(() => /No connection/.test(document.querySelector("#status").textContent));
  state.mode = () => "ok"; state.delay = 20;
  await ctx.setOffline(false);
  await settledAt(p2, 6);
  await arrivedOnce(g, p2, 6);
  await ctx.close();
});

// A pretend camera: a canvas with printed pages that the test moves around.
function pretendCamera() {
  const c = document.createElement("canvas"), x = c.getContext("2d"), pages = {};
  c.width = 1500; c.height = 2000;
  const words = "rätt avtal lagen domstol skyldighet part köpare säljare enligt följer därför när principen allmän särskild om att det en ett av för med som inte är kan ska".split(" ");
  const print = (n) => (pages[n] ||= (() => {
    const p = document.createElement("canvas"), y = p.getContext("2d");
    let s = n * 7919 + 1;
    const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
    p.width = 1200; p.height = 1760; y.fillStyle = "#f3efe6"; y.fillRect(0, 0, 1200, 1760); y.fillStyle = "#222"; y.font = "32px serif";
    for (let l = 0; l < 36; l++) { let t = "", end = r() < 0.15 ? 500 : 960; while (y.measureText(t).width < end) t += words[Math.floor(r() * words.length)] + " "; y.fillText(t, 100, 130 + l * 44, 1000); }
    return p;
  })());
  const scene = (window.scene = { n: 0, x: 0, y: 0, turn: 0, zoom: 1, blur: 0, shake: 1 });
  (function draw() {
    x.setTransform(1, 0, 0, 1, 0, 0); x.fillStyle = "#5b4636"; x.fillRect(0, 0, 1500, 2000);
    if (scene.n) {
      x.translate(750 + scene.x + (Math.random() - 0.5) * 6 * scene.shake, 1000 + scene.y + (Math.random() - 0.5) * 6 * scene.shake);
      x.rotate(scene.turn); x.scale(scene.zoom, scene.zoom); x.filter = scene.blur ? `blur(${scene.blur}px)` : "none"; x.drawImage(print(scene.n), -600, -880); x.filter = "none";
    }
    setTimeout(draw, 40);
  })();
  navigator.mediaDevices.getUserMedia = async () => c.captureStream(25);
}
test("automatic: each page once, whole, sharp, and nothing left on the phone", async () => {
  const g = fake(), { page, ctx, errors } = await phone(g);
  await ctx.addInitScript(pretendCamera);
  await connect(page, g);
  const show = (s, ms) => page.evaluate(async ([s, ms]) => { Object.assign(window.scene, { x: 0, y: 0, turn: 0, zoom: 1, blur: 0, shake: 1 }, s); await new Promise((r) => setTimeout(r, ms)); }, [s, ms]);
  const total = () => page.evaluate(() => window.__order.length), hint = (t) => page.waitForFunction((t) => document.querySelector("#hint").textContent.includes(t), t, { timeout: 4000 });
  await show({ n: 0 }, 800); assert.equal(await total(), 0, "empty desk");
  await show({ n: 1 }, 2500); assert.equal(await total(), 1, "first page");
  await show({ n: 1 }, 2500); assert.equal(await total(), 1, "same page, lying still");
  for (let i = 1; i <= 8; i++) await show({ n: 1, x: i * 12, y: -i * 8, turn: i * 0.006, zoom: 1 - i * 0.01 }, 250);
  await show({ n: 1, x: 100, y: -60, turn: 0.05, zoom: 0.92 }, 2000); assert.equal(await total(), 1, "same page, phone drifted");
  await show({ n: 0 }, 700); await show({ n: 1, x: 30, y: 20, turn: -0.03 }, 2500); assert.equal(await total(), 1, "same page, back in view");
  await show({ n: 2 }, 2500); assert.equal(await total(), 2, "page changed in an instant");
  await show({ n: 3, x: 500 }, 1500); assert.equal(await total(), 2, "page cut off"); await hint("whole page");
  await show({ n: 3, blur: 6 }, 1800); assert.equal(await total(), 2, "blurry page"); await hint("Blurry");
  await show({ n: 3, shake: 25 }, 1500); assert.equal(await total(), 2, "moving");
  await show({ n: 3 }, 2500); assert.equal(await total(), 3, "sharp and still");
  await show({ n: 2 }, 2500); assert.equal(await total(), 3, "looking back at the page before");
  await show({ n: 4 }, 2500); assert.equal(await total(), 4);
  await page.click("#auto"); await show({ n: 5 }, 1500); assert.equal(await total(), 4, "auto off");
  await page.click("#shutter"); await page.waitForTimeout(500); await page.click("#auto"); await page.waitForTimeout(2000); assert.equal(await total(), 5, "not again after the button");
  await done(page, 5); await settledAt(page, 5); await arrivedOnce(g, page, 5);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  assert.deepEqual(errors, []);
  await ctx.close();
});

test("photos follow the document they were taken in; removing", async () => {
  const g = fake(), { page, ctx, errors } = await phone(g);
  await connect(page, g);
  await page.click("#shutter"); await strip(page, 1);
  await page.click("#docBtn"); await page.fill("#newName", "Avtalsrätt I"); await page.click("#newDoc button");
  for (let i = 0; i < 3; i++) { await page.click("#shutter"); await strip(page, i + 1); }
  await done(page, 3);
  assert.deepEqual([...g.docs.values()].map((d) => d.name), ["Litteratur", "Avtalsrätt I"]);
  assert.deepEqual(g.ids().map((x) => x.length), [1, 3]);
  await page.click("#strip button:nth-child(2)"); await page.click("#remove"); await page.click("#remove"); await strip(page, 2);
  assert.deepEqual(g.ids().map((x) => x.length), [1, 2]);
  await settledAt(page, 2);
  assert.deepEqual(errors, []);
  await ctx.close();
});
