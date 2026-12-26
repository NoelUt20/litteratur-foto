const test = require("node:test"), assert = require("node:assert"), fake = require("./fake-google.js");
const photo = (id) => ({ id, w: 1950, h: 2600, taken: "2026-12-25 10:00", data: "/9j/" });
const add = (g, ids, more = {}) => g.post({ key: g.key(), action: "add", doc: "a", name: "Bok", photos: ids.map(photo), ...more });

test("wrong key adds nothing", () => { const g = fake(); assert.equal(g.post({ key: "x", action: "add", photos: [] }).code, "key"); assert.equal(g.docs.size, 0); });
test("sending again never doubles a photo", () => { const g = fake(); add(g, ["1", "2"]); assert.deepEqual(add(g, ["1", "2", "3"], { retry: true }).confirmed, ["1", "2", "3"]); assert.deepEqual(g.ids(), [["1", "2", "3"]]); });
test("a failed save confirms nothing", () => { const g = fake(); add(g, ["1"]); g.failSaves(1); assert.equal(add(g, ["2"]).ok, false); assert.deepEqual(g.ids(), [["1"]]); assert.equal(add(g, ["2"], { retry: true }).ok, true); assert.deepEqual(g.ids(), [["1", "2"]]); });
test("a new document starts after 90 photos, also mid-batch, and retries look in the old one", () => {
  const g = fake(), all = Array.from({ length: 95 }, (_, i) => String(i));
  for (let i = 0; i < 95; i += 4) add(g, all.slice(i, i + 4));
  assert.deepEqual(g.ids().map((x) => x.length), [90, 5]);
  assert.deepEqual(g.ids().flat(), all);
  assert.equal([...g.docs.values()][1].name, "Bok (2)");
  add(g, ["88", "89", "90"], { retry: true });
  assert.deepEqual(g.ids().flat(), all);
});
test("removing works for the last and for a middle photo", () => { const g = fake(); add(g, ["1", "2", "3"]); const rm = (id) => g.post({ key: g.key(), action: "remove", doc: "a", id }); assert.ok(rm("3").ok); assert.ok(rm("1").ok); assert.deepEqual(g.ids(), [["2"]]); add(g, ["4"]); assert.deepEqual(g.ids(), [["2", "4"]]); });
test("a deleted document is reported, not replaced silently", () => { const g = fake(); add(g, ["1"]); g.docs.get("doc1").deleted = true; assert.equal(add(g, ["2"]).code, "doc"); });

const cut = (g, id, data, size) => { const pieces = []; for (let i = 0; i * size < data.length; i++) { const d = data.slice(i * size, (i + 1) * size); g.post({ key: g.key(), action: "put", id, piece: i, data: d }); pieces.push(d.length); } return { ...photo(id), data: undefined, pieces }; };
const big = (seed) => Buffer.alloc(450000, seed).toString("base64");
test("pieces become the same picture, and leave the cache", () => {
  const g = fake(), a = cut(g, "a", big("abc1"), 190000), b = cut(g, "b", big("xyz2"), 190000);
  assert.deepEqual(g.post({ key: g.key(), action: "add", doc: "d", photos: [a, b] }).confirmed, ["a", "b"]);
  assert.ok(g.images()[0].blob.equals(Buffer.alloc(450000, "abc1"))); assert.equal(g.cache.size, 0);
});
test("a lost piece holds back that photo and the later ones, so the order stays right", () => {
  const g = fake(), ps = ["a", "b", "c"].map((id) => cut(g, id, big(id), 190000));
  g.cache.delete("p:b:1:0");
  const r = g.post({ key: g.key(), action: "add", doc: "d", photos: ps });
  assert.deepEqual([r.confirmed, r.missing], [["a"], ["b"]]);
  cut(g, "b", big("b"), 190000);
  assert.deepEqual(g.post({ key: g.key(), action: "add", doc: "d", retry: true, photos: ps }).confirmed, ["a", "b", "c"]);
  assert.deepEqual(g.ids(), [["a", "b", "c"]]);
});
