// Takes a page by itself when it is whole, still and sharp, and only once.
import { findPage, coarse, moved, remember, likeness, crispness, toGrey, SAME } from "./page.js";

const TICK = 50;          // ms between looks
const APART = 100;        // compares with a look at least this long ago, so slow movement shows too
const STILL = 200;        // ms without movement before a photo
export const MOVE = 0.03; // change that counts as movement
const CRISP = 0.15;       // below this the letters are smeared
const CLEAR = 0.35;       // from here on, a second try can't be much sharper
const RECHECK = 800;      // look properly again this often, in case a page turn went unnoticed
const RECENT = 2;         // pages to compare with: a book shows two at a time

export function createAuto({ camera, busy, hint, take }) {
  let on = true, seen = [], since = 0, settled = null, pages = [], working = false, checked = false;

  // settled: what was decided about the picture as it is, until it changes.
  function settle(c, why, ms = Infinity) { settled = { c, why, until: performance.now() + ms }; hint(why); }

  function known(l, page) {
    const hit = pages.find((p) => p.some((m) => likeness(m, l.g, l.w, l.h) >= SAME));
    // Follows the page as the phone drifts: the first look and the latest one.
    if (hit) hit[1] = remember(l.g, l.w, l.h, page.box);
    return !!hit;
  }

  // Since when the picture has been still, or 0 while it moves.
  function stillness(c, now) {
    const old = seen.findLast((x) => now - x.t >= APART);
    seen = [...seen.filter((x) => now - x.t < 4 * APART), { c, t: now }];
    if (!old || moved(old.c, c) >= MOVE) since = 0;
    else since ||= old.t;
    return since;
  }
  function restart() { seen = []; since = 0; }

  async function look() {
    if (!on) { hint("off"); restart(); settled = null; return; }
    if (busy() || !camera.live()) { hint("wait"); restart(); return; }
    const l = camera.look(), c = coarse(l.g, l.w, l.h), now = performance.now(), still = stillness(c, now);
    if (settled && now < settled.until && moved(settled.c, c) < MOVE * 1.5) return;
    if (settled || !still) checked = false;
    settled = null;
    const page = findPage(l.g, l.w, l.h);
    if (!page.page) { hint(page.why); return; }
    if (!still) { hint("still"); return; }
    if (!checked && known(l, page)) { settle(c, "same", RECHECK); return; }
    checked = true;
    if (performance.now() - still < STILL) return;

    let best = null;
    for (let i = 0; i < 3 && !(best && best.crisp >= CLEAR); i++) {
      if (i) await new Promise((r) => setTimeout(r, 40));
      const photo = camera.grab(), s = camera.look(photo, photo.width, photo.height), sc = coarse(s.g, s.w, s.h), sp = findPage(s.g, s.w, s.h);
      // The hand may have started turning the page in the last moment.
      const p = { photo, s, sc, sp, crisp: sp.page && moved(c, sc) <= MOVE * 1.5 ? crisp(photo, sp.box, s) : -1 };
      if (!best || p.crisp > best.crisp) { if (best) best.photo.width = 0; best = p; } else photo.width = 0;
    }
    const { photo, s, sc, sp } = best;
    restart();
    if (best.crisp < CRISP) { photo.width = 0; if (best.crisp >= 0) settle(sc, "blurry", 400); return; }
    // The picture is taken, so the page may be turned while it is being saved.
    const mem = add(s, sp.box);
    settle(sc, "same", RECHECK);
    take(photo).then((ok) => { if (!ok) { pages = pages.filter((p) => p !== mem); settle(sc, "wait", 4000); } });
  }

  function add(l, box) { const mem = [remember(l.g, l.w, l.h, box)]; pages = [mem, ...pages].slice(0, RECENT); return mem; }

  // Looks at the middle of the text, at half size so that grain counts less.
  function crisp(photo, box, s) {
    const k = photo.width / s.w, n = Math.min(1000, Math.floor((box.x1 - box.x0) * k), Math.floor((box.y1 - box.y0) * k));
    const t = document.createElement("canvas");
    t.width = t.height = n >> 1;
    const x = t.getContext("2d", { willReadFrequently: true });
    x.drawImage(photo, ((box.x0 + box.x1) * k - n) / 2, ((box.y0 + box.y1) * k - n) / 2, n, n, 0, 0, t.width, t.height);
    return crispness(toGrey(x.getImageData(0, 0, t.width, t.height).data), t.width, t.height);
  }

  async function loop() {
    const t = performance.now();
    if (!working) {
      working = true;
      try { await look(); } catch { restart(); }
      working = false;
    }
    setTimeout(loop, Math.max(10, TICK - (performance.now() - t)));
  }

  return {
    start: loop,
    get on() { return on; },
    set on(v) { on = v; settled = null; },
    // A page taken with the button must not be taken again by itself.
    learn(photo) {
      const l = camera.look(photo, photo.width, photo.height), page = findPage(l.g, l.w, l.h);
      if (page.page) { add(l, page.box); settle(coarse(l.g, l.w, l.h), "same", RECHECK); }
    },
    forget() { pages = []; settled = null; },
  };
}
