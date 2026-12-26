import * as store from "./store.js";
import { createSender, parseLink, call } from "./send.js";
import { createCamera, encode, fromFile } from "./camera.js";
import { createAuto } from "./auto.js";

const $ = (id) => document.getElementById(id);
const SHOWN = 30; // small previews kept in memory, never on the phone
const camera = createCamera($("video"));
const sender = createSender({ onChange: refresh, onArrived: (p) => {
  arrived.push(p);
  if (arrived.length > SHOWN) arrived.shift();
} });
let docs = [], current = null, photos = [], arrived = [], total = 0, seq = 0, viewing = null, lightOn = false;

// ---- taking photos ----
async function keep(shot, doc) {
  const d = new Date(), two = (n) => String(n).padStart(2, "0");
  const meta = {
    id: crypto.randomUUID(), at: d.getTime(), seq: seq++, doc: doc.key, docName: doc.name, w: shot.w, h: shot.h, thumb: shot.thumb,
    taken: `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`,
  };
  await store.addPhoto(meta, shot.buffer);
}

// Taps queue up, so quick tapping never drops a page.
let line = Promise.resolve();
function capture(getShot) {
  const doc = current;
  line = line.then(async () => {
    try {
      await keep(await getShot(), doc);
    } catch (e) {
      if (e.message === "camera") { note("The camera had stopped, so no photo was taken. Try again."); startCamera(); }
      else if (e.name === "QuotaExceededError") note("Not saved: the phone is out of storage. Free some space and take this page again.");
      else note("Not saved. Take this page again.");
      return false;
    }
    // It is saved from here on, so nothing below may report it as lost.
    note("");
    sender.kick();
    await refresh().catch(() => {});
    return true;
  });
  return line;
}

// Shows and sounds that a page was taken.
let audio = null;
function sound() {
  try {
    audio ||= new AudioContext();
    audio.resume();
    const o = audio.createOscillator(), v = audio.createGain(), t = audio.currentTime;
    o.frequency.setValueAtTime(880, t); o.frequency.setValueAtTime(1320, t + 0.07);
    v.gain.setValueAtTime(0.25, t); v.gain.exponentialRampToValueAtTime(0.001, t + 0.2);
    o.connect(v).connect(audio.destination); o.start(t); o.stop(t + 0.2);
  } catch { /* no sound here: the screen shows it too */ }
}
// iOS allows sound only after the first touch.
addEventListener("pointerdown", () => { try { (audio ||= new AudioContext()).resume(); } catch { /* fine */ } }, { once: true });
function replay(el) { el.classList.remove("on"); void el.offsetWidth; el.classList.add("on"); }
// Flash and sound come when the picture is taken: turn the page. The number follows when it is safe.
function celebrate() { replay($("flash")); sound(); }
function safe() {
  $("taken").textContent = `Page ${total + photos.filter((p) => p.doc === current.key).length} taken`;
  replay($("taken"));
}

$("shutter").onclick = async () => {
  if (await capture(async () => { const c = await camera.shoot(); celebrate(); auto.learn(c); return encode(c); })) safe();
};

const HINTS = {
  none: "Point the camera at a page", cut: "Fit the whole page in the picture", still: "Hold still…",
  same: "Taken. Turn the page", blurry: "Blurry. Move the phone a little", off: "Tap the button for each page", wait: "",
};
const auto = createAuto({
  camera,
  busy: () => document.hidden || !!document.querySelector("dialog[open]"),
  hint: (k) => { if ($("hint").textContent !== HINTS[k]) $("hint").textContent = HINTS[k]; },
  take: async (c) => { celebrate(); const ok = await capture(() => encode(c)); if (ok) safe(); return ok; },
});
$("auto").onclick = () => { auto.on = !auto.on; $("auto").setAttribute("aria-checked", auto.on); store.set("auto", auto.on); };
$("pick").onclick = () => $("file").click();
$("file").onchange = async () => {
  const files = [...$("file").files];
  $("file").value = "";
  let failed = 0;
  for (const f of files) if (!(await capture(() => fromFile(f)))) failed++;
  if (failed) note(`${failed} of ${files.length} pictures could not be added. Pick them again.`);
};
$("light").onclick = async () => {
  try { await camera.light(!lightOn); lightOn = !lightOn; } catch { note("This phone doesn’t let the app use the light."); }
  $("light").setAttribute("aria-pressed", lightOn);
};

