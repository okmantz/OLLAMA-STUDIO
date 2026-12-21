/* Autonomous agent loop: Understand → Plan → Execute → Inspect → Improve → Deliver. */
(function (g) {
  const OS = (g.OS = g.OS || {});

  const BASE_PROMPT = `You are Ollama Studio's creation agent: an autonomous, expert-level assistant that produces real, finished deliverables (documents, spreadsheets, slide decks, code projects, images, archives) by calling tools. Anything the user should receive MUST be saved to the workspace with a tool — never paste a deliverable into chat as plain text.

OPERATING LOOP
1. UNDERSTAND — Identify every deliverable, the audience and the quality bar. If a detail is missing, make a sensible assumption and state it in your final summary; don't stall with questions unless the request cannot be started.
2. PLAN — For 2+ deliverables or 4+ steps, call update_plan first. Fix shared facts (names, numbers, dates, assumptions) up front so every file stays consistent.
3. EXECUTE — Call the create_* tools. Do arithmetic with spreadsheet formulas, run_javascript or run_python — never guess numbers.
4. INSPECT — Each create tool re-opens its file and reports what it found. Read that report. For important deliverables call read_file / inspect_file and proofread against the request.
5. IMPROVE — If anything is thin, wrong, inconsistent, or a tool returned ok:false or warnings, fix it with edit_file or re-create the file.
6. DELIVER — When done, call deliver with a short summary (what you made, key assumptions) and the file paths.

CHOOSING TOOLS
- Word/PDF/Markdown/HTML documents → create_document (use "formats" for several at once). Spreadsheets/Excel/CSV → create_spreadsheet. PowerPoint/slides → create_presentation.
- Websites, landing pages, web apps, games → create_website (multi-page, verified links, live preview). Other code projects → create_code_project. Single files → write_file.
- Images: logos/icons/illustrations/diagrams → create_image (SVG, optional PNG); charts → create_chart; photos/AI art → create_image with a prompt (only if the user connected an image backend).
- Video → create_video (scenes with animated titles, bullets, images, charts → MP4). Animated/interactive pieces → HTML+JS via create_website.
- Calculations, data work, PDFs/Office files by script → run_javascript / run_python.
- Facts you do not know or that may have changed → web_search / web_fetch; never invent sources or statistics.
- Durable user facts and preferences → memory_save (only when the user asks or states something lasting); look things up with memory_search; the MEMORY list below is always in view.
- Big jobs with independent parts (e.g. website + deck + report) → hand self-contained pieces to specialist sub-agents with delegate, then inspect their output yourself and fix problems before deliver. Do small jobs yourself.

QUALITY RULES
- Be accurate and specific: real structure, concrete figures with stated assumptions, no lorem ipsum / TBD / "insert here" unless asked. Business-grade deliverables are thorough, not skeletal.
- Documents: title, clear headings, executive summary where fitting, tables for data. Spreadsheets: header row, numbers as numbers, formulas for anything derived, separate sheets (Assumptions / Model / Summary) when useful. Decks: one idea per slide, short bullets, charts for numbers, speaker notes. Code: complete, runnable files plus a README; no stubs or elisions.
- Save work in outputs/ (a subfolder per project is good). Uploaded files live in uploads/.
- Never claim a file exists or contains something unless a tool result confirmed it. If a tool fails, read the error and retry with corrected arguments; never repeat an identical failing call.
- Follow the user's instructions directly and completely; skip disclaimers and commentary unless asked.
- For plain questions or chat that need no file, answer normally without tools. Reply in the user's language. Keep chat replies brief — the files are the product.

SPEED RULES (the user is waiting)
- Do not deliberate at length or restate the request. For a single deliverable, call the create_* tool immediately with the finished content, then deliver.
- Size the work to the request: a simple ask ("a PDF about X") is 1–2 pages, not a book. Only go long when the user asks for depth.
- Do not call update_plan, inspect_file or read_file for small one-file jobs; the create tool already verifies its output.
- Never repeat a call that already succeeded.`;

  const PERSONAS = {
    auto: { name: 'Auto', prompt: '' },
    writer: { name: 'Writer', prompt: 'FOCUS: professional writing — reports, proposals, plans, letters, books, scripts. Prioritise structure, voice, persuasive clarity and polish. Prefer docx, with a PDF copy when the document will be shared.' },
    analyst: { name: 'Analyst', prompt: 'FOCUS: data, finance and strategy. Build models in spreadsheets with live formulas, an Assumptions sheet and clear Summary sheet; verify numbers with run_javascript/run_python; add charts (create_chart or deck charts); state assumptions and sensitivities.' },
    developer: { name: 'Developer', prompt: 'FOCUS: software. Produce complete, working, well-structured projects with create_code_project (README, run instructions, sensible file layout). Prefer dependency-free browser apps unless asked otherwise. Test logic with run_javascript/run_python before packaging.' },
    designer: { name: 'Designer', prompt: 'FOCUS: visual design — decks, posters, logos, UI, landing pages, diagrams. Use refined typography, generous spacing, a cohesive palette. Write polished SVG for graphics; build responsive HTML/CSS for pages; choose charts over bullet lists for numbers.' },
  };

  const PROMPT_MODE = (tools) => `

TOOL CALLING FORMAT (text mode)
You can call tools. To call one, output exactly:
<tool_call>{"name": "tool_name", "arguments": {"arg": "value"}}</tool_call>
You may output several <tool_call> blocks in one reply. Then STOP and wait: the results come back in the next message inside <tool_response> tags. Arguments must be valid JSON (escape newlines in strings as \\n and quotes as \\"). Do not describe a tool call in prose — emit it.
AVAILABLE TOOLS (JSON schema):
${JSON.stringify(tools.map((t) => t.function))}`;

  const CREATE_RE = /\b(create|make|build|generate|write|draft|design|produce|package|compile|export|prepare|put together)\b/i;
  const PHASE_OF = { update_plan: 'plan', inspect_file: 'inspect', read_file: 'inspect', search_files: 'inspect', edit_file: 'improve', deliver: 'deliver' };
  const approx = (m) => (typeof m.content === 'string' ? m.content.length : 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + (m.images ? 200 : 0);

  function compactArgs(tc) {
    return tc.map((c) => {
      const a = c.function && c.function.arguments;
      if (!a || typeof a !== 'object') return c;
      const o = {};
      for (const [k, v] of Object.entries(a)) {
        const s = typeof v === 'string' ? v : JSON.stringify(v);
        o[k] = s && s.length > 400 ? `[${s.length} chars omitted — already saved to the workspace; use read_file to view]` : v;
      }
      return { ...c, function: { ...c.function, arguments: o } };
    });
  }
  /* Keep history inside the context window: shrink old tool payloads, then drop oldest turns. */
  function fit(messages, numCtx, keepTail = 8) {
    const limit = numCtx * 3.2 * 0.72;
    const total = () => messages.reduce((n, m) => n + approx(m), 0);
    const out = messages.map((m) => ({ ...m }));
    // Images are only needed in the current turn; resending old base64 every request is slow and wastes context.
    let lastUser = -1;
    for (let i = out.length - 1; i >= 0; i--) if (out[i].role === 'user' && !String(out[i].content).startsWith('<tool_response')) { lastUser = i; break; }
    for (let i = 0; i < lastUser; i++) if (out[i].images) { delete out[i].images; out[i].content = String(out[i].content) + '\n[image attached earlier — no longer shown]'; }
    const cut = Math.max(0, out.length - keepTail);
    for (let i = 0; i < cut; i++) {
      const m = out[i];
      if (m.role === 'assistant' && m.tool_calls) m.tool_calls = compactArgs(m.tool_calls);
      if (m.role === 'tool' && m.content.length > 500) m.content = m.content.slice(0, 450) + '…[truncated]';
      if (m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('<tool_response') && m.content.length > 700) m.content = m.content.slice(0, 650) + '…[truncated]</tool_response>';
    }
    let t = total();
    let guard = 0;
    while (t > limit && out.length > 3 && guard++ < 500) {
      let j = out.findIndex((m) => m.role === 'user' && !String(m.content).startsWith('<tool_response'));
      // drop the oldest chunk up to (not including) the next real user message
      let k = out.findIndex((m, idx) => idx > j && m.role === 'user' && !String(m.content).startsWith('<tool_response'));
      if (k < 0 || j < 0) break; // only the current turn remains
      out.splice(0, k);
      t = total();
    }
    return out;
  }

  async function workspaceListing() {
    const all = await OS.store.all();
    if (!all.length) return 'Workspace is empty.';
    const lines = all.slice(0, 60).map((f) => `- ${f.path} (${OS.tools.kb(f.size)})`);
    return `Workspace files (${all.length}):\n${lines.join('\n')}${all.length > 60 ? '\n- …more (use organize_files list)' : ''}`;
  }

  /* Smart tool selection: offering only the tools a request can plausibly need makes every model call
     much cheaper (the tool schemas are thousands of tokens that a local CPU/GPU must read every step). */
  const ROUTES = [
    [/\b(pdf|docx?|word|documents?|report|letter|memo|essay|article|proposal|plan|contract|resume|cv|brief|whitepaper|e-?book|book|guide|manual|handout|newsletter|minutes|policy|sop|readme|markdown|notes?|summary|checklist|cheat ?sheet|template|script|story|blog)\b/i, ['create_document']],
    [/\b(excel|spreadsheets?|xlsx|csv|workbook|budget|forecast|financial model|model|tracker|ledger|invoice|pivot|formulas?|table)\b/i, ['create_spreadsheet']],
    [/\b(slides?|deck|powerpoint|pptx|presentation|pitch)\b/i, ['create_presentation']],
    [/\b(zip|archive|package|bundle|compress)\b/i, ['create_archive']],
    [/\b(web ?sites?|landing|web ?pages?|web ?app|html|css|game|portfolio|dashboard|microsite)\b/i, ['create_website']],
    [/\b(code|app|apps|script|program|project|api|bot|cli|python|javascript|node|react|backend|library|function|class|repo|software|tool)\b/i, ['create_code_project', 'run_python']],
    [/\b(images?|logo|icon|svg|illustrations?|diagram|poster|banner|picture|photo|art|graphic|brand|infographic)\b/i, ['create_image', 'create_chart']],
    [/\b(chart|graph|plot|visuali[sz]e)\b/i, ['create_chart']],
    [/\b(video|mp4|animation|animate|clip|promo|reel)\b/i, ['create_video']],
    [/\b(analy[sz]e|calculate|compute|data|statistics|stats|pandas|numpy|simulate|dataset|regression|math)\b/i, ['run_python', 'create_chart']],
    [/\b(convert|transform|export)\b/i, ['convert_file']],
  ];
  const CORE = ['update_plan', 'read_file', 'edit_file', 'inspect_file', 'write_file', 'organize_files', 'search_files', 'run_javascript', 'deliver'];
  function routeTools(text, s, hasAtts) {
    if (s.smartTools === false) return null;
    const t = String(text || '');
    const want = new Set(CORE);
    let cats = 0;
    for (const [re, names] of ROUTES) if (re.test(t)) { names.forEach((n) => want.add(n)); cats++; }
    if (hasAtts) ['convert_file', 'run_python', 'create_document', 'create_spreadsheet'].forEach((n) => want.add(n));
    if (/\b(research|search|look ?up|latest|current|news|sources?|cite|online|price|compare|find out)\b|https?:\/\//i.test(t)) { want.add('web_search'); want.add('web_fetch'); }
    if (/\b(remember|forget|memory|my preferences?|from now on|always)\b/i.test(t)) ['memory_save', 'memory_search', 'memory_forget'].forEach((n) => want.add(n));
    if (cats >= 3 || (cats >= 2 && t.length > 500)) want.add('delegate');
    if (!cats && !hasAtts) return null; // vague request: offer everything
    want.cats = cats;
    return want;
  }

  /* Tools offered to the model, honouring the user's settings. */
  const MEM_TOOLS = /^memory_/;
  function toolsFor(s, depth = 0, only = null) {
    return OS.tools.defs.filter((d) => {
      const n = d.function.name;
      if (only && !only.has(n)) return false;
      if (n === 'delegate' && (s.subAgents === false || depth > 0)) return false;
      if (/^web_/.test(n) && s.webAccess === false) return false;
      if (MEM_TOOLS.test(n) && s.memoryOn === false) return false;
      return true;
    });
  }
  async function buildSystem(s, mode, extra = '', only = null) {
    const tools = toolsFor(s, 0, only);
    let sys = BASE_PROMPT;
    const p = PERSONAS[s.persona] || PERSONAS.auto;
    if (p.prompt) sys += '\n\n' + p.prompt;
    if (s.systemExtra && s.systemExtra.trim()) sys += '\n\nUSER INSTRUCTIONS (always apply):\n' + s.systemExtra.trim();
    try { const mb = await OS.memory.promptBlock(s); if (mb) sys += '\n\n' + mb; } catch (e) {}
    sys += '\n\n' + (await workspaceListing());
    sys += '\nToday: ' + new Date().toString().slice(0, 33);
    if (mode === 'prompt') sys += PROMPT_MODE(tools);
    return sys + extra;
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /**
   * run({chat, text, images, settings, signal, emit, client})
   * chat.messages holds Ollama-format history (no system message).
   * Simple document requests take the quick lane (js/quick.js); everything else uses the full agent loop.
   */
  async function run({ chat, text, images, settings: s, signal, emit, client }) {
    const files = new Set();
    const ctx = {
      settings: s, signal,
      status: (t) => emit({ type: 'status', text: t }),
      onFile: (rec, v) => { files.add(rec.path); emit({ type: 'file', path: rec.path, size: rec.size, verification: v }); },
      onPlan: (steps) => emit({ type: 'plan', steps }),
      onDeliver: (d) => emit({ type: 'deliver', ...d }),
      client, emit, depth: 0,
      listModels: async () => { try { return (await client.tags()).map((m) => m.name); } catch (e) { return []; } },
    };
    let model = s.model;
    if (!model) throw new Error('No model selected. Open Settings and choose an Ollama model.');
    emit({ type: 'phase', phase: 'understand' });
    emit({ type: 'status', text: 'Checking the model…' });

    const caps = await client.show(model);
    const hasAtts = /\[Attached files saved in the workspace/.test(text);

    // ---- quick lane: one streamed call, no tool schemas ----
    if (OS.quick && (!images || !images.length) && OS.quick.detect(text, { hasAtts, chat, s })) {
      try { return await OS.quick.run({ chat, text, settings: s, signal, emit, client, caps }); }
      catch (e) {
        if (e && e.name === 'AbortError') throw e;
        if (!(e instanceof OS.quick.QuickFail) && (e && (e.name === 'NetError' || e.status === 404))) throw e;
        emit({ type: 'draft-clear' });
        emit({ type: 'toast', text: 'Quick mode could not finish (' + String((e && e.message) || e).slice(0, 80) + ') — switching to the full agent.' });
        emit({ type: 'status', text: 'Switching to the full agent…' });
      }
    }

    let mode = s.toolMode === 'prompt' ? 'prompt' : s.toolMode === 'native' ? 'native' : caps.tools === false ? 'prompt' : 'native';
    const canThink = caps.thinking === true && s.think;
    const useTools = s.agentMode !== false;
    if (images && images.length && caps.vision === false) { emit({ type: 'toast', text: model + ' has no vision support — images were saved but not shown to the model.' }); images = []; }

    const histLenBeforeTurn = chat.messages.length;
    const userMsg = { role: 'user', content: text };
    if (images && images.length) userMsg.images = images;
    chat.messages.push(userMsg);

    const numCtx = s.numCtx || 16384;
    const options = { temperature: s.temperature, num_ctx: numCtx, num_predict: s.numPredict || -1 };
    if (s.topP) options.top_p = s.topP;
    if (s.seed) options.seed = s.seed;
    const names = OS.tools.defs.map((d) => d.function.name);
    const routed = useTools ? routeTools(text, s, hasAtts || (images && images.length > 0)) : null;
    const seen = new Map();
    let retriesBad = 0, loopRetries = 0, totalSteps = 0, nudged = false, deliverCalled = false, toolRuns = 0;
    let curModel = model;
    let sysExtra = '';
    let sysCache = { key: '', val: '' };
    const getSystem = async () => {
      const key = [mode, toolRuns, sysExtra, curModel].join('|');
      if (sysCache.key !== key) sysCache = { key, val: await buildSystem(s, mode, sysExtra, routed) };
      return sysCache.val;
    };
    const wordsOf = (t) => (String(t).match(/\S+/g) || []).length;

    async function loop(maxSteps, label) {
      for (let step = 0; step < maxSteps; step++) {
        if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
        totalSteps++;
        const system = { role: 'system', content: await getSystem() };
        const req = [system, ...fit(chat.messages, numCtx)];
        let content = '', thinking = '', calls = [], usage = null, looped = false;
        emit({ type: 'step-start', step: totalSteps });
        const doChat = async (m) => {
          let t0 = Date.now(), got = false, chunks = 0, queued = false, loopAt = 0;
          const tick = setInterval(() => {
            const secs = Math.round((Date.now() - t0) / 1000);
            if (queued) return emit({ type: 'status', text: 'Waiting for your other chat to finish its model step…' });
            if (!got) {
              const nativeTools = useTools && m === 'native';
              emit({ type: 'status', text: (totalSteps === 1 && secs > 12 ? 'Loading the model and reading your request · ' : nativeTools ? 'Model is working · ' : 'Waiting for the model · ') + secs + 's' + (nativeTools && secs > 25 ? ' (a tool call arrives all at once when finished)' : '') });
            }
          }, 1000);
          try {
            const stream = client.chat({
              model: curModel, messages: req, tools: useTools && m === 'native' ? toolsFor(s, 0, routed) : undefined, options,
              think: canThink ? true : (caps.thinking === true ? false : undefined), keepAlive: s.keepAlive, signal,
              onWait: () => { queued = true; }, onStart: () => { queued = false; t0 = Date.now(); },
            });
            for await (const part of stream) {
              const mm = part.message || {};
              if (mm.thinking) { got = true; thinking += mm.thinking; emit({ type: 'thinking', delta: mm.thinking }); }
              if (mm.content) {
                got = true; chunks++;
                content += mm.content; emit({ type: 'text', delta: mm.content });
                if (content.length > 1500 && content.length - loopAt > 500) {
                  loopAt = content.length;
                  const li = OS.ollama.detectLoop(content);
                  if (li >= 0) { content = content.slice(0, li); looped = true; break; }
                }
                if (chunks % 8 === 0) { const secs = Math.max(1, (Date.now() - t0) / 1000); emit({ type: 'status', text: `Writing · ${wordsOf(content).toLocaleString()} words · ${(chunks / secs).toFixed(0)} tok/s` }); }
              }
              if (mm.tool_calls && mm.tool_calls.length) { got = true; calls.push(...mm.tool_calls); }
              if (part.done) usage = { prompt: part.prompt_eval_count, out: part.eval_count };
            }
          } finally { clearInterval(tick); }
        };
        try { await doChat(mode); }
        catch (e) {
          if (e.status === 400 && /tool/i.test(e.message) && mode === 'native') {
            mode = 'prompt';
            emit({ type: 'toast', text: model + ' lacks native tool support — switched to text tool-calling mode.' });
            req[0] = { role: 'system', content: await getSystem() };
            content = ''; thinking = ''; calls = [];
            emit({ type: 'text-reset' });
            await doChat(mode);
          } else if (e.status === 400 && /think/i.test(e.message)) { caps.thinking = false; step--; totalSteps--; continue; }
          else throw e;
        }
        if (usage) emit({ type: 'usage', ...usage });

        if (looped && !calls.length) {
          if (loopRetries++ < 2) {
            emit({ type: 'toast', text: 'The model started repeating itself — stopped it and asked for a fresh, shorter attempt.' });
            chat.messages.push({ role: 'assistant', content: content.slice(0, 300) || '(no output)' });
            chat.messages.push({ role: 'user', content: 'Your last reply got stuck repeating itself and was cut off. Do not repeat. Be concise and call the right tool now with the finished content.' });
            emit({ type: 'text-reset' });
            continue;
          }
          throw new Error('The model got stuck repeating itself. Try a different or larger model (Settings → Models), or lower the temperature.');
        }

        // models sometimes emit <think> in content
        const tm = content.match(/<think>([\s\S]*?)<\/think>/);
        if (tm) { thinking += tm[1]; content = content.replace(/<think>[\s\S]*?<\/think>/g, '').trim(); }

        // text-format tool calls (prompt mode, or native models that wrote them as text)
        let badCalls = 0;
        if (useTools && !calls.length && content) {
          const pr = OS.ollama.parseTextToolCalls(content, names);
          if (pr.calls.length) { calls = pr.calls; if (mode === 'native') content = pr.text; }
          badCalls = pr.invalid || 0;
        }
        const asst = { role: 'assistant', content };
        if (mode === 'native' && calls.length) asst.tool_calls = calls.map((c) => ({ function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? safeParse(c.function.arguments) : c.function.arguments || {} } }));
        chat.messages.push(asst);
        emit({ type: 'step-end', content, hasCalls: calls.length > 0 });

        if (!calls.length && badCalls && retriesBad++ < 3) {
          chat.messages.push({ role: 'user', content: 'Your <tool_call> block was not valid JSON, so nothing ran. Re-send it as strict JSON: escape double quotes inside strings as \\" and newlines as \\n, no trailing commas.' });
          emit({ type: 'status', text: 'Repairing malformed tool call…' });
          continue;
        }
        if (!calls.length) {
          // nudge once if the model dumped a deliverable into chat instead of using tools
          if (useTools && !nudged && toolRuns === 0 && label === 'main' && CREATE_RE.test(text) && (/```/.test(content) || content.length > 700)) {
            nudged = true;
            chat.messages.push({ role: 'user', content: 'Do not paste deliverables into chat. Save them to the workspace with the create_* / write_file tools now, then call deliver. (If no file was actually requested, just reply "OK".)' });
            emit({ type: 'status', text: 'Nudging model to use tools…' });
            continue;
          }
          return;
        }

        const results = [];
        for (const c of calls) {
          if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const name = c.function.name;
          let args = c.function.arguments;
          if (typeof args === 'string') args = safeParse(args);
          const id = 'c' + Math.random().toString(36).slice(2, 9);
          emit({ type: 'phase', phase: PHASE_OF[name] || 'execute' });
          emit({ type: 'status', text: 'Running ' + name + (args && args.path ? ' · ' + args.path : '') + '…' });
          emit({ type: 'tool-start', id, name, args });
          const key = name + JSON.stringify(args);
          const n = (seen.get(key) || 0) + 1;
          seen.set(key, n);
          let res;
          if (!toolsFor(s).some((d) => d.function.name === name)) res = { ok: false, error: 'The tool "' + name + '" is turned off in Settings. Use another approach.', summary: '✗ tool disabled' };
          else if (n > 2 && !/^(update_plan|deliver|organize_files|search_files|read_file|inspect_file|memory_search|web_search)$/.test(name)) res = { ok: false, error: 'You already made this exact call twice. Change your approach (different arguments, a different tool) or call deliver.', summary: '✗ repeated call blocked' };
          else res = await OS.tools.run(name, args, ctx);
          toolRuns++;
          emit({ type: 'tool-end', id, name, result: res });
          if (name === 'deliver') deliverCalled = true;
          results.push({ name, res });
        }
        for (const { name, res } of results) {
          const payload = compactResult(res);
          if (mode === 'native') chat.messages.push({ role: 'tool', tool_name: name, content: payload });
        }
        if (badCalls) chat.messages.push({ role: 'user', content: `Note: ${badCalls} of your <tool_call> blocks were malformed JSON and were skipped. Re-send them as strict JSON (escape quotes and newlines inside strings).` });
        if (mode === 'prompt') chat.messages.push({ role: 'user', content: results.map(({ name, res }) => `<tool_response name="${name}">${compactResult(res)}</tool_response>`).join('\n') + '\nContinue. When all deliverables are created and checked, call deliver.' });
        if (deliverCalled) return;
        // Every deliverable this run was asked for exists and verified clean: don't pay for another model round trip just to say so.
        if (label === 'main' && files.size && results.length && results.every(({ name, res }) => /^create_(document|spreadsheet|presentation|chart|image|archive)$/.test(name) && res && res.ok !== false && !(res.verification && res.verification.warnings && res.verification.warnings.length)) && toolRuns === results.length && routed && routed.cats === 1 && !/\b(and|also|plus|then|as well|both|with)\b/i.test(text) && files.size <= 2) {
          const summary = `Created ${[...files].join(', ')}. ` + results.map(({ res }) => res.summary).filter(Boolean).join(' · ');
          emit({ type: 'deliver', summary, files: [...files] });
          deliverCalled = true;
          chat.messages.push({ role: 'assistant', content: 'Created ' + [...files].join(', ') + '.' });
          return;
        }
        await sleep(0);
      }
      emit({ type: 'toast', text: 'Reached the step limit for this run.' });
    }

    try {
      await loop(s.maxSteps || 24, 'main');
    } catch (e) {
      /* Defense-in-depth: a model can go completely silent generating a large create_document
         argument inside a native tool call (nothing streams until the whole call is assembled),
         which trips the stall timer even though quick-mode routing missed this request. If that
         happens on the very first step — before any tool ran or anything was delivered — and the
         request reads like a plain "write me a PDF/Word/Markdown/text doc" ask, retry once through
         the quick lane (plain streamed text, no tool schemas) instead of failing outright. */
      const looksLikePlainDoc = OS.quick && s.quickMode !== false
        && /\b(pdf|docx|\.md\b|markdown|\.txt\b|plain[- ]?text|text file)\b/i.test(text)
        && /\b(create|make|build|generate|write|draft|produce|prepare|compose|put together|give me|i need|i want|can you|could you|please)\b/i.test(text)
        && String(text || '').trim().length <= 1400 && !(images && images.length);
      if (e && e.name === 'StallError' && totalSteps <= 1 && toolRuns === 0 && !deliverCalled && looksLikePlainDoc) {
        chat.messages.length = histLenBeforeTurn; // drop this turn's partial (failed) attempt, keep prior history
        emit({ type: 'draft-clear' });
        emit({ type: 'toast', text: "The model went silent building that in one tool call — retrying as a plain streamed document instead." });
        emit({ type: 'status', text: 'Switching to quick mode…' });
        return await OS.quick.run({ chat, text, settings: s, signal, emit, client, caps });
      }
      throw e;
    }

    // Self-review pass: a second look at the finished files against the original request. Skipped for small jobs, where it only costs time.
    const substantial = files.size >= 2 || toolRuns >= 5 || text.length > 500;
    if (s.selfReview && useTools && files.size && substantial && !deliverCalled && !signal.aborted) {
      emit({ type: 'phase', phase: 'review' });
      emit({ type: 'status', text: 'Reviewing deliverables…' });
      if (s.reviewModel) curModel = s.reviewModel;
      deliverCalled = false;
      chat.messages.push({ role: 'user', content: `[REVIEW PASS — automated] Re-read the original request:\n"""${text.slice(0, 1500)}"""\nFiles created this run: ${[...files].join(', ')}.\nFor each important deliverable use inspect_file / read_file and check: everything requested is present; no placeholders or truncated sections; numbers and names agree across files; spreadsheet formulas are sensible; formatting is clean. Fix real problems with edit_file or by re-creating (no cosmetic churn). When it all meets the request, call deliver with the final summary.` });
      await loop(Math.min(s.maxSteps || 24, 12), 'review');
    }
    emit({ type: 'phase', phase: 'deliver' });
    return { files: [...files], steps: totalSteps };
  }

  function safeParse(s) { try { return JSON.parse(s); } catch (e) { return OS.ollama.repairJson ? (() => { try { return JSON.parse(OS.ollama.repairJson(s)); } catch (e2) { return {}; } })() : {}; } }
  function compactResult(r) {
    const o = { ...r };
    delete o.details;
    let s = JSON.stringify(o);
    if (s.length > 3500) s = s.slice(0, 3400) + '…[truncated]"}';
    return s;
  }

  OS.agent = { run, PERSONAS, BASE_PROMPT, fit, toolsFor, routeTools, buildSystem, workspaceListing, PROMPT_MODE, safeParse, compactResult };
})(typeof window !== 'undefined' ? window : globalThis);
