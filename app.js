import * as store from "./store.js";
import { createSender, parseLink, call } from "./send.js";
import { createCamera, fromFile } from "./camera.js";
import { makePdf } from "./pdf.js";

const $ = (id) => document.getElementById(id);
const KEEP_DAYS = 30, PDF_PAGES = 100;
const camera = createCamera($("video"));
const sender = createSender({ onChange: refresh });
let docs = [], current = null, photos = [], seq = 0, viewing = null, lightOn = false;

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
      note("");
      await refresh();
      sender.kick();
      return true;
    } catch (e) {
      if (e.message === "camera") { note("The camera had stopped, so no photo was taken. Try again."); startCamera(); }
      else if (e.name === "QuotaExceededError") note("Not saved: the phone is out of storage. Free some space and take this page again.");
      else note("Not saved. Take this page again.");
      return false;
    }
  });
  return line;
}

$("shutter").onclick = () => capture(async () => {
  const shot = await camera.shoot();
  $("flash").classList.remove("on"); void $("flash").offsetWidth; $("flash").classList.add("on");
  return shot;
});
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
  do { queued = false; photos = await store.allPhotos(); paint(); } while (queued);
  painting = false;
}

const nodes = new Map();
function paint() {
  const waiting = photos.filter((p) => !p.sent).length, s = $("status"), err = sender.error;
  if (!waiting) { s.className = ""; s.textContent = photos.length ? "✓ All in the document" : ""; }
  else if (err) { s.className = "bad"; s.textContent = `${WHY[err.code] || WHY.error} · ${waiting} waiting`; }
  else { s.className = "wait"; s.textContent = `Sending ${waiting}…`; }
  $("docName").textContent = current.name;

  const mine = photos.filter((p) => p.doc === current.key), ids = new Set(mine.map((p) => p.id)), strip = $("strip");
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
    n.className = p.sent ? "sent" : "";
    n.lastChild.textContent = p.sent ? "✓" : "↑";
    n.setAttribute("aria-label", `Photo ${i + 1}, ${p.sent ? "in the document" : "waiting"}`);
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
  viewing = photos.find((p) => p.id === id);
  const buffer = await store.photoData(id);
  if (!viewing || !buffer) return;
  URL.revokeObjectURL($("big").src);
  $("big").src = URL.createObjectURL(new Blob([buffer], { type: "image/jpeg" }));
  $("viewInfo").textContent = viewing.sent ? `${viewing.taken}. It is in the document.` : `${viewing.taken}. Safe on this phone, not in the document yet.`;
  $("remove").textContent = "Remove";
  $("view").showModal();
}
$("remove").onclick = async () => {
  if ($("remove").textContent === "Removing…") return;
  if ($("remove").textContent === "Remove") { $("remove").textContent = "Tap again to remove"; return; }
  $("remove").textContent = "Removing…";
  await sender.hold(viewing.id);
  const p = (await store.allPhotos()).find((x) => x.id === viewing.id);
  // A photo that was tried may have arrived even if the answer got lost, so Google is asked too.
  if (p.sent || p.tried) {
    const conn = await store.get("conn");
    const r = conn ? await call(conn, { action: "remove", doc: p.doc, id: p.id }) : { ok: false };
    if (!r.ok) { $("viewInfo").textContent = "Couldn’t reach the document, so nothing was removed."; $("remove").textContent = "Remove"; sender.release(p.id); return; }
  }
  await store.removePhoto(p.id);
  $("view").close();
  refresh();
};

// ---- documents ----
async function choose(doc) { current = doc; await store.set("current", doc.key); await showUrl(); refresh(); }
async function showUrl() {
  const url = await store.get("url:" + current.key);
  $("openDoc").hidden = !url;
  if (url) $("openDoc").href = url;
}
function listDocs() {
  $("docList").replaceChildren(...docs.map((d) => {
    const b = document.createElement("button"), n = photos.filter((p) => p.doc === d.key).length, small = document.createElement("small");
    small.textContent = n === 1 ? "1 photo" : `${n} photos`;
    b.append(d.name, small);
    b.setAttribute("aria-current", d === current);
    b.onclick = async () => { await choose(d); $("docs").close(); };
    return b;
  }));
}
$("docBtn").onclick = async () => { pdfFiles = null; $("pdf").textContent = "Make PDF for Claude"; listDocs(); await showUrl(); $("docs").showModal(); };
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

// iOS only opens the share sheet straight after a tap, so this takes two taps.
let pdfFiles = null;
$("pdf").onclick = async () => {
  const b = $("pdf");
  if (pdfFiles) {
    try { await navigator.share({ files: pdfFiles }); }
    catch (e) {
      if (e.name !== "AbortError") for (const f of pdfFiles) {
        const a = document.createElement("a");
        a.href = URL.createObjectURL(f); a.download = f.name; a.click();
      }
    }
    return;
  }
  const doc = current, mine = photos.filter((p) => p.doc === doc.key);
  if (!mine.length) { b.textContent = "No photos yet"; return; }
  b.textContent = "Making PDF…";
  const files = [];
  for (let i = 0; i < mine.length; i += PDF_PAGES) {
    const pages = [];
    for (const p of mine.slice(i, i + PDF_PAGES)) pages.push({ w: p.w, h: p.h, buffer: await store.photoData(p.id) });
    const part = mine.length > PDF_PAGES ? ` ${i / PDF_PAGES + 1}` : "";
    files.push(new File([makePdf(pages)], `${doc.name.replace(/[/\\:]/g, "-")}${part}.pdf`, { type: "application/pdf" }));
  }
  if (doc !== current) return;
  pdfFiles = files;
  b.textContent = `Share PDF (${mine.length} ${mine.length === 1 ? "page" : "pages"})`;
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
async function clean() {
  const old = Date.now() - KEEP_DAYS * 864e5;
  for (const p of await store.allPhotos()) if (p.sent && p.sent < old) await store.removePhoto(p.id);
}
function wake() {
  if (document.hidden) { camera.stop(); return; }
  if (!camera.live()) startCamera();
  sender.now();
}

(async () => {
  docs = (await store.get("docs")) || [];
  if (!docs.length) { docs = [{ key: crypto.randomUUID(), name: "Litteratur" }]; await store.set("docs", docs); }
  const key = await store.get("current");
  current = docs.find((d) => d.key === key) || docs[0];
  await clean();
  await refresh();
  startCamera();
  navigator.storage?.persist?.();
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
  document.addEventListener("visibilitychange", wake);
  addEventListener("online", () => sender.now());

  // On an iPhone the Home Screen app has its own storage, so it is connected there and not in Safari.
  const iosTab = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  if (iosTab) {
    $("connectHelp").textContent = "First copy your connection link. Then tap Share and “Add to Home Screen”, open Litteratur from there and paste the link.";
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
