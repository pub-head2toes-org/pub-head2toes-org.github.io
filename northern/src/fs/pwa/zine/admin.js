/* Zine admin (UPDATE_1): sets up an issue in the Northern DB - its images,
   the floor (map.json) and what stands on it (objects.json) - with a preview
   of the floor as the gallery will lay it out. store.js does the reading and
   writing; this page keeps the issue being edited and its controls. */
'use strict';

const REG = '/fs/get/reg/Reg.html';
const MAP_SIDE = 5000;            // a floor is 5000 x 5000 px
const DOOR_MARGIN = 300;          // where the gallery lets people in: as zine.js's START_MARGIN
const AVATAR_RADIUS = 36;         // as zine.js's, to show the door at its size
const FOOTPRINT_DEPTH = 1 / 3;    // an obstacle's default footprint, as zine.js's
const PLACEHOLDER = 200;          // the size an object is drawn at while its image is missing
const PREVIEW_MAX = 4000;         // canvas pixels a side: an iPhone allows 4096 x 4096 at most
const ZOOMS = [1, 1.5, 2, 3, 4, 6];
const TAP_SLOP = 6;               // CSS px a press may move and still be a tap
const TYPES = ['obstacle', 'cover', 'floor'];

const admin = {
  me: '',
  issue: '',
  images: {},        // name -> { url, w, h, img } of every image the issue has
  map: { image: '' },
  objects: [],       // the entries of objects.json, in its order
  selected: -1,
  dirty: false,      // changes not saved yet
  jsonEdited: false, // the JSON boxes hold edits not applied yet
  zoom: 0,           // index into ZOOMS
  busy: false,
  press: null,       // the pointer pressed on the preview
  imagesShown: '',   // what the image list was last drawn from
};

// ---------------------------------------------------------------------------
// The issue as data (no DOM)
// ---------------------------------------------------------------------------

const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const positive = (v) => { const n = Math.round(num(v)); return Number.isFinite(n) && n > 0 ? n : 0; };

/** One entry of objects.json as the gallery reads it, keys in their usual
 *  order and numbers whole; null when it has no image or no place. */
function normalizeObject(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.src !== 'string' || !entry.src) return null;
  const x = Math.round(num(entry.x));
  const y = Math.round(num(entry.y));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const out = { id: typeof entry.id === 'string' && entry.id ? entry.id : '', src: entry.src, x, y };
  if (entry.type === 'obstacle' || entry.type === 'cover') out.type = entry.type;
  const w = positive(entry.w);
  const h = positive(entry.h);
  if (w) out.w = w;
  if (h) out.h = h;
  const fp = entry.footprint;
  if (out.type === 'obstacle' && fp && positive(fp.w) && positive(fp.h)) out.footprint = { w: positive(fp.w), h: positive(fp.h) };
  return out;
}

