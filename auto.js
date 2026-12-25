// Takes a page by itself when it is whole, still and sharp, and only once.
import { findPage, coarse, moved, remember, likeness, crispness, toGrey, SAME } from "./page.js";

const TICK = 110;         // ms between looks
const STILL = 4;          // looks without movement before a photo
export const MOVE = 0.03; // change that counts as movement
const CRISP = 0.15;       // below this the letters are smeared
const RECHECK = 800;      // look properly again this often, in case a page turn went unnoticed
const RECENT = 2;         // pages to compare with: a book shows two at a time

export function createAuto({ camera, busy, hint, take }) {
  let on = true, prev = null, still = 0, settled = null, pages = [], working = false, checked = false;

  // settled: what was decided about the picture as it is, until it changes.
  function settle(c, why, ms = Infinity) { settled = { c, why, until: performance.now() + ms }; hint(why); }

  function known(l, page) {
    const hit = pages.find((p) => p.some((m) => likeness(m, l.g, l.w, l.h) >= SAME));
    // Follows the page as the phone drifts: the first look and the latest one.
    if (hit) hit[1] = remember(l.g, l.w, l.h, page.box);
    return !!hit;
  }

  async function look() {
    if (!on) { hint("off"); prev = settled = null; return; }
    if (busy() || !camera.live()) { hint("wait"); prev = null; still = 0; return; }
    const l = camera.look(), c = coarse(l.g, l.w, l.h);
    still = moved(prev, c) < MOVE ? still + 1 : 0;
    prev = c;
    if (settled && performance.now() < settled.until && moved(settled.c, c) < MOVE * 1.5) return;
    if (settled || still === 0) checked = false;
    settled = null;
    const page = findPage(l.g, l.w, l.h);
    if (!page.page) { hint(page.why); return; }
    if (still < 2) { hint("still"); return; }
    if (!checked && known(l, page)) { settle(c, "same", RECHECK); return; }
    checked = true;
    if (still < STILL) return;

    const photo = await camera.shoot(), s = camera.look(photo, photo.width, photo.height), sc = coarse(s.g, s.w, s.h), sp = findPage(s.g, s.w, s.h);
    still = 0;
    // The hand may have started turning the page in the last moment.
    if (!sp.page || moved(c, sc) > MOVE * 1.5) { photo.width = 0; return; }
    if (crisp(photo, sp.box, s) < CRISP) { photo.width = 0; settle(sc, "blurry", 500); return; }
    if (await take(photo)) { add(s, sp.box); settle(sc, "same", RECHECK); } else settle(sc, "wait", 4000);
  }

  function add(l, box) { pages = [[remember(l.g, l.w, l.h, box)], ...pages].slice(0, RECENT); }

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
      try { await look(); } catch { prev = null; still = 0; }
      working = false;
    }
    setTimeout(loop, Math.max(20, TICK - (performance.now() - t)));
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
