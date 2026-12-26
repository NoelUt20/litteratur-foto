// Receives page photos from the phone app and adds them to a Google Doc.
// Runs as the owner, so the phone never signs in: it sends a secret key instead.
// A photo is only confirmed once it has been read back from the saved document.

var APP_URL = 'https://noelut20.github.io/litteratur-foto/';
var MAX_PER_DOC = 90;   // Claude looks at the pictures in PDFs of up to 100 pages
var MAX_W = 555, MAX_H = 740; // points; fills an A4 page and leaves room for the caption

// Fill in here, in the editor only: the web app's address, ending in /exec.
// (ScriptApp.getService().getUrl() gives the /dev address, which needs a sign-in.)
var WEB_APP_URL = '';

// Run once from the editor, after deploying. Puts the private link for the
// phone in a Google Doc of its own, which only the owner can open.
function connectPhone() {
  if (!/\/exec$/.test(WEB_APP_URL)) throw new Error('Fill in WEB_APP_URL first');
  var link = connectionLink_(WEB_APP_URL);
  var doc = DocumentApp.create('Uppslag – connect your phone');
  doc.getBody().appendParagraph('Open Uppslag').setLinkUrl(link);
  doc.getBody().appendParagraph('Keep this link to yourself: it lets a phone add photos to your documents.');
  Logger.log(doc.getUrl());
}

function connectionLink_(url) {
  var data = Utilities.base64EncodeWebSafe(JSON.stringify({ u: url, k: key_() })).replace(/=+$/, '');
  return APP_URL + '#c=' + data;
}

function key_() {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('key');
  if (!key) {
    key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
    props.setProperty('key', key);
  }
  return key;
}

function doGet() {
  return ContentService.createTextOutput('Running.');
}