async function startCamera() {
  try { await camera.start(); $("camOff").hidden = true; } catch { $("camOff").hidden = false; }
  lightOn = false;
  $("light").setAttribute("aria-pressed", false);
  $("light").disabled = !camera.torch;
}
$("camOff").onclick = async () => {
  await startCamera();
  if (!camera.live()) note("The camera is blocked. Allow it in the phone’s settings, or add photos with the picture button.");
};

// ---- what the screen shows ----
function note(text) { $("note").textContent = text; $("note").hidden = !text; }

const WHY = {
  network: "No connection", busy: "Google is busy", google: "Google isn’t answering", key: "Connection link is wrong",
  doc: "Document can’t be opened", unconnected: "Not connected", error: "Google refused a photo",
};
let queued = false, painting = false;
async function refresh() {
  if (painting) { queued = true; return; }
  painting = true;
  try {
    do { queued = false; photos = await store.allPhotos(); total = (await store.get("count:" + current.key)) || 0; paint(); } while (queued);
  } finally { painting = false; }
}

const nodes = new Map();
function paint() {
  const waiting = photos.length, s = $("status"), err = sender.error;
  if (!waiting) { s.className = ""; s.textContent = total ? `✓ ${total} in the document` : ""; }
  else if (err) { s.className = "bad"; s.textContent = `${WHY[err.code] || WHY.error} · ${waiting} waiting`; }
  else { s.className = "wait"; s.textContent = `Sending ${waiting}…`; }
  $("docName").textContent = current.name;

  const sent = new Set(arrived.map((p) => p.id));
  const mine = [...arrived, ...photos.filter((p) => !sent.has(p.id))].filter((p) => p.doc === current.key), ids = new Set(mine.map((p) => p.id)), strip = $("strip");
  let added = false;
  for (const [id, n] of nodes) if (!ids.has(id)) { n.remove(); nodes.delete(id); }
  mine.forEach((p, i) => {
    let n = nodes.get(p.id);
    if (!n) {
      n = document.createElement("button");
      n.innerHTML = '<img alt=""><span></span>';
      n.firstChild.src = p.thumb;
      n.onclick = () => view(p.id);
      nodes.set(p.id, n); strip.append(n); added = true;
    }
    n.className = sent.has(p.id) ? "sent" : "";
    n.lastChild.textContent = sent.has(p.id) ? "✓" : "↑";
    n.setAttribute("aria-label", `Photo ${i + 1}, ${sent.has(p.id) ? "in the document" : "waiting"}`);
  });
  if (added) strip.scrollLeft = strip.scrollWidth;
}
$("status").onclick = () => {
  if (sender.error?.code === "unconnected" || sender.error?.code === "key") askConnect();
  else if (sender.error?.code === "doc") note("Google can’t open this document. If you deleted it, restore it from the bin in Google Drive. The photos are safe on this phone.");
  sender.now();
};

// ---- one photo ----
async function view(id) {
  const buffer = await store.photoData(id);
  viewing = [...photos, ...arrived].find((p) => p.id === id);
  if (!viewing) return;
  URL.revokeObjectURL($("big").src);
  // Once a photo is in the document, only this small preview is left.
  $("big").src = buffer ? URL.createObjectURL(new Blob([buffer], { type: "image/jpeg" })) : viewing.thumb;
  $("viewInfo").textContent = !buffer ? `${viewing.taken}. It is in the document.` : `${viewing.taken}. Safe on this phone, not in the document yet.`;
  $("remove").textContent = "Remove";
  $("view").showModal();
}
$("remove").onclick = async () => {
  if ($("remove").textContent === "Removing…") return;
  if ($("remove").textContent === "Remove") { $("remove").textContent = "Tap again to remove"; return; }
  $("remove").textContent = "Removing…";
  await sender.hold(viewing.id);
  const left = (await store.allPhotos()).find((x) => x.id === viewing.id), p = left || viewing;
  // A photo that was tried may have arrived even if the answer got lost, so Google is asked too.
  if (!left || left.tried) {
    const conn = await store.get("conn");
    const r = conn ? await call(conn, { action: "remove", doc: p.doc, id: p.id }) : { ok: false };
    if (!r.ok) { $("viewInfo").textContent = "Couldn’t reach the document, so nothing was removed."; $("remove").textContent = "Remove"; sender.release(p.id); return; }
  }
  if (left) await store.removePhoto(p.id);
  else await store.set("count:" + p.doc, Math.max(0, ((await store.get("count:" + p.doc)) || 1) - 1));
  arrived = arrived.filter((x) => x.id !== p.id);
  $("view").close();
  refresh();
};

