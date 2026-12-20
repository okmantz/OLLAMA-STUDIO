/* Workspace: a virtual filesystem + chat history + memory, stored locally in IndexedDB.
   Hardened: schema upgrades, multi-tab safety, error propagation, and an in-memory fallback
   (private windows / blocked storage) so the app never hard-fails. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const DB = 'ollama-studio';
  const VER = 2;
  const STORES = [['files', 'path'], ['chats', 'id'], ['memory', 'id']];
  let dbp;

  /* ---------- in-memory fallback (used only when IndexedDB is unavailable) ---------- */
  const mem = { files: new Map(), chats: new Map(), memory: new Map() };
  const keyOf = { files: 'path', chats: 'id', memory: 'id' };

  const status = { persistent: true, error: null, blocked: false };

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((res) => {
      if (typeof indexedDB === 'undefined') { status.persistent = false; status.error = 'IndexedDB is not available in this browser mode.'; return res(null); }
      let r;
      try { r = indexedDB.open(DB, VER); } catch (e) { status.persistent = false; status.error = String(e && e.message || e); return res(null); }
      r.onupgradeneeded = () => {
        const db = r.result;
        for (const [name, key] of STORES) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: key });
      };
      r.onsuccess = () => {
        const db = r.result;
        // If a newer version of the app wants to upgrade, release our connection instead of blocking it.
        db.onversionchange = () => { try { db.close(); } catch (e) {} dbp = null; };
        db.onclose = () => { dbp = null; };
        status.blocked = false;
        res(db);
      };
      r.onblocked = () => { status.blocked = true; status.error = 'Another Ollama Studio tab with an older version is open. Close it and reload.'; };
      r.onerror = () => { status.persistent = false; status.error = String(r.error && r.error.message || r.error || 'IndexedDB failed to open'); res(null); };
    });
    return dbp;
  }

  /* Run one transaction. fn(objectStore) must issue its requests synchronously and may return an
     IDBRequest (its result is returned) or an array of IDBRequests. Errors always reject. */
  async function tx(store, mode, fn) {
    const db = await open();
    if (!db) return fallback(store, mode, fn);
    return new Promise((res, rej) => {
      let t;
      try { t = db.transaction(store, mode); } catch (e) { dbp = null; return rej(e); }
      let out;
      try { out = fn(t.objectStore(store)); } catch (e) { try { t.abort(); } catch (_) {} return rej(e); }
      t.oncomplete = () => res(Array.isArray(out) ? out.map((q) => q && q.result) : out && typeof out === 'object' && 'result' in out && 'readyState' in out ? out.result : out);
      t.onerror = () => rej(t.error || new Error('Storage error'));
      t.onabort = () => rej(t.error || new Error('Storage transaction aborted (disk full or blocked?)'));
    });
  }
  /* The fallback implements the tiny IDBObjectStore surface the code below uses. */
  function fallback(store, mode, fn) {
    const m = mem[store], k = keyOf[store];
    const done = (v) => ({ result: v, readyState: 'done' });
    const shim = {
      put: (rec) => (m.set(rec[k], rec), done(rec[k])),
      get: (key) => done(m.get(key)),
      getAll: () => done([...m.values()]),
      delete: (key) => (m.delete(key), done(undefined)),
      clear: () => (m.clear(), done(undefined)),
    };
    const out = fn(shim);
    return Promise.resolve(Array.isArray(out) ? out.map((q) => q && q.result) : out && typeof out === 'object' && 'result' in out && 'readyState' in out ? out.result : out);
  }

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
    mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  };
  const mimeOf = (p) => MIME[ext(p)] || 'text/plain';
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

  const store = {
    status,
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
      await tx('files', 'readwrite', (s) => s.put(rec));
      store._emit();
      return rec;
    },
    async get(path) {
      path = norm(path);
      return tx('files', 'readonly', (s) => s.get(path));
    },
    async all() {
      const list = (await tx('files', 'readonly', (s) => s.getAll())) || [];
      return list.filter((f) => !f.path.endsWith('/.keep')).sort((a, b) => a.path.localeCompare(b.path));
    },
    async text(path) {
      const r = await store.get(path);
      if (!r) throw new Error('File not found: ' + path);
      return r.blob.text();
    },
    async remove(path) {
      path = norm(path);
      await tx('files', 'readwrite', (s) => s.delete(path));
      store._emit();
    },
    async removeTree(prefix) {
      prefix = norm(prefix);
      const all = (await tx('files', 'readonly', (s) => s.getAll())) || [];
      const hit = all.filter((f) => f.path === prefix || f.path.startsWith(prefix + '/'));
      await tx('files', 'readwrite', (s) => hit.map((f) => s.delete(f.path)));
      store._emit();
      return hit.map((f) => f.path);
    },
    async move(from, to) {
      from = norm(from);
      to = norm(to);
      const all = (await tx('files', 'readonly', (s) => s.getAll())) || [];
      const hit = all.filter((f) => f.path === from || f.path.startsWith(from + '/'));
      if (!hit.length) throw new Error('Not found: ' + from);
      const moved = hit.map((f) => [f.path, f.path === from ? to : to + f.path.slice(from.length)]);
      await tx('files', 'readwrite', (s) => {
        const reqs = [];
        hit.forEach((f, i) => { reqs.push(s.delete(f.path)); reqs.push(s.put({ ...f, path: moved[i][1], modified: Date.now() })); });
        return reqs;
      });
      store._emit();
      return moved;
    },
    async copy(from, to) {
      from = norm(from);
      to = norm(to);
      const all = (await tx('files', 'readonly', (s) => s.getAll())) || [];
      const hit = all.filter((f) => f.path === from || f.path.startsWith(from + '/'));
      if (!hit.length) throw new Error('Not found: ' + from);
      const out = hit.map((f) => (f.path === from ? to : to + f.path.slice(from.length)));
      await tx('files', 'readwrite', (s) => hit.map((f, i) => s.put({ ...f, path: out[i], created: Date.now(), modified: Date.now() })));
      store._emit();
      return out;
    },
    async mkdir(path) {
      path = norm(path);
      await store.put(path + '/.keep', '');
    },
    async clear() {
      await tx('files', 'readwrite', (s) => s.clear());
      store._emit();
    },

    /* ---------- chats ---------- */
    async saveChat(c) {
      c.updated = Date.now();
      return tx('chats', 'readwrite', (s) => s.put(c));
    },
    async chats() {
      const l = (await tx('chats', 'readonly', (s) => s.getAll())) || [];
      return l.sort((a, b) => b.updated - a.updated);
    },
    async getChat(id) {
      return tx('chats', 'readonly', (s) => s.get(id));
    },
    async deleteChat(id) {
      return tx('chats', 'readwrite', (s) => s.delete(id));
    },
    async deleteChats(ids) {
      return tx('chats', 'readwrite', (s) => ids.map((id) => s.delete(id)));
    },
    async clearChats() {
      return tx('chats', 'readwrite', (s) => s.clear());
    },
    async renameChat(id, title) {
      const c = await store.getChat(id);
      if (!c) return null;
      c.title = String(title || '').trim().slice(0, 80) || c.title;
      c.renamed = true;
      const keep = c.updated;
      await tx('chats', 'readwrite', (s) => s.put(c));
      c.updated = keep;
      return c;
    },

    /* ---------- memory notes ---------- */
    async memAll() {
      const l = (await tx('memory', 'readonly', (s) => s.getAll())) || [];
      return l.sort((a, b) => (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0) || b.updated - a.updated);
    },
    async memPut(rec) {
      const now = Date.now();
      const r = { id: rec.id || uid(), text: String(rec.text || '').trim().slice(0, 1200), tags: rec.tags || [], pinned: !!rec.pinned, source: rec.source || 'user', created: rec.created || now, updated: now };
      if (!r.text) throw new Error('Memory text is empty');
      await tx('memory', 'readwrite', (s) => s.put(r));
      return r;
    },
    async memGet(id) { return tx('memory', 'readonly', (s) => s.get(id)); },
    async memDelete(id) { return tx('memory', 'readwrite', (s) => s.delete(id)); },
    async memClear() { return tx('memory', 'readwrite', (s) => s.clear()); },
    async memPutMany(list) { return tx('memory', 'readwrite', (s) => list.map((r) => s.put(r))); },
    async putChatsRaw(list) { return tx('chats', 'readwrite', (s) => list.map((c) => s.put(c))); },

    /* ---------- storage info ---------- */
    async usage() {
      let used = 0, quota = 0, persisted = false;
      try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); used = e.usage || 0; quota = e.quota || 0; } } catch (e) {}
      try { if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted(); } catch (e) {}
      return { used, quota, persisted, persistent: status.persistent };
    },
    /* Ask the browser not to evict our data under storage pressure. */
    async persist() {
      try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch (e) {}
      return false;
    },

    listeners: [],
    onChange(fn) {
      store.listeners.push(fn);
    },
    _emit() {
      store.listeners.forEach((f) => {
        try { f(); } catch (e) {}
      });
    },
    uid,
  };
  OS.store = OS.store || store;
  OS.storeImpl = store;
})(typeof window !== 'undefined' ? window : globalThis);
