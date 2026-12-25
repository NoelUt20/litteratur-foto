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
  const page = await ctx.newPage(), errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  return { ctx, page, state, errors };
}
const connect = async (p, g) => { await p.goto(base); await p.fill("#link", g.link()); await p.click("#connectGo"); await p.waitForSelector("#connect", { state: "hidden" }); await p.waitForFunction(() => document.querySelector("#video").readyState >= 2 && document.querySelector("#camOff").hidden); };
const strip = (p, k) => p.waitForFunction((k) => document.querySelectorAll("#strip button").length === k, k);
const done = (p, k) => p.waitForFunction((k) => document.querySelectorAll("#strip .sent").length === k, k, { timeout: 60000 });
const order = (p) => p.evaluate(async () => (await (await import("/store.js")).allPhotos()).map((x) => x.id));

test("fast tapping: every photo arrives, once, in order", async () => {
  const g = fake(), { page, errors, ctx } = await phone(g);
  await connect(page, g);
  await page.evaluate(() => { for (let i = 0; i < 12; i++) document.querySelector("#shutter").click(); });
  await strip(page, 12); await done(page, 12);
  assert.deepEqual(g.ids().flat(), await order(page));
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
  const ids = g.ids().flat();
  assert.deepEqual(ids, await order(page));
  await ctx.close();
});

test("app closed while sending, then opened offline and online again", async () => {
  const g = fake(), { page, ctx, state } = await phone(g);
  await connect(page, g);
  await page.waitForFunction(async () => (await navigator.serviceWorker.ready).active?.state === "activated");
  state.delay = 1500;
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
  await done(p2, 6);
  assert.deepEqual(g.ids().flat(), await order(p2));
  await ctx.close();
});

test("photos follow the document they were taken in; removing; PDF", async () => {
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
  await page.click("#docBtn"); await page.click("#pdf"); await page.waitForFunction(() => /2 pages/.test(document.querySelector("#pdf").textContent));
  const [dl] = await Promise.all([page.waitForEvent("download"), page.click("#pdf")]);
  await dl.saveAs("/tmp/out.pdf");
  assert.deepEqual(errors, []);
  await ctx.close();
});
