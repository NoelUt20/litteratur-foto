// A small stand-in for Google: runs the real Code.gs against documents kept in memory.
const fs = require("fs"), vm = require("vm"), path = require("path");
module.exports = function fakeGoogle() {
  const docs = new Map(), props = new Map(), cache = new Map();
  let failSave = 0, n = 0;
  const clone = (s) => s.map((p) => ({ ...p }));
  function handle(id) {
    const saved = docs.get(id);
    if (!saved || saved.deleted) throw new Error("Document is missing");
    let paras = clone(saved.paras), closed = false;
    const wrap = (p) => {
      const at = () => paras.indexOf(p);
      const w = {
        asParagraph: () => w, setSpacingBefore: () => w, setSpacingAfter: () => w, setLineSpacing: () => w,
        editAsText: () => ({ setFontSize() { return this; }, setForegroundColor() { return this; } }),
        getText: () => p.text || "", getNumChildren: () => (p.img ? 1 : p.text ? 1 : 0),
        getNextSibling: () => (paras[at() + 1] ? wrap(paras[at() + 1]) : null), isAtDocumentEnd: () => at() === paras.length - 1,
        clear: () => { p.text = ""; }, removeFromParent: () => { if (at() === paras.length - 1) throw new Error("last paragraph"); paras.splice(at(), 1); },
        appendInlineImage: (blob) => { p.img = { blob }; return image(p); },
      };
      return w;
    };
    const image = (p) => { const im = { setWidth: (v) => (p.img.w = v, im), setHeight: (v) => (p.img.h = v, im), setAltTitle: (t) => (p.img.alt = t, im), getAltTitle: () => p.img.alt, getParent: () => wrap(p), removeFromParent: () => { p.img = null; } }; return im; };
    const body = new Proxy({
      getImages: () => paras.filter((p) => p.img).map(image), getNumChildren: () => paras.length, getChild: (i) => wrap(paras[i]),
      appendParagraph: (t) => { if (closed) throw new Error("closed"); const p = { text: t }; paras.push(p); return wrap(p); },
    }, { get: (t, k, self) => t[k] || (() => self) });
    return { getId: () => id, getBody: () => body, saveAndClose: () => { if (failSave > 0) { failSave--; throw new Error("Service unavailable"); } closed = true; saved.paras = paras; } };
  }
  const ctx = vm.createContext({
    DocumentApp: { openById: handle, create: (name) => { const id = "doc" + ++n; docs.set(id, { name, paras: [{ text: "" }] }); return handle(id); }, getActiveDocument: () => null },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => props.get(k) ?? null, setProperty: (k, v) => props.set(k, v) }) },
    CacheService: { getScriptCache: () => ({ putAll: (o) => { for (const [k, v] of Object.entries(o)) { if (v.length > 100000) throw new Error('too big'); cache.set(k, v); } }, getAll: (ks) => Object.fromEntries(ks.filter((k) => cache.has(k)).map((k) => [k, cache.get(k)])), removeAll: (ks) => ks.forEach((k) => cache.delete(k)) }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    ContentService: { MimeType: { JSON: 1 }, createTextOutput: (t) => ({ t, setMimeType() { return this; } }) },
    Utilities: { getUuid: () => require("crypto").randomUUID(), base64Decode: (s) => Buffer.from(s, "base64"), newBlob: (b) => b, base64EncodeWebSafe: (s) => Buffer.from(s).toString("base64url") },
    Logger: console, ScriptApp: {},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../script/Code.gs"), "utf8"), ctx);
  return {
    docs, cache, link: () => ctx.connectionLink_("https://script.google.com/macros/s/TEST/exec"), key: () => ctx.key_(),
    post: (body) => JSON.parse(ctx.doPost({ postData: { contents: typeof body === "string" ? body : JSON.stringify(body) } }).t),
    failSaves: (k) => { failSave = k; },
    ids: () => [...docs.values()].map((d) => d.paras.filter((p) => p.img).map((p) => p.img.alt)),
    images: () => [...docs.values()].flatMap((d) => d.paras.filter((p) => p.img).map((p) => p.img)),
  };
};
