/* Ollama Studio — application shell: chat UI, workspace panel, settings. */
(function () {
  'use strict';
  const OS = window.OS;
  const $ = (s, e = document) => e.querySelector(s);
  const $$ = (s, e = document) => [...e.querySelectorAll(s)];
  const esc = OS.md.esc;
  const ic = (n, c = '') => `<svg class="ic ${c}"><use href="#i-${n}"/></svg>`;
  const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  const kb = (n) => OS.tools.kb(n);
  const baseName = (p) => p.split('/').pop();
  const dirName = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

  /* ---------------- settings ---------------- */
  const DEFAULTS = {
    baseUrl: 'http://localhost:11434', model: '', temperature: 0.4, numCtx: 16384, numPredict: -1, maxSteps: 24,
    toolMode: 'auto', think: false, selfReview: true, agentMode: true, reviewModel: '', systemExtra: '', persona: 'auto',
    keepAlive: '30m', theme: 'dark', image: { backend: 'none', url: 'http://localhost:7860', model: '', key: '' },
  };
  function loadSettings() {
    try {
      const j = JSON.parse(localStorage.getItem('os.settings') || '{}');
      return { ...DEFAULTS, ...j, image: { ...DEFAULTS.image, ...(j.image || {}) } };
    } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
  }
  let S = loadSettings();
  const saveSettings = () => { try { localStorage.setItem('os.settings', JSON.stringify(S)); } catch (e) {} };
  const client = new OS.ollama.Client(() => S);

  const state = { chat: null, chats: [], busy: false, abort: null, models: [], conn: 'unknown', atts: [], files: [], open: new Set(['outputs', 'uploads']), preview: null, caps: {}, filter: '' };

  /* ---------------- helpers ---------------- */
  function toast(text, ms = 3600) {
    const t = document.createElement('div');
    t.className = 'toast';
    t.textContent = text;
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  OS.ui = { icon: ic, toast };

  const FT = { docx: ['doc', '#60a5fa', 'Word'], pdf: ['doc', '#f87171', 'PDF'], txt: ['doc', '#94a3b8', 'Text'], md: ['doc', '#94a3b8', 'Markdown'], html: ['code', '#fb923c', 'HTML'], xlsx: ['table', '#34d399', 'Excel'], csv: ['table', '#34d399', 'CSV'], pptx: ['slides', '#fb923c', 'PowerPoint'], zip: ['zip', '#a78bfa', 'ZIP'], png: ['image', '#f472b6', 'Image'], jpg: ['image', '#f472b6', 'Image'], jpeg: ['image', '#f472b6', 'Image'], webp: ['image', '#f472b6', 'Image'], gif: ['image', '#f472b6', 'Image'], svg: ['image', '#f472b6', 'SVG'] };
  const ftype = (p) => FT[(p.split('.').pop() || '').toLowerCase()] || ['code', '#22d3ee', (p.split('.').pop() || 'file').toUpperCase()];

  function download(path) {
    OS.store.get(path).then((rec) => {
      if (!rec) return toast('File not found: ' + path);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(rec.blob);
      a.download = baseName(path);
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
    });
  }
  async function downloadAll() {
    const all = await OS.store.all();
    if (!all.length) return toast('Workspace is empty');
    const blob = await OS.builders.buildZip(all.map((f) => ({ path: f.path, data: f.blob })));
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'ollama-studio-workspace.zip';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const copyText = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch (e) { toast('Copy failed'); } };

  /* ---------------- connection / models ---------------- */
  function setConn(kind, text) {
    state.conn = kind;
    const el = $('#connPill');
    el.className = 'conn ' + (kind === 'ok' ? 'ok' : kind === 'bad' ? 'bad' : '');
    $('span', el).textContent = text;
  }
  async function refreshModels(quiet) {
    try {
      const ms = await client.tags();
      state.models = ms;
      if (!S.model || !ms.find((m) => m.name === S.model)) { S.model = ms.length ? ms[0].name : ''; saveSettings(); }
      setConn('ok', ms.length ? `Ollama · ${ms.length} model${ms.length > 1 ? 's' : ''}` : 'Ollama · no models pulled');
      renderModelSel();
      updateBadge();
      return true;
    } catch (e) {
      state.models = [];
      setConn('bad', 'Ollama not reachable');
      renderModelSel();
      if (!quiet) toast(e.message, 6000);
      if (!state.chat || !state.chat.ui.length) renderThread();
      return false;
    }
  }
  function renderModelSel() {
    const sel = $('#modelSel');
    const list = state.models.length ? state.models.map((m) => m.name) : S.model ? [S.model] : [];
    sel.innerHTML = list.length ? list.map((n) => `<option value="${esc(n)}"${n === S.model ? ' selected' : ''}>${esc(n)}</option>`).join('') : '<option value="">No model</option>';
  }
  async function updateBadge() {
    const b = $('#modeBadge');
    if (!S.model || state.conn !== 'ok') { b.textContent = ''; return; }
    const caps = await client.show(S.model);
    state.caps = caps;
    const text = S.toolMode === 'prompt' || caps.tools === false;
    b.textContent = !S.agentMode ? 'chat only' : text ? 'text tools' : 'native tools';
    b.className = 'badge' + (!text && S.agentMode ? ' good' : '');
    b.title = text ? 'This model has no native tool support: tool calls are parsed from text (works with most models).' : 'Native Ollama tool calling';
  }

  /* ---------------- chats ---------------- */
  function newChat() {
    if (state.busy) return toast('Wait for the current run to finish, or press stop.');
    state.chat = { id: uid(), title: 'New chat', created: Date.now(), updated: Date.now(), messages: [], ui: [] };
    renderAll();
    closeSide();
    $('#input').focus();
  }
  async function openChat(id) {
    if (state.busy) return toast('Wait for the current run to finish, or press stop.');
    const c = await OS.store.getChat(id);
    if (!c) return;
    c.ui.forEach((m) => { if (m.role === 'assistant' && !m.done) { m.done = true; m.error = m.error || 'Interrupted (page was closed).'; } });
    state.chat = c;
    renderAll();
    closeSide();
  }
  async function persist() {
    const c = state.chat;
    if (!c.ui.length) return;
    try { await OS.store.saveChat(JSON.parse(JSON.stringify(c))); } catch (e) { console.warn('save chat failed', e); }
    state.chats = await OS.store.chats();
    renderSidebar();
    localStorage.setItem('os.last', c.id);
  }
  function renderSidebar() {
    const list = $('#chatList');
    list.innerHTML = state.chats.length
      ? state.chats.map((c) => `<div class="citem${state.chat && c.id === state.chat.id ? ' on' : ''}" data-action="open-chat" data-id="${c.id}"><span>${esc(c.title)}</span><button class="del" data-action="del-chat" data-id="${c.id}" title="Delete">${ic('trash')}</button></div>`).join('')
      : '<div class="muted" style="padding:10px;font-size:13px">No chats yet</div>';
    $('#chatTitle').textContent = state.chat ? state.chat.title : 'New chat';
  }

  /* ---------------- rendering the thread ---------------- */
  const PH = [['understand', 'Understand'], ['plan', 'Plan'], ['execute', 'Execute'], ['inspect', 'Inspect'], ['improve', 'Improve'], ['deliver', 'Deliver']];
  const TOOL_LABEL = { update_plan: ['list', 'Plan'], create_document: ['doc', 'Create document'], create_spreadsheet: ['table', 'Create spreadsheet'], create_presentation: ['slides', 'Create presentation'], create_archive: ['zip', 'Create archive'], create_code_project: ['code', 'Create code project'], create_image: ['image', 'Create image'], create_chart: ['image', 'Create chart'], write_file: ['file', 'Write file'], read_file: ['eye', 'Read file'], edit_file: ['pencil', 'Edit file'], inspect_file: ['search', 'Inspect file'], organize_files: ['folder', 'Organize files'], search_files: ['search', 'Search files'], convert_file: ['refresh', 'Convert file'], run_javascript: ['code', 'Run JavaScript'], run_python: ['code', 'Run Python'], deliver: ['check', 'Deliver'] };

  function cleanText(t) {
    return String(t || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();
  }
  const SUGGEST = [
    { i: 'zip', t: 'Business plan package', p: 'Create a complete business plan for a transportation brokerage. Include an executive summary, market analysis, marketing strategy, a 3-year financial projection spreadsheet with formulas, and a 12-month implementation plan. Package everything into a ZIP.' },
    { i: 'slides', t: 'Investor pitch deck', p: 'Build a 10-slide investor pitch deck for an AI-powered freight matching startup: problem, solution, market size, product, business model, traction, competition, go-to-market, financials with a chart, and the ask. Include speaker notes.' },
    { i: 'table', t: 'Financial model', p: 'Create an Excel financial model for a SaaS company with an Assumptions sheet, a 36-month revenue and cost build using live formulas, a Summary sheet with key metrics (MRR, churn, CAC payback, burn, runway) and a chart image of MRR growth.' },
    { i: 'code', t: 'Website as a ZIP', p: 'Build a modern, responsive, single-page landing website for a coffee roastery (HTML, CSS, JavaScript, no frameworks) with a hero, menu, story, testimonials and a contact form. Package it as a ZIP and let me preview it.' },
    { i: 'image', t: 'Brand kit', p: 'Design a brand kit for a fintech app called "Northwind": SVG logo (icon + wordmark, light and dark), a colour palette, and a 4-page PDF brand guideline. Provide everything in one ZIP.' },
    { i: 'doc', t: 'Data analysis report', p: 'Use Python to generate a realistic sample sales dataset (24 months, 5 regions), analyse it with pandas, create 3 charts, and write a PDF report with findings and recommendations. Also save the dataset as CSV.' },
  ];

  function heroHTML() {
    const bad = state.conn === 'bad';
    return `<div class="hero">
      <div class="logo"><svg viewBox="0 0 24 24"><use href="#i-sparkle"/></svg></div>
      <h1>What shall we <em>create</em>?</h1>
      <p>An autonomous agent on your own Ollama models. It plans, builds real files — Word, PDF, Excel, PowerPoint, code, images, ZIPs — checks its work, and hands them over.</p>
      ${bad ? `<div class="setup"><div><b>Connect Ollama to get started</b><span class="muted">Ollama isn't reachable from this page yet — it needs to allow this website's origin.</span></div><button class="btn primary sm" data-action="open-settings" data-tab="connection">Set up</button></div>` : ''}
      <div class="cards">${SUGGEST.map((s, i) => `<div class="card" data-action="suggest" data-i="${i}"><div class="ci">${ic(s.i)}</div><b>${s.t}</b><span>${esc(s.p.slice(0, 96))}…</span></div>`).join('')}</div>
    </div>`;
  }

  function planHTML(b) {
    return `<div class="plan"><h4>${ic('list')} Plan</h4><ol>${b.steps.map((s) => `<li class="${s.status}"><i></i><span>${esc(s.text)}</span></li>`).join('')}</ol></div>`;
  }
  function toolHTML(b) {
    const [icon, label] = TOOL_LABEL[b.name] || ['tool', b.name];
    const a = b.args || {};
    const hint = a.path || a.name || a.query || (a.action ? a.action + ' ' + (a.path || '') : '') || a.to || '';
    const r = b.result;
    const err = b.status === 'err';
    const status = b.status === 'run' ? '<span class="spin"></span>' : err ? ic('alert') : ic('check');
    let body = '';
    if (b.open) {
      body += `<h6>Arguments</h6><pre>${esc(fmtArgs(a))}</pre>`;
      if (r) body += `<h6>Result</h6><pre>${esc(JSON.stringify(r, null, 1).slice(0, 3000))}</pre>`;
    }
    return `<div class="tool${err ? ' err' : ''}${b.open ? ' open' : ''}"><button class="thead" data-action="toggle-tool" data-id="${b.id}"><span class="tico">${ic(icon)}</span><span class="tname">${label}</span><span class="thint">${esc(hint)}</span><span class="tstat">${status}</span>${ic('chev', 'chev')}</button>${r && r.summary ? `<div class="tsum">${esc(r.summary).slice(0, 300)}</div>` : ''}<div class="tbody">${body}</div></div>`;
  }
  function fmtArgs(a) {
    const o = {};
    for (const [k, v] of Object.entries(a)) { const s = typeof v === 'string' ? v : JSON.stringify(v); o[k] = s && s.length > 600 ? s.slice(0, 600) + `… (${s.length} chars)` : v; }
    return JSON.stringify(o, null, 2);
  }
  function metaText(m) {
    const v = (m && m.v) || {};
    const bits = [];
    if (v.pages) bits.push(v.pages + (v.pages > 1 ? ' pages' : ' page'));
    if (v.slides) bits.push(v.slides + ' slides');
    if (v.words) bits.push(v.words.toLocaleString() + ' words');
    if (v.sheets) bits.push(v.sheets.length + ' sheets');
    if (v.formulas) bits.push(v.formulas + ' formulas');
    if (v.entries) bits.push(v.entries + ' files');
    if (v.width) bits.push(v.width + '×' + v.height);
    return bits.join(' · ');
  }
  function fileCard(path, meta) {
    const [icon, color, label] = ftype(path);
    const dir = dirName(path);
    const warn = meta && meta.v && meta.v.warnings;
    return `<div class="file"><div class="fico" style="--c:${color}">${ic(icon)}</div><div class="finfo" data-action="open-file" data-path="${esc(path)}"><b>${esc(baseName(path))}</b><small>${label}${meta ? ' · ' + kb(meta.size) : ''}${metaText(meta) ? ' · ' + metaText(meta) : ''}</small>${dir ? `<small>${esc(dir)}/</small>` : ''}${warn ? `<small class="warn">⚠ ${esc(warn.join('; ').slice(0, 90))}</small>` : ''}</div><div class="fact"><button class="iconbtn" data-action="open-file" data-path="${esc(path)}" title="Preview">${ic('eye')}</button><button class="iconbtn" data-action="download" data-path="${esc(path)}" title="Download">${ic('download')}</button></div></div>`;
  }

  function assistantHTML(m, running) {
    let h = '';
    const hasTools = m.blocks.some((b) => b.type === 'tool');
    if (running || (hasTools && m.phases && m.phases.length > 1 && !m.done)) h += phaseBar(m, running);
    let group = [];
    const flush = () => {
      if (!group.length) return;
      const first = group[0], open = !!first.groupOpen;
      const keep = open ? group.length : running ? Math.min(2, group.length) : group.length < 3 ? group.length : 0;
      const hidden = group.slice(0, group.length - keep);
      if (hidden.length) {
        const failed = hidden.filter((x) => x.status === 'err').length;
        h += `<button class="agroup" data-action="toggle-group" data-id="${first.id}">${ic('chev', 'chev' + (open ? ' rot' : ''))}<b>${hidden.length} step${hidden.length > 1 ? 's' : ''}</b>${failed ? `<em class="bad">${failed} retried/failed</em>` : ''}<span>${[...new Set(hidden.map((x) => (TOOL_LABEL[x.name] || [0, x.name])[1]))].slice(0, 4).join(' · ')}</span></button>`;
      }
      const shown = open ? group : group.slice(group.length - keep);
      h += shown.map(toolHTML).join('');
      group = [];
    };
    for (const b of m.blocks) {
      if (b.type === 'tool') { group.push(b); continue; }
      if (b.type === 'plan') { h += planHTML(b); continue; }
      flush();
      if (b.type === 'text') { const t = cleanText(b.text); if (t) h += `<div class="md">${OS.md.toHTML(t)}</div>`; }
      else if (b.type === 'thinking' && b.text.trim()) h += `<details class="think"${running && b === m.blocks[m.blocks.length - 1] ? ' open' : ''}><summary>Thinking</summary><div>${esc(b.text)}</div></details>`;
    }
    flush();
    if (running && !m.blocks.length) h += '<div class="muted" style="display:flex;gap:10px;align-items:center"><span class="spin"></span> Thinking…</div>';
    if (m.files && m.files.length) {
      const order = m.deliver && m.deliver.files ? m.deliver.files : [];
      const files = [...m.files].sort((a, b) => order.indexOf(b) - order.indexOf(a));
      h += `<div class="deliv"><h4>${ic('check')} ${m.done ? 'Deliverables' : 'Files created'}</h4>${m.deliver && m.deliver.summary ? `<p>${esc(m.deliver.summary)}</p>` : ''}<div class="files">${files.map((p) => fileCard(p, m.fileMeta && m.fileMeta[p])).join('')}</div></div>`;
    } else if (m.deliver && m.deliver.summary) h += `<div class="md"><p>${esc(m.deliver.summary)}</p></div>`;
    if (m.error) h += `<div class="errbox"><div><b>Something went wrong</b><br>${esc(m.error)}</div>${m.errKind === 'NetError' ? `<button class="btn sm primary" data-action="open-settings" data-tab="connection">Fix connection</button>` : ''}</div>`;
    if (m.stopped) h += '<div class="muted" style="font-size:13px">Stopped.</div>';
    if (m.done) h += `<div class="mactions"><button class="iconbtn" data-action="copy-msg" title="Copy">${ic('copy')}</button><button class="iconbtn" data-action="retry" title="Regenerate">${ic('refresh')}</button>${m.tokens ? `<span class="usage">${m.tokens.toLocaleString()} tokens</span>` : ''}</div>`;
    return h;
  }
  function phaseBar(m, running) {
    const act = m.phase === 'review' ? 'improve' : m.phase;
    return `<div class="phases">${PH.map(([k, l]) => `<span class="ph ${running && act === k ? 'on' : m.phases.includes(k) ? 'seen' : ''}">${k === 'improve' && m.phase === 'review' ? 'Review' : l}</span>`).join('')}${running && m.status ? `<span class="st">${esc(m.status)}</span>` : ''}</div>`;
  }
  function msgHTML(m, i, running) {
    if (m.role === 'user') {
      return `<div class="msg user"><div class="bubble">${esc(m.text)}${m.atts && m.atts.length ? `<div class="atts">${m.atts.map((a) => `<span class="attchip" data-action="open-file" data-path="${esc(a.path)}" style="cursor:pointer">${ic('file')}${esc(a.name)}</span>`).join('')}</div>` : ''}</div></div>`;
    }
    return `<div class="msg assistant" data-i="${i}"><div class="avatar"><svg viewBox="0 0 24 24"><use href="#i-sparkle"/></svg></div><div class="body">${assistantHTML(m, running)}</div></div>`;
  }
  function renderThread() {
    const t = $('#thread');
    const c = state.chat;
    if (!c || !c.ui.length) { t.innerHTML = heroHTML(); return; }
    t.innerHTML = c.ui.map((m, i) => msgHTML(m, i, state.busy && i === c.ui.length - 1)).join('');
    t.scrollTop = t.scrollHeight;
  }
  let raf = 0;
  function scheduleUpdate() {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      const c = state.chat;
      if (!c) return;
      const i = c.ui.length - 1, m = c.ui[i];
      if (!m || m.role !== 'assistant') return;
      const t = $('#thread');
      const stick = t.scrollHeight - t.scrollTop - t.clientHeight < 160;
      let el = $(`.msg[data-i="${i}"] .body`, t);
      if (!el) { renderThread(); return; }
      el.innerHTML = assistantHTML(m, state.busy);
      if (stick) t.scrollTop = t.scrollHeight;
    });
  }
  function renderAll() {
    renderSidebar();
    renderThread();
    syncToggles();
    closeWs(true);
  }

  /* ---------------- agent events ---------------- */
  function trimArgs(a) {
    const o = {};
    for (const [k, v] of Object.entries(a || {})) { const s = typeof v === 'string' ? v : JSON.stringify(v); o[k] = s && s.length > 1500 ? s.slice(0, 1500) + `… (${s.length} chars)` : v; }
    return o;
  }
  function handle(m, chat, ev) {
    const last = m.blocks[m.blocks.length - 1];
    switch (ev.type) {
      case 'text': if (last && last.type === 'text' && !m._newText) last.text += ev.delta; else { m.blocks.push({ type: 'text', text: ev.delta }); m._newText = false; } break;
      case 'thinking': if (last && last.type === 'thinking' && !m._newText) last.text += ev.delta; else { m.blocks.push({ type: 'thinking', text: ev.delta }); m._newText = false; } break;
      case 'text-reset': if (last && last.type === 'text') m.blocks.pop(); break;
      case 'step-start': m._newText = true; break;
      case 'tool-start': m.blocks.push({ type: 'tool', id: ev.id, name: ev.name, args: trimArgs(ev.args), status: 'run' }); break;
      case 'tool-end': { const b = m.blocks.find((x) => x.id === ev.id); if (b) { b.status = ev.result && ev.result.ok === false ? 'err' : 'ok'; b.result = trimResult(ev.result); } break; }
      case 'plan': { const p = m.blocks.find((x) => x.type === 'plan'); if (p) p.steps = ev.steps; else m.blocks.push({ type: 'plan', steps: ev.steps }); break; }
      case 'file': if (!m.files.includes(ev.path)) m.files.push(ev.path); m.fileMeta[ev.path] = { size: ev.size, v: slimV(ev.verification) }; OS.store._emit(); break;
      case 'phase': { m.phase = ev.phase; const n = ev.phase === 'review' ? 'improve' : ev.phase; if (!m.phases.includes(n)) m.phases.push(n); break; }
      case 'status': m.status = ev.text; break;
      case 'deliver': m.deliver = { summary: ev.summary, files: ev.files }; break;
      case 'usage': m.tokens = (m.tokens || 0) + (ev.out || 0); break;
      case 'toast': toast(ev.text, 5000); break;
    }
    if (ev.type === 'phase' || ev.type === 'status') $('#statusLine').textContent = m.status || '';
    if (state.chat === chat) scheduleUpdate();
  }
  const slimV = (v) => { if (!v) return {}; const o = { ...v }; delete o.files; delete o.titles; delete o.preview; return o; };
  function trimResult(r) {
    if (!r) return r;
    const o = { ...r };
    delete o.details;
    const s = JSON.stringify(o);
    return s.length > 3000 ? { ok: r.ok, summary: r.summary, error: r.error, path: r.path } : o;
  }

  /* ---------------- sending ---------------- */
  function setBusy(b) {
    state.busy = b;
    const btn = $('#sendBtn');
    btn.classList.toggle('stop', b);
    btn.innerHTML = b ? ic('stop') : ic('send');
    btn.setAttribute('aria-label', b ? 'Stop' : 'Send');
    btn.disabled = false;
    if (!b) $('#statusLine').textContent = '';
  }
  async function send(text, opts = {}) {
    if (state.busy) return;
    text = (text || '').trim();
    const atts = opts.atts || state.atts.splice(0);
    renderAtts();
    if (!text && !atts.length) return;
    if (!S.model) { toast('Choose a model first'); openSettings('connection'); return; }
    const chat = state.chat;
    let agentText = opts.agentText || text || 'Please look at the attached files.';
    if (!opts.agentText && atts.length) agentText += `\n\n[Attached files saved in the workspace: ${atts.map((a) => a.path).join(', ')} — use read_file / inspect_file to read them]`;
    const images = atts.filter((a) => a.b64).map((a) => a.b64);
    const userUi = { role: 'user', text: text || '(attachments)', atts: atts.map((a) => ({ name: a.name, path: a.path })), mi: chat.messages.length, agentText };
    chat.ui.push(userUi);
    const msg = { role: 'assistant', blocks: [], files: [], fileMeta: {}, phases: [], phase: null, done: false, tokens: 0 };
    chat.ui.push(msg);
    if (chat.title === 'New chat') chat.title = (text || atts[0].name).slice(0, 54);
    renderSidebar();
    renderThread();
    setBusy(true);
    state.abort = new AbortController();
    let aborted = false;
    try {
      await OS.agent.run({ chat, text: agentText, images, settings: S, signal: state.abort.signal, emit: (ev) => handle(msg, chat, ev), client });
    } catch (e) {
      if (e && e.name === 'AbortError') { aborted = true; msg.stopped = true; }
      else { msg.error = e && e.message ? e.message : String(e); msg.errKind = e && e.name; }
    } finally {
      const lastM = chat.messages[chat.messages.length - 1];
      if (lastM && lastM.role === 'assistant' && lastM.tool_calls && (aborted || msg.error)) chat.messages.pop();
      msg.done = true;
      msg._newText = false;
      setBusy(false);
      if (state.chat === chat) { scheduleUpdate(); }
      await persist();
      refreshWs();
    }
  }
  function retry() {
    if (state.busy) return;
    const c = state.chat;
    let i = c.ui.length - 1;
    while (i >= 0 && c.ui[i].role !== 'user') i--;
    if (i < 0) return;
    const u = c.ui[i];
    c.messages.length = Math.min(u.mi, c.messages.length);
    c.ui.length = i;
    send(u.text, { agentText: u.agentText, atts: [] });
  }
  function stop() { if (state.abort) state.abort.abort(); }

  /* ---------------- attachments ---------------- */
  async function ingest(fileList, attach = true) {
    for (const f of fileList) {
      let name = f.name || 'file';
      if (/^image\.(png|jpe?g)$/i.test(name)) name = 'pasted-' + Date.now() + '.' + name.split('.').pop();
      name = name.replace(/[^\w.\- ()]/g, '_');
      const path = 'uploads/' + name;
      await OS.store.put(path, f);
      const att = { name, path };
      if (attach && /^image\/(png|jpe?g|webp|gif)$/.test(f.type)) att.b64 = await new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(f); });
      if (attach) state.atts.push(att);
    }
    renderAtts();
    refreshWs();
    if (!attach) toast(`Uploaded ${fileList.length} file${fileList.length > 1 ? 's' : ''} to uploads/`);
  }
  function renderAtts() {
    $('#attTray').innerHTML = state.atts.map((a, i) => `<span class="attchip big">${ic(ftype(a.path)[0])}${esc(a.name)}<button data-action="rm-att" data-i="${i}" aria-label="Remove">${ic('x')}</button></span>`).join('');
  }

  /* ---------------- workspace panel ---------------- */
  async function refreshWs() {
    state.files = await OS.store.all();
    $('#wsCount').textContent = state.files.length || '';
    $('#wsCount').dataset.n = state.files.length;
    renderTree();
  }
  function buildTree(files) {
    const root = { kids: {}, files: [] };
    for (const f of files) {
      const parts = f.path.split('/');
      let n = root;
      for (let i = 0; i < parts.length - 1; i++) n = n.kids[parts[i]] = n.kids[parts[i]] || { kids: {}, files: [], name: parts[i], path: parts.slice(0, i + 1).join('/') };
      n.files.push(f);
    }
    return root;
  }
  function renderTree() {
    const box = $('#wsTree');
    const q = state.filter.trim().toLowerCase();
    if (!state.files.length) { box.innerHTML = `<div class="empty">${ic('folder')}<p>No files yet.<br>Files the agent creates appear here — or upload your own.</p></div>`; return; }
    if (q) {
      const hit = state.files.filter((f) => f.path.toLowerCase().includes(q));
      box.innerHTML = hit.length ? hit.map(fileRow).join('') : '<div class="empty">No matches</div>';
      return;
    }
    const node = (n) => {
      let h = '';
      for (const k of Object.keys(n.kids).sort()) {
        const c = n.kids[k], open = state.open.has(c.path);
        h += `<div class="tr-folder${open ? ' open' : ''}" data-action="toggle-folder" data-path="${esc(c.path)}">${ic('chev', 'chev')}${ic('folder')}<span>${esc(k)}</span><button class="iconbtn del" data-action="del-folder" data-path="${esc(c.path)}" title="Delete folder" style="width:24px;height:24px">${ic('trash')}</button></div>`;
        if (open) h += `<div class="tr-kids">${node(c)}</div>`;
      }
      return h + n.files.map(fileRow).join('');
    };
    box.innerHTML = node(buildTree(state.files));
  }
  function fileRow(f) {
    const [icon, color] = ftype(f.path);
    return `<div class="tr-file" data-action="open-file" data-path="${esc(f.path)}" style="--c:${color}"><span class="fi">${ic(icon)}</span><span>${esc(state.filter ? f.path : baseName(f.path))}</span><em>${kb(f.size)}</em></div>`;
  }
  function openWs() { $('#app').classList.add('ws-open'); closeSide(); refreshWs(); }
  function closeWs(silent) {
    $('#app').classList.remove('ws-open');
    if (!silent) showList();
  }
  function showList() { $('#wsList').hidden = false; $('#wsPreview').hidden = true; OS.viewer.cleanup(); state.preview = null; }
  async function openFile(path) {
    const rec = await OS.store.get(path);
    if (!rec) return toast('File no longer exists: ' + path);
    openWs();
    state.preview = path;
    $('#wsList').hidden = true;
    $('#wsPreview').hidden = false;
    $('#pvName').textContent = baseName(path);
    $('#pvMeta').textContent = `${dirName(path) || 'workspace'} · ${kb(rec.size)}`;
    const acts = $('#pvActions');
    acts.innerHTML = '';
    const add = (label, icon, fn, cls = '') => { const b = document.createElement('button'); b.className = 'btn ghost sm ' + cls; b.innerHTML = ic(icon) + `<span class="hide-sm">${label}</span>`; b.title = label; b.onclick = fn; acts.appendChild(b); };
    add('Download', 'download', () => download(path));
    add('Edit with AI', 'pencil', () => { if (state.busy) return; closeWs(); const i = $('#input'); i.value = `Edit ${path}: `; autosize(); i.focus(); });
    add('Delete', 'trash', async () => { if (!confirm('Delete ' + path + '?')) return; await OS.store.remove(path); showList(); refreshWs(); }, 'danger');
    const res = await OS.viewer.render(rec, $('#pvBody'));
    (res.extra || []).forEach((x) => add(x.label, x.icon, x.run));
  }

  /* ---------------- settings modal ---------------- */
  const ORIGIN = location.origin && location.origin !== 'null' ? location.origin : 'https://YOUR-NAME.github.io';
  const cmdBlock = (t) => `<div class="cmd"><code>${esc(t)}</code><button data-copy="${esc(t)}" title="Copy">${ic('copy')}</button></div>`;
  let settingsTab = 'connection';
  function openSettings(tab) {
    if (tab) settingsTab = tab;
    const m = $('#modal');
    m.hidden = false;
    renderSettings();
  }
  function closeModal() { $('#modal').hidden = true; }
  const getPath = (k) => k.split('.').reduce((o, p) => (o ? o[p] : undefined), S);
  const setPath = (k, v) => { const ps = k.split('.'); let o = S; while (ps.length > 1) o = o[ps.shift()]; o[ps[0]] = v; };
  const sw = (key, title, sub) => `<label class="switch"><div><b>${title}</b><small>${sub}</small></div><input type="checkbox" data-s="${key}" ${getPath(key) ? 'checked' : ''}></label>`;
  const inp = (key, label, type = 'text', extra = '', hint = '') => `<div class="field"><label>${label}</label><input type="${type}" data-s="${key}" value="${esc(getPath(key) ?? '')}" ${extra}>${hint ? `<small>${hint}</small>` : ''}</div>`;
  const modelOptions = (sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + state.models.map((x) => `<option value="${esc(x.name)}"${x.name === sel ? ' selected' : ''}>${esc(x.name)} · ${(x.size / 1e9).toFixed(1)} GB</option>`).join('');

  function tabBody(t) {
    if (t === 'connection') {
      const mixed = OS.ollama.isMixedContent(S.baseUrl);
      return `
      ${inp('baseUrl', 'Ollama URL', 'url', 'placeholder="http://localhost:11434" autocapitalize="off" spellcheck="false"', 'Where your Ollama server lives. Everything runs in your browser and talks straight to this address.')}
      ${mixed ? `<div class="note" style="border-color:rgba(251,191,36,.4)"><b>Heads up:</b> this site is served over HTTPS, so browsers block plain <code>http://</code> addresses other than localhost. Use an HTTPS tunnel URL (see “Using it on your phone”).</div>` : ''}
      <div class="inline"><button class="btn primary sm" data-action="test-conn">Test connection</button><span id="connStatus" class="statusline"></span></div>
      <div class="field"><label>Model</label><select data-s="model" id="setModel">${modelOptions(S.model) || '<option value="">(none found)</option>'}</select><small id="capsLine" class="muted"></small></div>
      <div class="note"><b>Allow this website to talk to Ollama.</b> Browsers only let a page call Ollama if Ollama lists the page's origin. Your origin is <b>${esc(ORIGIN)}</b>. Set it once, then restart Ollama:</div>
      <div class="cmdlabel">Quick test (terminal)</div>${cmdBlock(`OLLAMA_ORIGINS="${ORIGIN}" ollama serve`)}
      <div class="cmdlabel">macOS (Ollama app)</div>${cmdBlock(`launchctl setenv OLLAMA_ORIGINS "${ORIGIN}"`)}
      <div class="cmdlabel">Linux (systemd) — add under [Service] via <code>sudo systemctl edit ollama</code></div>${cmdBlock(`Environment="OLLAMA_ORIGINS=${ORIGIN}"`)}
      <div class="cmdlabel">Windows (PowerShell, then restart Ollama)</div>${cmdBlock(`setx OLLAMA_ORIGINS "${ORIGIN}"`)}
      <div class="note"><b>Using it on your phone.</b> A phone can't reach <code>localhost</code> on your computer, and an HTTPS page can't call a plain <code>http://192.168…</code> address. Expose Ollama through an HTTPS tunnel (for example Tailscale Funnel or a Cloudflare Tunnel), paste that https URL above, and add the same origin to <code>OLLAMA_ORIGINS</code>.</div>`;
    }
    if (t === 'model') return `
      <div class="row2">${inp('temperature', 'Temperature', 'number', 'step="0.05" min="0" max="2"', 'Lower = more precise and consistent (0.2–0.5 recommended for files).')}
      <div class="field"><label>Context window (tokens)</label><select data-s="numCtx">${[4096, 8192, 16384, 32768, 65536, 131072].map((n) => `<option value="${n}"${+S.numCtx === n ? ' selected' : ''}>${n.toLocaleString()}</option>`).join('')}</select><small>Bigger lets the agent hold more files in mind but uses more RAM.</small></div></div>
      <div class="row2">${inp('maxSteps', 'Max agent steps per request', 'number', 'min="1" max="80"')}${inp('numPredict', 'Max tokens per reply (-1 = unlimited)', 'number')}</div>
      <div class="row2"><div class="field"><label>Tool calling</label><select data-s="toolMode"><option value="auto"${S.toolMode === 'auto' ? ' selected' : ''}>Auto (native, falls back to text)</option><option value="native"${S.toolMode === 'native' ? ' selected' : ''}>Native only</option><option value="prompt"${S.toolMode === 'prompt' ? ' selected' : ''}>Text mode (works with any model)</option></select><small>Text mode teaches the model a &lt;tool_call&gt; format, so models without native tool support still work.</small></div>${inp('keepAlive', 'Keep model loaded', 'text', '', 'e.g. 30m, 1h, -1')}</div>
      ${sw('think', 'Show reasoning', 'For thinking-capable models: stream their reasoning in a collapsible block.')}
      <div class="note"><b>Choosing a model.</b> Any model you've pulled with <code>ollama pull</code> works. Models tagged <b>tools</b> on ollama.com use native tool calling; others run in text mode automatically. Bigger models (14B+) produce noticeably better documents, spreadsheets and code. What a model will or won't do is decided by the model itself — this app adds no filters on top.</div>`;
    if (t === 'agent') return `
      <div class="field"><label>Default mode</label><select data-s="persona">${Object.entries(OS.agent.PERSONAS).map(([k, v]) => `<option value="${k}"${S.persona === k ? ' selected' : ''}>${v.name}</option>`).join('')}</select><small>Tunes the agent's focus: Writer, Analyst, Developer or Designer.</small></div>
      ${sw('agentMode', 'Agent tools', 'Let the model call tools to create, inspect and edit real files. Turn off for plain chat.')}
      ${sw('selfReview', 'Self-review pass', 'After building, a second pass re-opens every file against your request and fixes problems.')}
      <div class="field"><label>Reviewer model (optional)</label><select data-s="reviewModel">${modelOptions(S.reviewModel, 'Same as main model')}</select><small>Use a larger model here to double-check the work of a faster one.</small></div>
      <div class="field"><label>Your standing instructions</label><textarea data-s="systemExtra" placeholder="e.g. Always write in a direct, no-fluff style. Use USD. My company is …">${esc(S.systemExtra)}</textarea><small>Added to the system prompt on every request. This is where you set tone, defaults and house rules.</small></div>
      <details><summary class="muted" style="cursor:pointer;font-size:13px">View the built-in agent prompt</summary><pre class="code wrap" style="background:var(--bg2);border-radius:12px;margin-top:8px;max-height:260px">${esc(OS.agent.BASE_PROMPT)}</pre></details>`;
    if (t === 'images') return `
      <div class="note">The agent always can make <b>SVG graphics</b> and <b>charts</b>. To also generate AI images, connect an image backend.</div>
      <div class="field"><label>Image backend</label><select data-s="image.backend"><option value="none"${S.image.backend === 'none' ? ' selected' : ''}>None</option><option value="openai"${S.image.backend === 'openai' ? ' selected' : ''}>OpenAI-compatible (/v1/images/generations)</option><option value="a1111"${S.image.backend === 'a1111' ? ' selected' : ''}>Automatic1111 / Forge (/sdapi/v1/txt2img)</option></select><small>The backend must also allow this site's origin (CORS). Ollama's own image-generation support, where available, uses the OpenAI-compatible endpoint.</small></div>
      ${inp('image.url', 'Backend URL', 'url', 'autocapitalize="off"')}
      <div class="row2">${inp('image.model', 'Model name (OpenAI-compatible)', 'text')}${inp('image.key', 'API key (optional)', 'password', 'autocomplete="off"')}</div>`;
    return `
      <div class="field"><label>Appearance</label><select data-s="theme"><option value="dark"${S.theme === 'dark' ? ' selected' : ''}>Dark</option><option value="light"${S.theme === 'light' ? ' selected' : ''}>Light</option></select></div>
      <div class="inline"><button class="btn ghost sm" data-action="export-ws">${ic('download')}Export workspace (ZIP)</button><button class="btn ghost sm" data-action="import-ws">${ic('upload')}Import ZIP into workspace</button><button class="btn ghost sm" data-action="export-chats">${ic('download')}Export chats (JSON)</button></div>
      <div class="inline"><button class="btn danger sm" data-action="clear-ws">Clear workspace files</button><button class="btn danger sm" data-action="clear-chats">Delete all chats</button><button class="btn danger sm" data-action="reset-settings">Reset settings</button></div>
      <div class="note">Everything is stored locally in your browser (IndexedDB + localStorage). Nothing is sent anywhere except to the Ollama and image servers you configure. Clearing browser data erases it — export a ZIP first.</div>
      <input type="file" id="importZip" accept=".zip" hidden>`;
  }
  function renderSettings() {
    const tabs = [['connection', 'Connection'], ['model', 'Model'], ['agent', 'Agent'], ['images', 'Images'], ['general', 'General']];
    $('#modal').innerHTML = `<div class="dialog" role="dialog" aria-label="Settings"><div class="dhead"><h3>Settings</h3><button class="iconbtn" data-action="close-modal">${ic('x')}</button></div><div class="dtabs">${tabs.map(([k, l]) => `<button class="dtab${k === settingsTab ? ' on' : ''}" data-action="stab" data-t="${k}">${l}</button>`).join('')}</div><div class="dbody">${tabBody(settingsTab)}</div></div>`;
    if (settingsTab === 'connection') showCaps();
  }
  async function showCaps() {
    const el = $('#capsLine');
    if (!el || !S.model) return;
    const c = await client.show(S.model);
    if (!$('#capsLine')) return;
    const bits = [];
    if (c.caps) { bits.push(c.tools ? '✓ native tools' : 'text-mode tools'); if (c.vision) bits.push('vision'); if (c.thinking) bits.push('thinking'); if (c.contextLength) bits.push((c.contextLength / 1000) + 'k max context'); }
    el.textContent = bits.join(' · ');
  }
  async function testConn() {
    const st = $('#connStatus');
    if (st) { st.className = 'statusline'; st.innerHTML = '<span class="spin"></span> Connecting…'; }
    client.showCache = {};
    try {
      const v = await client.version();
      await refreshModels(true);
      if (st) { st.className = 'statusline ok'; st.textContent = `Connected · Ollama ${v} · ${state.models.length} model(s)`; }
      const sel = $('#setModel');
      if (sel) sel.innerHTML = modelOptions(S.model) || '<option value="">(none found)</option>';
      showCaps();
    } catch (e) {
      setConn('bad', 'Ollama not reachable');
      if (st) { st.className = 'statusline bad'; st.textContent = e.message; }
    }
  }
  function onSettingInput(el) {
    const k = el.dataset.s;
    let v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? parseFloat(el.value) : el.value;
    if (el.type === 'number' && isNaN(v)) return;
    if (k === 'numCtx') v = parseInt(v, 10);
    setPath(k, v);
    saveSettings();
    if (k === 'theme') applyTheme();
    if (k === 'model') { renderModelSel(); updateBadge(); showCaps(); }
    if (['toolMode', 'agentMode'].includes(k)) { updateBadge(); syncToggles(); }
    if (['persona', 'selfReview', 'think'].includes(k)) syncToggles();
    if (k === 'baseUrl') { clearTimeout(onSettingInput.t); onSettingInput.t = setTimeout(() => { client.showCache = {}; refreshModels(true); }, 700); }
  }
  function applyTheme() {
    document.documentElement.dataset.theme = S.theme;
    const m = $('meta[name=theme-color]');
    if (m) m.content = S.theme === 'light' ? '#f5f6fb' : '#07080d';
  }
  function syncToggles() {
    $('#tgAgent').checked = !!S.agentMode;
    $('#tgReview').checked = !!S.selfReview;
    $('#tgThink').checked = !!S.think;
    const p = $('#personaSel');
    if (!p.options.length) p.innerHTML = Object.entries(OS.agent.PERSONAS).map(([k, v]) => `<option value="${k}">${v.name}</option>`).join('');
    p.value = S.persona;
  }

  /* ---------------- misc UI ---------------- */
  function closeSide() { $('#app').classList.remove('side-open'); }
  function autosize() { const i = $('#input'); i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 220) + 'px'; }

  async function exportChats() {
    const blob = new Blob([JSON.stringify(await OS.store.chats(), null, 1)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'ollama-studio-chats.json'; a.click();
  }
  async function importZip(file) {
    const JSZip = await OS.libs.load('jszip');
    const z = await JSZip.loadAsync(await file.arrayBuffer());
    let n = 0;
    for (const name of Object.keys(z.files)) { if (z.files[name].dir) continue; await OS.store.put(name, await z.file(name).async('blob')); n++; }
    refreshWs();
    toast(`Imported ${n} files`);
  }

  /* ---------------- event wiring ---------------- */
  document.addEventListener('click', async (e) => {
    const cp = e.target.closest('[data-copy]');
    if (cp) return copyText(cp.dataset.copy);
    const t = e.target.closest('[data-action]');
    if (!t) { if (e.target.id === 'modal') closeModal(); return; }
    const a = t.dataset.action, d = t.dataset;
    switch (a) {
      case 'open-chat': openChat(d.id); break;
      case 'del-chat': e.stopPropagation(); if (confirm('Delete this chat?')) { await OS.store.deleteChat(d.id); state.chats = await OS.store.chats(); if (state.chat.id === d.id) newChat(); else renderSidebar(); } break;
      case 'toggle-tool': case 'toggle-group': {
        const b = state.chat.ui.flatMap((m) => m.blocks || []).find((x) => x.id === d.id);
        if (b) {
          if (a === 'toggle-tool') b.open = !b.open; else b.groupOpen = !b.groupOpen;
          const i = state.chat.ui.length - 1, mi = state.chat.ui.findIndex((m) => (m.blocks || []).includes(b));
          const el = $(`.msg[data-i="${mi}"] .body`);
          if (el) el.innerHTML = assistantHTML(state.chat.ui[mi], state.busy && mi === i);
        }
        break;
      }
      case 'open-file': openFile(d.path); break;
      case 'download': download(d.path); break;
      case 'copy-code': { const pre = t.closest('.codeblock').querySelector('pre'); copyText(pre.textContent); break; }
      case 'copy-msg': { const m = state.chat.ui[+t.closest('.msg').dataset.i]; copyText(m.blocks.filter((b) => b.type === 'text').map((b) => cleanText(b.text)).join('\n\n') || (m.deliver && m.deliver.summary) || ''); break; }
      case 'retry': retry(); break;
      case 'open-settings': openSettings(d.tab); break;
      case 'close-modal': closeModal(); break;
      case 'stab': settingsTab = d.t; renderSettings(); break;
      case 'test-conn': testConn(); break;
      case 'suggest': { const i = $('#input'); i.value = SUGGEST[+d.i].p; autosize(); i.focus(); break; }
      case 'rm-att': state.atts.splice(+d.i, 1); renderAtts(); break;
      case 'toggle-folder': if (state.open.has(d.path)) state.open.delete(d.path); else state.open.add(d.path); renderTree(); break;
      case 'del-folder': e.stopPropagation(); if (confirm('Delete folder ' + d.path + ' and everything in it?')) { await OS.store.removeTree(d.path); refreshWs(); } break;
      case 'export-ws': downloadAll(); break;
      case 'import-ws': $('#importZip').click(); break;
      case 'export-chats': exportChats(); break;
      case 'clear-ws': if (confirm('Delete ALL workspace files?')) { await OS.store.clear(); refreshWs(); toast('Workspace cleared'); } break;
      case 'clear-chats': if (confirm('Delete ALL chats?')) { for (const c of await OS.store.chats()) await OS.store.deleteChat(c.id); state.chats = []; closeModal(); newChat(); } break;
      case 'reset-settings': if (confirm('Reset all settings?')) { localStorage.removeItem('os.settings'); S = loadSettings(); applyTheme(); renderSettings(); syncToggles(); refreshModels(true); } break;
    }
  });
  document.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.s) onSettingInput(e.target); });
  document.addEventListener('change', (e) => {
    if (e.target.dataset && e.target.dataset.s) onSettingInput(e.target);
    if (e.target.id === 'importZip' && e.target.files[0]) importZip(e.target.files[0]);
  });

  $('#newChat').onclick = newChat;
  $('#menuBtn').onclick = () => $('#app').classList.add('side-open');
  $('#backdrop').onclick = closeSide;
  $('#openSettings').onclick = () => openSettings('connection');
  $('#connPill').onclick = () => openSettings('connection');
  $('#wsBtn').onclick = () => ($('#app').classList.contains('ws-open') ? closeWs() : openWs());
  $('#wsClose').onclick = () => closeWs();
  $('#pvBack').onclick = showList;
  $('#wsZip').onclick = downloadAll;
  $('#wsUpload').onclick = () => { $('#fileIn').dataset.mode = 'ws'; $('#fileIn').click(); };
  $('#wsSearch').oninput = (e) => { state.filter = e.target.value; renderTree(); };
  $('#attachBtn').onclick = () => { $('#fileIn').dataset.mode = 'att'; $('#fileIn').click(); };
  $('#fileIn').onchange = (e) => { const f = [...e.target.files]; const att = e.target.dataset.mode !== 'ws'; e.target.value = ''; if (f.length) ingest(f, att); };
  $('#modelSel').onchange = (e) => { S.model = e.target.value; saveSettings(); updateBadge(); };
  $('#personaSel').onchange = (e) => { S.persona = e.target.value; saveSettings(); };
  $('#tgAgent').onchange = (e) => { S.agentMode = e.target.checked; saveSettings(); updateBadge(); };
  $('#tgReview').onchange = (e) => { S.selfReview = e.target.checked; saveSettings(); };
  $('#tgThink').onchange = (e) => { S.think = e.target.checked; saveSettings(); };
  $('#sendBtn').onclick = () => (state.busy ? stop() : doSend());
  function doSend() { const i = $('#input'); const v = i.value; i.value = ''; autosize(); send(v); }
  $('#input').addEventListener('input', autosize);
  $('#input').addEventListener('keydown', (e) => {
    const touch = matchMedia('(pointer:coarse)').matches;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); if (!state.busy) doSend(); }
  });
  $('#input').addEventListener('paste', (e) => { const fs = [...(e.clipboardData ? e.clipboardData.files : [])]; if (fs.length) { e.preventDefault(); ingest(fs, true); } });
  let dragN = 0;
  addEventListener('dragenter', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragN++; document.body.classList.add('dragging'); } });
  addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) document.body.classList.remove('dragging'); });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); dragN = 0; document.body.classList.remove('dragging'); if (e.dataTransfer.files.length) ingest([...e.dataTransfer.files], true); });
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { if (!$('#modal').hidden) closeModal(); else if ($('#app').classList.contains('side-open')) closeSide(); }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); newChat(); }
  });
  OS.store.onChange(() => refreshWs());

  /* ---------------- boot ---------------- */
  async function boot() {
    applyTheme();
    syncToggles();
    setBusy(false);
    renderModelSel();
    try {
      state.chats = await OS.store.chats();
      const last = localStorage.getItem('os.last');
      const c = last && state.chats.find((x) => x.id === last);
      if (c) { c.ui.forEach((m) => { if (m.role === 'assistant' && !m.done) { m.done = true; m.error = 'Interrupted (page was closed).'; } }); state.chat = c; }
    } catch (e) { console.warn(e); }
    if (!state.chat) state.chat = { id: uid(), title: 'New chat', created: Date.now(), updated: Date.now(), messages: [], ui: [] };
    renderAll();
    refreshWs();
    refreshModels(true).then(() => { if (!state.chat.ui.length) renderThread(); });
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  boot();
  window.OSApp = { state, send, openFile, openSettings, get settings() { return S; } };
})();
