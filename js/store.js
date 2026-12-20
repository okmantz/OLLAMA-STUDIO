/* Workspace: a virtual filesystem + chat history in IndexedDB. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const DB = 'ollama-studio';
  let dbp;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res, rej) => {
      const r = indexedDB.open(DB, 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        db.createObjectStore('files', { keyPath: 'path' });
        db.createObjectStore('chats', { keyPath: 'id' });
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    return dbp;
  }
  async function tx(store, mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const s = t.objectStore(store);
      let out;
      Promise.resolve(fn(s)).then((v) => (out = v));
      t.oncomplete = () => res(out);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }
  const wrap = (req) => new Promise((res, rej) => ((req.onsuccess = () => res(req.result)), (req.onerror = () => rej(req.error))));

  function norm(p) {
    p = String(p || '').replace(/\\/g, '/').replace(/^\.?\/+/, '');
    const parts = [];
    for (const seg of p.split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') throw new Error('Invalid path (.. not allowed): ' + p);
      parts.push(seg.replace(/[<>:"|?*\x00-\x1f]/g, '_'));
    }
    if (!parts.length) throw new Error('Empty path');
    return parts.join('/');
  }
  const ext = (p) => (p.split('.').pop() || '').toLowerCase();
  const MIME = {
    txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', html: 'text/html', htm: 'text/html', css: 'text/css',
    js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain', py: 'text/x-python', svg: 'image/svg+xml', xml: 'application/xml',
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', zip: 'application/zip',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  };
  const mimeOf = (p) => MIME[ext(p)] || 'text/plain';

  const store = {
    norm,
    ext,
    mimeOf,
    async put(path, data, extra = {}) {
      path = norm(path);
      const blob = data instanceof Blob ? data : new Blob([data], { type: mimeOf(path) });
      const prev = await store.get(path);
      const rec = {
        path,
        blob: blob.type ? blob : new Blob([blob], { type: mimeOf(path) }),
        size: blob.size,
        mime: mimeOf(path),
        created: prev ? prev.created : Date.now(),
        modified: Date.now(),
        source: extra.source !== undefined ? extra.source : prev && extra.keepSource ? prev.source : null,
      };
      await tx('files', 'readwrite', (s) => wrap(s.put(rec)));
      store._emit();
      return rec;
    },
    async get(path) {
      path = norm(path);
      return tx('files', 'readonly', (s) => wrap(s.get(path)));
    },
    async all() {
      const list = await tx('files', 'readonly', (s) => wrap(s.getAll()));
      return list.filter((f) => !f.path.endsWith('/.keep')).sort((a, b) => a.path.localeCompare(b.path));
    },
    async text(path) {
      const r = await store.get(path);
      if (!r) throw new Error('File not found: ' + path);
      return r.blob.text();
    },
    async remove(path) {
      path = norm(path);
      await tx('files', 'readwrite', (s) => wrap(s.delete(path)));
      store._emit();
    },
    async removeTree(prefix) {
      prefix = norm(prefix);
      const all = await tx('files', 'readonly', (s) => wrap(s.getAll()));
      const hit = all.filter((f) => f.path === prefix || f.path.startsWith(prefix + '/'));
      await tx('files', 'readwrite', (s) => Promise.all(hit.map((f) => wrap(s.delete(f.path)))));
      store._emit();
      return hit.map((f) => f.path);
    },
    async move(from, to) {
      from = norm(from);
      to = norm(to);
      const all = await tx('files', 'readonly', (s) => wrap(s.getAll()));
      const hit = all.filter((f) => f.path === from || f.path.startsWith(from + '/'));
      if (!hit.length) throw new Error('Not found: ' + from);
      const moved = [];
      await tx('files', 'readwrite', async (s) => {
        for (const f of hit) {
          const np = f.path === from ? to : to + f.path.slice(from.length);
          await wrap(s.delete(f.path));
          await wrap(s.put({ ...f, path: np, modified: Date.now() }));
          moved.push([f.path, np]);
        }
      });
      store._emit();
      return moved;
    },
    async copy(from, to) {
      from = norm(from);
      to = norm(to);
      const all = await tx('files', 'readonly', (s) => wrap(s.getAll()));
      const hit = all.filter((f) => f.path === from || f.path.startsWith(from + '/'));
      if (!hit.length) throw new Error('Not found: ' + from);
      const out = [];
      await tx('files', 'readwrite', async (s) => {
        for (const f of hit) {
          const np = f.path === from ? to : to + f.path.slice(from.length);
          await wrap(s.put({ ...f, path: np, created: Date.now(), modified: Date.now() }));
          out.push(np);
        }
      });
      store._emit();
      return out;
    },
    async mkdir(path) {
      path = norm(path);
      await store.put(path + '/.keep', '');
    },
    async clear() {
      await tx('files', 'readwrite', (s) => wrap(s.clear()));
      store._emit();
    },
    // chats
    async saveChat(c) {
      c.updated = Date.now();
      return tx('chats', 'readwrite', (s) => wrap(s.put(c)));
    },
    async chats() {
      const l = await tx('chats', 'readonly', (s) => wrap(s.getAll()));
      return l.sort((a, b) => b.updated - a.updated);
    },
    async getChat(id) {
      return tx('chats', 'readonly', (s) => wrap(s.get(id)));
    },
    async deleteChat(id) {
      return tx('chats', 'readwrite', (s) => wrap(s.delete(id)));
    },
    listeners: [],
    onChange(fn) {
      store.listeners.push(fn);
    },
    _emit() {
      store.listeners.forEach((f) => {
        try {
          f();
        } catch (e) {}
      });
    },
  };
  OS.store = OS.store || store;
  OS.storeImpl = store;
})(typeof window !== 'undefined' ? window : globalThis);
