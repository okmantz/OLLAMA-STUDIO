/* Ollama HTTP client (streaming chat, tags, show) + text tool-call parsing for models without native tool support. */
(function (g) {
  const OS = (g.OS = g.OS || {});

  class NetError extends Error {
    constructor(base, cause) {
      super(`Can't reach Ollama at ${base}. Make sure Ollama is running and allows this website (OLLAMA_ORIGINS). Open Settings → Connection for the exact commands.`);
      this.name = 'NetError';
      this.cause = cause;
    }
  }

  class Client {
    constructor(getCfg) { this.cfg = getCfg; this.showCache = {}; }
    base() { return String(this.cfg().baseUrl || 'http://localhost:11434').trim().replace(/\/+$/, ''); }
    async fetch(path, opts) {
      try { return await fetch(this.base() + path, opts); }
      catch (e) { if (e && e.name === 'AbortError') throw e; throw new NetError(this.base(), e); }
    }
    async json(path, opts) {
      const r = await this.fetch(path, opts);
      if (!r.ok) throw new Error('Ollama ' + r.status + ': ' + (await r.text()).slice(0, 300));
      return r.json();
    }
    async tags() { return (await this.json('/api/tags')).models || []; }
    async version() { return (await this.json('/api/version')).version; }
    async show(model) {
      if (this.showCache[model]) return this.showCache[model];
      try {
        const j = await this.json('/api/show', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model }) });
        const caps = j.capabilities || null;
        const ctxLen = j.model_info && Object.entries(j.model_info).find(([k]) => k.endsWith('.context_length'));
        return (this.showCache[model] = { caps, tools: caps ? caps.includes('tools') : undefined, vision: caps ? caps.includes('vision') : undefined, thinking: caps ? caps.includes('thinking') : undefined, contextLength: ctxLen ? ctxLen[1] : undefined, details: j.details });
      } catch (e) { return {}; }
    }
    async *chat({ model, messages, tools, options, think, keepAlive, signal }) {
      const body = { model, messages, stream: true, options };
      if (tools && tools.length) body.tools = tools;
      if (think !== undefined) body.think = think;
      if (keepAlive) body.keep_alive = keepAlive;
      const r = await this.fetch('/api/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
      if (!r.ok) {
        const t = await r.text();
        let msg = t;
        try { msg = JSON.parse(t).error || t; } catch (e) {}
        const err = new Error(msg);
        err.status = r.status;
        throw err;
      }
      const reader = r.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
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

  OS.ollama = { Client, NetError, parseTextToolCalls, repairJson, isMixedContent };
})(typeof window !== 'undefined' ? window : globalThis);
