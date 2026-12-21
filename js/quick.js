/* Quick create: the fast lane for simple document requests ("make a PDF about X").
   One streamed model call with a tiny prompt and NO tool schemas, then the file is built locally.
   Why: the full agent loop sends ~20 tool definitions and makes the model write the whole document inside a
   tool-call argument, which local models can't stream, so the UI looks frozen. This path streams visible
   progress, finishes in one round trip, and falls back to the agent loop if anything goes wrong. */
(function (g) {
  const OS = (g.OS = g.OS || {});

  const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
  const FORMATS = [
    ['pdf', /\bpdf\b/i],
    ['docx', /\.docx\b|\bdocx\b|\bword (?:doc|document|file|format)\b|\bms word\b|\bmicrosoft word\b|\bin word\b|\bas (?:a )?word\b/i],
    ['md', /\bmarkdown\b|\.md\b/i],
    ['txt', /\.txt\b|\bplain[- ]?text\b|\btext file\b/i],
  ];
  const MAKE = /\b(create|make|build|generate|write|draft|produce|prepare|compose|put together|give me|i need|i want|can you|could you|please)\b|\b(pdf|docx|document)\s+(of|about|on|for|that|with|explaining|covering|containing)\b/i;
  /* anything that is not a plain document, or that works on existing files, goes to the full agent.
     Two tiers:
     - ALWAYS: artifact-type words that are essentially never the mere TOPIC of a document (nobody writes
       "a PDF about spreadsheets" meaning they want a spreadsheet) — bare mention always routes to the full agent.
     - CONTEXTUAL: generic nouns ("code", "chart", "diagram", "python", "html"…) that are extremely common as
       plain subject matter ("a PDF on the solidity code", "a report on chart patterns") but can also name a
       second deliverable ("write a script and also a PDF"). These only block when they are the direct object
       of a creation verb (the thing being asked for), not just a word appearing anywhere in the request. */
  const ALWAYS_BLOCK = /\b(spreadsheets?|excel|xlsx|csv|workbook|slides?|deck|powerpoint|pptx|presentation|zip|archive|bundle|web ?site|landing page|web ?app|\bapp\b|video|mp4|logo|svg|edit|update|modify|fix|revise|rewrite|convert|translate|summari[sz]e|proofread|merge|combine|split|extract|rename|delete|remove|inspect|attached|attachment|upload|uploads|outputs)\b|\buploads\/|\boutputs\//i;
  const CTX_WORD = 'images?|charts?|graphs?|diagrams?|scripts?|python|javascript|html|code|programs?';
  const CTX_RE = new RegExp('\\b(?:' + CTX_WORD + ')\\b', 'i');
  const CTX_VERB = '(?:create|make|build|generate|write|draft|produce|prepare|compose|design|develop|put together|code up)';
  const CTX_FORMAT_WORD = 'pdf|docx?|word|markdown|txt|document|report|file|doc';
  const CTX_FILLER = '(?:(?!' + CTX_FORMAT_WORD + ')\\w+\\s+){0,2}';
  const CTX_DIRECT_OBJECT = new RegExp(CTX_VERB + '\\s+(?:an?\\s+|the\\s+|some\\s+|me\\s+(?:an?\\s+)?)?' + CTX_FILLER + '\\b(?:' + CTX_WORD + ')\\b', 'i');
  const BLOCK = { test: (t) => ALWAYS_BLOCK.test(t) || (CTX_RE.test(t) && CTX_DIRECT_OBJECT.test(t)) };
  const WEB = /\b(research|search|look ?up|latest|current(?:ly)?|up[- ]to[- ]date|news|today|this (?:week|month|year)|cite|citations?|sources?|references?|statistics|market (?:size|data)|live price)\b|https?:\/\//i;
  const REF = /\b(it|that|this|these|those|the (?:document|doc|file|pdf|report|one))\b/i;

  const wc = (t) => (String(t).match(/\S+/g) || []).length;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /* Decide whether a request qualifies for the fast lane. Returns {formats, words} or null. */
  function detect(text, { hasAtts, chat, s }) {
    if (!s || s.quickMode === false || s.agentMode === false) return null;
    const t = String(text || '').trim();
    if (!t || t.length > 1400 || hasAtts) return null;
    if (BLOCK.test(t)) return null;
    const formats = FORMATS.filter(([, re]) => re.test(t)).map(([k]) => k);
    if (!formats.length) return null;
    if (!MAKE.test(t)) return null;
    if (chat && chat.messages && chat.messages.length && REF.test(t)) return null;
    if (s.webAccess !== false && WEB.test(t)) return null;
    let words = 0;
    const pg = t.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve)[- ]?(?:\+|-)?\s*pages?\b/i);
    if (pg) words = (NUM[pg[1].toLowerCase()] || +pg[1]) * 420;
    const wd = t.match(/\b(\d[\d,]*)[- ]?words?\b/i);
    if (wd) words = +wd[1].replace(/,/g, '');
    if (!words) words = /\b(short|brief|quick|one[- ]pager|cheat ?sheet|summary|simple)\b/i.test(t) ? 450 : 750;
    if (words > 6000) return null;
    return { formats: formats.length > 2 ? formats.slice(0, 2) : formats, words: clamp(Math.round(words), 120, 6000) };
  }

  function cleanDoc(raw) {
    let t = String(raw || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/\r/g, '');
    t = t.trim();
    const fence = t.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i);
    if (fence) t = fence[1].trim();
    // drop a chatty first line ("Sure! Here's your document:") that precedes the real heading
    const lines = t.split('\n');
    const h = lines.findIndex((l) => /^#{1,3}\s+\S/.test(l));
    if (h > 0 && h <= 4 && lines.slice(0, h).every((l) => !l.trim() || /^(sure|certainly|here|of course|okay|ok|absolutely|great|below)\b/i.test(l.trim()) || /:\s*$/.test(l.trim()))) t = lines.slice(h).join('\n');
    // drop a chatty sign-off
    t = t.replace(/\n+(?:---\s*\n+)?(?:let me know|i hope this|feel free to|would you like|if you(?:'d| would) like)[^\n]*$/i, '').trim();
    return t;
  }
  function deriveTitle(text) {
    let t = String(text || '').replace(/\b(please|can you|could you|i (?:need|want)|make|create|build|generate|write|draft|produce|prepare|compose|give me|me|a|an|the|pdf|docx|word|document|doc|file|markdown|txt|one[- ]page|short|brief|simple|about|on|of|for|that|explaining|covering)\b/gi, ' ').replace(/[^\w\s'&-]/g, ' ').replace(/\s+/g, ' ').trim();
    t = t.split(' ').slice(0, 9).join(' ');
    return t ? t.charAt(0).toUpperCase() + t.slice(1) : 'Document';
  }

  class QuickFail extends Error {}

  async function exists(path) { try { return !!(await OS.store.get(path)); } catch (e) { return false; } }

  async function run({ chat, text, settings: s, signal, emit, client, caps }) {
    const t0 = Date.now();
    const plan = detect(text, { hasAtts: false, chat, s });
    if (!plan) throw new QuickFail('not a quick request');
    const { formats, words } = plan;
    const numCtx = s.numCtx || 16384;
    const userCap = s.numPredict && s.numPredict > 0 ? s.numPredict : 0;
    const wantTok = clamp(Math.round(words * 1.55) + 350, 900, 12000);
    const cap = userCap ? Math.min(wantTok, Math.max(userCap, 900)) : wantTok;

    let sys = 'You are a professional writer. Write the COMPLETE document the user asks for, as clean Markdown.\n'
      + 'RULES:\n'
      + '- Output ONLY the document itself: no preface, no closing remarks, and no code fences around it.\n'
      + "- Begin with a single '# Title' line, then the content. Use '##' headings, short paragraphs, bullet lists and tables where they help. Pipe tables need a header separator row.\n"
      + '- Be specific and substantive: concrete facts, figures and examples. Never use placeholders, lorem ipsum or "[insert …]".\n'
      + `- Length: about ${words} words${words >= 380 ? ` (roughly ${Math.max(1, Math.round(words / 420))} page${words >= 630 ? 's' : ''})` : ''}. Stop as soon as the document is complete.\n`
      + '- Write in the same language as the request.\n'
      + (formats.includes('pdf') ? '- The PDF font supports Latin text only: avoid emoji and exotic symbols.\n' : '');
    if (s.systemExtra && s.systemExtra.trim()) sys += '\nUSER INSTRUCTIONS (always apply):\n' + s.systemExtra.trim() + '\n';
    try { if (OS.memory) { const mb = await OS.memory.promptBlock(s); if (mb) sys += '\n' + mb + '\n'; } } catch (e) {}

    const options = { temperature: s.temperature, num_ctx: numCtx, num_predict: cap };
    if (s.topP) options.top_p = s.topP;
    if (s.seed) options.seed = s.seed;
    let think = caps && caps.thinking === true ? false : undefined; // reasoning is slow and useless here

    emit({ type: 'phase', phase: 'understand' });
    emit({ type: 'status', text: 'Quick mode · writing in one pass' });
    emit({ type: 'phase', phase: 'execute' });

    let raw = '', loopCut = false, lastReason = '', tokens = 0;
    const base = [{ role: 'system', content: sys }, { role: 'user', content: text }];
    let lastDraft = 0, loopAt = 0;

    const pass = async (messages, label) => {
      const started = Date.now();
      let n = 0, got = false;
      const tick = setInterval(() => {
        const secs = Math.round((Date.now() - started) / 1000);
        if (!got) emit({ type: 'status', text: `Waiting for ${s.model} to start · ${secs}s` + (secs > 20 ? ' (first run loads the model into memory)' : '') });
      }, 1000);
      try {
        const stream = client.chat({ model: s.model, messages, options, think, keepAlive: s.keepAlive, signal, onWait: () => emit({ type: 'status', text: 'Waiting for your other chat to finish its model step…' }) });
        for await (const part of stream) {
          const mm = part.message || {};
          if (mm.content) {
            got = true; n++; tokens++;
            raw += mm.content;
            const now = Date.now();
            if (now - lastDraft > 250) {
              lastDraft = now;
              const secs = Math.max(1, (now - started) / 1000);
              const w = wc(raw);
              emit({ type: 'draft', text: raw.slice(-1800), words: w });
              emit({ type: 'status', text: `Writing ${label}· ${w.toLocaleString()} words · ${(n / secs).toFixed(0)} tok/s` });
            }
            if (raw.length > 1200 && raw.length - loopAt > 500) {
              loopAt = raw.length;
              const li = OS.ollama.detectLoop(raw);
              if (li >= 0) { raw = raw.slice(0, li); loopCut = true; break; }
            }
          } else if (mm.thinking) { got = true; }
          if (part.done) lastReason = part.done_reason || 'stop';
        }
      } finally { clearInterval(tick); }
    };

    try { await pass(base, ''); }
    catch (e) {
      if (e && e.status === 400 && /think/i.test(e.message)) { think = undefined; raw = ''; await pass(base, ''); }
      else throw e;
    }
    // hit the length cap mid-document: ask the model to carry on (at most twice)
    for (let k = 0; k < 2 && lastReason === 'length' && !loopCut && !signal.aborted; k++) {
      const msgs = [...base, { role: 'assistant', content: raw }, { role: 'user', content: 'Continue the document exactly where you stopped. Do not repeat anything and do not add commentary. If it was already complete, reply with nothing.' }];
      lastReason = '';
      await pass(msgs, '(continuing) ');
    }
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const md = cleanDoc(raw);
    if (wc(md) < 40) throw new QuickFail('model returned too little text');

    emit({ type: 'draft-clear' });
    emit({ type: 'phase', phase: 'inspect' });
    emit({ type: 'status', text: 'Building ' + formats.map((f) => f.toUpperCase()).join(' + ') + '…' });
    const title = (md.match(/^#\s+(.+)$/m) || [])[1] || deriveTitle(text);
    let stem = 'outputs/' + (OS.tools.slug(title) || 'document'), n = 1;
    while ((await Promise.all(formats.map((f) => exists(stem + (n > 1 ? '-' + n : '') + '.' + f)))).some(Boolean) && n < 50) n++;
    if (n > 1) stem += '-' + n;

    const files = [];
    const toolId = 'q' + Math.random().toString(36).slice(2, 8);
    const args = { path: stem + '.' + formats[0], formats, title, content: md };
    emit({ type: 'tool-start', id: toolId, name: 'create_document', args });
    const ctx = {
      settings: s, signal, client, emit, depth: 0,
      onFile: (rec, v) => { files.push(rec.path); emit({ type: 'file', path: rec.path, size: rec.size, verification: v }); },
      status: (t2) => emit({ type: 'status', text: t2 }),
    };
    const res = await OS.tools.run('create_document', args, ctx);
    emit({ type: 'tool-end', id: toolId, name: 'create_document', result: res });
    if (res && res.ok === false) throw new QuickFail('build failed: ' + (res.error || res.summary));
    if (!files.length) throw new QuickFail('no file produced');

    const secs = Math.round((Date.now() - t0) / 1000);
    const wcount = wc(md);
    const summary = `Created “${title}” — ${wcount.toLocaleString()} words in ${secs}s${loopCut ? ' (the model started repeating itself, so I trimmed it at that point)' : ''}${lastReason === 'length' ? ' (hit the length limit; raise "Max tokens per reply" if it ends early)' : ''}. Ask me to change anything — e.g. “make it shorter”, “add a section on …”.`;
    emit({ type: 'deliver', summary, files });
    emit({ type: 'phase', phase: 'deliver' });

    // keep history consistent so follow-up edits work in the normal agent loop
    chat.messages.push({ role: 'user', content: text });
    chat.messages.push({ role: 'assistant', content: `I created ${files.join(', ')} ("${title}", ${wcount} words). Source Markdown is stored with the file, so it can be changed with edit_file.` });
    return { files, steps: 1, quick: true, tokens };
  }

  OS.quick = { detect, run, cleanDoc, deriveTitle, QuickFail };
})(typeof window !== 'undefined' ? window : globalThis);