/** An id not taken yet: `base`, or `base-2`, `base-3`... */
function uniqueId(base, objects, except = -1) {
  const stem = String(base || 'object').replace(/\.[a-z]+$/i, '') || 'object';
  const taken = new Set(objects.filter((o, i) => i !== except).map((o) => o.id));
  if (!taken.has(stem)) return stem;
  let n = 2;
  while (taken.has(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
}

/** objects.json's list, or what is wrong with it. Entries without an id get one. */
function objectsFromJson(data) {
  const list = Array.isArray(data) ? data : data && Array.isArray(data.objects) ? data.objects : null;
  if (!list) return { error: 'objects.json needs an "objects" list' };
  const objects = [];
  for (let i = 0; i < list.length; i++) {
    const o = normalizeObject(list[i]);
    if (!o) return { error: `Object ${i + 1} needs "src", and numbers for "x" and "y"` };
    if (!o.id || objects.some((p) => p.id === o.id)) o.id = uniqueId(o.id || o.src, objects);
    objects.push(o);
  }
  return { objects };
}

/** map.json's image, or what is wrong with it. */
function mapFromJson(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { error: 'map.json needs to be an object' };
  if (data.image === undefined || data.image === '') return { map: { image: '' } };
  if (!ZineStore.validImageName(data.image)) return { error: `"${data.image}" cannot be an image name` };
  return { map: { image: data.image } };
}

const toObjectsJson = (objects) => ({ objects: objects.map((o) => normalizeObject(o)).filter(Boolean) });
const toMapJson = (map, saved) => (saved ? { image: map.image, saved } : { image: map.image });

/** A new object standing at x/y on `src`: flat on the floor, its footprint
 *  the whole picture, as the frames of the bundled issue are. */
function newObject(src, x, y, objects, image) {
  const o = { id: uniqueId(src, objects), src, x: Math.round(x), y: Math.round(y), type: 'obstacle' };
  if (image && image.w && image.h) o.footprint = { w: image.w, h: image.h };
  return o;
}

/** The size the gallery draws an object at: its own, or its image's. */
function sizeOf(o, image) {
  return {
    w: o.w || (image && image.w) || PLACEHOLDER,
    h: o.h || (image && image.h) || PLACEHOLDER,
  };
}

/** World rect of the picture: x/y is the middle of its bottom edge. */
function rectOf(o, image) {
  const { w, h } = sizeOf(o, image);
  return { left: o.x - w / 2, top: o.y - h, w, h };
}

/** World rect of the ground an obstacle takes up; null for anything else. */
function footprintOf(o, image) {
  if (o.type !== 'obstacle') return null;
  const size = sizeOf(o, image);
  const w = o.footprint ? o.footprint.w : size.w;
  const h = o.footprint ? o.footprint.h : size.h * FOOTPRINT_DEPTH;
  return { left: o.x - w / 2, top: o.y - h, w, h };
}

/** The order the gallery draws in: by y, covers over all of them. */
function drawOrder(objects) {
  return objects.map((o, i) => i).sort((a, b) => {
    const ca = objects[a].type === 'cover' ? 1 : 0;
    const cb = objects[b].type === 'cover' ? 1 : 0;
    return ca - cb || objects[a].y - objects[b].y || a - b;
  });
}

/** The object drawn on top at world x/y, or -1. */
function hitTest(objects, images, x, y) {
  const order = drawOrder(objects);
  for (let k = order.length - 1; k >= 0; k--) {
    const o = objects[order[k]];
    const r = rectOf(o, images[o.src]);
    if (x >= r.left && x <= r.left + r.w && y >= r.top && y <= r.top + r.h) return order[k];
  }
  return -1;
}

/** The floor's size: its image's, or the size it should be. */
function floorSize(images, map) {
  const img = images[map.image];
  return img && img.w && img.h ? { w: img.w, h: img.h } : { w: MAP_SIDE, h: MAP_SIDE };
}

/** What keeps the issue from walking as it should. */
function problems(images, map, objects) {
  const out = [];
  if (!map.image) out.push('No floor image chosen.');
  else if (!images[map.image]) out.push(`The floor image "${map.image}" is not uploaded.`);
  else if (images[map.image].w && (images[map.image].w !== MAP_SIDE || images[map.image].h !== MAP_SIDE)) {
    out.push(`The floor is ${images[map.image].w} × ${images[map.image].h} px, not ${MAP_SIDE} × ${MAP_SIDE}.`);
  }
  const floor = floorSize(images, map);
  const ids = new Set();
  for (const o of objects) {
    if (!images[o.src]) out.push(`${o.id}: image "${o.src}" is not uploaded.`);
    if (ids.has(o.id)) out.push(`${o.id}: the id is used twice.`);
    ids.add(o.id);
    if (o.x < 0 || o.y < 0 || o.x > floor.w || o.y > floor.h) out.push(`${o.id}: stands off the floor.`);
  }
  return out;
}

const clampTo = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/** A data: URL's base64 part. */
const base64Of = (dataUrl) => String(dataUrl).slice(String(dataUrl).indexOf(',') + 1);

/** A Blob (an upload, a fetched file) as a data: URL. */
function readAsDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('Could not read the file'));
    reader.readAsDataURL(blob);
  });
}

/** An image's entry in admin.images, its size known once it has loaded. */
function imageEntry(url) {
  return new Promise((resolve) => {
    const entry = { url, w: 0, h: 0, img: new Image(), n: ++imageEntry.count };
    entry.img.onload = () => {
      entry.w = entry.img.naturalWidth;
      entry.h = entry.img.naturalHeight;
      resolve(entry);
    };
    entry.img.onerror = () => resolve(entry);
    entry.img.src = url;
  });
}

imageEntry.count = 0;

/** Uploads one image to the issue under `name`, from a data: URL. */
function storeImage(name, dataUrl) {
  return ZineStore.writeImage(admin.issue, name, base64Of(dataUrl))
    .then(() => imageEntry(`data:${ZineStore.mimeOf(name)};base64,${base64Of(dataUrl)}`))
    .then((entry) => {
      admin.images[name] = entry;
      return entry;
    });
}

