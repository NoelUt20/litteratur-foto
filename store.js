// Everything the app must not lose lives here, in the phone's own database.
let dbp;
function open() {
  return (dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open("litteratur", 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore("photos", { keyPath: "id" });
      r.result.createObjectStore("data", { keyPath: "id" }); // the JPEGs, apart so that lists stay light
      r.result.createObjectStore("kv");
    };
    r.onsuccess = () => {
      // iOS can drop the connection while the app sleeps; open a new one then.
      r.result.onclose = () => { dbp = null; };
      r.result.onversionchange = () => { r.result.close(); dbp = null; };
      res(r.result);
    };
    r.onerror = () => { dbp = null; rej(r.error); };
  }));
}

async function tx(stores, mode, fn, again = true) {
  let t;
  try {
    t = (await open()).transaction(stores, mode, { durability: "strict" });
  } catch (e) {
    if (!again) throw e;
    dbp = null;
    return tx(stores, mode, fn, false);
  }
  return new Promise((res, rej) => {
    const req = fn(...stores.map((s) => t.objectStore(s)));
    t.oncomplete = () => res(req && req.result);
    t.onabort = t.onerror = () => rej(t.error || new Error("storage"));
  });
}

const byTime = (a, b) => a.at - b.at || a.seq - b.seq;

// Resolves only when the photo is written to storage.
export const addPhoto = (meta, buffer) =>
  tx(["photos", "data"], "readwrite", (p, d) => { p.put(meta); d.put({ id: meta.id, buffer }); });
export const allPhotos = async () => (await tx(["photos"], "readonly", (p) => p.getAll())).sort(byTime);
export const photoData = async (id) => (await tx(["data"], "readonly", (d) => d.get(id)))?.buffer;
// The photo is in the document: deletes it here and counts it, in one step.
export const photoArrived = (id, doc) => tx(["photos", "data", "kv"], "readwrite", (p, d, kv) => {
  p.delete(id); d.delete(id);
  const g = kv.get("count:" + doc);
  g.onsuccess = () => kv.put((g.result || 0) + 1, "count:" + doc);
});
export const removePhoto = (id) => tx(["photos", "data"], "readwrite", (p, d) => { p.delete(id); d.delete(id); });

// Changes one photo's record in a single step. Never brings back a removed photo.
export const patchPhoto = (id, change) => tx(["photos"], "readwrite", (p) => {
  const g = p.get(id);
  g.onsuccess = () => { if (g.result) p.put({ ...g.result, ...change }); };
});

export const get = (k) => tx(["kv"], "readonly", (s) => s.get(k));
export const set = (k, v) => tx(["kv"], "readwrite", (s) => s.put(v, k));
