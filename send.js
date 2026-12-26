// Sends waiting photos to the script, oldest first, until every one is confirmed.
import * as store from "./store.js";

const BATCH = 8;          // photos added to the document in one go
const LANES = 6;          // uploads at the same time: Google limits the speed of each one
const PIECE = 142500;     // bytes per upload; a multiple of 3, so the base64 pieces fit together
const AHEAD = 12;         // photos that may wait at Google before they are added
const TIMEOUT = 90000;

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

// Two things run side by side: pieces of photos go up through several lanes, and
// photos that are complete at Google are added to the document, always in order.
export function createSender({ onChange, onArrived }) {
  const held = new Set();  // photos being removed right now
  const up = new Map();    // id -> { pieces, sizes, left, done }: what Google has, as far as we know
  let lanes = 0, adding = false, adds = [], wait = 0, timer = 0, error = null, planning = null;

  const ready = (p) => up.get(p.id)?.done;

  // Photos that keep being refused step back so that they can't hold up the others.
  async function waiting() {
    const list = (await store.allPhotos()).filter((p) => !held.has(p.id));
    return list.sort((a, b) => (a.tries >= 3) - (b.tries >= 3));
  }

  function fail(e) {
    error = e;
    wait = Math.min(wait ? wait * 2 : 1500, 60000);
    clearTimeout(timer);
    timer = setTimeout(() => { timer = 0; plan(); }, wait);
    onChange();
  }

  // Starts whatever can start now. Runs one at a time.
  function plan() { return (planning = (planning || Promise.resolve()).then(step).catch((e) => fail({ code: "error", message: String(e.message || e) }))); }

  async function step() {
    if (timer) return;
    const conn = await store.get("conn"), list = await waiting();
    for (const id of up.keys()) if (!list.some((p) => p.id === id)) up.delete(id);
    if (!list.length) { error = null; wait = 0; onChange(); return; }
    if (!conn) { error = { code: "unconnected" }; onChange(); return; }

    if (!adding) {
      const doc = list[0].doc, batch = [];
      for (const p of list) {
        if (p.doc !== doc || !ready(p) || batch.length === BATCH || (batch.length && p.tries)) break;
        batch.push(p);
        if (p.tries) break;
      }
      if (batch.length) { adding = true; add(conn, batch).finally(() => { adding = false; adds = []; plan(); }); }
    }
    for (const p of list.slice(0, AHEAD)) {
      if (lanes >= LANES) break;
      if (!up.has(p.id)) {
        const buffer = await store.photoData(p.id);
        if (!buffer) continue;
        const n = Math.ceil(buffer.byteLength / PIECE);
        up.set(p.id, { buffer, sizes: [], todo: Array.from({ length: n }, (_, i) => i), left: n, done: false });
      }
      const u = up.get(p.id);
      while (u.todo.length && lanes < LANES) put(conn, p.id, u, u.todo.shift());
    }
    onChange();
  }

  async function put(conn, id, u, piece) {
    lanes++;
    let r;
    try {
      const data = await base64(u.buffer.slice(piece * PIECE, (piece + 1) * PIECE));
      u.sizes[piece] = data.length;
      r = await call(conn, { action: "put", id, piece, data });
    } catch (e) { r = { ok: false, code: "error", message: String(e) }; }
    lanes--;
    if (r.ok) {
      if (--u.left === 0) { u.done = true; u.buffer = null; }
      // Something got through, so the connection works: no reason to keep waiting.
      if (["network", "google", "busy"].includes(error?.code)) { error = null; wait = 0; clearTimeout(timer); timer = 0; }
    } else {
      u.todo.unshift(piece);
      if (!timer) fail(r);
    }
    plan();
  }

  async function add(conn, batch) {
    adds = batch.map((p) => p.id);
    const retry = batch.some((p) => p.tried);
    // Noted before sending: if the app is closed halfway, the next try looks for them in the document first.
    for (const p of batch) await store.patchPhoto(p.id, { tried: true });
    const photos = batch.map((p) => ({ id: p.id, w: p.w, h: p.h, taken: p.taken, pieces: up.get(p.id).sizes }));
    const r = await call(conn, { action: "add", doc: batch[0].doc, name: batch[0].docName, retry, photos });
    const confirmed = new Set(r.ok ? r.confirmed : []), missing = new Set(r.ok ? r.missing : []);
    for (const p of batch) {
      if (confirmed.has(p.id)) { await store.photoArrived(p.id, p.doc); up.delete(p.id); onArrived(p); }
      // Google's cache lost a piece: send this photo again.
      else if (missing.has(p.id)) up.delete(p.id);
      // Lost connections say nothing about the photo, so only refusals count as tries.
      else if (!missing.size && !["network", "busy", "key", "google"].includes(r.code)) await store.patchPhoto(p.id, { tries: (p.tries || 0) + 1 });
    }
    if (r.ok && r.url) await store.set("url:" + batch[0].doc, r.url);
    if (confirmed.size === batch.length) { error = null; wait = 0; }
    else if (!r.ok) fail(r);
    else if (!missing.size || !confirmed.size) fail({ code: "error", message: "Not confirmed yet" });
    onChange();
  }

  function now() { clearTimeout(timer); timer = 0; wait = 0; plan(); }
  return {
    kick: plan,
    now,
    // Keeps a photo from being added, and waits if it is being added right now.
    async hold(id) { held.add(id); await planning; while (adds.includes(id)) await new Promise((r) => setTimeout(r, 100)); },
    release(id) { held.delete(id); plan(); },
    get error() { return error; },
  };
}
