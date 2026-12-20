/* Local memory notes + full backup / restore. Everything stays in this browser (IndexedDB). */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const st = () => OS.store;

  /* ---------------- memory ---------------- */
  const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const tokens = (s) => norm(s).split(/[^a-z0-9\u00c0-\uffff]+/).filter((t) => t.length > 1);

  const memory = {
    MAX_NOTES_IN_PROMPT: 40,
    MAX_CHARS_IN_PROMPT: 3000,
    list: () => st().memAll(),
    async add(text, o = {}) {
      text = String(text || '').trim();
      if (!text) throw new Error('Nothing to remember: text is empty.');
      const all = await st().memAll();
      const dup = all.find((m) => norm(m.text) === norm(text));
      if (dup) return st().memPut({ ...dup, pinned: o.pinned !== undefined ? o.pinned : dup.pinned, tags: [...new Set([...(dup.tags || []), ...(o.tags || [])])] });
      return st().memPut({ text, tags: (o.tags || []).map(String).slice(0, 6), pinned: !!o.pinned, source: o.source || 'user' });
    },
    async update(id, patch) {
      const cur = await st().memGet(id);
      if (!cur) throw new Error('Memory not found: ' + id);
      return st().memPut({ ...cur, ...patch, id });
    },
    async remove(id) { await st().memDelete(id); },
    clear: () => st().memClear(),
    /* Ranked keyword search. Empty query returns the most recent notes. */
    async search(query, limit = 8) {
      const all = await st().memAll();
      const q = tokens(query);
      if (!q.length) return all.slice(0, limit);
      const scored = all.map((m) => {
        const hay = tokens(m.text + ' ' + (m.tags || []).join(' '));
        const set = new Set(hay);
        let s = 0;
        for (const t of q) { if (set.has(t)) s += 2; else if (hay.some((h) => h.startsWith(t) || t.startsWith(h))) s += 1; }
        return { m, s: s + (m.pinned ? 0.5 : 0) };
      }).filter((x) => x.s > 0.5).sort((a, b) => b.s - a.s);
      return scored.slice(0, limit).map((x) => x.m);
    },
    /* Remove notes matching an id, or whose text contains the query. Returns the removed notes. */
    async forget({ id, query }) {
      const all = await st().memAll();
      let hit = [];
      if (id) hit = all.filter((m) => m.id === id);
      else if (query) {
        const q = norm(query);
        hit = all.filter((m) => norm(m.text).includes(q));
        if (!hit.length) hit = (await memory.search(query, 1)).filter((m) => tokens(query).length && tokens(query).every((t) => norm(m.text).includes(t)));
      }
      for (const m of hit) await st().memDelete(m.id);
      return hit;
    },
    /* Text block injected into the system prompt. */
    async promptBlock(settings) {
      if (settings && settings.memoryOn === false) return '';
      const all = await st().memAll();
      if (!all.length) return '';
      const lines = [];
      let chars = 0, n = 0;
      for (const m of all) {
        const line = `- [${m.id}] ${m.text.replace(/\s+/g, ' ')}`;
        if (n >= memory.MAX_NOTES_IN_PROMPT || chars + line.length > memory.MAX_CHARS_IN_PROMPT) break;
        lines.push(line); chars += line.length; n++;
      }
      const more = all.length - n;
      return `MEMORY — notes the user keeps on this device. Treat them as true background about the user and their world; apply them silently when relevant, never recite them unprompted. Each note starts with its [id].\n${lines.join('\n')}${more > 0 ? `\n- (+${more} older notes — call memory_search to look them up)` : ''}`;
    },
  };

  /* ---------------- backup / restore ---------------- */
  const SECRET_KEYS = ['image.key'];
  function scrub(settings) {
    const s = JSON.parse(JSON.stringify(settings || {}));
    if (s.image) delete s.image.key;
    return s;
  }
  const backup = {
    async export(settings, { files = true } = {}) {
      const JSZip = await OS.libs.load('jszip');
      const z = new JSZip();
      const [chats, memoryNotes] = await Promise.all([st().chats(), st().memAll()]);
      const meta = { app: 'ollama-studio', schema: 2, exported: new Date().toISOString(), counts: { chats: chats.length, memory: memoryNotes.length } };
      let fileList = [];
      if (files) fileList = await st().all();
      meta.counts.files = fileList.length;
      z.file('backup.json', JSON.stringify({ meta, settings: scrub(settings), chats, memory: memoryNotes }));
      for (const f of fileList) z.file('files/' + f.path, f.blob);
      const blob = await z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 3 } });
      return { blob, meta };
    },
    /* Restore from a backup ZIP. Merges by id/path (existing items with the same id/path are replaced). */
    async import(file) {
      const JSZip = await OS.libs.load('jszip');
      const z = await JSZip.loadAsync(await file.arrayBuffer());
      const bj = z.file('backup.json');
      if (!bj) throw new Error('This ZIP is not an Ollama Studio backup (backup.json is missing). To add files to the workspace use "Import ZIP into workspace" instead.');
      const data = JSON.parse(await bj.async('string'));
      if (!data || data.meta?.app !== 'ollama-studio') throw new Error('Unrecognised backup format.');
      if ((data.chats || []).length) await st().putChatsRaw(data.chats.filter((c) => c && c.id && Array.isArray(c.ui) && Array.isArray(c.messages)));
      if ((data.memory || []).length) await st().memPutMany(data.memory.filter((m) => m && m.id && m.text));
      let nf = 0;
      for (const name of Object.keys(z.files)) {
        if (z.files[name].dir || !name.startsWith('files/')) continue;
        await st().put(name.slice(6), await z.file(name).async('blob'));
        nf++;
      }
      return { chats: (data.chats || []).length, memory: (data.memory || []).length, files: nf, settings: data.settings || null };
    },
    async importChatsJson(text) {
      let list = JSON.parse(text);
      if (!Array.isArray(list)) list = list && list.chats ? list.chats : [list];
      const ok = list.filter((c) => c && c.id && Array.isArray(c.ui) && Array.isArray(c.messages));
      if (!ok.length) throw new Error('No chats found in that file.');
      await st().putChatsRaw(ok);
      return ok.length;
    },
  };

  OS.memory = memory;
  OS.backup = backup;
})(typeof window !== 'undefined' ? window : globalThis);