function uploadFiles(files) {
  const list = Array.from(files || []);
  if (!list.length) return Promise.resolve();
  setBusy(true);
  let done = 0;
  let chain = Promise.resolve();
  for (const file of list) {
    chain = chain.then(() => {
      const name = ZineStore.cleanImageName(file.name);
      if (admin.images[name] && !window.confirm(`Replace the image "${name}"?`)) return null;
      say(`Uploading ${name}…`);
      return readAsDataUrl(file).then((url) => storeImage(name, url)).then((entry) => {
        done++;
        // A replaced image the issue uses: Save, so the gallery reads it again.
        if (admin.map.image === name || admin.objects.some((o) => o.src === name)) markDirty();
        // The first big image is most likely the floor.
        if (!admin.map.image && entry.w >= 2000 && entry.h >= 2000) {
          admin.map.image = name;
          markDirty();
        }
      });
    });
  }
  return chain
    .then(() => say(done ? `${done} image${done > 1 ? 's' : ''} uploaded.` : ''))
    .catch((err) => say(`Upload failed: ${err.message}`, true))
    .then(() => { setBusy(false); renderAll(); });
}

/** Copies the issue bundled with the app (maps/current.png and
 *  objects/current.json) into this one, to start from. */
function importBundled() {
  if (!window.confirm('Copy the bundled "current" issue - its floor, images and objects - into this one?')) return Promise.resolve();
  setBusy(true);
  say('Copying the bundled issue…');
  const fetchUrl = (path) => fetch(path, { cache: 'no-cache' }).then((res) => {
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res;
  });
  return fetchUrl('./objects/current.json').then((res) => res.json()).then((data) => {
    const parsed = objectsFromJson(data);
    if (parsed.error) throw new Error(parsed.error);
    const names = [...new Set(parsed.objects.map((o) => o.src))].filter(ZineStore.validImageName);
    let chain = fetchUrl('./maps/current.png').then((res) => res.blob()).then(readAsDataUrl)
      .then((url) => storeImage('floor.png', url));
    for (const name of names) {
      chain = chain.then(() => fetchUrl(`./objects/${name}`)).then((res) => res.blob()).then(readAsDataUrl)
        .then((url) => storeImage(name, url));
    }
    return chain.then(() => {
      admin.map = { image: 'floor.png' };
      admin.objects = parsed.objects;
      admin.selected = -1;
      markDirty();
      say('Copied. Save to keep the floor and the objects.');
    });
  }).catch((err) => say(`Copy failed: ${err.message}`, true))
    .then(() => { setBusy(false); renderAll(); });
}

// ---------------------------------------------------------------------------
// Opening and saving
// ---------------------------------------------------------------------------

function el(id) { return document.getElementById(id); }

function say(text, isError) {
  const m = el('ed_msg');
  m.textContent = text || '';
  m.hidden = !text;
  m.classList.toggle('error', !!isError);
}

function setBusy(on) {
  admin.busy = on;
  for (const id of ['save_btn', 'upload_input', 'import_btn', 'switch_btn']) el(id).disabled = on;
}

function markDirty() {
  admin.dirty = true;
}

function initAdmin() {
  // Admin is for whoever is signed in to Northern; anybody else signs in
  // first, and Reg.html sends them back here.
  if (!session.signedIn()) {
    window.location.replace(`${REG}#${window.location.pathname}${window.location.search}${window.location.hash}`);
    return false;
  }
  admin.me = session.userName() || session.pub();
  el('admin_user').textContent = admin.me;
  wireIssueView();
  wireEditor();
  window.addEventListener('beforeunload', (e) => {
    if (!admin.dirty) return;
    e.preventDefault();
    e.returnValue = '';
  });

  const issue = new URLSearchParams(window.location.search).get('issue');
  if (issue && ZineStore.validIssue(issue)) openIssue(issue);
  else showIssueView();
  return true;
}

function showIssueView() {
  el('editor_view').hidden = true;
  el('issue_view').hidden = false;
  el('issue_input').value = admin.issue;
  const list = el('issue_list');
  list.textContent = '';
  const looking = document.createElement('li');
  looking.className = 'muted';
  looking.textContent = 'Looking…';
  list.appendChild(looking);
  return ZineStore.listIssues().then((names) => {
    list.textContent = '';
    if (!names.length) {
      const none = document.createElement('li');
      none.className = 'muted';
      none.textContent = 'None yet: name one above.';
      list.appendChild(none);
    }
    for (const name of names) {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'chip';
      b.textContent = name;
      b.addEventListener('click', () => openIssue(name));
      li.appendChild(b);
      list.appendChild(li);
    }
  });
}

