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
    v: 3, baseUrl: 'http://localhost:11434', model: '', temperature: 0.4, numCtx: 16384, numPredict: 8192, maxSteps: 24,
    quickMode: true, depth: '', autoResearch: true, smartTools: true, warmup: true, parallel: 1, stallSec: 120,
    toolMode: 'auto', think: false, selfReview: true, agentMode: true, reviewModel: '', systemExtra: '', persona: 'auto',
    keepAlive: '30m', theme: 'dark', image: { backend: 'none', url: 'http://localhost:7860', model: '', key: '' },
    memoryOn: true, memoryAgentWrite: true, webAccess: true, webProxy: false, subAgents: true, subMaxSteps: 10,
  };
  function loadSettings() {
    try {
      const j = JSON.parse(localStorage.getItem('os.settings') || '{}');
      const o = { ...DEFAULTS, ...j, image: { ...DEFAULTS.image, ...(j.image || {}) } };
      if (!String(o.baseUrl || '').trim()) o.baseUrl = DEFAULTS.baseUrl;
      // v3: an unlimited reply length let a runaway model write for hours. Cap it unless the user chose a number.
      if ((j.v || 0) < 3) { if (!(j.numPredict > 0)) o.numPredict = DEFAULTS.numPredict; o.v = 3; }
      return o;
    } catch (e) { return JSON.parse(JSON.stringify(DEFAULTS)); }
  }
  let S = loadSettings();
  const saveSettings = () => { try { localStorage.setItem('os.settings', JSON.stringify(S)); } catch (e) {} };
  const client = new OS.ollama.Client(() => S);

  const state = { chat: null, chats: [], models: [], unread: new Set(), conn: 'unknown', diag: null, pulls: new Map(), atts: [], files: [], open: new Set(['outputs', 'uploads']), preview: null, caps: {}, filter: '', chatFilter: '', mem: [], editingChat: null };

  /* Every chat can run on its own, in the background. runs: chatId -> { chat, msg, ac, queue, deleted }.
     state.busy is "is the chat I'm looking at running?"; anyBusy() is "is anything running?". */
  const runs = new Map();
  const isRunning = (c) => !!(c && runs.has(c.id));
  const anyBusy = () => { for (const r of runs.values()) if (!r.starting) return true; return false; };
  const viewRun = () => (state.chat ? runs.get(state.chat.id) || null : null);
  Object.defineProperty(state, 'busy', { get: () => isRunning(state.chat) });

  /* ---------------- helpers ---------------- */
  function toast(text, ms = 3600, action) {
    const t = document.createElement('div');
    t.className = 'toast';
    const sp = document.createElement('span');
    sp.textContent = text;
    t.appendChild(sp);
    if (action) { const b = document.createElement('button'); b.className = 'toastbtn'; b.textContent = action.label; b.onclick = () => { t.remove(); action.run(); }; t.appendChild(b); }
    $('#toasts').appendChild(t);
    setTimeout(() => t.remove(), ms);
  }
  /* Catch stray errors so nothing fails silently — and keep a log the user can copy for support. */
  const errLog = [];
  let lastErrToast = 0;
  function logErr(kind, e) {
    const m = String((e && (e.stack || e.message)) || e || '').slice(0, 400);
    if (/ResizeObserver|AbortError|Script error|The user aborted|Load failed|NetworkError when attempting/i.test(m)) return;
    errLog.push({ t: new Date().toISOString(), kind, m });
    if (errLog.length > 60) errLog.shift();
    const now = Date.now();
    if (now - lastErrToast > 10000) { lastErrToast = now; toast('Something hiccuped: ' + String((e && e.message) || e).slice(0, 90) + ' — Settings → Data → Copy diagnostics if it keeps happening.', 7000); }
  }
  addEventListener('error', (e) => logErr('error', e.error || e.message));
  addEventListener('unhandledrejection', (e) => logErr('promise', e.reason));
  OS.ui = { icon: ic, toast };

  const FT = { docx: ['doc', '#60a5fa', 'Word'], pdf: ['doc', '#f87171', 'PDF'], txt: ['doc', '#94a3b8', 'Text'], md: ['doc', '#94a3b8', 'Markdown'], html: ['code', '#fb923c', 'HTML'], xlsx: ['table', '#34d399', 'Excel'], csv: ['table', '#34d399', 'CSV'], pptx: ['slides', '#fb923c', 'PowerPoint'], zip: ['zip', '#a78bfa', 'ZIP'], png: ['image', '#f472b6', 'Image'], jpg: ['image', '#f472b6', 'Image'], jpeg: ['image', '#f472b6', 'Image'], webp: ['image', '#f472b6', 'Image'], gif: ['image', '#f472b6', 'Image'], svg: ['image', '#f472b6', 'SVG'], mp4: ['video', '#f472b6', 'Video'], webm: ['video', '#f472b6', 'Video'], mp3: ['file', '#94a3b8', 'Audio'], wav: ['file', '#94a3b8', 'Audio'] };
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
  const pillText = (d) => ({ origin: 'Allow this website', down: 'Ollama not found', mixed: 'Fix the URL', http: 'Check the URL', badurl: 'Fix the URL' })[d && d.kind] || 'Not connected';
  function setConn(kind, text) {
    state.conn = kind;
    const el = $('#connPill');
    el.className = 'conn ' + (kind === 'ok' ? 'ok' : kind === 'warn' ? 'warn' : kind === 'bad' ? 'bad' : '');
    $('span', el).textContent = text;
  }
  const wizCtx = () => ({ diag: state.diag, env: OS.setup.env(), models: state.models.map((m) => m.name), pulls: state.pulls });
  /* Re-render every visible setup wizard (hero + settings) — only touches the DOM when something changed. */
  function renderWizards() {
    const hosts = $$('.wizhost');
    if (!hosts.length) return;
    const html = OS.setup.wizardHTML(wizCtx());
    hosts.forEach((h) => {
      if (h._h === html) return;
      const pn = $('#pullName', h), v = pn && pn.value, foc = pn && document.activeElement === pn;
      h.innerHTML = html; h._h = html;
      if (v) { const n = $('#pullName', h); if (n) { n.value = v; if (foc) n.focus(); } }
    });
  }
  async function refreshModels() {
    try {
      const ms = await client.tags();
      state.models = ms;
      if (!S.model || !ms.find((m) => m.name === S.model)) { S.model = ms.length ? ms[0].name : ''; saveSettings(); }
      if (!state.diag || state.diag.kind !== 'ok') state.diag = { kind: 'ok', url: client.base() };
      setConn('ok', ms.length ? `Ollama · ${ms.length} model${ms.length > 1 ? 's' : ''}` : 'Ollama · no models yet');
      renderModelSel();
      updateBadge();
      warmModel();
      return true;
    } catch (e) {
      state.models = [];
      setConn('bad', 'Ollama not reachable');
      renderModelSel();
      if (!connBusy) checkConn();
      return false;
    }
  }
  /* The one place that works out whether (and why not) Ollama is reachable. Concurrent calls share one probe. */
  let connBusy = null, watchT = 0;
  function checkConn() {
    if (anyBusy()) return Promise.resolve(state.conn === 'ok');
    if (connBusy) return connBusy;
    connBusy = (async () => {
      const prev = state.conn;
      let d;
      try { d = await OS.setup.probe(S.baseUrl); } catch (e) { d = { kind: 'down', url: S.baseUrl }; }
      state.diag = d;
      if (d.switched) { S.baseUrl = d.url; saveSettings(); toast('Connected using ' + d.url); const f = $('input[data-s=baseUrl]'); if (f) f.value = d.url; }
      if (d.kind === 'ok') await refreshModels();
      else { state.models = []; setConn(d.kind === 'origin' ? 'warn' : 'bad', pillText(d)); renderModelSel(); updateBadge(); }
      renderWizards();
      if (prev !== state.conn) {
        if (state.chat && !state.chat.ui.length) renderThread();
        if (state.conn === 'ok' && prev !== 'unknown') toast('Connected to Ollama ✓');
      }
      manageWatch();
      return d.kind === 'ok';
    })().finally(() => { connBusy = null; });
    return connBusy;
  }
  /* While disconnected, quietly re-check every few seconds so the page notices the moment you fix it. */
  function manageWatch() {
    if (watchT) return;
    let n = 0;
    // Disconnected: re-check every ~2.5s. Connected: quietly verify every ~15s so a closed Ollama is noticed.
    watchT = setInterval(() => {
      if (document.hidden || anyBusy()) return;
      n++;
      if (state.conn !== 'ok') checkConn();
      else if (n % 6 === 0) refreshModels();
    }, 2500);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) checkConn(); });
  addEventListener('focus', () => checkConn());

  /* ---- model downloads ---- */
  const fmtB = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(0) + ' MB' : Math.round(n / 1e3) + ' KB');
  function updatePullUI(name) {
    const rec = state.pulls.get(name);
    $$('.pbar').filter((e) => e.dataset.pm === name).forEach((e) => { const i = $('i', e); if (i && rec) i.style.width = Math.max(3, rec.pct || 0) + '%'; });
    $$('.ptxt').filter((e) => e.dataset.pt === name).forEach((e) => { if (rec) e.textContent = rec.text; });
  }
  async function pullModel(name) {
    name = String(name || '').trim();
    if (!name) return toast('Type a model name first');
    if (state.pulls.has(name)) return;
    if (state.conn !== 'ok') return toast('Connect to Ollama first (step 1–2).');
    const ac = new AbortController();
    const layers = {};
    const rec = { pct: 0, text: 'Starting…', ac };
    state.pulls.set(name, rec);
    renderWizards(); rerenderSettingsBody();
    try {
      await client.pull(name, (p) => {
        if (p.digest && p.total) layers[p.digest] = { t: p.total, c: p.completed || 0 };
        const L = Object.values(layers), tot = L.reduce((a, x) => a + x.t, 0), done = L.reduce((a, x) => a + x.c, 0);
        if (tot) { rec.pct = Math.min(99, Math.round((done / tot) * 100)); rec.text = `Downloading ${fmtB(done)} of ${fmtB(tot)} · ${rec.pct}%`; }
        else rec.text = /manifest/.test(p.status || '') ? 'Preparing…' : /verif/.test(p.status || '') ? 'Verifying…' : /writing/.test(p.status || '') ? 'Finishing…' : p.status || '…';
        updatePullUI(name);
      }, ac.signal);
      toast(name + ' is ready ✓', 5000);
    } catch (e) {
      if (e && e.name === 'AbortError') toast('Download cancelled');
      else toast(/not found|does not exist|manifest/i.test(String(e.message)) ? `"${name}" wasn't found in the Ollama library. Check the spelling at ollama.com.` : 'Download failed: ' + OS.ollama.friendly(e, name), 8000);
    } finally {
      state.pulls.delete(name);
      await refreshModels();
      if (!S.model && state.models.length) { S.model = state.models[0].name; saveSettings(); }
      renderWizards(); rerenderSettingsBody();
      if (state.chat && !state.chat.ui.length) renderThread();
    }
  }
  async function deleteModel(name) {
    if (!confirm(`Delete the model "${name}" from this computer? You can download it again later.`)) return;
    try { await client.del(name); toast('Deleted ' + name); } catch (e) { toast('Could not delete: ' + e.message, 6000); }
    await refreshModels(); renderWizards(); rerenderSettingsBody();
  }
  function renderModelSel() {
    const sel = $('#modelSel');
    const list = state.models.length ? state.models.map((m) => m.name) : S.model ? [S.model] : [];
    sel.innerHTML = list.length ? list.map((n) => `<option value="${esc(n)}"${n === S.model ? ' selected' : ''}>${esc(n)}</option>`).join('') : '<option value="">No model</option>';
  }
  /* Load the model into memory in the background so the first request doesn't pay for it. */
  function warmModel() {
    if (S.warmup === false || state.conn !== 'ok' || !S.model || !state.models.some((m) => m.name === S.model)) return;
    client.warm(S.model, S.numCtx || 16384, S.keepAlive).catch(() => {});
  }
  async function updateBadge() {
    const b = $('#modeBadge');
    if (!S.model || state.conn !== 'ok') { b.textContent = ''; return; }
    const caps = await client.show(S.model);
    state.caps = caps;
    const text = S.toolMode !== 'native' || caps.tools === false;
    b.textContent = !S.agentMode ? 'chat only' : text ? 'streaming' : 'native tools';
    b.className = 'badge' + (!text && S.agentMode ? ' good' : '');
    b.title = text ? 'Everything streams as it is written. Works with any model.' : 'Native Ollama tool calling (nothing streams while a tool call is written)';
  }

  /* ---------------- chats ---------------- */
  const blankChat = () => ({ id: uid(), title: 'New chat', created: Date.now(), updated: Date.now(), messages: [], ui: [] });
  function newChat() {
    const c = state.chat;
    if (!(c && !c.ui.length && !c.messages.length)) state.chat = blankChat(); // a running chat keeps going in the background
    renderAll();
    syncBusyUI();
    closeSide();
    $('#input').focus();
  }
  async function openChat(id) {
    const live = runs.get(id); // a chat that is still working: show the live object, never a stale saved copy
    const c = live ? live.chat : await OS.store.getChat(id);
    if (!c) return;
    if (!live) c.ui.forEach((m) => { if (m.role === 'assistant' && !m.done) { m.done = true; m.error = m.error || 'Interrupted (page was closed).'; } });
    state.chat = c;
    state.unread.delete(id);
    renderAll();
    syncBusyUI();
    closeSide();
  }
  /* Quiet save (used by autosave during long runs): no sidebar re-render. */
  async function saveNow(chat = state.chat) {
    const c = chat;
    if (!c || !c.ui.length) return true;
    const r = runs.get(c.id);
    if (r && r.deleted) return true;
    c.updated = Date.now();
    try { await OS.store.saveChat(JSON.parse(JSON.stringify(c))); return true; } catch (e) { logErr('save', e); return false; }
  }
  async function persist(chat = state.chat) {
    const c = chat;
    if (!c || !c.ui.length) return;
    const ok = await saveNow(c);
    if (!ok) toast('Could not save this chat to your browser storage (full or blocked?). Export a backup in Settings → Data.', 9000);
    try { state.chats = await OS.store.chats(); } catch (e) {}
    renderSidebar();
    if (state.chat === c) { try { localStorage.setItem('os.last', c.id); } catch (e) {} }
    try { if (!localStorage.getItem('os.persist')) OS.store.persist().then((g) => { try { localStorage.setItem('os.persist', g ? '1' : '0'); } catch (e) {} }); } catch (e) {}
  }
  function chatMatches(c, q) {
    if (!q) return true;
    q = q.toLowerCase();
    if (String(c.title).toLowerCase().includes(q)) return true;
    return (c.ui || []).some((m) => (m.text && String(m.text).toLowerCase().includes(q)) || (m.blocks && m.blocks.some((b) => b.type === 'text' && String(b.text).toLowerCase().includes(q))));
  }
  /* Saved chats, with live (running / on screen) chats swapped in so a brand-new running chat is listed immediately. */
  function sidebarChats() {
    const by = new Map(state.chats.map((c) => [c.id, c]));
    for (const r of runs.values()) by.set(r.chat.id, r.chat);
    if (state.chat && state.chat.ui.length) by.set(state.chat.id, state.chat);
    return [...by.values()].sort((a, b) => b.updated - a.updated);
  }
  function renderSidebar() {
    const list = $('#chatList');
    const q = state.chatFilter.trim();
    const items = sidebarChats().filter((c) => chatMatches(c, q));
    list.innerHTML = items.length
      ? items.map((c) => {
        const on = state.chat && c.id === state.chat.id ? ' on' : '';
        if (state.editingChat === c.id) return `<div class="citem editing${on}"><input class="ren" data-id="${c.id}" value="${esc(c.title)}" maxlength="80" aria-label="Chat title"></div>`;
        const pip = runs.has(c.id) ? '<i class="runpip" title="Working in the background"></i>' : state.unread.has(c.id) ? '<i class="unreadpip" title="Finished while you were away"></i>' : '';
        return `<div class="citem${on}" data-action="open-chat" data-id="${c.id}">${pip}<span>${esc(c.title)}</span><button class="del" data-action="rename-chat" data-id="${c.id}" title="Rename">${ic('pencil')}</button><button class="del" data-action="del-chat" data-id="${c.id}" title="Delete">${ic('trash')}</button></div>`;
      }).join('')
      : `<div class="muted" style="padding:10px;font-size:13px">${q ? 'No chats match “' + esc(q) + '”' : 'No chats yet'}</div>`;
    $('#chatTitle').textContent = state.chat ? state.chat.title : 'New chat';
    $('#clearChats').hidden = !sidebarChats().length;
    const inp = $('.ren', list);
    if (inp) { inp.focus(); inp.select(); }
  }
  async function commitRename(id, value) {
    state.editingChat = null;
    const v = String(value || '').trim();
    if (v) {
      await OS.store.renameChat(id, v);
      const live = runs.get(id);
      if (live) { live.chat.title = v; live.chat.renamed = true; }
      if (state.chat && state.chat.id === id) { state.chat.title = v; state.chat.renamed = true; }
    }
    state.chats = await OS.store.chats();
    renderSidebar();
  }
  /* Stop a chat's run (and drop anything queued behind it). */
  function stopRun(r, { deleted = false } = {}) {
    if (!r) return;
    r.queue.length = 0;
    if (deleted) r.deleted = true;
    r.stopped = true;
    try { r.ac.abort(); } catch (e) {}
  }
  async function deleteChat(id) {
    const live = runs.get(id);
    const copy = live ? JSON.parse(JSON.stringify(live.chat)) : await OS.store.getChat(id);
    if (live) stopRun(live, { deleted: true });
    await OS.store.deleteChat(id);
    state.unread.delete(id);
    state.chats = await OS.store.chats();
    if (state.chat && state.chat.id === id) { state.chat = blankChat(); renderAll(); syncBusyUI(); } else renderSidebar();
    if (copy && copy.ui && copy.ui.length) {
      copy.ui.forEach((m) => { if (m.role === 'assistant' && !m.done) { m.done = true; m.stopped = true; } });
      toast('Chat deleted', 9000, { label: 'Undo', run: async () => { await OS.store.saveChat(copy); state.chats = await OS.store.chats(); renderSidebar(); } });
    }
  }
  async function clearAllChats() {
    const all = await OS.store.chats();
    const live = [...runs.values()];
    if (!all.length && !live.length) return toast('There are no saved chats.');
    if (!confirm(`Delete all ${Math.max(all.length, live.length)} chat${all.length > 1 ? 's' : ''}?${live.length ? ' Runs that are still working will be stopped.' : ''} Your files and memory are not touched.`)) return;
    live.forEach((r) => stopRun(r, { deleted: true }));
    await OS.store.clearChats();
    state.chats = [];
    state.unread.clear();
    try { localStorage.removeItem('os.last'); } catch (e) {}
    state.chat = blankChat();
    renderAll(); syncBusyUI();
    toast(`Deleted ${all.length} chat${all.length > 1 ? 's' : ''}`, 12000, { label: 'Undo', run: async () => { await OS.store.putChatsRaw(all); state.chats = await OS.store.chats(); renderSidebar(); } });
  }

  /* ---------------- rendering the thread ---------------- */
  const PH = [['understand', 'Understand'], ['plan', 'Plan'], ['execute', 'Execute'], ['inspect', 'Inspect'], ['improve', 'Improve'], ['deliver', 'Deliver']];
  const TOOL_LABEL = { update_plan: ['list', 'Plan'], create_document: ['doc', 'Create document'], create_spreadsheet: ['table', 'Create spreadsheet'], create_presentation: ['slides', 'Create presentation'], create_archive: ['zip', 'Create archive'], create_code_project: ['code', 'Create code project'], create_image: ['image', 'Create image'], create_chart: ['image', 'Create chart'], write_file: ['file', 'Write file'], read_file: ['eye', 'Read file'], edit_file: ['pencil', 'Edit file'], inspect_file: ['search', 'Inspect file'], organize_files: ['folder', 'Organize files'], search_files: ['search', 'Search files'], convert_file: ['refresh', 'Convert file'], run_javascript: ['code', 'Run JavaScript'], run_python: ['code', 'Run Python'], deliver: ['check', 'Deliver'], create_video: ['video', 'Create video'], create_website: ['site', 'Create website'], web_fetch: ['globe', 'Read web page'], web_search: ['globe', 'Search the web'], memory_save: ['brain', 'Save to memory'], memory_search: ['brain', 'Search memory'], memory_forget: ['brain', 'Forget'], delegate: ['users', 'Sub-agent'] };

  function cleanText(t) {
    return String(t || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').replace(/<file path=[\s\S]*?(<\/file>|$)/g, '').trim();
  }
  const SUGGEST = [
    { i: 'zip', t: 'Business plan package', p: 'Create a complete business plan for a transportation brokerage. Include an executive summary, market analysis, marketing strategy, a 3-year financial projection spreadsheet with formulas, and a 12-month implementation plan. Package everything into a ZIP.' },
    { i: 'slides', t: 'Investor pitch deck', p: 'Build a 10-slide investor pitch deck for an AI-powered freight matching startup: problem, solution, market size, product, business model, traction, competition, go-to-market, financials with a chart, and the ask. Include speaker notes.' },
    { i: 'table', t: 'Financial model', p: 'Create an Excel financial model for a SaaS company with an Assumptions sheet, a 36-month revenue and cost build using live formulas, a Summary sheet with key metrics (MRR, churn, CAC payback, burn, runway) and a chart image of MRR growth.' },
    { i: 'code', t: 'Website as a ZIP', p: 'Build a modern, responsive, single-page landing website for a coffee roastery (HTML, CSS, JavaScript, no frameworks) with a hero, menu, story, testimonials and a contact form. Package it as a ZIP and let me preview it.' },
    { i: 'image', t: 'Brand kit', p: 'Design a brand kit for a fintech app called "Northwind": SVG logo (icon + wordmark, light and dark), a colour palette, and a 4-page PDF brand guideline. Provide everything in one ZIP.' },
    { i: 'video', t: 'Promo video', p: 'Make a 30-second 1080p promo video (MP4) for a specialty coffee roastery: an opening title, three benefit scenes with short bullets, a chart or graphic, and a closing call-to-action. Use a warm sunset theme.' },
    { i: 'globe', t: 'Researched brief', p: 'Research the current state of solid-state batteries using web search, then write a 3-page PDF briefing with key players, timelines and risks. Cite your sources with URLs at the end.' },
    { i: 'doc', t: 'Data analysis report', p: 'Use Python to generate a realistic sample sales dataset (24 months, 5 regions), analyse it with pandas, create 3 charts, and write a PDF report with findings and recommendations. Also save the dataset as CSV.' },
  ];

  function heroHTML() {
    const needSetup = state.conn === 'bad' || state.conn === 'warn' || (state.conn === 'ok' && !state.models.length);
    return `<div class="hero">
      <div class="logo"><svg viewBox="0 0 24 24"><use href="#i-sparkle"/></svg></div>
      <h1>What shall we <em>create</em>?</h1>
      <p>An autonomous agent on your own Ollama models. It plans, builds real files — Word, PDF, Excel, PowerPoint, websites, video, code, images, ZIPs — checks its work, and hands them over.</p>
      ${needSetup ? '<div class="wizhost heroWiz"></div>' : `<div class="cards">${SUGGEST.map((s, i) => `<div class="card" data-action="suggest" data-i="${i}"><div class="ci">${ic(s.i)}</div><b>${s.t}</b><span>${esc(s.p.slice(0, 96))}…</span></div>`).join('')}</div>`}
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
    if (running && m.draft) h += `<div class="draft"><div class="dh"><span class="spin"></span><b>${esc(m.draft.label || 'Writing')}</b><em>${(m.draft.words || 0).toLocaleString()} words</em></div><pre>${esc(String(m.draft.text || '').slice(-1200))}</pre></div>`;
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
      else if (b.type === 'thinking' && b.text.trim()) { const bi = m.blocks.indexOf(b), open = b.open !== undefined ? b.open : running && b === m.blocks[m.blocks.length - 1]; h += `<details class="think" data-bi="${bi}"${open ? ' open' : ''}><summary>Thinking</summary><div>${esc(b.text)}</div></details>`; }
    }
    flush();
    if (running && !m.blocks.length && !m.draft) h += `<div class="muted" style="display:flex;gap:10px;align-items:center"><span class="spin"></span> <span class="wait">${esc(m.status || 'Thinking…')}</span></div>`;
    if (m.files && m.files.length) {
      const order = m.deliver && m.deliver.files ? m.deliver.files : [];
      const files = [...m.files].sort((a, b) => order.indexOf(b) - order.indexOf(a));
      h += `<div class="deliv"><h4>${ic('check')} ${m.done ? 'Deliverables' : 'Files created'}</h4>${m.deliver && m.deliver.summary ? `<p>${esc(m.deliver.summary)}</p>` : ''}<div class="files">${files.map((p) => fileCard(p, m.fileMeta && m.fileMeta[p])).join('')}</div></div>`;
    } else if (m.deliver && m.deliver.summary) h += `<div class="md"><p>${esc(m.deliver.summary)}</p></div>`;
    if (m.error) h += `<div class="errbox"><div><b>Something went wrong</b><br>${esc(m.error)}</div>${m.errKind === 'NetError' ? `<button class="btn sm primary" data-action="open-settings" data-tab="connection">Fix connection</button>` : /isn't installed on this Ollama|out of memory|more memory/i.test(m.error) ? `<button class="btn sm primary" data-action="open-settings" data-tab="model">Open models</button>` : ''}</div>`;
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
    if (!c || !c.ui.length) { t.innerHTML = heroHTML(); renderWizards(); return; }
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
      case 'draft': m.draft = { text: ev.text, words: ev.words, label: ev.label }; break;
      case 'draft-clear': delete m.draft; break;
      case 'deliver': delete m.draft; m.deliver = { summary: ev.summary, files: ev.files }; break;
      case 'usage': m.tokens = (m.tokens || 0) + (ev.out || 0); break;
      case 'toast': toast((state.chat === chat ? '' : '[' + chat.title.slice(0, 24) + '] ') + ev.text, 5000); break;
    }
    if (state.chat !== chat) return; // running in the background: state is kept, the screen is left alone
    if (ev.type === 'phase' || ev.type === 'status') $('#statusLine').textContent = m.status || '';
    // high-frequency updates patch just the changed text instead of re-rendering the whole message
    const i = chat.ui.indexOf(m);
    if (ev.type === 'status') {
      const el = $(`.msg[data-i="${i}"] .phases .st`) || $(`.msg[data-i="${i}"] .wait`);
      if (el) { el.textContent = m.status; return; }
    }
    if (ev.type === 'draft') {
      const box = $(`.msg[data-i="${i}"] .draft`);
      if (box) { $('pre', box).textContent = String(m.draft.text || '').slice(-1200); $('em', box).textContent = (m.draft.words || 0).toLocaleString() + ' words'; $('b', box).textContent = m.draft.label || 'Writing'; const pre = $('pre', box); pre.scrollTop = pre.scrollHeight; const st = $(`.msg[data-i="${i}"] .phases .st`); if (st && m.status) st.textContent = m.status; return; }
    }
    scheduleUpdate();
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
  /* Keep the composer in step with the chat on screen: Stop when it's working and the box is empty,
     Send (queues the message) when there's something typed. */
  function syncBusyUI() {
    const r = viewRun();
    const typed = !!($('#input').value.trim() || state.atts.length);
    const stopMode = !!r && !typed;
    const btn = $('#sendBtn');
    btn.classList.toggle('stop', stopMode);
    btn.innerHTML = stopMode ? ic('stop') : ic('send');
    btn.setAttribute('aria-label', stopMode ? 'Stop' : r ? 'Queue message' : 'Send');
    btn.title = stopMode ? 'Stop this chat' : r ? 'Queue this message — it runs when the current task finishes' : 'Send';
    btn.disabled = false;
    const sb = $('#stopBtn');
    if (sb) sb.hidden = !(r && typed);
    $('#statusLine').textContent = r && r.msg ? r.msg.status || '' : '';
    renderQueue();
  }
  function renderQueue() {
    const el = $('#queueTray');
    if (!el) return;
    const r = viewRun();
    el.innerHTML = r && r.queue.length ? r.queue.map((q, i) => `<span class="attchip big queued">${ic('list')}Queued: ${esc(q.text.slice(0, 46))}${q.text.length > 46 ? '…' : ''}<button data-action="rm-queue" data-i="${i}" aria-label="Remove from queue">${ic('x')}</button></span>`).join('') : '';
  }
  async function slash(t) {
    const m = t.match(/^\/(\w+)\s*([\s\S]*)$/);
    if (!m) return false;
    const cmd = m[1].toLowerCase(), arg = m[2].trim();
    if (cmd === 'remember') { if (!arg) toast('Usage: /remember <something to keep>'); else { await OS.memory.add(arg, { source: 'user' }); await refreshMem(); toast('Remembered ✓'); } return true; }
    if (cmd === 'forget') { if (!arg) openSettings('memory'); else { const gone = await OS.memory.forget({ query: arg }); await refreshMem(); toast(gone.length ? `Forgot ${gone.length} note${gone.length > 1 ? 's' : ''}` : 'No matching note found'); } return true; }
    if (cmd === 'memory') { openSettings('memory'); return true; }
    if (cmd === 'new') { newChat(); return true; }
    if (cmd === 'settings') { openSettings('connection'); return true; }
    return false;
  }
  async function send(text, opts = {}) {
    const chat = opts.chat || state.chat;
    text = (text || '').trim();
    if (!opts.atts && !opts.agentText && text.startsWith('/') && (await slash(text))) return true;
    if (!text && !(opts.atts ? opts.atts.length : state.atts.length)) return false;
    // This chat is already working: line the message up behind the current task instead of blocking.
    if (runs.has(chat.id)) {
      const atts = opts.atts || state.atts.splice(0);
      renderAtts();
      runs.get(chat.id).queue.push({ text, atts, agentText: opts.agentText });
      toast('Queued — it will run when the current task in this chat finishes.', 2600);
      syncBusyUI();
      return true;
    }
    // Claim the chat right away so a double-press can't start two runs.
    const run = { chat, ac: new AbortController(), queue: opts.queue || [], msg: null, deleted: false, stopped: false, starting: true };
    runs.set(chat.id, run);
    const release = () => { if (runs.get(chat.id) === run) runs.delete(chat.id); syncBusyUI(); };
    // Pre-flight: never start a run we already know will fail, and never lose the user's text/attachments if so.
    if (state.conn !== 'ok') {
      toast('Checking the Ollama connection…', 1800);
      if (!(await checkConn())) { release(); toast("Ollama isn't connected yet — follow the steps in Settings → Connection.", 6500); openSettings('connection'); return false; }
    }
    run.starting = false;
    if (!S.model) { release(); toast(state.models.length ? 'Choose a model first' : 'Download a model first (Settings → Connection, step 3)', 5000); openSettings('connection'); return false; }
    const atts = opts.atts || state.atts.splice(0);
    renderAtts();
    let agentText = opts.agentText || text || 'Please look at the attached files.';
    if (!opts.agentText && atts.length) agentText += `\n\n[Attached files saved in the workspace: ${atts.map((a) => a.path).join(', ')} — use read_file / inspect_file to read them]`;
    const images = atts.filter((a) => a.b64).map((a) => a.b64);
    const userUi = { role: 'user', text: text || '(attachments)', atts: atts.map((a) => ({ name: a.name, path: a.path })), mi: chat.messages.length, agentText };
    chat.ui.push(userUi);
    const msg = { role: 'assistant', blocks: [], files: [], fileMeta: {}, phases: [], phase: null, done: false, tokens: 0, startedAt: Date.now() };
    chat.ui.push(msg);
    run.msg = msg;
    if (chat.title === 'New chat') chat.title = (text || atts[0].name).slice(0, 54);
    chat.updated = Date.now();
    renderSidebar();
    if (state.chat === chat) renderThread();
    syncBusyUI();
    saveNow(chat).then(() => OS.store.chats().then((l) => { state.chats = l; renderSidebar(); })).catch(() => {}); // listed (and recoverable) from the first second
    let aborted = false;
    const autosave = setInterval(() => { saveNow(chat); }, 4000);
    try {
      await OS.agent.run({ chat, text: agentText, images, settings: S, signal: run.ac.signal, emit: (ev) => handle(msg, chat, ev), client });
    } catch (e) {
      if (e && e.name === 'AbortError') { aborted = true; msg.stopped = true; }
      else { msg.error = OS.ollama.friendly(e, S.model); msg.errKind = e && e.name; if (msg.errKind === 'NetError') { state.conn = 'bad'; setTimeout(checkConn, 0); } }
    } finally {
      clearInterval(autosave);
      const lastM = chat.messages[chat.messages.length - 1];
      if (lastM && lastM.role === 'assistant' && lastM.tool_calls && (aborted || msg.error)) chat.messages.pop();
      // The request failed before the model produced anything: don't leave a dangling user turn in the model's history.
      if (msg.error && chat.messages.length === userUi.mi + 1) chat.messages.length = userUi.mi;
      msg.done = true;
      msg._newText = false;
      delete msg.draft;
      const viewing = state.chat === chat;
      release();
      if (viewing) scheduleUpdate();
      if (!run.deleted) {
        if (!viewing) {
          state.unread.add(chat.id);
          toast(msg.error ? `“${chat.title.slice(0, 30)}” stopped: ${msg.error.slice(0, 70)}` : aborted ? `“${chat.title.slice(0, 30)}” was stopped` : `✓ “${chat.title.slice(0, 34)}” is finished`, 9000, { label: 'Open', run: () => openChat(chat.id) });
        }
        await persist(chat);
      }
      refreshWs();
      // anything the user lined up behind this task runs next
      if (!run.deleted && !aborted && !msg.error && run.queue.length) {
        const nx = run.queue.shift();
        setTimeout(() => send(nx.text, { chat, atts: nx.atts, agentText: nx.agentText, queue: run.queue }), 0);
      }
    }
    return true;
  }
  function retry() {
    const c = state.chat;
    if (!c || isRunning(c)) return;
    let i = c.ui.length - 1;
    while (i >= 0 && c.ui[i].role !== 'user') i--;
    if (i < 0) return;
    const u = c.ui[i];
    c.messages.length = Math.min(u.mi, c.messages.length);
    c.ui.length = i;
    send(u.text, { agentText: u.agentText, atts: [] });
  }
  function stop() { stopRun(viewRun()); syncBusyUI(); }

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
    setTimeout(syncBusyUI, 0);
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
  let settingsTab = 'connection';
  function openSettings(tab) {
    if (tab) settingsTab = tab;
    $('#modal').hidden = false;
    renderSettings();
    if (settingsTab === 'connection') checkConn();
  }
  function closeModal() { $('#modal').hidden = true; }
  const getPath = (k) => k.split('.').reduce((o, p) => (o ? o[p] : undefined), S);
  const setPath = (k, v) => { const ps = k.split('.'); let o = S; while (ps.length > 1) o = o[ps.shift()]; o[ps[0]] = v; };
  const sw = (key, title, sub) => `<label class="switch"><div><b>${title}</b><small>${sub}</small></div><input type="checkbox" data-s="${key}" ${getPath(key) ? 'checked' : ''}></label>`;
  const inp = (key, label, type = 'text', extra = '', hint = '') => `<div class="field"><label>${label}</label><input type="${type}" data-s="${key}" value="${esc(getPath(key) ?? '')}" ${extra}>${hint ? `<small>${hint}</small>` : ''}</div>`;
  const modelOptions = (sel, blank) => (blank ? `<option value="">${blank}</option>` : '') + state.models.map((x) => `<option value="${esc(x.name)}"${x.name === sel ? ' selected' : ''}>${esc(x.name)} · ${(x.size / 1e9).toFixed(1)} GB</option>`).join('');

  function installedHTML() {
    if (!state.models.length) return `<p class="muted" style="margin:4px 0;font-size:13px">${state.conn === 'ok' ? 'No models downloaded yet.' : 'Connect to Ollama first (Connection tab).'}</p>`;
    return `<div class="mlist">${state.models.map((m) => `<div class="mrow"><div class="minfo"><b>${esc(m.name)}</b><small>${fmtB(m.size || 0)}${m.name === S.model ? ' · in use' : ''}</small></div><div class="mact">${m.name === S.model ? `<span class="pill ok">${ic('check')} In use</span>` : `<button class="btn ghost sm" data-action="use-model" data-model="${esc(m.name)}">Use</button>`}<button class="iconbtn" data-action="del-model" data-model="${esc(m.name)}" title="Delete model">${ic('trash')}</button></div></div>`).join('')}</div>`;
  }
  function tabBody(t) {
    if (t === 'connection') {
      return `
      <div class="wizhost"></div>
      <details class="more"${state.diag && state.diag.kind !== 'ok' && state.diag.kind !== 'down' && state.diag.kind !== 'origin' ? ' open' : ''}><summary>Advanced: Ollama address</summary>
        ${inp('baseUrl', 'Ollama URL', 'url', 'placeholder="http://localhost:11434" autocapitalize="off" spellcheck="false"', 'Leave this alone if Ollama runs on this computer. Use an https tunnel address for a phone or another computer.')}
        <div class="inline"><button class="btn ghost sm" data-action="reset-url">Use default (localhost)</button></div>
      </details>
      <div class="inline"><button class="btn primary sm" data-action="test-conn">Test connection</button><span id="connStatus" class="statusline"></span></div>
      <div class="field"><label>Model</label><select data-s="model" id="setModel">${modelOptions(S.model) || '<option value="">(none yet)</option>'}</select><small id="capsLine" class="muted"></small></div>`;
    }
    if (t === 'model') return `
      <div class="field"><label>Installed models</label>${installedHTML()}</div>
      <div class="field"><label>Download a model</label>${state.conn === 'ok' ? OS.setup.modelPicker(state.models.map((m) => m.name), state.pulls) : '<p class="muted" style="margin:4px 0;font-size:13px">Connect to Ollama first (Connection tab).</p>'}</div>
      <hr class="sep">
      <div class="row2">${inp('temperature', 'Temperature', 'number', 'step="0.05" min="0" max="2"', 'Lower = more precise and consistent (0.2–0.5 recommended for files).')}
      <div class="field"><label>Context window (tokens)</label><select data-s="numCtx">${[4096, 8192, 16384, 32768, 65536, 131072].map((n) => `<option value="${n}"${+S.numCtx === n ? ' selected' : ''}>${n.toLocaleString()}</option>`).join('')}</select><small>Bigger lets the agent hold more files in mind but uses more RAM. If a model fails to load, lower this.</small></div></div>
      <div class="row2">${inp('maxSteps', 'Max agent steps per request', 'number', 'min="1" max="80"')}${inp('numPredict', 'Max tokens per reply', 'number', 'min="256"', '8192 is a good cap. -1 means unlimited, which lets a looping model write for hours.')}</div>
      <div class="row2"><div class="field"><label>Tool calling</label><select data-s="toolMode"><option value="auto"${S.toolMode === 'auto' ? ' selected' : ''}>Auto (streaming, recommended)</option><option value="native"${S.toolMode === 'native' ? ' selected' : ''}>Native only</option><option value="prompt"${S.toolMode === 'prompt' ? ' selected' : ''}>Text mode (works with any model)</option></select><small>Text mode teaches the model a &lt;tool_call&gt; format, so models without native tool support still work.</small></div>${inp('keepAlive', 'Keep model loaded', 'text', '', 'e.g. 30m, 1h, -1')}</div>
      ${sw('think', 'Show reasoning', 'For thinking-capable models: stream their reasoning in a collapsible block.')}
      <div class="note"><b>Choosing a model.</b> Pick one tagged <b>tools</b> on ollama.com for the best file-building results. Bigger models produce noticeably better documents, spreadsheets and code. What a model will or won't do is decided by the model itself — this app adds no filters on top.</div>`;
    if (t === 'agent') return `
      <div class="field"><label>Default mode</label><select data-s="persona">${Object.entries(OS.agent.PERSONAS).map(([k, v]) => `<option value="${k}"${S.persona === k ? ' selected' : ''}>${v.name}</option>`).join('')}</select><small>Tunes the agent's focus: Writer, Analyst, Developer or Designer.</small></div>
      <div class="note"><b>Speed.</b> These make runs much faster. Leave them on unless you're debugging.</div>
      ${sw('quickMode', 'Staged builder (recommended)', 'Documents, slides, spreadsheets, projects and zips are researched, outlined and written piece by piece with live progress. Turn off to hand every request to the tool-calling agent.')}
      ${sw('autoResearch', 'Research before writing', 'Search Wikipedia, Stack Exchange, GitHub and Crossref (plus the open web if "Read any web page" is on) and cite what was used.')}
      ${sw('smartTools', 'Smart tool selection', 'Only show the model the tools a request can plausibly need. Fewer tool definitions = a much smaller prompt = faster steps on local hardware.')}
      ${sw('warmup', 'Pre-load the model', 'Load the selected model into memory in the background (when you open the app, switch models or click the message box) so your first request doesn’t wait for it.')}
      <div class="row2">${inp('parallel', 'Parallel model requests', 'number', 'min="1" max="8"', 'How many chats may use the model at the same moment. Keep 1 unless Ollama runs with OLLAMA_NUM_PARALLEL; extra chats wait their turn and nothing is lost.')}${inp('stallSec', 'Give up after (seconds of silence)', 'number', 'min="30" max="1800"', 'If the model goes silent mid-answer this long, the step is stopped with a clear message instead of hanging forever.')}</div>
      <hr class="sep">
      ${sw('agentMode', 'Agent tools', 'Let the model call tools to create, inspect and edit real files. Turn off for plain chat.')}
      ${sw('selfReview', 'Self-review pass', 'After a bigger build (2+ files or a long request), a second pass re-opens every file against your request and fixes problems. Skipped for small jobs, where it only adds waiting.')}
      ${sw('subAgents', 'Sub-agents (outsourcing)', 'The lead agent can hand self-contained jobs to specialist workers (researcher, coder, writer, designer, analyst, reviewer) — even on a different installed model.')}
      ${inp('subMaxSteps', 'Max steps per sub-agent', 'number', 'min="3" max="30"')}
      ${sw('webAccess', 'Web tools', 'Allow web_search and web_fetch. CORS-friendly sources (Wikipedia, APIs, GitHub raw) work directly.')}
      ${sw('webProxy', 'Read any web page (via public reader/proxy)', 'Most sites block direct reads from a browser. Turning this on sends the addresses and search queries to third-party services (r.jina.ai, then allorigins.win or corsproxy.io) and adds open-web search. Off by default; your files are not sent.')}
      <div class="field"><label>Reviewer model (optional)</label><select data-s="reviewModel">${modelOptions(S.reviewModel, 'Same as main model')}</select><small>Use a larger model here to double-check the work of a faster one.</small></div>
      <div class="field"><label>Your standing instructions</label><textarea data-s="systemExtra" placeholder="e.g. Always write in a direct, no-fluff style. Use USD. My company is …">${esc(S.systemExtra)}</textarea><small>Added to the system prompt on every request. This is where you set tone, defaults and house rules.</small></div>
      <details><summary class="muted" style="cursor:pointer;font-size:13px">View the built-in agent prompt</summary><pre class="code wrap" style="background:var(--bg2);border-radius:12px;margin-top:8px;max-height:260px">${esc(OS.agent.BASE_PROMPT)}</pre></details>`;
    if (t === 'memory') return `
      ${sw('memoryOn', 'Use memory', 'Your notes are shown to the AI in every chat, so it knows your preferences and context without being told again.')}
      ${sw('memoryAgentWrite', 'Let the AI save notes itself', 'When you say “remember…” or state a lasting preference, the AI may add a note. You can always edit or delete notes here.')}
      <div class="field"><label>Add a note</label><div class="inline" style="align-items:flex-start"><textarea id="memNew" rows="2" placeholder="e.g. I run a freight brokerage in Chicago. Use USD and plain, direct language." style="flex:1;min-width:220px;min-height:64px"></textarea><button class="btn primary sm" data-action="mem-add">Add note</button></div><small>Shortcut: in any chat type <code>/remember …</code> to save instantly, or <code>/forget …</code> to remove a note.</small></div>
      <div class="field"><label>Saved notes <span id="memTotal" class="muted"></span></label><div class="chatsearch inmodal"><svg class="ic"><use href="#i-search"/></svg><input id="memSearch" placeholder="Search notes" autocomplete="off"></div><div id="memList" class="memlist"></div></div>
      <div class="inline"><button class="btn ghost sm" data-action="mem-export">${ic('download')}Export notes</button><button class="btn danger sm" data-action="mem-clear">Delete all notes</button></div>
      <div class="note">Notes live only in this browser. They are included in backups (Settings → Data).</div>`;
    if (t === 'images') return `
      <div class="note">The agent always can make <b>SVG graphics</b> and <b>charts</b>. To also generate AI images, connect an image backend.</div>
      <div class="field"><label>Image backend</label><select data-s="image.backend"><option value="none"${S.image.backend === 'none' ? ' selected' : ''}>None</option><option value="openai"${S.image.backend === 'openai' ? ' selected' : ''}>OpenAI-compatible (/v1/images/generations)</option><option value="a1111"${S.image.backend === 'a1111' ? ' selected' : ''}>Automatic1111 / Forge (/sdapi/v1/txt2img)</option></select><small>The backend must also allow this site's origin (CORS). Ollama's own image-generation support, where available, uses the OpenAI-compatible endpoint.</small></div>
      ${inp('image.url', 'Backend URL', 'url', 'autocapitalize="off"')}
      <div class="row2">${inp('image.model', 'Model name (OpenAI-compatible)', 'text')}${inp('image.key', 'API key (optional)', 'password', 'autocomplete="off"')}</div>`;
    return `
      <div class="field"><label>Storage</label><div id="storageInfo" class="note">Checking…</div><div class="inline"><button class="btn ghost sm" data-action="persist-storage">Keep my data permanently</button></div></div>
      <div class="field"><label>Appearance</label><select data-s="theme"><option value="dark"${S.theme === 'dark' ? ' selected' : ''}>Dark</option><option value="light"${S.theme === 'light' ? ' selected' : ''}>Light</option></select></div>
      <div class="field"><label>Backup &amp; restore</label><div class="inline"><button class="btn primary sm" data-action="backup">${ic('download')}Download full backup</button><button class="btn ghost sm" data-action="restore">${ic('upload')}Restore from backup</button></div><small>One ZIP with your chats, memory notes, files and settings (API keys are left out).</small></div>
      <div class="field"><label>Chats</label><div class="inline"><button class="btn ghost sm" data-action="export-chats">${ic('download')}Export chats (JSON)</button><button class="btn ghost sm" data-action="import-chats">${ic('upload')}Import chats (JSON)</button><button class="btn danger sm" data-action="clear-chats">Delete all chats</button></div></div>
      <div class="field"><label>Workspace files</label><div class="inline"><button class="btn ghost sm" data-action="export-ws">${ic('download')}Export files (ZIP)</button><button class="btn ghost sm" data-action="import-ws">${ic('upload')}Import ZIP into workspace</button><button class="btn danger sm" data-action="clear-ws">Delete all files</button></div></div>
      <div class="field"><label>Reset</label><div class="inline"><button class="btn danger sm" data-action="reset-settings">Reset settings</button><button class="btn danger sm" data-action="erase-all">Erase everything on this device</button></div></div>
      <div class="field"><label>Troubleshooting</label><div class="inline"><button class="btn ghost sm" data-action="copy-diag">${ic('copy')}Copy diagnostics</button><button class="btn ghost sm" data-action="reset-cache">${ic('refresh')}Reset app cache &amp; reload</button></div><small>If something looks broken after an update, “Reset app cache” fixes stale files. Your data is not touched.</small></div>
      <div class="note">Everything is stored locally in your browser (IndexedDB + localStorage). Nothing is sent anywhere except to the Ollama and image servers you configure${S.webProxy ? ' (and the web proxy you enabled)' : ''}. Clearing browser data erases it — download a backup first.</div>
      <input type="file" id="importZip" accept=".zip" hidden><input type="file" id="importBackup" accept=".zip" hidden><input type="file" id="importChats" accept=".json,application/json" hidden>`;
  }
  const TABS = [['connection', 'Connection'], ['model', 'Models'], ['agent', 'Agent'], ['memory', 'Memory'], ['images', 'Images'], ['general', 'Data']];
  function afterTab() {
    if (settingsTab === 'connection') { showCaps(); renderWizards(); }
    if (settingsTab === 'model') renderWizards();
    if (settingsTab === 'memory') refreshMem().then(renderMemList);
    if (settingsTab === 'general') refreshStorageInfo();
  }
  function renderSettings() {
    $('#modal').innerHTML = `<div class="dialog" role="dialog" aria-label="Settings"><div class="dhead"><h3>Settings</h3><button class="iconbtn" data-action="close-modal">${ic('x')}</button></div><div class="dtabs">${TABS.map(([k, l]) => `<button class="dtab${k === settingsTab ? ' on' : ''}" data-action="stab" data-t="${k}">${l}</button>`).join('')}</div><div class="dbody">${tabBody(settingsTab)}</div></div>`;
    afterTab();
  }
  /* Re-render just the tab body (keeps scroll + the model-name box) — used after downloads / deletes. */
  function rerenderSettingsBody() {
    const m = $('#modal');
    if (m.hidden) return;
    const body = $('.dbody', m);
    if (!body || !['connection', 'model'].includes(settingsTab)) return;
    const top = body.scrollTop, pn = $('#pullName', body), v = pn && pn.value;
    body.innerHTML = tabBody(settingsTab);
    body.scrollTop = top;
    if (v) { const n = $('#pullName', body); if (n) n.value = v; }
    afterTab();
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
    if (st) { st.className = 'statusline'; st.innerHTML = '<span class="spin"></span> Checking…'; }
    client.showCache = {};
    const ok = await checkConn();
    const sel = $('#setModel');
    if (sel) sel.innerHTML = modelOptions(S.model) || '<option value="">(none yet)</option>';
    const st2 = $('#connStatus');
    if (st2) {
      const b = OS.setup.banner(state.diag, OS.setup.env(), state.models.length);
      st2.className = 'statusline ' + (ok ? 'ok' : 'bad');
      st2.textContent = ok ? `Connected · Ollama ${state.diag.version || ''} · ${state.models.length} model(s)` : b.title;
    }
    showCaps();
  }
  function onSettingInput(el) {
    const k = el.dataset.s;
    let v = el.type === 'checkbox' ? el.checked : el.type === 'number' ? parseFloat(el.value) : el.value;
    if (el.type === 'number' && isNaN(v)) return;
    if (k === 'numCtx') v = parseInt(v, 10);
    setPath(k, v);
    saveSettings();
    if (k === 'theme') applyTheme();
    if (k === 'model') { renderModelSel(); updateBadge(); showCaps(); warmModel(); }
    if (k === 'numCtx' || k === 'keepAlive') { clearTimeout(onSettingInput.w); onSettingInput.w = setTimeout(warmModel, 1200); }
    if (['toolMode', 'agentMode'].includes(k)) { updateBadge(); syncToggles(); }
    if (['persona', 'selfReview', 'think'].includes(k)) syncToggles();
    if (k === 'memoryOn') { const x = $('#memCount'); if (x) x.style.opacity = v ? 1 : 0.4; }
    if (k === 'baseUrl') { clearTimeout(onSettingInput.t); onSettingInput.t = setTimeout(() => { client.showCache = {}; checkConn(); }, 700); }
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
    $('#depthSel').value = S.depth || '';
  }

  /* ---------------- memory UI ---------------- */
  async function refreshMem() {
    try { state.mem = await OS.memory.list(); } catch (e) { state.mem = []; }
    const x = $('#memCount');
    if (x) x.textContent = state.mem.length || '';
    return state.mem;
  }
  let memEdit = null;
  function renderMemList() {
    const el = $('#memList');
    if (!el) return;
    const q = (($('#memSearch') && $('#memSearch').value) || '').toLowerCase();
    const list = state.mem.filter((m) => !q || m.text.toLowerCase().includes(q) || (m.tags || []).join(' ').toLowerCase().includes(q));
    const tot = $('#memTotal');
    if (tot) tot.textContent = `(${state.mem.length})`;
    el.innerHTML = list.length ? list.map((m) => memEdit === m.id
      ? `<div class="mem editing"><textarea class="memedit" data-id="${m.id}" rows="3">${esc(m.text)}</textarea><div class="ma"><button class="btn primary sm" data-action="mem-save" data-id="${m.id}">Save</button><button class="btn ghost sm" data-action="mem-cancel">Cancel</button></div></div>`
      : `<div class="mem${m.pinned ? ' pin' : ''}"><div class="mt">${esc(m.text)}<small>${m.source === 'agent' ? 'saved by AI · ' : ''}${esc(new Date(m.updated).toLocaleDateString())}${m.tags && m.tags.length ? ' · ' + esc(m.tags.join(', ')) : ''}</small></div><div class="ma"><button class="iconbtn star${m.pinned ? ' on' : ''}" data-action="mem-pin" data-id="${m.id}" title="${m.pinned ? 'Unpin' : 'Pin — always keep in view'}">★</button><button class="iconbtn" data-action="mem-edit" data-id="${m.id}" title="Edit">${ic('pencil')}</button><button class="iconbtn" data-action="mem-del" data-id="${m.id}" title="Delete">${ic('trash')}</button></div></div>`).join('')
      : `<div class="muted" style="padding:10px 2px;font-size:13px">${q ? 'No notes match.' : 'No notes yet. Add one above, or tell the AI “remember …”.'}</div>`;
    if (memEdit) { const t = $('.memedit', el); if (t) { t.focus(); t.setSelectionRange(t.value.length, t.value.length); } }
  }

  /* ---------------- data / storage ---------------- */
  const saveBlob = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); };
  const stamp = () => new Date().toISOString().slice(0, 10);
  async function refreshStorageInfo() {
    const el = $('#storageInfo');
    if (!el) return;
    const u = await OS.store.usage();
    const [fl, ch, me] = await Promise.all([OS.store.all(), OS.store.chats(), OS.store.memAll()]);
    if (!$('#storageInfo')) return;
    const warn = !u.persistent ? `<br><b style="color:var(--warn)">⚠ Your browser is not allowing permanent storage here (private window or blocked). Chats, memory and files will be lost when you close the tab — download a backup.</b>` : '';
    el.innerHTML = `${ch.length} chat${ch.length === 1 ? '' : 's'} · ${me.length} memory note${me.length === 1 ? '' : 's'} · ${fl.length} file${fl.length === 1 ? '' : 's'} · using ${fmtB(u.used)}${u.quota ? ' of ' + fmtB(u.quota) + ' available' : ''}.<br>${u.persisted ? '<span style="color:var(--ok)">✓ Marked as permanent</span> — the browser will not clear it automatically.' : 'Not yet marked permanent — under disk pressure the browser may clear it. Press the button below.'}${warn}`;
  }
  async function doBackup() {
    toast('Building backup…', 2500);
    try {
      const { blob, meta } = await OS.backup.export(S);
      saveBlob(blob, `ollama-studio-backup-${stamp()}.zip`);
      toast(`Backup saved: ${meta.counts.chats} chats, ${meta.counts.memory} notes, ${meta.counts.files} files`, 6000);
    } catch (e) { toast('Backup failed: ' + e.message, 7000); }
  }
  async function doRestore(file) {
    try {
      const r = await OS.backup.import(file);
      if (r.settings && confirm('Also restore the settings stored in this backup? (Your API keys are kept.)')) {
        const keep = S.image && S.image.key;
        S = { ...DEFAULTS, ...r.settings, image: { ...DEFAULTS.image, ...(r.settings.image || {}), key: keep || '' } };
        saveSettings(); applyTheme(); syncToggles(); checkConn();
      }
      state.chats = await OS.store.chats(); renderSidebar(); await refreshMem(); refreshWs();
      toast(`Restored ${r.chats} chats, ${r.memory} notes, ${r.files} files`, 6000);
      if (!$('#modal').hidden) afterTab();
    } catch (e) { toast('Restore failed: ' + e.message, 8000); }
  }
  function diagnostics() {
    const safe = JSON.parse(JSON.stringify(S));
    if (safe.image) safe.image.key = safe.image.key ? '(set)' : '';
    const st = OS.store.status;
    return [OS.setup.diagText(wizCtx()), 'storage: persistent=' + st.persistent + (st.error ? ' error=' + st.error : ''), 'conn: ' + state.conn, 'settings: ' + JSON.stringify(safe), 'errors (' + errLog.length + '):', ...errLog.slice(-15).map((x) => `  ${x.t} ${x.kind} ${x.m.split('\n')[0]}`)].join('\n');
  }
  async function resetCache(reload = true) {
    try { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map((r) => r.unregister())); } catch (e) {}
    try { const ks = await caches.keys(); await Promise.all(ks.map((k) => caches.delete(k))); } catch (e) {}
    if (reload) location.reload();
  }
  async function eraseEverything() {
    if (anyBusy()) return toast('Stop the running chats first.');
    if (!confirm('Erase EVERYTHING on this device — all chats, files, memory notes and settings?\n\nTip: download a backup first (Cancel, then Settings → Data).')) return;
    if (!confirm('This cannot be undone. Erase everything now?')) return;
    await OS.store.clearChats(); await OS.store.clear(); await OS.store.memClear();
    ['os.settings', 'os.last', 'os.persist'].forEach((k) => { try { localStorage.removeItem(k); } catch (e) {} });
    await resetCache(true);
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
      case 'del-chat': e.stopPropagation(); deleteChat(d.id); break;
      case 'rename-chat': e.stopPropagation(); state.editingChat = d.id; renderSidebar(); break;
      case 'recheck': { const b = t; b.disabled = true; await checkConn(); b.disabled = false; if (state.conn !== 'ok') toast("Still can't reach Ollama — finish the steps above, then try again.", 4000); break; }
      case 'dl-script': saveBlob(new Blob([OS.setup.windowsScript(location.origin)], { type: 'text/plain' }), 'allow-ollama-studio.bat'); toast('Downloaded. Double-click it, then restart Ollama.', 6000); break;
      case 'pull-model': pullModel(d.model); break;
      case 'pull-custom': { const i = $('#pullName'); pullModel(i && i.value); break; }
      case 'cancel-pull': { const r = state.pulls.get(d.model); if (r && r.ac) r.ac.abort(); break; }
      case 'use-model': S.model = d.model; saveSettings(); renderModelSel(); updateBadge(); rerenderSettingsBody(); toast('Now using ' + d.model); warmModel(); break;
      case 'del-model': deleteModel(d.model); break;
      case 'reset-url': S.baseUrl = DEFAULTS.baseUrl; saveSettings(); { const f = $('input[data-s=baseUrl]'); if (f) f.value = S.baseUrl; } client.showCache = {}; checkConn(); break;
      case 'mem-add': { const t2 = $('#memNew'); if (t2 && t2.value.trim()) { await OS.memory.add(t2.value.trim(), { source: 'user' }); t2.value = ''; await refreshMem(); renderMemList(); } break; }
      case 'mem-del': { const old = state.mem.find((m) => m.id === d.id); await OS.memory.remove(d.id); await refreshMem(); renderMemList(); if (old) toast('Note deleted', 8000, { label: 'Undo', run: async () => { await OS.store.memPut(old); await refreshMem(); renderMemList(); } }); break; }
      case 'mem-pin': { const m = state.mem.find((x) => x.id === d.id); if (m) { await OS.memory.update(d.id, { pinned: !m.pinned }); await refreshMem(); renderMemList(); } break; }
      case 'mem-edit': memEdit = d.id; renderMemList(); break;
      case 'mem-cancel': memEdit = null; renderMemList(); break;
      case 'mem-save': { const ta = $('.memedit'); if (ta && ta.value.trim()) await OS.memory.update(d.id, { text: ta.value.trim() }); memEdit = null; await refreshMem(); renderMemList(); break; }
      case 'mem-export': saveBlob(new Blob([JSON.stringify(state.mem, null, 2)], { type: 'application/json' }), `memory-${stamp()}.json`); break;
      case 'mem-clear': if (state.mem.length && confirm(`Delete all ${state.mem.length} memory notes?`)) { const all = state.mem.slice(); await OS.memory.clear(); await refreshMem(); renderMemList(); toast('Memory cleared', 12000, { label: 'Undo', run: async () => { await OS.store.memPutMany(all); await refreshMem(); renderMemList(); } }); } break;
      case 'persist-storage': { const g = await OS.store.persist(); toast(g ? 'Your data is now marked permanent ✓' : "The browser declined. Installing the app (⋮ → Install) or bookmarking the site usually helps. Meanwhile, use Download full backup.", 7000); refreshStorageInfo(); break; }
      case 'backup': doBackup(); break;
      case 'restore': $('#importBackup').click(); break;
      case 'import-chats': $('#importChats').click(); break;
      case 'copy-diag': copyText(diagnostics()); toast('Diagnostics copied — paste it wherever you ask for help.'); break;
      case 'reset-cache': resetCache(true); break;
      case 'erase-all': eraseEverything(); break;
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
      case 'stab': settingsTab = d.t; renderSettings(); if (d.t === 'connection') checkConn(); break;
      case 'test-conn': testConn(); break;
      case 'goto-memory': openSettings('memory'); break;
      case 'suggest': { const i = $('#input'); i.value = SUGGEST[+d.i].p; autosize(); i.focus(); break; }
      case 'rm-att': state.atts.splice(+d.i, 1); renderAtts(); syncBusyUI(); break;
      case 'rm-queue': { const r = viewRun(); if (r) { r.queue.splice(+d.i, 1); renderQueue(); } break; }
      case 'toggle-folder': if (state.open.has(d.path)) state.open.delete(d.path); else state.open.add(d.path); renderTree(); break;
      case 'del-folder': e.stopPropagation(); if (confirm('Delete folder ' + d.path + ' and everything in it?')) { await OS.store.removeTree(d.path); refreshWs(); } break;
      case 'export-ws': downloadAll(); break;
      case 'import-ws': $('#importZip').click(); break;
      case 'export-chats': exportChats(); break;
      case 'clear-ws': if (confirm('Delete ALL workspace files?')) { await OS.store.clear(); refreshWs(); toast('Workspace cleared'); } break;
      case 'clear-chats': closeModal(); clearAllChats(); break;
      case 'reset-settings': if (confirm('Reset all settings? (Chats, files and memory are kept.)')) { localStorage.removeItem('os.settings'); S = loadSettings(); applyTheme(); renderSettings(); syncToggles(); client.showCache = {}; checkConn(); } break;
    }
  });
  document.addEventListener('click', (e) => {
    const sm = e.target.closest && e.target.closest('details.think > summary');
    if (!sm || !state.chat) return;
    const d = sm.parentElement, mi = d.closest('.msg') && +d.closest('.msg').dataset.i;
    setTimeout(() => { const m = state.chat.ui[mi], b = m && m.blocks && m.blocks[+d.dataset.bi]; if (b) b.open = d.open; }, 0);
  });
  document.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.s) onSettingInput(e.target); });
  document.addEventListener('change', (e) => {
    if (e.target.dataset && e.target.dataset.s) onSettingInput(e.target);
    const f = e.target.files && e.target.files[0];
    if (e.target.id === 'importZip' && f) { importZip(f); e.target.value = ''; }
    if (e.target.id === 'importBackup' && f) { if (confirm('Restore this backup? Chats, notes and files are merged into what you have now.')) doRestore(f); e.target.value = ''; }
    if (e.target.id === 'importChats' && f) { f.text().then((t) => OS.backup.importChatsJson(t)).then(async (n) => { state.chats = await OS.store.chats(); renderSidebar(); toast(`Imported ${n} chat${n === 1 ? '' : 's'}`); }).catch((err) => toast('Import failed: ' + err.message, 6000)); e.target.value = ''; }
    if (e.target.classList && e.target.classList.contains('ren')) commitRename(e.target.dataset.id, e.target.value);
  });
  document.addEventListener('keydown', (e) => {
    if (!e.target.classList || !e.target.classList.contains('ren')) return;
    if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
    if (e.key === 'Escape') { e.target.dataset.cancel = '1'; state.editingChat = null; renderSidebar(); }
  });
  document.addEventListener('focusout', (e) => { if (e.target.classList && e.target.classList.contains('ren') && !e.target.dataset.cancel && state.editingChat) commitRename(e.target.dataset.id, e.target.value); });
  document.addEventListener('input', (e) => {
    if (e.target.id === 'chatSearch') { state.chatFilter = e.target.value; renderSidebar(); }
    if (e.target.id === 'memSearch') renderMemList();
  });
  $('#clearChats').onclick = clearAllChats;
  $('#openMemory').onclick = () => openSettings('memory');
  $('#chatTitle').ondblclick = () => { if (state.chat && state.chat.ui.length) { state.editingChat = state.chat.id; renderSidebar(); $('#app').classList.add('side-open'); } };
  addEventListener('os-memory', () => { refreshMem(); if (!$('#modal').hidden && settingsTab === 'memory') renderMemList(); });
  addEventListener('beforeunload', () => { for (const r of runs.values()) saveNow(r.chat); });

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
  $('#modelSel').onchange = (e) => { S.model = e.target.value; saveSettings(); updateBadge(); warmModel(); };
  $('#personaSel').onchange = (e) => { S.persona = e.target.value; saveSettings(); };
  $('#depthSel').onchange = (e) => { S.depth = e.target.value; saveSettings(); };
  $('#tgAgent').onchange = (e) => { S.agentMode = e.target.checked; saveSettings(); updateBadge(); };
  $('#tgReview').onchange = (e) => { S.selfReview = e.target.checked; saveSettings(); };
  $('#tgThink').onchange = (e) => { S.think = e.target.checked; saveSettings(); };
  $('#sendBtn').onclick = () => (viewRun() && !($('#input').value.trim() || state.atts.length) ? stop() : doSend());
  $('#stopBtn').onclick = stop;
  async function doSend() {
    const i = $('#input'), v = i.value;
    i.value = ''; autosize(); syncBusyUI();
    const ok = await send(v);
    if (ok === false && !i.value) { i.value = v; autosize(); syncBusyUI(); }
  }
  $('#input').addEventListener('input', () => { autosize(); syncBusyUI(); });
  $('#input').addEventListener('focus', () => { if (!anyBusy()) warmModel(); }, { once: false });
  $('#input').addEventListener('keydown', (e) => {
    const touch = matchMedia('(pointer:coarse)').matches;
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); doSend(); }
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
    syncBusyUI();
    renderModelSel();
    try {
      state.chats = await OS.store.chats();
      const last = localStorage.getItem('os.last');
      const c = last && state.chats.find((x) => x.id === last);
      if (c) { c.ui.forEach((m) => { if (m.role === 'assistant' && !m.done) { m.done = true; m.error = 'Interrupted (page was closed).'; } }); state.chat = c; }
    } catch (e) { logErr('boot', e); }
    if (!state.chat) state.chat = { id: uid(), title: 'New chat', created: Date.now(), updated: Date.now(), messages: [], ui: [] };
    renderAll();
    refreshWs();
    refreshMem();
    if (OS.store.status && OS.store.status.persistent === false) toast("Your browser isn't allowing saved data here (private window?). Chats won't survive closing the tab.", 9000);
    checkConn();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  boot();
  window.OSApp = { state, send, openFile, openSettings, get settings() { return S; } };
})();
