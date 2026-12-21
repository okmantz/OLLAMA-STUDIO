/* Ollama HTTP client (streaming chat, tags, show) + text tool-call parsing for models without native tool support. */
(function (g) {
  const OS = (g.OS = g.OS || {});

  class NetError extends Error {
    constructor(base, cause) {
      super(`Can't reach Ollama at ${base}. Open Settings → Connection — Studio will tell you exactly what's missing and how to fix it.`);
      this.name = 'NetError';
      this.cause = cause;
      this.base = base;
    }
  }
  /* Turn raw Ollama / network errors into plain-language messages with a next step. */
  function friendly(e, model) {
    const m = String((e && e.message) || e || '');
    if (e && e.name === 'NetError') return m;
    if (/not found|pull model manifest|file does not exist/i.test(m) && (e.status === 404 || /model/i.test(m))) return `Model "${model || ''}" isn't installed on this Ollama. Open Settings → Model and download it (or pick another model).`;
    if (/requires more system memory|out of memory|unable to allocate|cudaMalloc|insufficient memory/i.test(m)) return 'This model needs more memory than your computer has free. Pick a smaller model, or lower the context window in Settings → Model. (' + m.slice(0, 160) + ')';
    if (/does not support tools|tool/i.test(m) && e.status === 400) return m;
    if (/context length|num_ctx|too long|exceeds the context/i.test(m)) return 'The conversation is longer than the model\'s context window. Start a new chat or raise the context window in Settings → Model. (' + m.slice(0, 120) + ')';
    if (e && e.name === 'StallError') return m;
    if (e && e.name === 'TimeoutError') return 'Ollama took too long to answer. It may still be loading the model — wait a moment and try again.';
    return m;
  }
  const normBase = (u) => {
    let s = String(u || '').trim();
    if (!s) return 'http://localhost:11434';
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = (/^(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(s) ? 'http://' : 'https://') + s;
    return s.replace(/\/+$/, '').replace(/\/(api|v1)(\/.*)?$/i, '');
  };


  /* ---- request gate: limits simultaneous model requests (Ollama itself queues the rest, which would
     make a waiting chat look frozen and trip the stall timer). FIFO, abortable. ---- */
  const gate = {
    active: 0, q: [],
    max: 1,
    acquire(signal, onWait) {
      return new Promise((resolve, reject) => {
        const grant = () => {
          gate.active++;
          let done = false;
          resolve(() => { if (done) return; done = true; gate.active--; gate.pump(); });
        };
        if (signal && signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
        if (gate.active < gate.max) return grant();
        const w = { grant, reject, signal };
        if (signal) w.onAbort = () => { const i = gate.q.indexOf(w); if (i >= 0) gate.q.splice(i, 1); reject(new DOMException('Aborted', 'AbortError')); };
        if (signal) signal.addEventListener('abort', w.onAbort, { once: true });
        gate.q.push(w);
        if (onWait) { try { onWait(gate.q.length, gate.active); } catch (e) {} }
      });
    },
    pump() {
      while (gate.q.length && gate.active < gate.max) {
        const w = gate.q.shift();
        if (w.onAbort && w.signal) w.signal.removeEventListener('abort', w.onAbort);
        w.grant();
      }
    },
  };

  class StallError extends Error {
    constructor(msg) { super(msg); this.name = 'StallError'; }
  }

  /* Detects a model stuck repeating itself. Returns the index where the loop starts, or -1. */
  function detectLoop(text) {
    const n = text.length;
    if (n < 1200) return -1;
    for (const w of [60, 120, 240]) {
      const tail = text.slice(n - w);
      if (!tail.trim()) continue;
      let count = 0, from = n - w;
      while (count < 4) {
        const i = text.lastIndexOf(tail, from - 1);
        if (i < 0) break;
        count++; from = i;
        if (count >= 3) return from;
      }
    }
    return -1;
  }

  class Client {
    constructor(getCfg) { this.cfg = getCfg; this.showCache = {}; }
    base() { return normBase(this.cfg().baseUrl); }
    async fetch(path, opts) {
      try { return await fetch(this.base() + path, opts); }
      catch (e) { if (e && (e.name === 'AbortError' || e.name === 'TimeoutError')) throw e; throw new NetError(this.base(), e); }
    }
    /* Quick JSON calls get a timeout so a hung server can never freeze the UI. */
    async json(path, opts = {}, timeout = 10000) {
      const sig = opts.signal || (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined);
      const r = await this.fetch(path, { ...opts, signal: sig });
      if (!r.ok) { const t = (await r.text()).slice(0, 300); let m = t; try { m = JSON.parse(t).error || t; } catch (e) {} const err = new Error(m || 'Ollama ' + r.status); err.status = r.status; throw err; }
      return r.json();
    }
    async tags() { return (await this.json('/api/tags')).models || []; }
    async version() { return (await this.json('/api/version')).version; }
    async ps() { try { return (await this.json('/api/ps')).models || []; } catch (e) { return []; } }
    async del(model) {
      const r = await this.fetch('/api/delete', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, name: model }) });
      if (!r.ok) throw new Error((await r.text()).slice(0, 200) || 'Delete failed (' + r.status + ')');
      delete this.showCache[model];
    }
    /* Download a model. onProgress({status, pct, completed, total}) */
    async pull(model, onProgress, signal) {
      const r = await this.fetch('/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, name: model, stream: true }), signal });
      if (!r.ok) { const t = await r.text(); let m = t; try { m = JSON.parse(t).error || t; } catch (e) {} const err = new Error(m); err.status = r.status; throw err; }
      const reader = r.body.getReader(), dec = new TextDecoder();
      let buf = '', ok = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          let o; try { o = JSON.parse(line); } catch (e) { continue; }
          if (o.error) throw new Error(o.error);
          if (o.status === 'success') ok = true;
          onProgress && onProgress({ status: o.status, digest: o.digest, completed: o.completed, total: o.total, pct: o.total ? Math.round((o.completed / o.total) * 100) : undefined });
        }
      }
      if (!ok) throw new Error('The download ended before Ollama reported success. Check your connection and try again.');
      delete this.showCache[model];
    }
    async show(model) {
      if (this.showCache[model]) return this.showCache[model];
      const bad = this.showFail && this.showFail[model];
      if (bad && Date.now() - bad < 20000) return {};
      try {
        const j = await this.json('/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) }, 5000);
        const caps = j.capabilities || null;
        const ctxLen = j.model_info && Object.entries(j.model_info).find(([k]) => k.endsWith('.context_length'));
        return (this.showCache[model] = { caps, tools: caps ? caps.includes('tools') : undefined, vision: caps ? caps.includes('vision') : undefined, thinking: caps ? caps.includes('thinking') : undefined, contextLength: ctxLen ? ctxLen[1] : undefined, details: j.details });
      } catch (e) { (this.showFail = this.showFail || {})[model] = Date.now(); return {}; }
    }
    /* Load the model into memory ahead of the first real request (same num_ctx, so Ollama reuses it). */
    async warm(model, numCtx, keepAlive) {
      if (!model) return false;
      const key = model + '|' + numCtx + '|' + keepAlive;
      if (this.warmKey === key && Date.now() - (this.warmAt || 0) < 600000) return true;
      this.warmKey = key; this.warmAt = Date.now();
      try {
        const body = { model, prompt: '', stream: false, options: { num_ctx: numCtx } };
        if (keepAlive) body.keep_alive = keepAlive;
        const r = await this.fetch('/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout ? AbortSignal.timeout(300000) : undefined });
        return r.ok;
      } catch (e) { this.warmKey = ''; return false; }
    }
    /* Streaming chat with: a request gate (parallel-run limit), a first-token timeout, an idle (stall) timeout,
       and clean cancellation. opts.onWait(pos) fires if the request has to queue behind another chat. */
    async *chat({ model, messages, tools, options, think, keepAlive, signal, format, onWait, onStart, firstMs, idleMs }) {
      const cfg = this.cfg() || {};
      gate.max = Math.max(1, Math.min(8, +cfg.parallel || 1));
      const release = await gate.acquire(signal, onWait);
      const stall = +cfg.stallMs || Math.max(30, +cfg.stallSec || 120) * 1000;
      const firstT = firstMs || +cfg.firstMs || Math.max(stall * 5, 600000);
      const idleT = idleMs || stall;
      const ac = new AbortController();
      let timedOut = '', timer = 0;
      const onAbort = () => ac.abort();
      if (signal) { if (signal.aborted) { release(); throw new DOMException('Aborted', 'AbortError'); } signal.addEventListener('abort', onAbort, { once: true }); }
      const arm = (ms, why) => { clearTimeout(timer); timer = setTimeout(() => { timedOut = why; ac.abort(); }, ms); };
      try {
        if (onStart) { try { onStart(); } catch (e) {} }
        const body = { model, messages, stream: true, options };
        if (tools && tools.length) body.tools = tools;
        if (think !== undefined) body.think = think;
        if (keepAlive) body.keep_alive = keepAlive;
        if (format) body.format = format;
        arm(firstT, 'first');
        let r;
        try { r = await this.fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac.signal }); }
        catch (e) { if (timedOut) throw this._stall(timedOut, firstT); throw e; }
        if (!r.ok) {
          const t = await r.text();
          let msg = t;
          try { msg = JSON.parse(t).error || t; } catch (e) {}
          const err = new Error(msg);
          err.status = r.status;
          err.model = model;
          throw err;
        }
        const reader = r.body.getReader();
        const dec = new TextDecoder();
        let buf = '', first = true;
        for (;;) {
          let chunk;
          try { chunk = await reader.read(); }
          catch (e) { if (timedOut) throw this._stall(timedOut, timedOut === 'first' ? firstT : idleT); throw e; }
          if (chunk.done) break;
          if (first) { first = false; }
          arm(idleT, 'idle');
          buf += dec.decode(chunk.value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line) continue;
            let o;
            try { o = JSON.parse(line); } catch (e) { continue; }
            if (o.error) throw new Error(o.error);
            yield o;
          }
        }
        if (buf.trim()) { try { yield JSON.parse(buf); } catch (e) {} }
      } finally {
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', onAbort);
        try { ac.abort(); } catch (e) {}
        release();
      }
    }
    _stall(why, ms) {
      const s = Math.round(ms / 1000);
      return new StallError(why === 'first'
        ? `The model produced nothing for ${s >= 120 ? Math.round(s / 60) + ' minutes' : s + ' seconds'}, so I stopped waiting. It may be too big for this computer, or Ollama is busy. Try a smaller model (Settings → Models), lower the context window, or raise the stall timeout (Settings → Agent → Speed).`
        : `The model went silent for ${s} seconds in the middle of its answer, so I stopped it. Try again, or use a smaller/faster model.`);
    }
  }

  /* ---- tolerant JSON for tool-call payloads written by small models ---- */
  function repairJson(s) {
    let out = '', inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (inStr) {
        if (esc) { out += ch; esc = false; }
        else if (ch === '\\') { out += ch; esc = true; }
        else if (ch === '"') {
          // a quote only closes the string if what follows looks like JSON structure
          let j = i + 1;
          while (j < s.length && /\s/.test(s[j])) j++;
          if (j >= s.length || ',}]:'.includes(s[j])) { out += ch; inStr = false; } else out += '\\"';
        }
        else if (ch === '\n') out += '\\n';
        else if (ch === '\r') out += '';
        else if (ch === '\t') out += '\\t';
        else out += ch;
      } else { if (ch === '"') inStr = true; out += ch; }
    }
    return out.replace(/,\s*([}\]])/g, '$1');
  }
  function tryParse(s) {
    s = s.trim();
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b < a) return null;
    s = s.slice(a, b + 1);
    for (const f of [(x) => x, repairJson]) { try { return JSON.parse(f(s)); } catch (e) {} }
    return null;
  }
  function toCall(o, names) {
    if (!o || typeof o !== 'object') return null;
    const name = o.name || (o.function && o.function.name);
    const args = o.arguments !== undefined ? o.arguments : o.parameters !== undefined ? o.parameters : o.function && o.function.arguments;
    if (!name || (names && !names.includes(name))) return null;
    return { function: { name, arguments: args === undefined ? {} : args } };
  }
  /* Extract tool calls written as text. Returns {calls, text} with the call syntax removed from text. */
  function parseTextToolCalls(text, names) {
    const calls = [];
    let invalid = 0;
    let rest = text;
    if (!names || names.includes('write_file')) rest = rest.replace(/<file path="([^"\n]+)">\n?([\s\S]*?)\n?<\/file>/g, (m, path, content) => { calls.push({ function: { name: 'write_file', arguments: { path, content } } }); return ''; });
    rest = rest.replace(/<tool_call>\s*([\s\S]*?)\s*(?:<\/tool_call>|$)/g, (m, body) => {
      const c = toCall(tryParse(body), names);
      if (c) { calls.push(c); return ''; }
      invalid++;
      return m;
    });
    if (!calls.length) {
      rest = rest.replace(/```(?:json|tool_call|tool)?\s*\n([\s\S]*?)```/g, (m, body) => {
        const o = tryParse(body);
        const c = toCall(o, names);
        if (c) { calls.push(c); return ''; }
        return m;
      });
    }
    if (!calls.length && /^\s*\{[\s\S]*\}\s*$/.test(rest)) {
      const c = toCall(tryParse(rest), names);
      if (c) { calls.push(c); rest = ''; }
    }
    return { calls, text: rest.trim(), invalid };
  }
  function isMixedContent(url) {
    try {
      const u = new URL(url);
      return location.protocol === 'https:' && u.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    } catch (e) { return false; }
  }

  OS.ollama = { Client, NetError, StallError, parseTextToolCalls, repairJson, isMixedContent, friendly, normBase, detectLoop, gate };
})(typeof window !== 'undefined' ? window : globalThis);