function wireIssueView() {
  el('issue_form').addEventListener('submit', (e) => {
    e.preventDefault();
    const issue = el('issue_input').value.trim();
    const msg = el('issue_msg');
    if (!ZineStore.validIssue(issue)) {
      msg.textContent = 'An issue name is 1 to 64 letters, digits, - or _.';
      msg.hidden = false;
      return;
    }
    msg.hidden = true;
    openIssue(issue);
  });
}

/** Loads everything of the issue from Northern: what is there, that is - a
 *  new issue starts empty. */
function openIssue(issue) {
  admin.issue = issue;
  admin.images = {};
  admin.map = { image: '' };
  admin.objects = [];
  admin.selected = -1;
  admin.dirty = false;
  admin.jsonEdited = false;
  window.history.replaceState(null, '', `${window.location.pathname}?issue=${encodeURIComponent(issue)}`);
  el('issue_view').hidden = true;
  el('editor_view').hidden = false;
  el('ed_issue').textContent = issue;
  el('open_link').href = `./index.html?issue=${encodeURIComponent(issue)}`;
  setBusy(true);
  say('Loading…');
  renderAll();

  return Promise.all([
    ZineStore.listImages(issue),
    ZineStore.readJson(ZineStore.mapPath(issue)),
    ZineStore.readJson(ZineStore.objectsPath(issue)),
  ]).then(([names, mapData, objectsData]) => {
    if (admin.issue !== issue) return null;
    const notes = [];
    if (mapData) {
      const m = mapFromJson(mapData);
      if (m.error) notes.push(m.error); else admin.map = m.map;
    }
    if (objectsData) {
      const o = objectsFromJson(objectsData);
      if (o.error) notes.push(o.error); else admin.objects = o.objects;
    }
    const empty = !mapData && !objectsData && !names.length;
    el('import_btn').hidden = !empty;
    renderAll();
    return Promise.all(names.map((name) => ZineStore.readImage(issue, name)
      .then((url) => (url ? imageEntry(url) : null))
      .then((entry) => {
        if (entry && admin.issue === issue) {
          admin.images[name] = entry;
          renderAll();
        }
      }))).then(() => {
      if (admin.issue !== issue) return;
      say(notes.length ? notes.join(' ') : empty ? 'A new issue: upload its images, choose the floor and lay out objects.' : '',
        notes.length > 0);
    });
  }).catch((err) => say(`Could not load the issue: ${err.message}`, true))
    .then(() => { if (admin.issue === issue) setBusy(false); renderAll(); });
}

/** Saves objects.json, then map.json - stamped with the time, which the
 *  gallery reads the images by, so it never shows those of an earlier save. */