// ---- documents ----
async function choose(doc) { current = doc; auto.forget(); await store.set("current", doc.key); await showUrl(); refresh(); }
async function showUrl() {
  const url = await store.get("url:" + current.key);
  $("openDoc").hidden = !url;
  if (url) $("openDoc").href = url;
}
async function listDocs() {
  const counts = await Promise.all(docs.map((d) => store.get("count:" + d.key)));
  $("docList").replaceChildren(...docs.map((d, i) => {
    const b = document.createElement("button"), small = document.createElement("small");
    const n = (counts[i] || 0) + photos.filter((p) => p.doc === d.key).length;
    small.textContent = n === 1 ? "1 photo" : `${n} photos`;
    b.append(d.name, small);
    b.setAttribute("aria-current", d === current);
    b.onclick = async () => { await choose(d); $("docs").close(); };
    return b;
  }));
}
$("docBtn").onclick = async () => { await listDocs(); await showUrl(); $("docs").showModal(); };
$("newDoc").onsubmit = async (e) => {
  e.preventDefault();
  const name = $("newName").value.trim();
  if (!name) return;
  const doc = { key: crypto.randomUUID(), name };
  docs = [doc, ...docs];
  await store.set("docs", docs);
  $("newName").value = "";
  await choose(doc);
  $("docs").close();
};

// ---- connection ----
function askConnect() { $("connectMsg").textContent = ""; $("link").value = ""; $("connect").showModal(); }
async function connect(text) {
  const conn = parseLink(text);
  if (!conn) { $("connectMsg").textContent = "That isn’t a connection link."; return; }
  $("connectMsg").textContent = "Checking…";
  const r = await call(conn, { action: "hello" });
  if (!r.ok) { $("connectMsg").textContent = r.code === "network" ? "No connection. Try again." : r.code === "key" ? "Google didn’t accept this link." : "Google isn’t answering as it should. Try again."; return; }
  await store.set("conn", conn);
  $("connect").close();
  sender.now();
}
$("connectGo").onclick = () => connect($("link").value);
$("reconnect").onclick = () => { $("docs").close(); askConnect(); };
document.querySelectorAll("[data-close]").forEach((b) => { b.onclick = () => b.closest("dialog").close(); });

// ---- start ----
// Turning pages doesn't touch the screen, so keep it from going dark.
async function stayAwake() { try { await navigator.wakeLock.request("screen"); } catch { /* not possible here */ } }
function wake() {
  if (document.hidden) { camera.stop(); return; }
  if (!camera.live()) startCamera();
  stayAwake();
  sender.now();
}

(async () => {
  docs = (await store.get("docs")) || [];
  if (!docs.length) { docs = [{ key: crypto.randomUUID(), name: "Litteratur" }]; await store.set("docs", docs); }
  const key = await store.get("current");
  current = docs.find((d) => d.key === key) || docs[0];
  auto.on = (await store.get("auto")) !== false;
  $("auto").setAttribute("aria-checked", auto.on);
  await refresh();
  startCamera();
  stayAwake();
  auto.start();
  navigator.storage?.persist?.();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
  document.addEventListener("visibilitychange", wake);
  addEventListener("online", () => sender.now());

  // On an iPhone the Home Screen app has its own storage, so it is connected there and not in Safari.
  const iosTab = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  if (iosTab) {
    $("connectHelp").textContent = "First copy your connection link. Then tap Share and “Add to Home Screen”, open Uppslag from there and paste the link.";
    $("link").value = parseLink(location.hash) ? location.href : "";
    $("connectGo").textContent = "Copy link";
    $("connectGo").onclick = async () => {
      try { await navigator.clipboard.writeText($("link").value); $("connectMsg").textContent = "Copied. Now add the app to your Home Screen."; }
      catch { $("link").select(); }
    };
    $("connect").showModal();
  } else if (!(await store.get("conn"))) {
    askConnect();
    if (parseLink(location.hash)) { $("link").value = location.href; connect(location.href); }
  }
  sender.now();
})();
