// Sends waiting photos to the script, oldest first, until every one is confirmed.
import * as store from "./store.js";

const BATCH = 3, TIMEOUT = 90000;

export function parseLink(text) {
  const m = /#c=([\w-]+)/.exec(text || "");
  if (!m) return null;
  try {
    const { u, k } = JSON.parse(atob(m[1].replace(/-/g, "+").replace(/_/g, "/")));
    return /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(u) && k ? { u, k } : null;
  } catch { return null; }
}

export async function call(conn, body) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT);
  try {
    // text/plain keeps the browser from asking Google a question it doesn't answer (preflight).
    const res = await fetch(conn.u, {
      method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ ...body, key: conn.k }), signal: ctl.signal, credentials: "omit",
    });
    const text = await res.text();
    try { return JSON.parse(text); } catch { return { ok: false, code: "google", message: `Google answered ${res.status}` }; }
  } catch {
    return { ok: false, code: "network", message: "No connection" };
  } finally { clearTimeout(timer); }
}

function base64(buffer) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result.slice(r.result.indexOf(",") + 1));
    r.onerror = () => rej(r.error);
    r.readAsDataURL(new Blob([buffer]));
  });
}

export function createSender({ onChange }) {
  let running = false, again = false, wait = 0, timer = 0, error = null, inFlight = [];
  const held = new Set(); // photos being removed right now

  // The next photos to send: same document, oldest first. Photos that keep
  // failing step back so that they can't hold up the others.
  function next(list) {
    const waiting = list.filter((p) => !p.sent && !held.has(p.id)).sort((a, b) => (a.tries >= 3) - (b.tries >= 3));
    const first = waiting[0];
    if (!first) return [];
    if (first.tries) return [first];
    return waiting.filter((p) => p.doc === first.doc && !p.tries).slice(0, BATCH);
  }

  async function round() {
    const conn = await store.get("conn");
    if (!conn) { error = { code: "unconnected" }; wait = 0; return false; }
    const batch = next(await store.allPhotos());
    if (!batch.length) { error = null; wait = 0; return false; }
    const photos = [];
    for (const p of batch) photos.push({ id: p.id, w: p.w, h: p.h, taken: p.taken, data: await base64(await store.photoData(p.id)) });
    const retry = batch.some((p) => p.tried);
    // Noted before sending: if the app is closed halfway, the next try looks for them in the document first.
    for (const p of batch) await store.patchPhoto(p.id, { tried: true });
    inFlight = batch.map((p) => p.id);
    const r = await call(conn, { action: "add", doc: batch[0].doc, name: batch[0].docName, retry, photos });
    inFlight = [];
    const confirmed = new Set(r.ok ? r.confirmed : []);
    for (const p of batch) {
      if (confirmed.has(p.id)) await store.patchPhoto(p.id, { sent: Date.now(), tries: 0 });
      // Lost connections say nothing about the photo, so only refusals count as tries.
      else await store.patchPhoto(p.id, { tries: (p.tries || 0) + (["network", "busy", "key", "google"].includes(r.code) ? 0 : 1) });
    }
    if (r.ok && r.url) await store.set("url:" + batch[0].doc, r.url);
    if (confirmed.size < batch.length) {
      error = r.ok ? { code: "error", message: "Not confirmed yet" } : r;
      wait = Math.min(wait ? wait * 2 : 2000, 60000);
    } else { error = null; wait = 0; }
    return true;
  }

  async function run() {
    clearTimeout(timer);
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        onChange();
        while (await round()) {
          onChange();
          if (wait) break;
        }
      } while (again && !wait);
    } catch (e) {
      error = { code: "error", message: String(e.message || e) };
      wait = Math.min(wait ? wait * 2 : 2000, 60000);
    }
    running = false;
    if (wait) timer = setTimeout(run, wait);
    onChange();
  }

  return {
    kick: run,
    now() { wait = 0; run(); },
    // Keeps a photo from being sent, and waits if it is on its way.
    async hold(id) { held.add(id); while (inFlight.includes(id)) await new Promise((r) => setTimeout(r, 100)); },
    release(id) { held.delete(id); run(); },
    get error() { return error; },
  };
}
