/* Zine issues in the Northern DB (UPDATE_1), shared by the gallery and admin.

   Everything of issue <issue> lives under /zine/<issue>:
     /zine/<issue>/map.json      { "image": "<name>", "saved": <ms> } - the floor
     /zine/<issue>/objects.json  { "objects": [ ... ] } - as objects/current.json
     /zine/<issue>/img/<name>    an image, as its base64 text
   Rows are written public (?isPublic=true): everybody signed in walks the issue,
   and only whoever wrote a row can write it again. */
'use strict';

const ZineStore = (() => {
  const ROOT = '/zine';
  const ISSUE_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const IMAGE_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,59}\.(png|jpe?g|gif|webp)$/i;
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
  const SEARCH_PAGE = 100;   // rows a Northern search answers at most
  const SEARCH_PAGES = 20;   // and how many pages of it are worth reading

  const validIssue = (issue) => typeof issue === 'string' && ISSUE_RE.test(issue);
  const validImageName = (name) => typeof name === 'string' && IMAGE_RE.test(name);

  const issueRoot = (issue) => `${ROOT}/${issue}`;
  const mapPath = (issue) => `${issueRoot(issue)}/map.json`;
  const objectsPath = (issue) => `${issueRoot(issue)}/objects.json`;
  const imagePath = (issue, name) => `${issueRoot(issue)}/img/${name}`;

  function mimeOf(name) {
    const ext = String(name).split('.').pop().toLowerCase();
    return MIME[ext] || 'application/octet-stream';
  }

  /** A file name as an image name can be: what it may not hold turned into `-`. */
  function cleanImageName(name) {
    const dot = String(name).lastIndexOf('.');
    const stem = (dot > 0 ? name.slice(0, dot) : name).replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^[.-]+/, '').slice(0, 50) || 'image';
    const ext = (dot > 0 ? name.slice(dot + 1) : '').toLowerCase();
    return `${stem}.${MIME[ext] ? ext : 'png'}`;
  }

  /** A row's text as Northern answers it: the value itself for .json/.png/.jpg
   *  rows, the whole row as JSON for other types, and {unavailable} when there
   *  is no such row (or it is somebody else's private one). Null for no value. */
  function valueOf(text) {
    if (typeof text !== 'string' || !text) return null;
    if (text[0] !== '{') return text;
    try {
      const row = JSON.parse(text);
      if (row && row.unavailable) return null;
      if (row && typeof row.value === 'string' && 'path' in row) return row.value;
    } catch (err) { /* not a row: the value is the text itself */ }
    return text;
  }

  /** GET past every cache: the browser's, Cloudflare's (it keeps images for
   *  hours, a missing one too) and the service worker's. */
  function read(path, version) {
    const v = version === undefined ? Date.now() : version;
    return fetch(`${path}?v=${encodeURIComponent(v)}`, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => (res.ok ? res.text() : null))
      .then(valueOf);
  }

  /** A JSON row, or null when it is not there or not JSON. */
  function readJson(path, version) {
    return read(path, version).then((text) => {
      if (text === null) return null;
      try { return JSON.parse(text); } catch (err) { return null; }
    });
  }

  /** An image as a data: URL, or null. */
  function readImage(issue, name, version) {
    if (!validImageName(name)) return Promise.resolve(null);
    return read(imagePath(issue, name), version).then((b64) => {
      if (!b64 || !/^[A-Za-z0-9+/=\s]+$/.test(b64)) return null;
      return `data:${mimeOf(name)};base64,${b64.replace(/\s+/g, '')}`;
    });
  }

  function send(method, path, body) {
    return fetch(`${path}?isPublic=true`, {
      method, credentials: 'same-origin', headers: { 'Content-Type': 'text/plain' }, body,
    }).then((res) => {
      if (res.redirected || res.status === 302) throw new Error('Not signed in to Northern');
      return res.json();
    });
  }

  /** Writes the row: in place when it is there - Northern keeps the old one as
   *  history - or new when it is not. Somebody else's row cannot be written. */
  function write(path, body) {
    return send('PUT', path, body)
      .then((result) => (result && result.unavailable ? send('POST', path, body) : result))
      .then((result) => {
        if (!result || result.status !== 'OK') {
          throw new Error(`Northern would not save ${path}: it may be somebody else's`);
        }
        return result;
      });
  }

  const writeJson = (path, data) => write(path, JSON.stringify(data, null, 2));
  const writeImage = (issue, name, b64) => write(imagePath(issue, name), b64);

  /** Every path Northern lists under a prefix, page after page. */
  function search(prefix, pattern) {
    const found = [];
    const page = (offset, n) => fetch(`${prefix}?search=${encodeURIComponent(pattern)}&offset=${offset}&v=${Date.now()}`,
      { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => (res.ok ? res.json() : []))
      .then((rows) => {
        if (!Array.isArray(rows)) return found;
        for (const row of rows) if (row && typeof row.path === 'string') found.push(row.path);
        return rows.length >= SEARCH_PAGE && n + 1 < SEARCH_PAGES ? page(offset + rows.length, n + 1) : found;
      });
    return page(0, 0).catch(() => found);
  }

  /** The issues saved so far, by name. */
  function listIssues() {
    return search(`${ROOT}/`, '%/map.json').then((paths) => {
      const names = new Set();
      for (const p of paths) {
        const m = /^\/zine\/([A-Za-z0-9_-]{1,64})\/map\.json$/.exec(p);
        if (m) names.add(m[1]);
      }
      return [...names].sort();
    });
  }

  /** The names of an issue's images (not their history copies). */
  function listImages(issue) {
    const prefix = `${issueRoot(issue)}/img/`;
    return search(prefix, '%').then((paths) => {
      const names = new Set();
      for (const p of paths) {
        if (!p.startsWith(prefix)) continue;
        const name = p.slice(prefix.length);
        if (validImageName(name)) names.add(name);
      }
      return [...names].sort();
    });
  }

  /** map.json as saved, or null when it names no image. */
  function parseMap(data) {
    if (!data || typeof data !== 'object' || !validImageName(data.image)) return null;
    return { image: data.image, saved: Number.isFinite(data.saved) ? data.saved : 0 };
  }

  return {
    ROOT, validIssue, validImageName, cleanImageName, mimeOf, valueOf,
    issueRoot, mapPath, objectsPath, imagePath,
    read, readJson, readImage, write, writeJson, writeImage,
    listIssues, listImages, parseMap,
  };
})();
