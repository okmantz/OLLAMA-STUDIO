/* The tool library: what the model can actually DO. Every creator auto-verifies its output. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const st = () => OS.store;
  const B = () => OS.builders;
  const V = () => OS.verify;
  const ext = (p) => (String(p).split('.').pop() || '').toLowerCase();
  const setExt = (p, e) => String(p).replace(/\.(docx|pdf|txt|md|html|htm|xlsx|csv|pptx|zip|svg|png|jpg)$/i, '') + '.' + e;
  const outPath = (p) => { p = st().norm(p); return p.includes('/') ? p : 'outputs/' + p; };
  const slug = (s) => String(s || 'untitled').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'untitled';
  const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const parseMaybe = (v) => { if (typeof v === 'string') { try { return JSON.parse(v); } catch (e) {} } return v; };
  const kb = (n) => (n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB');

  const P = {
    s: (description, extra = {}) => ({ type: 'string', description, ...extra }),
    n: (description) => ({ type: 'number', description }),
    b: (description) => ({ type: 'boolean', description }),
    a: (description, items) => ({ type: 'array', description, items: items || { type: 'string' } }),
    o: (description, properties) => ({ type: 'object', description, ...(properties ? { properties } : {}) }),
  };
  const def = (name, description, properties, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

  const defs = [
    def('update_plan', 'Create or update your task plan. Call this FIRST for any request with more than one deliverable or more than ~3 steps, then call it again as steps complete (status: pending | in_progress | done). The user sees this live.', { steps: P.a('Ordered steps', P.o('A step', { text: P.s('What this step does'), status: P.s('pending | in_progress | done') })) }, ['steps']),
    def('create_document', 'Create a document from Markdown. Formats: docx (Word), pdf, txt, md, html. Supports headings, paragraphs, bold/italic/code/links, bullet and numbered lists (nested with 2-space indent), tables (pipe tables), block quotes, code blocks and horizontal rules. Write COMPLETE, substantive content — never placeholders. PDF output supports Latin-script text only (no emoji/CJK). Use `formats` to produce several formats of the same content in one call.', {
      path: P.s('File path or name, e.g. "outputs/business-plan.docx" (a bare name is placed in outputs/)'),
      title: P.s('Document title (added as a title if content has no # heading)'),
      content: P.s('The full document body in Markdown'),
      format: P.s('docx | pdf | txt | md | html (default: from file extension, else docx)'),
      formats: P.a('Optional: produce several formats at once, e.g. ["docx","pdf"]'),
      author: P.s('Optional author line'),
    }, ['path', 'content']),
    def('create_spreadsheet', 'Create an Excel workbook (.xlsx) or CSV. Each sheet has a name and `rows`: an array of rows, each row an array of cells; row 1 is normally the header. Numbers must be real numbers (not strings). Any string starting with "=" is a live Excel FORMULA (e.g. "=SUM(B2:B13)", "=B2*C2", "=IF(D2>0,\\"OK\\",\\"Review\\")") — use formulas for totals, margins, growth, projections instead of typing computed values. Column widths are set automatically. CSV writes one file per sheet.', {
      path: P.s('e.g. "outputs/financials.xlsx"'),
      format: P.s('xlsx (default) | csv'),
      sheets: P.a('Sheets', P.o('Sheet', { name: P.s('Sheet name (max 31 chars)'), rows: P.a('Array of rows; each row is an array of cell values', { type: 'array' }) })),
    }, ['path', 'sheets']),
    def('create_presentation', 'Create a PowerPoint (.pptx) deck. `slides` is an array; each slide has a `layout` and fields:\n- title: {title, subtitle}\n- section: {title, subtitle}\n- bullets (default): {title, bullets:[string]} (prefix a bullet with 2 spaces to indent)\n- two_column: {title, left_title, left:[..], right_title, right:[..]}\n- table: {title, table:{header:[..], rows:[[..]]}}\n- chart: {title, chart:{type:"bar|line|pie|doughnut|area", labels:[..], series:[{name, values:[numbers]}]}}\n- stats: {title, metrics:[{value:"$2.4M", label:"ARR"}] (max 4), bullets?}\n- quote: {quote, author}\n- image: {title, image:"workspace/path.png", caption}\nAny slide may include `notes` (speaker notes). Themes: midnight (default), clean, sunset, forest, mono. Keep bullets short (<= 12 words), 3-6 per slide.', {
      path: P.s('e.g. "outputs/pitch.pptx"'),
      title: P.s('Deck title (shown in footer)'),
      theme: P.s('midnight | clean | sunset | forest | mono'),
      author: P.s('Optional author'),
      slides: P.a('Slides', P.o('Slide')),
    }, ['path', 'slides']),
    def('create_archive', 'Package workspace files/folders (and optionally inline files) into a ZIP archive. Entries keep their folder structure relative to the common parent folder.', {
      path: P.s('Archive path, e.g. "outputs/business-plan-package.zip"'),
      files: P.a('Workspace file or folder paths to include'),
      extra: P.a('Optional inline files to add: [{path, content}]', P.o('Inline file', { path: P.s('path inside zip'), content: P.s('text content') })),
    }, ['path']),
    def('create_code_project', 'Create a complete multi-file code project (any language/framework) as a folder in the workspace and a ZIP of it. Provide EVERY file in full — working, runnable code, no stubs or "..." elisions. HTML/JS/JSON/CSS files are syntax-checked automatically; index.html projects can be previewed live by the user.', {
      name: P.s('Project name (folder name), e.g. "inventory-tracker"'),
      description: P.s('One-line description (used for README if none is provided)'),
      files: P.a('All project files', P.o('File', { path: P.s('Relative path inside the project, e.g. "src/app.js"'), content: P.s('Full file content') })),
      zip: P.b('Also produce a ZIP (default true)'),
    }, ['name', 'files']),
    def('create_image', 'Create an image. Mode "svg": write the SVG markup yourself (vector art, logos, icons, diagrams, illustrations; include viewBox and xmlns) and optionally rasterize to PNG. Mode "generate": produce a photo-real/AI image from `prompt` through the user\'s connected image model (only works if the user configured an image backend in Settings).', {
      path: P.s('e.g. "outputs/logo.svg" or "outputs/hero.png"'),
      svg: P.s('Complete SVG markup (mode svg)'),
      prompt: P.s('Text prompt (mode generate)'),
      negative_prompt: P.s('Optional negative prompt (generate)'),
      width: P.n('Pixel width (default 1024)'),
      height: P.n('Pixel height (default 1024)'),
      format: P.s('For svg mode: svg (default) | png | both'),
      steps: P.n('Sampling steps (generate, optional)'),
    }, ['path']),
    def('create_chart', 'Create a clean chart image (SVG and PNG) from data. Prefer this over hand-drawing charts in SVG.', {
      path: P.s('e.g. "outputs/revenue-chart"  (extension optional)'),
      type: P.s('bar | line | area | pie | doughnut'),
      title: P.s('Chart title'),
      labels: P.a('Category labels (x-axis or slices)'),
      series: P.a('Data series', P.o('Series', { name: P.s('Series name'), values: P.a('Numbers', { type: 'number' }) })),
      show_values: P.b('Print values on bars'),
    }, ['path', 'type', 'labels', 'series']),
    def('write_file', 'Write any text file (code, config, HTML, JSON, SVG, CSV, Markdown, scripts, LaTeX, etc.). Overwrites if it exists. For Office documents, PDFs, spreadsheets or slides use the dedicated create_* tools instead.', {
      path: P.s('e.g. "outputs/site/index.html"'),
      content: P.s('Full file content (text), or base64 if encoding=base64'),
      encoding: P.s('utf8 (default) | base64'),
    }, ['path', 'content']),
    def('read_file', 'Read a workspace file as text. Works for txt/md/code/json/csv, and extracts text from docx, xlsx, pptx, pdf and zip listings. Use it to review your own output or to read files the user uploaded (uploads/…).', { path: P.s('Workspace path'), offset: P.n('Character offset (default 0)'), max_chars: P.n('Max characters (default 12000)') }, ['path']),
    def('edit_file', 'Modify an existing file. For text/code files: apply exact find→replace edits (or full `content` replacement, or `append`). For files created by create_document / create_spreadsheet / create_presentation, edits apply to their editable source (Markdown for documents; JSON text for sheets and slides) and the file is regenerated, so formatting stays intact.', {
      path: P.s('Workspace path'),
      edits: P.a('Find/replace edits', P.o('Edit', { find: P.s('Exact text to find'), replace: P.s('Replacement text'), all: P.b('Replace every occurrence (default first only)') })),
      content: P.s('Replace the whole editable content'),
      append: P.s('Text to append to the end'),
    }, ['path']),
    def('inspect_file', 'Open a file the way a real application would and report its structure (pages, sheets, slides, word count, formulas, archive entries, syntax problems) plus a text preview. Creators run this automatically; call it again after edits or on uploaded files.', { path: P.s('Workspace path') }, ['path']),
    def('organize_files', 'Manage the workspace: list (tree), mkdir, move (also renames), copy, delete.', { action: P.s('list | mkdir | move | copy | delete'), path: P.s('Target path (folder or file); for list, optional folder'), to: P.s('Destination (move/copy)') }, ['action']),
    def('search_files', 'Find workspace files by name and by content (searches text, and the editable source of generated documents). Set deep=true to also extract text from docx/xlsx/pptx/pdf.', { query: P.s('Search terms (all must match)'), deep: P.b('Also search inside Office/PDF files') }, ['query']),
    def('convert_file', 'Convert a document or spreadsheet to another format: docx/pdf/html/md/txt for documents, xlsx/csv for spreadsheets.', { path: P.s('Source file'), to: P.s('Target format') }, ['path', 'to']),
    def('run_javascript', 'Run JavaScript in an isolated worker (no DOM) for calculations, data generation, parsing and transformations. Use console.log() for output and `return` a value. 15 s limit. Do your math here instead of guessing numbers.', { code: P.s('JavaScript source (async allowed, top-level await ok)') }, ['code']),
    def('run_python', 'Run Python in the browser (Pyodide). numpy, pandas, matplotlib, scipy and other bundled packages load automatically from imports; pure-Python PyPI packages (python-docx, openpyxl, reportlab, fpdf2, python-pptx…) can be listed in `packages`. The working directory is /work: files listed in `files` are copied in, and any file the script creates or changes in /work is saved to the workspace under the same relative path. First use downloads ~10 MB (cached).', { code: P.s('Python source'), packages: P.a('Extra PyPI packages to micropip-install'), files: P.a('Workspace files to copy into /work'), }, ['code']),
    def('deliver', 'Finish the task. Call this once everything is created, inspected and fixed. Provide a short summary of what you made and list the deliverable paths.', { summary: P.s('2-5 sentence summary for the user'), files: P.a('Paths of the finished deliverables') }, ['summary']),
  ];
  const defMap = Object.fromEntries(defs.map((d) => [d.function.name, d.function]));

  /* ---------- helpers ---------- */
  async function save(path, blob, source, ctx, opts = {}) {
    const rec = await st().put(path, blob, { source: source || null });
    const verification = await V().verify(rec);
    if (!opts.quiet && ctx && ctx.onFile) ctx.onFile(rec, verification);
    return { rec, verification };
  }
  function result(rec, verification, extra = {}) {
    const bits = [];
    if (verification.words) bits.push(verification.words + ' words');
    if (verification.pages) bits.push(verification.pages + ' pages');
    if (verification.slides) bits.push(verification.slides + ' slides');
    if (verification.sheets) bits.push(verification.sheets.length + ' sheet(s)');
    if (verification.formulas) bits.push(verification.formulas + ' formulas');
    if (verification.entries) bits.push(verification.entries + ' files');
    const bad = verification.ok === false || (verification.warnings && verification.warnings.length);
    return { ok: verification.ok !== false, path: rec.path, size: kb(rec.size), verification, summary: `${rec.path} · ${kb(rec.size)}${bits.length ? ' · ' + bits.join(' · ') : ''}${bad ? ' · ⚠ ' + (verification.warnings || []).join('; ') : ''}`, ...extra };
  }

  /* ---------- creators ---------- */
  async function create_document(a, ctx) {
    const content = String(a.content || '');
    if (content.trim().length < 5) throw new Error('`content` is required: pass the full document as Markdown.');
    const fmts = (Array.isArray(a.formats) && a.formats.length ? a.formats : [a.format || (['docx', 'pdf', 'txt', 'md', 'html'].includes(ext(a.path)) ? ext(a.path) : 'docx')]).map((f) => String(f).toLowerCase().replace('.', '').replace(/^htm$/, 'html'));
    const base = outPath(a.path || slug(a.title) + '.docx');
    const outs = [];
    for (const f of fmts) {
      if (!['docx', 'pdf', 'txt', 'md', 'html'].includes(f)) throw new Error('Unsupported document format: ' + f + ' (use docx, pdf, txt, md, html)');
      const path = setExt(base, f);
      const title = a.title || (content.match(/^#\s+(.+)$/m) || [])[1] || '';
      let blob;
      if (f === 'docx') blob = await B().buildDocx(content, { title: a.title, author: a.author });
      else if (f === 'pdf') blob = await B().buildPdf(content, { title: a.title, author: a.author });
      else if (f === 'html') blob = new Blob([B().buildHtmlDoc(content, { title })], { type: 'text/html' });
      else blob = new Blob([content], { type: f === 'md' ? 'text/markdown' : 'text/plain' });
      const src = { tool: 'create_document', args: { path, title: a.title, content, author: a.author, format: f } };
      const { rec, verification } = await save(path, blob, src, ctx);
      outs.push(result(rec, verification));
    }
    return outs.length === 1 ? outs[0] : { ok: outs.every((o) => o.ok), files: outs.map((o) => o.path), summary: outs.map((o) => o.summary).join('\n'), details: outs };
  }

  function normSheets(a) {
    let s = parseMaybe(a.sheets);
    if (!s && a.rows) s = [{ name: a.name || 'Sheet1', rows: a.rows }];
    if (s && !Array.isArray(s) && typeof s === 'object') s = Object.entries(s).map(([name, rows]) => ({ name, rows }));
    if (!Array.isArray(s) || !s.length) throw new Error('`sheets` must be a non-empty array of {name, rows}.');
    return s.map((x) => ({ ...x, rows: parseMaybe(x.rows) }));
  }
  async function create_spreadsheet(a, ctx) {
    const sheets = normSheets(a);
    const fmt = String(a.format || (ext(a.path) === 'csv' ? 'csv' : 'xlsx')).toLowerCase();
    const base = outPath(a.path);
    if (fmt === 'csv') {
      const csvs = await B().buildCsvs(sheets);
      const outs = [];
      for (let i = 0; i < csvs.length; i++) {
        const path = csvs.length === 1 ? setExt(base, 'csv') : setExt(base, '').replace(/\.$/, '') + '-' + slug(csvs[i].name) + '.csv';
        const { rec, verification } = await save(path, new Blob([csvs[i].csv], { type: 'text/csv' }), { tool: 'create_spreadsheet', args: { path, format: 'csv', sheets: [sheets[i]] } }, ctx);
        outs.push(result(rec, verification));
      }
      return outs.length === 1 ? outs[0] : { ok: true, files: outs.map((o) => o.path), summary: outs.map((o) => o.summary).join('\n') };
    }
    const path = setExt(base, 'xlsx');
    const blob = await B().buildXlsx(sheets);
    const { rec, verification } = await save(path, blob, { tool: 'create_spreadsheet', args: { path, format: 'xlsx', sheets } }, ctx);
    if (blob._formulaErrors && blob._formulaErrors.length) { verification.warnings = [...(verification.warnings || []), 'Formula errors: ' + blob._formulaErrors.slice(0, 6).join(', ') + ' — fix these cells']; }
    return result(rec, verification);
  }

  async function resolveImage(p) {
    try {
      const r = await st().get(p);
      if (!r) return null;
      return await B().toDataURL(r.blob, r.blob.type || st().mimeOf(p));
    } catch (e) { return null; }
  }
  async function create_presentation(a, ctx) {
    const slides = parseMaybe(a.slides);
    if (!Array.isArray(slides) || !slides.length) throw new Error('`slides` must be a non-empty array.');
    const path = setExt(outPath(a.path), 'pptx');
    const blob = await B().buildPptx(slides, { title: a.title, theme: a.theme, author: a.author }, resolveImage);
    const { rec, verification } = await save(path, blob, { tool: 'create_presentation', args: { path, title: a.title, theme: a.theme, author: a.author, slides } }, ctx);
    return result(rec, verification);
  }

  async function create_archive(a, ctx) {
    const items = (Array.isArray(a.files) ? a.files : a.files ? [a.files] : []).map((p) => st().norm(p));
    const all = await st().all();
    const picked = new Map();
    for (const it of items) {
      const hit = all.filter((f) => f.path === it || f.path.startsWith(it + '/'));
      if (!hit.length) throw new Error('Not found in workspace: ' + it + '. Use organize_files {action:"list"} to see paths.');
      const bases = all.find((f) => f.path === it) ? dirname(it) : dirname(it);
      hit.forEach((f) => picked.set(f.path, bases));
    }
    const bases = [...new Set(picked.values())];
    let common = bases.length ? bases[0].split('/').filter(Boolean) : [];
    for (const b of bases) { const parts = b.split('/').filter(Boolean); let i = 0; while (i < common.length && common[i] === parts[i]) i++; common = common.slice(0, i); }
    const prefix = common.join('/');
    const entries = [];
    for (const p of picked.keys()) entries.push({ path: prefix ? p.slice(prefix.length + 1) : p, data: (await st().get(p)).blob });
    for (const x of parseMaybe(a.extra) || []) entries.push({ path: String(x.path).replace(/^\/+/, ''), data: String(x.content || '') });
    if (!entries.length) throw new Error('Nothing to archive: pass `files` (workspace paths) and/or `extra`.');
    const path = setExt(outPath(a.path), 'zip');
    const blob = await B().buildZip(entries);
    const { rec, verification } = await save(path, blob, null, ctx);
    return result(rec, verification);
  }

  async function create_code_project(a, ctx) {
    const name = slug(a.name);
    const files = parseMaybe(a.files);
    if (!Array.isArray(files) || !files.length) throw new Error('`files` must be a non-empty array of {path, content}.');
    const folder = 'outputs/' + name;
    const issues = [], written = [];
    const seen = new Set();
    let hasReadme = false;
    for (const f of files) {
      if (!f || typeof f.path !== 'string' || typeof f.content !== 'string') { issues.push('Skipped entry without string path/content'); continue; }
      let rel = f.path.replace(/\\/g, '/').replace(/^\.?\/+/, '');
      if (rel.startsWith(name + '/')) rel = rel.slice(name.length + 1);
      if (seen.has(rel)) { issues.push('Duplicate path overwritten: ' + rel); }
      seen.add(rel);
      if (/readme/i.test(rel)) hasReadme = true;
      if (/(\.\.\.|…)\s*(rest|remaining|more|existing)|\/\/\s*\.\.\.|#\s*\.\.\.\s*$/im.test(f.content) && f.content.length < 400) issues.push(rel + ' looks like a stub/elided — write the full file');
      const { rec, verification } = await save(folder + '/' + rel, new Blob([f.content]), null, ctx, { quiet: true });
      written.push(rec.path);
      if (verification.ok === false) issues.push(rel + ': ' + (verification.warnings || []).join('; '));
    }
    if (!hasReadme) {
      const md = `# ${a.name}\n\n${a.description || ''}\n\n## Files\n\n${[...seen].map((r) => '- `' + r + '`').join('\n')}\n`;
      await save(folder + '/README.md', new Blob([md]), null, ctx, { quiet: true });
      written.push(folder + '/README.md');
    }
    let zip;
    if (a.zip !== false) {
      const entries = [];
      for (const p of written) entries.push({ path: name + '/' + p.slice(folder.length + 1), data: (await st().get(p)).blob });
      zip = 'outputs/' + name + '.zip';
      const { rec } = await save(zip, await B().buildZip(entries), null, ctx);
      zip = rec.path;
    }
    const idx = written.find((p) => /\/index\.html$/.test(p));
    if (idx && ctx && ctx.onFile) ctx.onFile(await st().get(idx), {});
    return { ok: issues.length === 0, folder, files: written, zip, issues: issues.length ? issues : undefined, summary: `${folder}/ · ${written.length} files${zip ? ' · ' + zip : ''}${issues.length ? ' · ⚠ ' + issues.join('; ') : ''}` };
  }

  async function write_file(a, ctx) {
    const path = outPath(a.path);
    let data;
    if (a.encoding === 'base64') {
      const bin = atob(String(a.content).replace(/^data:[^,]+,/, ''));
      const u = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      data = new Blob([u]);
    } else data = new Blob([String(a.content == null ? '' : a.content)]);
    const { rec, verification } = await save(path, data, null, ctx);
    return result(rec, verification);
  }

  async function create_image(a, ctx) {
    const w = Math.max(16, Math.min(4096, Math.round(a.width || 1024))), h = Math.max(16, Math.min(4096, Math.round(a.height || 1024)));
    const mode = a.svg ? 'svg' : a.prompt ? 'generate' : '';
    if (!mode) throw new Error('Provide `svg` (markup) or `prompt` (AI generation).');
    const base = outPath(a.path);
    if (mode === 'svg') {
      let svg = String(a.svg).trim();
      const i = svg.indexOf('<svg');
      if (i < 0) throw new Error('`svg` must contain an <svg> element.');
      svg = svg.slice(i);
      if (!/xmlns=/.test(svg.slice(0, 300))) svg = svg.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"');
      const fmt = a.format || (ext(base) === 'png' ? 'png' : 'svg');
      const outs = [];
      if (fmt === 'svg' || fmt === 'both') { const { rec, verification } = await save(setExt(base, 'svg'), new Blob([svg], { type: 'image/svg+xml' }), null, ctx); outs.push(result(rec, verification)); }
      if (fmt === 'png' || fmt === 'both') {
        const png = await B().svgToPng(svg, w);
        const { rec, verification } = await save(setExt(base, 'png'), png, null, ctx);
        outs.push(result(rec, verification));
      }
      return outs.length === 1 ? outs[0] : { ok: outs.every((o) => o.ok), files: outs.map((o) => o.path), summary: outs.map((o) => o.summary).join('\n') };
    }
    const cfg = (ctx.settings && ctx.settings.image) || {};
    if (!cfg.backend || cfg.backend === 'none') throw new Error('No image-generation backend is configured (Settings → Images). Use mode "svg" (write SVG markup) or create_chart instead, and tell the user how to enable AI images.');
    const url = String(cfg.url || '').replace(/\/+$/, '');
    let b64;
    if (cfg.backend === 'a1111') {
      const r = await fetch(url + '/sdapi/v1/txt2img', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: a.prompt, negative_prompt: a.negative_prompt || '', width: w, height: h, steps: a.steps || 25 }), signal: ctx.signal });
      if (!r.ok) throw new Error('Image backend error ' + r.status + ': ' + (await r.text()).slice(0, 200));
      b64 = (await r.json()).images[0];
    } else {
      const r = await fetch(url + '/v1/images/generations', { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cfg.key ? { Authorization: 'Bearer ' + cfg.key } : {}) }, body: JSON.stringify({ model: cfg.model || undefined, prompt: a.prompt, n: 1, size: w + 'x' + h, response_format: 'b64_json' }), signal: ctx.signal });
      if (!r.ok) throw new Error('Image backend error ' + r.status + ': ' + (await r.text()).slice(0, 200));
      const d = (await r.json()).data[0];
      if (d.b64_json) b64 = d.b64_json;
      else if (d.url) { const ib = await (await fetch(d.url, { signal: ctx.signal })).blob(); const { rec, verification } = await save(setExt(base, 'png'), ib, null, ctx); return result(rec, verification); }
      else throw new Error('Image backend returned no image');
    }
    const bin = atob(b64), u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    const isJpg = u[0] === 0xff && u[1] === 0xd8;
    const { rec, verification } = await save(setExt(base, isJpg ? 'jpg' : 'png'), new Blob([u], { type: isJpg ? 'image/jpeg' : 'image/png' }), null, ctx);
    return result(rec, verification);
  }

  async function create_chart(a, ctx) {
    const labels = parseMaybe(a.labels) || [], series = parseMaybe(a.series) || [];
    if (!series.length) throw new Error('`series` required: [{name, values:[numbers]}]');
    const svg = B().chartSvg({ type: a.type, title: a.title, labels, series, show_values: a.show_values });
    const base = outPath(a.path);
    const o1 = await save(setExt(base, 'svg'), new Blob([svg], { type: 'image/svg+xml' }), null, ctx, { quiet: true });
    const png = await B().svgToPng(svg, 1600);
    const o2 = await save(setExt(base, 'png'), png, null, ctx);
    return result(o2.rec, o2.verification, { files: [o1.rec.path, o2.rec.path] });
  }

  async function read_file(a) {
    const rec = await st().get(a.path);
    if (!rec) throw new Error('File not found: ' + a.path + '. Use organize_files {action:"list"} or search_files.');
    const x = await V().extract(rec);
    const off = Math.max(0, a.offset | 0), max = Math.max(200, Math.min(60000, a.max_chars || 12000));
    const text = x.text.slice(off, off + max);
    return { ok: true, path: rec.path, kind: x.kind, info: x.info, total_chars: x.text.length, offset: off, truncated: off + max < x.text.length, text, summary: `Read ${rec.path} (${x.text.length} chars)` };
  }

  function applyEdits(text, a) {
    let out = text, n = 0;
    for (const e of parseMaybe(a.edits) || []) {
      if (e == null || typeof e.find !== 'string' || e.find === '') throw new Error('Each edit needs a non-empty `find` string.');
      const rep = String(e.replace == null ? '' : e.replace);
      if (!out.includes(e.find)) throw new Error('Text to find was not present: "' + e.find.slice(0, 80) + '". Use read_file to copy the exact text (whitespace matters).');
      if (e.all) { const parts = out.split(e.find); n += parts.length - 1; out = parts.join(rep); } else { out = out.replace(e.find, () => rep); n++; }
    }
    if (typeof a.content === 'string') { out = a.content; n++; }
    if (typeof a.append === 'string') { out = out.replace(/\n*$/, '\n') + a.append; n++; }
    if (!n) throw new Error('Nothing to do: pass `edits`, `content` or `append`.');
    return { out, n };
  }
  async function edit_file(a, ctx) {
    const rec = await st().get(a.path);
    if (!rec) throw new Error('File not found: ' + a.path);
    const src = rec.source;
    if (src && ['create_document', 'create_spreadsheet', 'create_presentation'].includes(src.tool)) {
      const args = JSON.parse(JSON.stringify(src.args));
      const key = src.tool === 'create_document' ? 'content' : src.tool === 'create_spreadsheet' ? 'sheets' : 'slides';
      const asText = key === 'content' ? args.content : JSON.stringify(args[key], null, 1);
      const { out, n } = applyEdits(asText, a);
      if (key === 'content') args.content = out;
      else { try { args[key] = JSON.parse(out); } catch (e) { throw new Error('After editing, the ' + key + ' JSON is invalid (' + e.message + '). Edit not applied.'); } }
      const fn = { create_document, create_spreadsheet, create_presentation }[src.tool];
      const r = await fn({ ...args, path: rec.path, formats: undefined, format: ext(rec.path) }, ctx);
      return { ...r, edits_applied: n, summary: 'Edited & regenerated · ' + r.summary };
    }
    if (!V().isTextExt(ext(rec.path)) && !(rec.blob.type || '').startsWith('text/')) throw new Error(`${rec.path} is a binary file with no editable source. Recreate it with the matching create_* tool.`);
    const { out, n } = applyEdits(await rec.blob.text(), a);
    const { rec: nr, verification } = await save(rec.path, new Blob([out]), rec.source, ctx);
    return result(nr, verification, { edits_applied: n });
  }

  async function inspect_file(a) {
    const rec = await st().get(a.path);
    if (!rec) throw new Error('File not found: ' + a.path);
    const verification = await V().verify(rec);
    let preview = '';
    try { preview = (await V().extract(rec)).text.slice(0, 700); } catch (e) {}
    return { ok: verification.ok !== false, path: rec.path, size: kb(rec.size), verification, preview, summary: `Inspected ${rec.path}${verification.warnings ? ' · ⚠ ' + verification.warnings.join('; ') : ' · looks good'}` };
  }

  async function organize_files(a) {
    const act = String(a.action || '').toLowerCase();
    if (act === 'list') {
      const prefix = a.path ? st().norm(a.path) : '';
      const all = (await st().all()).filter((f) => !prefix || f.path === prefix || f.path.startsWith(prefix + '/'));
      return { ok: true, count: all.length, files: all.slice(0, 250).map((f) => `${f.path} (${kb(f.size)})`), summary: `${all.length} file(s)` };
    }
    if (act === 'mkdir') { await st().mkdir(a.path); return { ok: true, summary: 'Created folder ' + a.path }; }
    if (act === 'move' || act === 'rename') { if (!a.to) throw new Error('`to` required'); const m = await st().move(a.path, a.to); return { ok: true, moved: m.map((x) => x.join(' → ')), summary: `Moved ${m.length} file(s) to ${a.to}` }; }
    if (act === 'copy') { if (!a.to) throw new Error('`to` required'); const m = await st().copy(a.path, a.to); return { ok: true, copied: m, summary: `Copied ${m.length} file(s)` }; }
    if (act === 'delete') { const d = await st().removeTree(a.path); return { ok: true, deleted: d, summary: `Deleted ${d.length} file(s)` }; }
    throw new Error('Unknown action. Use list | mkdir | move | copy | delete');
  }

  async function search_files(a) {
    const terms = String(a.query || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) throw new Error('`query` required');
    const hits = [];
    for (const f of await st().all()) {
      const name = f.path.toLowerCase();
      let text = '';
      try {
        if (f.source && f.source.args) text = f.source.tool === 'create_document' ? f.source.args.content : JSON.stringify(f.source.args.sheets || f.source.args.slides || '');
        else if (V().isTextExt(st().ext(f.path))) text = await f.blob.text();
        else if (a.deep) text = (await V().extract(f)).text;
      } catch (e) {}
      const low = text.toLowerCase();
      if (!terms.every((t) => name.includes(t) || low.includes(t))) continue;
      const i = low.indexOf(terms[0]);
      hits.push({ path: f.path, name_match: terms.some((t) => name.includes(t)), snippet: i >= 0 ? text.slice(Math.max(0, i - 60), i + 120).replace(/\s+/g, ' ') : '' });
    }
    hits.sort((x, y) => y.name_match - x.name_match);
    return { ok: true, count: hits.length, matches: hits.slice(0, 20), summary: `${hits.length} match(es) for "${a.query}"` };
  }

  async function convert_file(a, ctx) {
    const rec = await st().get(a.path);
    if (!rec) throw new Error('File not found: ' + a.path);
    const to = String(a.to).toLowerCase().replace('.', '');
    const e = ext(rec.path), src = rec.source;
    if (['xlsx', 'csv'].includes(to) && ['xlsx', 'xls', 'csv'].includes(e)) {
      let sheets = src && src.args && src.args.sheets;
      if (!sheets) { const X = await OS.libs.load('xlsx'); const wb = X.read(e === 'csv' ? await rec.blob.text() : await rec.blob.arrayBuffer(), { type: e === 'csv' ? 'string' : 'array' }); sheets = wb.SheetNames.map((n) => ({ name: n, rows: X.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null }) })); }
      return create_spreadsheet({ path: setExt(rec.path, to), format: to, sheets }, ctx);
    }
    let content = src && src.tool === 'create_document' ? src.args.content : null;
    if (content == null) content = (await V().extract(rec)).text;
    return create_document({ path: setExt(rec.path, to), format: to, content, title: src && src.args && src.args.title }, ctx);
  }

  async function run_javascript(a, ctx) {
    if (typeof Worker === 'undefined') throw new Error('Workers are unavailable in this environment');
    const src = `self.onmessage=async(e)=>{const logs=[];const f=(x)=>{try{return typeof x==='string'?x:JSON.stringify(x,null,1)}catch(_){return String(x)}};console.log=console.info=console.warn=console.error=(...a)=>logs.push(a.map(f).join(' '));try{const AF=Object.getPrototypeOf(async function(){}).constructor;const r=await new AF(e.data)();postMessage({ok:true,result:r===undefined?undefined:f(r),logs})}catch(err){postMessage({ok:false,error:String(err&&err.stack||err),logs})}}`;
    const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
    const w = new Worker(url);
    try {
      const r = await new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error('Timed out after 15 s')), 15000);
        w.onmessage = (e) => { clearTimeout(t); res(e.data); };
        w.onerror = (e) => { clearTimeout(t); rej(new Error(e.message || 'Worker error')); };
        if (ctx && ctx.signal) ctx.signal.addEventListener('abort', () => rej(new Error('Aborted')));
        w.postMessage(String(a.code));
      });
      const out = (r.logs || []).join('\n').slice(0, 4000);
      if (!r.ok) return { ok: false, error: r.error.slice(0, 1500), output: out, summary: 'JavaScript error' };
      return { ok: true, output: out, result: (r.result || '').slice(0, 4000), summary: 'JavaScript ran' + (out ? ' · ' + out.split('\n')[0].slice(0, 80) : '') };
    } finally { w.terminate(); URL.revokeObjectURL(url); }
  }

  async function getPyodide(ctx) {
    if (!OS._py) {
      ctx && ctx.status && ctx.status('Loading Python runtime (first run downloads ~10 MB)…');
      await OS.libs.load('pyodide');
      OS._py = await g.loadPyodide({ indexURL: OS.libs.PY });
    }
    return OS._py;
  }
  function walkFS(py, dir, out = {}) {
    for (const n of py.FS.readdir(dir)) {
      if (n === '.' || n === '..' || n === '__pycache__') continue;
      const p = dir.replace(/\/$/, '') + '/' + n, s = py.FS.stat(p);
      if (py.FS.isDir(s.mode)) walkFS(py, p, out); else out[p] = s.mtime.getTime() + ':' + s.size;
    }
    return out;
  }
  async function run_python(a, ctx) {
    const py = await getPyodide(ctx);
    await py.runPythonAsync("import shutil, os\nshutil.rmtree('/work', ignore_errors=True)\nos.makedirs('/work', exist_ok=True)\nos.chdir('/work')");
    for (const p of parseMaybe(a.files) || []) {
      const r = await st().get(p);
      if (!r) throw new Error('Input file not found: ' + p);
      const dest = '/work/' + r.path;
      py.FS.mkdirTree(dest.slice(0, dest.lastIndexOf('/')));
      py.FS.writeFile(dest, new Uint8Array(await r.blob.arrayBuffer()));
    }
    const before = walkFS(py, '/work');
    const out = [];
    py.setStdout({ batched: (s) => out.push(s) });
    py.setStderr({ batched: (s) => out.push(s) });
    let ret;
    try {
      await py.loadPackagesFromImports(String(a.code));
      const pk = (parseMaybe(a.packages) || []).filter(Boolean);
      if (pk.length) { await py.loadPackage('micropip'); await py.pyimport('micropip').install(pk); }
      ret = await py.runPythonAsync(String(a.code));
    } catch (e) {
      return { ok: false, error: String(e.message || e).split('\n').slice(-12).join('\n'), output: out.join('\n').slice(-2000), summary: 'Python error' };
    }
    const after = walkFS(py, '/work'), created = [];
    for (const [p, sig] of Object.entries(after)) {
      if (before[p] === sig) continue;
      const rel = p.slice('/work/'.length);
      if (!rel || rel.startsWith('.')) continue;
      const rec = await st().put(rel.includes('/') ? rel : 'outputs/' + rel, new Blob([py.FS.readFile(p)]));
      const verification = await V().verify(rec);
      created.push(rec.path);
      ctx && ctx.onFile && ctx.onFile(rec, verification);
    }
    let rs;
    try { rs = ret === undefined || ret === null ? undefined : String(typeof ret.toString === 'function' ? ret.toString() : ret); ret && ret.destroy && ret.destroy(); } catch (e) {}
    return { ok: true, output: out.join('\n').slice(-4000), result: rs && rs.slice(0, 2000), files_created: created, summary: 'Python ran' + (created.length ? ' · saved ' + created.join(', ') : '') };
  }

  async function update_plan(a, ctx) {
    let steps = parseMaybe(a.steps);
    if (!Array.isArray(steps)) throw new Error('`steps` must be an array');
    steps = steps.map((s) => (typeof s === 'string' ? { text: s, status: 'pending' } : { text: String(s.text || s.step || s.title || ''), status: ['pending', 'in_progress', 'done'].includes(s.status) ? s.status : s.status === 'completed' ? 'done' : 'pending' }));
    ctx && ctx.onPlan && ctx.onPlan(steps);
    const left = steps.filter((s) => s.status !== 'done').length;
    return { ok: true, remaining: left, summary: `${steps.length - left}/${steps.length} steps done` };
  }
  async function deliver(a, ctx) {
    const files = (parseMaybe(a.files) || []).map(String);
    ctx && ctx.onDeliver && ctx.onDeliver({ summary: a.summary, files });
    return { ok: true, summary: 'Delivered' };
  }

  const impls = { update_plan, create_document, create_spreadsheet, create_presentation, create_archive, create_code_project, write_file, create_image, create_chart, read_file, edit_file, inspect_file, organize_files, search_files, convert_file, run_javascript, run_python, deliver };

  /* ---------- argument validation / coercion ---------- */
  function coerce(name, args) {
    const d = defMap[name];
    if (!d) return { error: 'Unknown tool "' + name + '". Available: ' + Object.keys(defMap).join(', ') };
    if (typeof args === 'string') { try { args = JSON.parse(args); } catch (e) { return { error: 'Arguments were not valid JSON: ' + e.message }; } }
    args = args && typeof args === 'object' ? { ...args } : {};
    const props = d.parameters.properties;
    for (const [k, p] of Object.entries(props)) {
      if (args[k] === undefined) continue;
      if ((p.type === 'array' || p.type === 'object') && typeof args[k] === 'string') { try { args[k] = JSON.parse(args[k]); } catch (e) {} }
      if (p.type === 'string' && args[k] != null && typeof args[k] !== 'string') args[k] = typeof args[k] === 'object' ? JSON.stringify(args[k]) : String(args[k]);
      if (p.type === 'number' && typeof args[k] === 'string' && args[k] !== '' && !isNaN(+args[k])) args[k] = +args[k];
      if (p.type === 'boolean' && typeof args[k] === 'string') args[k] = args[k] === 'true';
    }
    const missing = d.parameters.required.filter((k) => args[k] === undefined || args[k] === null || args[k] === '');
    if (missing.length) return { error: 'Missing required argument(s): ' + missing.join(', ') + '. Parameters: ' + Object.keys(props).join(', ') };
    return { args };
  }

  async function run(name, rawArgs, ctx) {
    const c = coerce(name, rawArgs);
    if (c.error) return { ok: false, error: c.error, summary: c.error };
    try {
      const r = await impls[name](c.args, ctx || {});
      return r;
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      const msg = e && e.message ? e.message : String(e);
      return { ok: false, error: msg, summary: '✗ ' + msg.slice(0, 160), hint: 'Fix the arguments and call the tool again.' };
    }
  }

  /* Lets other modules (tools2.js, subagent.js) add tools without editing this file. */
  function register(d, fn) {
    const name = d.function.name;
    const i = defs.findIndex((x) => x.function.name === name);
    if (i >= 0) defs.splice(i, 1);
    defs.push(d);
    defMap[name] = d.function;
    impls[name] = fn;
  }

  OS.tools = { defs, defMap, run, coerce, kb, slug, register, h: { save, result, outPath, P, def, parseMaybe, ext, setExt, dirname, create_code_project } };
})(typeof window !== 'undefined' ? window : globalThis);