function doPost(e) {
  var out;
  try {
    out = handle_(JSON.parse(e.postData.contents));
  } catch (err) {
    out = { ok: false, code: 'error', message: String(err && err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function handle_(req) {
  if (!req || req.key !== key_()) return { ok: false, code: 'key', message: 'Wrong key' };
  if (req.action === 'hello') return { ok: true, pieces: true };
  if (req.action === 'put') return put_(req);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(25000)) return { ok: false, code: 'busy', message: 'Busy' };
  try {
    if (req.action === 'add') return add_(req);
    if (req.action === 'remove') return remove_(req);
    return { ok: false, code: 'error', message: 'Unknown action' };
  } finally {
    lock.releaseLock();
  }
}

// Photos arrive in pieces, several at the same time, because Google limits the
// speed of each upload. Pieces wait in the cache until the photo is added. If
// the cache loses one, the phone still has the photo and sends it again.
var PART = 95000; // the cache takes 100 kB per value

function put_(req) {
  var parts = {}, base = 'p:' + req.id + ':' + req.piece + ':';
  for (var i = 0; i * PART < req.data.length; i++) parts[base + i] = req.data.substr(i * PART, PART);
  CacheService.getScriptCache().putAll(parts, 1800);
  return { ok: true };
}

function pieceKeys_(p) {
  var keys = [];
  for (var n = 0; n < p.pieces.length; n++) {
    for (var i = 0; i * PART < p.pieces[n]; i++) keys.push('p:' + p.id + ':' + n + ':' + i);
  }
  return keys;
}

// The photo's data, or null when it is not complete.
function data_(p) {
  if (p.data) return p.data;
  var keys = pieceKeys_(p), got = CacheService.getScriptCache().getAll(keys), all = '';
  for (var i = 0; i < keys.length; i++) {
    if (!got[keys[i]]) return null;
    all += got[keys[i]];
  }
  var size = p.pieces.reduce(function (a, b) { return a + b; }, 0);
  return all.length === size ? all : null;
}

// state: { ids: [docId, ...] }, newest last
function load_(docKey) {
  var raw = PropertiesService.getScriptProperties().getProperty('d:' + docKey);
  return raw ? JSON.parse(raw) : { ids: [] };
}

function save_(docKey, state) {
  PropertiesService.getScriptProperties().setProperty('d:' + docKey, JSON.stringify(state));
}

function open_(id) {
  try {
    return DocumentApp.openById(id);
  } catch (err) {
    var e = new Error('The document could not be opened: ' + err.message);
    e.code = 'doc';
    throw e;
  }
}

function create_(docKey, state, name) {
  var part = state.ids.length + 1;
  var doc = DocumentApp.create(part > 1 ? name + ' (' + part + ')' : name);
  doc.getBody().setPageWidth(595).setPageHeight(842)
    .setMarginTop(20).setMarginBottom(20).setMarginLeft(20).setMarginRight(20);
  state.ids.push(doc.getId());
  save_(docKey, state);
  return doc;
}

function idsIn_(doc) {
  var found = {};
  doc.getBody().getImages().forEach(function (img) {
    var id = img.getAltTitle();
    if (id) found[id] = true;
  });
  return found;
}

function add_(req) {
  var state = load_(req.doc);
  try {
    var confirmed = [], doc = null, have = {};
    if (state.ids.length) {
      doc = open_(state.ids[state.ids.length - 1]);
      have = idsIn_(doc);
    }
    // A photo sent just before the document filled up is in the one before.
    var earlier = req.retry && state.ids.length > 1 ? idsIn_(open_(state.ids[state.ids.length - 2])) : {};
    var count = Object.keys(have).length, dirty = false, written = [], missing = [];

    req.photos.forEach(function (p) {
      if (have[p.id] || earlier[p.id]) { confirmed.push(p.id); return; }
      // Later photos wait for a missing one, so that the order stays right.
      var data = missing.length ? null : data_(p);
      if (!data) { missing.push(p.id); return; }
      if (!doc || count >= MAX_PER_DOC) {
        if (dirty) { confirmed = confirmed.concat(finish_(doc, written)); written = []; dirty = false; }
        doc = create_(req.doc, state, req.name || 'Litteratur');
        count = 0;
      }
      append_(doc, p, data, ++count);
      have[p.id] = true;
      written.push(p.id);
      dirty = true;
    });
    if (dirty) confirmed = confirmed.concat(finish_(doc, written));
    var done = [];
    req.photos.forEach(function (p) { if (p.pieces && confirmed.indexOf(p.id) >= 0) done = done.concat(pieceKeys_(p)); });
    if (done.length) CacheService.getScriptCache().removeAll(done);
    return { ok: true, confirmed: confirmed, missing: missing.slice(0, 1), url: 'https://docs.google.com/document/d/' + state.ids[state.ids.length - 1] + '/edit' };
  } catch (err) {
    return { ok: false, code: err.code || 'error', message: String(err.message || err) };
  }
}

// Saves, opens the saved document again and reports which photos are really in it.
function finish_(doc, written) {
  var id = doc.getId();
  doc.saveAndClose();
  var have = idsIn_(DocumentApp.openById(id));
  return written.filter(function (w) { return have[w]; });
}

function append_(doc, p, data, number) {
  var blob = Utilities.newBlob(Utilities.base64Decode(data), 'image/jpeg', p.id + '.jpg');
  var body = doc.getBody();
  var para = number === 1 && body.getNumChildren() === 1 ? body.getChild(0).asParagraph() : body.appendParagraph('');
  tight_(para);
  var img = para.appendInlineImage(blob);
  var scale = Math.min(MAX_W / p.w, MAX_H / p.h);
  img.setWidth(Math.round(p.w * scale)).setHeight(Math.round(p.h * scale)).setAltTitle(p.id);
  var caption = body.appendParagraph('Photo ' + number + ' · ' + p.taken);
  tight_(caption);
  caption.editAsText().setFontSize(8).setForegroundColor('#707070');
}

function tight_(para) {
  para.setSpacingBefore(0).setSpacingAfter(0).setLineSpacing(1);
}

function remove_(req) {
  try {
    var ids = load_(req.doc).ids;
    for (var i = ids.length - 1; i >= 0; i--) {
      var doc = open_(ids[i]), images = doc.getBody().getImages();
      for (var j = 0; j < images.length; j++) {
        if (images[j].getAltTitle() !== req.id) continue;
        var para = images[j].getParent().asParagraph(), caption = para.getNextSibling();
        images[j].removeFromParent();
        // Google refuses to delete the last paragraph, so that one is emptied.
        if (caption && /^Photo \d+ · /.test(caption.asParagraph().getText())) {
          if (caption.isAtDocumentEnd()) caption.asParagraph().clear(); else caption.removeFromParent();
        }
        if (para.getNumChildren() === 0 && !para.isAtDocumentEnd()) para.removeFromParent();
        doc.saveAndClose();
        return { ok: true };
      }
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, code: err.code || 'error', message: String(err.message || err) };
  }
}