function saveIssue() {
  if (admin.busy) return Promise.resolve(false);
  if (admin.jsonEdited && !applyJson()) {
    say('Not saved: the JSON below does not apply.', true);
    return Promise.resolve(false);
  }
  setBusy(true);
  say('Saving…');
  const issue = admin.issue;
  const saved = Date.now();
  return ZineStore.writeJson(ZineStore.objectsPath(issue), toObjectsJson(admin.objects))
    .then(() => ZineStore.writeJson(ZineStore.mapPath(issue), toMapJson(admin.map, saved)))
    .then(() => {
      admin.dirty = false;
      el('import_btn').hidden = true;
      say(`Saved at ${new Date(saved).toLocaleTimeString()}.`);
      return true;
    }, (err) => {
      say(`Not saved: ${err.message}`, true);
      return false;
    })
    .then((ok) => { setBusy(false); renderAll(); return ok; });
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

function select(index) {
  admin.selected = index >= 0 && index < admin.objects.length ? index : -1;
  renderAll();
}

function addObject(src) {
  if (!src) return;
  const floor = floorSize(admin.images, admin.map);
  // In the middle of what the preview shows.
  const wrap = el('preview_wrap');
  const canvas = el('preview_canvas');
  const scale = canvas.clientWidth / floor.w || 1;
  const cx = (wrap.scrollLeft + wrap.clientWidth / 2) / scale;
  const cy = (wrap.scrollTop + Math.min(wrap.clientHeight, canvas.clientHeight) / 2) / scale;
  const x = clampTo(Number.isFinite(cx) ? cx : floor.w / 2, 0, floor.w);
  const y = clampTo(Number.isFinite(cy) ? cy : floor.h / 2, 0, floor.h);
  admin.objects.push(newObject(src, x, y, admin.objects, admin.images[src]));
  markDirty();
  select(admin.objects.length - 1);
}

function duplicateSelected() {
  const o = admin.objects[admin.selected];
  if (!o) return;
  const copy = JSON.parse(JSON.stringify(o));
  copy.id = uniqueId(o.id, admin.objects);
  copy.x += 60;
  copy.y += 60;
  admin.objects.splice(admin.selected + 1, 0, copy);
  markDirty();
  select(admin.selected + 1);
}

function removeSelected() {
  const o = admin.objects[admin.selected];
  if (!o || !window.confirm(`Remove "${o.id}"?`)) return;
  admin.objects.splice(admin.selected, 1);
  markDirty();
  select(-1);
}

/** The picked object, from its form. */
function readForm() {
  const o = admin.objects[admin.selected];
  if (!o) return;
  const id = el('obj_id').value.trim();
  if (id) o.id = id;
  o.src = el('obj_src').value || o.src;
  const type = el('obj_type').value;
  if (type === 'floor') delete o.type; else o.type = type;
  const x = Math.round(num(el('obj_x').value));
  const y = Math.round(num(el('obj_y').value));
  if (Number.isFinite(x)) o.x = x;
  if (Number.isFinite(y)) o.y = y;
  for (const k of ['w', 'h']) {
    const v = positive(el(`obj_${k}`).value);
    if (v) o[k] = v; else delete o[k];
  }
  const fw = positive(el('obj_fw').value);
  const fh = positive(el('obj_fh').value);
  if (o.type === 'obstacle' && fw && fh) o.footprint = { w: fw, h: fh };
  else delete o.footprint;
  markDirty();
  renderAll({ keepForm: true });
}

/** The boxes' JSON as the issue, when it parses. */
function applyJson() {
  const msg = el('json_msg');
  let mapData, objectsData;
  try {
    mapData = JSON.parse(el('map_json').value);
  } catch (err) {
    msg.textContent = `map.json: ${err.message}`;
    msg.hidden = false;
    return false;
  }
  try {
    objectsData = JSON.parse(el('objects_json').value);
  } catch (err) {
    msg.textContent = `objects.json: ${err.message}`;
    msg.hidden = false;
    return false;
  }
  const m = mapFromJson(mapData);
  const o = m.error ? null : objectsFromJson(objectsData);
  const error = m.error || o.error;
  if (error) {
    msg.textContent = error;
    msg.hidden = false;
    return false;
  }
  msg.hidden = true;
  admin.map = m.map;
  admin.objects = o.objects;
  admin.selected = -1;
  admin.jsonEdited = false;
  markDirty();
  renderAll();
  return true;
}

function wireEditor() {
  el('save_btn').addEventListener('click', () => saveIssue());
  el('switch_btn').addEventListener('click', () => {
    if (admin.dirty && !window.confirm('Leave without saving?')) return;
    admin.dirty = false;
    window.history.replaceState(null, '', window.location.pathname);
    showIssueView();
  });
  el('upload_input').addEventListener('change', (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    uploadFiles(files);
  });
  el('import_btn').addEventListener('click', () => importBundled());
  el('map_select').addEventListener('change', (e) => {
    admin.map.image = e.target.value;
    markDirty();
    renderAll();
  });

  el('add_object_btn').addEventListener('click', () => addObject(el('add_src').value));
  for (const id of ['obj_id', 'obj_x', 'obj_y', 'obj_w', 'obj_h', 'obj_fw', 'obj_fh']) {
    el(id).addEventListener('input', () => readForm());
  }
  for (const id of ['obj_src', 'obj_type']) el(id).addEventListener('change', () => readForm());
  el('obj_dup_btn').addEventListener('click', () => duplicateSelected());
  el('obj_del_btn').addEventListener('click', () => removeSelected());
  el('obj_done_btn').addEventListener('click', () => select(-1));

  const edited = () => {
    admin.jsonEdited = true;
    el('apply_json_btn').disabled = false;
    el('reset_json_btn').disabled = false;
  };
  el('map_json').addEventListener('input', edited);
  el('objects_json').addEventListener('input', edited);
  el('apply_json_btn').addEventListener('click', () => applyJson());
  el('reset_json_btn').addEventListener('click', () => {
    admin.jsonEdited = false;
    el('json_msg').hidden = true;
    renderAll();
  });

  el('zoom_in_btn').addEventListener('click', () => setZoom(admin.zoom + 1));
  el('zoom_out_btn').addEventListener('click', () => setZoom(admin.zoom - 1));
  el('show_footprints').addEventListener('change', () => renderPreview());
  window.addEventListener('resize', () => renderPreview());
  wirePreview();
}

function setZoom(index) {
  const wrap = el('preview_wrap');
  const before = ZOOMS[admin.zoom];
  admin.zoom = clampTo(index, 0, ZOOMS.length - 1);
  const ratio = ZOOMS[admin.zoom] / before;
  // Keep the middle of the view where it is.
  const midX = wrap.scrollLeft + wrap.clientWidth / 2;
  const midY = wrap.scrollTop + wrap.clientHeight / 2;
  renderPreview();
  wrap.scrollLeft = midX * ratio - wrap.clientWidth / 2;
  wrap.scrollTop = midY * ratio - wrap.clientHeight / 2;
}

// ---------------------------------------------------------------------------
// Preview: tap to pick, tap the floor to move the picked one, or drag
// ---------------------------------------------------------------------------

/** World coordinates of a pointer event on the preview. */
function worldAt(e) {
  const canvas = el('preview_canvas');
  const rect = canvas.getBoundingClientRect();
  const floor = floorSize(admin.images, admin.map);
  return {
    x: ((e.clientX - rect.left) / rect.width) * floor.w,
    y: ((e.clientY - rect.top) / rect.height) * floor.h,
  };
}

function moveTo(index, x, y) {
  const o = admin.objects[index];
  if (!o) return;
  const floor = floorSize(admin.images, admin.map);
  o.x = Math.round(clampTo(x, 0, floor.w));
  o.y = Math.round(clampTo(y, 0, floor.h));
  markDirty();
}

function wirePreview() {
  const canvas = el('preview_canvas');
  canvas.addEventListener('pointerdown', (e) => {
    const at = worldAt(e);
    const hit = hitTest(admin.objects, admin.images, at.x, at.y);
    admin.press = { id: e.pointerId, sx: e.clientX, sy: e.clientY, hit, moved: false, start: at };
    if (hit >= 0) {
      const o = admin.objects[hit];
      admin.press.dx = o.x - at.x;
      admin.press.dy = o.y - at.y;
      // Only a mouse or a pen drags; a finger scrolls the preview.
      if (e.pointerType !== 'touch' && canvas.setPointerCapture) canvas.setPointerCapture(e.pointerId);
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const p = admin.press;
    if (!p || p.id !== e.pointerId || p.hit < 0 || e.pointerType === 'touch') return;
    if (!p.moved && Math.hypot(e.clientX - p.sx, e.clientY - p.sy) < TAP_SLOP) return;
    if (!p.moved) {
      p.moved = true;
      admin.selected = p.hit;
    }
    const at = worldAt(e);
    moveTo(p.hit, at.x + p.dx, at.y + p.dy);
    renderPreview();
  });
  canvas.addEventListener('pointerup', (e) => {
    const p = admin.press;
    admin.press = null;
    if (!p || p.id !== e.pointerId) return;
    if (p.moved) {
      renderAll();
    } else if (p.hit >= 0) {
      select(p.hit);
    } else if (admin.selected >= 0) {
      moveTo(admin.selected, p.start.x, p.start.y);
      renderAll();
    }
  });
  canvas.addEventListener('pointercancel', () => {
    const p = admin.press;
    admin.press = null;
    if (p && p.moved) renderAll();
  });
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

function option(value, text, selected) {
  const o = document.createElement('option');
  o.value = value;
  o.textContent = text;
  if (selected) o.selected = true;
  return o;
}

function imageNames() { return Object.keys(admin.images).sort(); }

function renderAll(opts = {}) {
  renderState();
  renderImages();
  renderMapPanel();
  renderObjectList();
  if (!opts.keepForm) {
    renderForm();
  } else {
    // Typing in the form: leave its fields be, but say what they now mean.
    const o = admin.objects[admin.selected] || {};
    el('obj_title').textContent = o.id || '';
    el('object_form').classList.toggle('no-footprint', o.type !== 'obstacle');
  }
  renderPreview();
  renderJson();
}

function renderState() {
  el('ed_state').textContent = admin.dirty ? 'Unsaved changes' : '';
  el('save_btn').textContent = admin.dirty ? 'Save *' : 'Save';
  const list = el('problem_list');
  list.textContent = '';
  const found = problems(admin.images, admin.map, admin.objects);
  for (const text of found) {
    const li = document.createElement('li');
    li.textContent = text;
    list.appendChild(li);
  }
  list.hidden = !found.length;
}

function renderImages() {
  // Only when they change: a thumbnail of the floor is megabytes to decode.
  const used = (name) => (name === admin.map.image ? 'floor' : admin.objects.some((o) => o.src === name) ? 'in use' : '');
  const names = imageNames();
  const key = JSON.stringify(names.map((name) => [name, admin.images[name].n, admin.images[name].w, used(name)]));
  if (key === admin.imagesShown) return;
  admin.imagesShown = key;
  const list = el('image_list');
  list.textContent = '';
  for (const name of names) {
    const image = admin.images[name];
    const li = document.createElement('li');
    const thumb = document.createElement('img');
    thumb.src = image.url;
    thumb.alt = name;
    thumb.loading = 'lazy';
    const caption = document.createElement('div');
    caption.className = 'caption';
    const title = document.createElement('strong');
    title.textContent = name;
    const size = document.createElement('span');
    size.textContent = image.w ? `${image.w} × ${image.h}` : '…';
    caption.append(title, size);
    const tag = used(name);
    if (tag) {
      const tagEl = document.createElement('span');
      tagEl.className = 'tag';
      tagEl.textContent = tag;
      caption.appendChild(tagEl);
    }
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'secondary small';
    add.textContent = 'Add to floor';
    add.addEventListener('click', () => addObject(name));
    li.append(thumb, caption, add);
    list.appendChild(li);
  }
}

function renderMapPanel() {
  const names = imageNames();
  const select = el('map_select');
  select.textContent = '';
  select.appendChild(option('', names.length ? '- choose an image -' : '- upload an image first -', !admin.map.image));
  if (admin.map.image && !admin.images[admin.map.image]) {
    select.appendChild(option(admin.map.image, `${admin.map.image} (missing)`, true));
  }
  for (const name of names) select.appendChild(option(name, name, name === admin.map.image));
  const img = admin.images[admin.map.image];
  el('map_info').textContent = !admin.map.image ? ''
    : !img ? 'Not uploaded: upload an image by this name, or choose another.'
      : img.w === MAP_SIDE && img.h === MAP_SIDE ? `${img.w} × ${img.h} px.`
        : `${img.w} × ${img.h} px: the floor should be ${MAP_SIDE} × ${MAP_SIDE}.`;

  const add = el('add_src');
  const keep = add.value;
  add.textContent = '';
  for (const name of names) if (name !== admin.map.image) add.appendChild(option(name, name, name === keep));
  if (!add.options.length) add.appendChild(option('', '- upload an image -', true));
  el('add_object_btn').disabled = !add.value;
}

function renderObjectList() {
  const list = el('object_list');
  list.textContent = '';
  el('object_count').textContent = `(${admin.objects.length})`;
  admin.objects.forEach((o, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.className = i === admin.selected ? 'object selected' : 'object';
    const name = document.createElement('strong');
    name.textContent = o.id;
    const meta = document.createElement('span');
    meta.textContent = `${o.type || 'floor'} · ${o.src} · ${o.x}, ${o.y}`;
    b.append(name, meta);
    b.addEventListener('click', () => select(i === admin.selected ? -1 : i));
    li.appendChild(b);
    list.appendChild(li);
  });
}

function renderForm() {
  const form = el('object_form');
  const o = admin.objects[admin.selected];
  form.hidden = !o;
  el('preview_hint').textContent = o
    ? `Tap the floor to move "${o.id}" there, or drag it with a mouse.`
    : 'Tap an object to pick it, then tap the floor to move it there (or drag it with a mouse).';
  if (!o) return;
  el('obj_title').textContent = o.id;
  el('obj_id').value = o.id;
  const src = el('obj_src');
  src.textContent = '';
  if (!admin.images[o.src]) src.appendChild(option(o.src, `${o.src} (missing)`, true));
  for (const name of imageNames()) src.appendChild(option(name, name, name === o.src));
  el('obj_type').value = TYPES.includes(o.type) ? o.type : 'floor';
  el('obj_x').value = o.x;
  el('obj_y').value = o.y;
  el('obj_w').value = o.w || '';
  el('obj_h').value = o.h || '';
  el('obj_fw').value = o.footprint ? o.footprint.w : '';
  el('obj_fh').value = o.footprint ? o.footprint.h : '';
  const image = admin.images[o.src];
  el('obj_w').placeholder = image && image.w ? String(image.w) : "image's";
  el('obj_h').placeholder = image && image.h ? String(image.h) : "image's";
  form.classList.toggle('no-footprint', o.type !== 'obstacle');
}

function renderJson() {
  if (admin.jsonEdited) return;
  el('map_json').value = JSON.stringify(toMapJson(admin.map), null, 2);
  el('objects_json').value = JSON.stringify(toObjectsJson(admin.objects), null, 2);
  el('apply_json_btn').disabled = true;
  el('reset_json_btn').disabled = true;
}

function renderPreview() {
  const canvas = el('preview_canvas');
  const wrap = el('preview_wrap');
  const floor = floorSize(admin.images, admin.map);
  const cssW = Math.max(200, (wrap.clientWidth || 600) * ZOOMS[admin.zoom]);
  const cssH = cssW * (floor.h / floor.w);
  canvas.style.width = `${cssW}px`;
  canvas.style.height = `${cssH}px`;
  const dpr = window.devicePixelRatio || 1;
  const px = Math.min(cssW * dpr, PREVIEW_MAX, PREVIEW_MAX * (floor.w / floor.h));
  canvas.width = Math.round(px);
  canvas.height = Math.round(px * (floor.h / floor.w));
  el('zoom_label').textContent = `${Math.round(ZOOMS[admin.zoom] * 100)}%`;
  el('zoom_in_btn').disabled = admin.zoom >= ZOOMS.length - 1;
  el('zoom_out_btn').disabled = admin.zoom <= 0;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const s = canvas.width / floor.w;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#c9b79c';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const map = admin.images[admin.map.image];
  if (map && map.w) ctx.drawImage(map.img, 0, 0, canvas.width, canvas.height);
  ctx.setTransform(s, 0, 0, s, 0, 0);

  // The door: where everybody comes in.
  ctx.beginPath();
  ctx.arc(DOOR_MARGIN, floor.h - DOOR_MARGIN, AVATAR_RADIUS * 2, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(46, 125, 50, 0.55)';
  ctx.fill();
  ctx.lineWidth = 3 / s;
  ctx.strokeStyle = '#fff';
  ctx.stroke();

  const showFootprints = el('show_footprints').checked;
  for (const i of drawOrder(admin.objects)) {
    const o = admin.objects[i];
    const image = admin.images[o.src];
    const r = rectOf(o, image);
    if (image && image.w) {
      ctx.drawImage(image.img, r.left, r.top, r.w, r.h);
    } else {
      ctx.fillStyle = 'rgba(138, 28, 19, 0.35)';
      ctx.fillRect(r.left, r.top, r.w, r.h);
    }
    const f = showFootprints && footprintOf(o, image);
    if (f) {
      ctx.fillStyle = 'rgba(214, 40, 40, 0.18)';
      ctx.fillRect(f.left, f.top, f.w, f.h);
      ctx.setLineDash([10 / s, 6 / s]);
      ctx.lineWidth = 2 / s;
      ctx.strokeStyle = 'rgba(214, 40, 40, 0.9)';
      ctx.strokeRect(f.left, f.top, f.w, f.h);
      ctx.setLineDash([]);
    }
    if (o.type === 'cover') {
      ctx.setLineDash([4 / s, 4 / s]);
      ctx.lineWidth = 2 / s;
      ctx.strokeStyle = 'rgba(30, 90, 200, 0.9)';
      ctx.strokeRect(r.left, r.top, r.w, r.h);
      ctx.setLineDash([]);
    }
  }

  const picked = admin.objects[admin.selected];
  if (picked) {
    const r = rectOf(picked, admin.images[picked.src]);
    ctx.lineWidth = 4 / s;
    ctx.strokeStyle = '#ffb703';
    ctx.strokeRect(r.left, r.top, r.w, r.h);
    ctx.beginPath();
    ctx.arc(picked.x, picked.y, 6 / s, 0, Math.PI * 2);
    ctx.fillStyle = '#ffb703';
    ctx.fill();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', () => {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('Service Worker registration failed', err));
  }
  initAdmin();
});
