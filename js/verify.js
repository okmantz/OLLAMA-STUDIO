/* Text extraction + automatic verification ("Inspect" phase). */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const L = () => OS.libs;
  const TEXT_EXT = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'html', 'htm', 'css', 'js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'svg', 'xml', 'yml', 'yaml', 'toml', 'ini', 'sh', 'bat', 'sql', 'java', 'c', 'cpp', 'h', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'cs', 'log', 'env', 'gitignore', 'lua', 'r', 'tex', 'bib']);
  const isTextExt = (e) => TEXT_EXT.has(e);
  const decode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

  async function zipOf(blob) {
    const JSZip = await L().load('jszip');
    return JSZip.loadAsync(await blob.arrayBuffer());
  }
  async function docxText(blob) {
    const z = await zipOf(blob);
    const f = z.file('word/document.xml');
    if (!f) throw new Error('word/document.xml missing — not a valid .docx');
    const xml = await f.async('string');
    const paras = xml.split(/<\/w:p>/).map((p) => decode(p.replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n').replace(/<[^>]+>/g, '')));
    return { text: paras.join('\n').replace(/\n{3,}/g, '\n\n').trim(), paragraphs: (xml.match(/<w:p[ >]/g) || []).length, tables: (xml.match(/<w:tbl>/g) || []).length };
  }
  async function pptxText(blob) {
    const z = await zipOf(blob);
    const names = Object.keys(z.files).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => parseInt(a.match(/\d+/)[0]) - parseInt(b.match(/\d+/)[0]));
    const slides = [];
    for (const n of names) {
      const xml = await z.file(n).async('string');
      slides.push([...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((m) => decode(m[1])).join(' | '));
    }
    return { slides, text: slides.map((s, i) => `--- Slide ${i + 1} ---\n${s}`).join('\n') };
  }
  async function xlsxInfo(blob) {
    const X = await L().load('xlsx');
    const wb = X.read(await blob.arrayBuffer(), { type: 'array' });
    let formulas = 0;
    const sheets = wb.SheetNames.map((n) => {
      const ws = wb.Sheets[n];
      for (const k of Object.keys(ws)) if (k[0] !== '!' && ws[k].f) formulas++;
      return { name: n, range: ws['!ref'] || '(empty)', csv: X.utils.sheet_to_csv(ws) };
    });
    return { sheets, formulas, text: sheets.map((s) => `### Sheet: ${s.name} (${s.range})\n${s.csv}`).join('\n') };
  }
  async function loadPdfJs() {
    const lib = await L().load('pdfjs');
    if (!lib.GlobalWorkerOptions.workerSrc) {
      const url = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';
      try {
        const code = await (await fetch(url)).text();
        lib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      } catch (e) {
        lib.GlobalWorkerOptions.workerSrc = url;
      }
    }
    return lib;
  }
  async function pdfText(blob, maxPages = 60) {
    const lib = await loadPdfJs();
    const pdf = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    const out = [];
    for (let i = 1; i <= Math.min(pdf.numPages, maxPages); i++) {
      const tc = await (await pdf.getPage(i)).getTextContent();
      out.push(`--- Page ${i} ---\n` + tc.items.map((x) => x.str).join(' '));
    }
    return { pages: pdf.numPages, text: out.join('\n') };
  }

  /* Returns {kind, text, info} for any workspace record. */
  async function extract(rec) {
    const e = OS.storeImpl.ext(rec.path);
    if (isTextExt(e) || (rec.blob.type || '').startsWith('text/')) return { kind: 'text', text: await rec.blob.text() };
    if (e === 'docx') { const r = await docxText(rec.blob); return { kind: 'docx', text: r.text, info: { paragraphs: r.paragraphs, tables: r.tables } }; }
    if (e === 'pptx') { const r = await pptxText(rec.blob); return { kind: 'pptx', text: r.text, info: { slides: r.slides.length } }; }
    if (e === 'xlsx' || e === 'xls' || e === 'xlsm') { const r = await xlsxInfo(rec.blob); return { kind: 'xlsx', text: r.text, info: { sheets: r.sheets.map((s) => s.name + ' ' + s.range), formulas: r.formulas } }; }
    if (e === 'pdf') { const r = await pdfText(rec.blob); return { kind: 'pdf', text: r.text, info: { pages: r.pages } }; }
    if (e === 'zip') { const z = await zipOf(rec.blob); const names = Object.keys(z.files).filter((n) => !z.files[n].dir); return { kind: 'zip', text: names.join('\n'), info: { entries: names.length } }; }
    if (e === 'mp4' || e === 'webm') return { kind: 'video', text: '[video file, ' + rec.size + ' bytes — cannot be read as text]' };
    if (['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(e)) return { kind: 'image', text: '[binary image, ' + rec.size + ' bytes — cannot be read as text]' };
    return { kind: 'binary', text: '[binary file, ' + rec.size + ' bytes]' };
  }

  function probeVideo(blob) {
    return new Promise((res) => {
      const v = document.createElement('video');
      const url = URL.createObjectURL(blob);
      const done = (o) => { URL.revokeObjectURL(url); v.removeAttribute('src'); v.load(); res(o); };
      const t = setTimeout(() => done({ error: 'timed out reading video metadata' }), 8000);
      v.preload = 'metadata'; v.muted = true;
      v.onloadedmetadata = () => { clearTimeout(t); done({ duration: isFinite(v.duration) ? Math.round(v.duration * 10) / 10 : undefined, width: v.videoWidth, height: v.videoHeight }); };
      v.onerror = () => { clearTimeout(t); done({ error: 'the browser could not decode this video' }); };
      v.src = url;
    });
  }
  const words = (s) => (String(s).match(/\S+/g) || []).length;

  /* Verification: re-open the produced file the way a real app would and report what is inside. */
  async function verify(rec) {
    const e = OS.storeImpl.ext(rec.path);
    const v = { ok: true, size: rec.size, warnings: [] };
    try {
      if (rec.size === 0 && !rec.path.endsWith('.keep')) { v.warnings.push('File is empty'); }
      if (e === 'docx') {
        const r = await docxText(rec.blob);
        v.paragraphs = r.paragraphs; v.tables = r.tables; v.words = words(r.text);
        v.preview = r.text.slice(0, 160).replace(/\s+/g, ' ');
        const src = rec.source && rec.source.args && rec.source.args.content;
        if (src && v.words < words(src.replace(/[#*_|`>-]/g, ' ')) * 0.6) v.warnings.push('Output has far fewer words than the source — content may be missing');
      } else if (e === 'pdf') {
        const head = await rec.blob.slice(0, 5).text();
        if (head !== '%PDF-') { v.ok = false; v.warnings.push('Not a valid PDF header'); }
        v.pages = rec.blob._pages || ((await rec.blob.text()).match(/\/Type\s*\/Page(?![s\w])/g) || []).length || undefined;
      } else if (e === 'xlsx') {
        const r = await xlsxInfo(rec.blob);
        v.sheets = r.sheets.map((s) => `${s.name} [${s.range}]`); v.formulas = r.formulas;
        if (r.sheets.every((s) => s.range === '(empty)')) v.warnings.push('All sheets are empty');
      } else if (e === 'pptx') {
        const r = await pptxText(rec.blob);
        v.slides = r.slides.length;
        const want = rec.source && rec.source.args && rec.source.args.slides && rec.source.args.slides.length;
        if (want && want !== v.slides) v.warnings.push(`Expected ${want} slides but file has ${v.slides}`);
        v.titles = r.slides.map((s) => s.split(' | ')[0].slice(0, 60));
      } else if (e === 'zip') {
        const z = await zipOf(rec.blob);
        const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
        v.entries = names.length; v.files = names.slice(0, 40);
        if (!names.length) v.warnings.push('Archive is empty');
      } else if (e === 'png' || e === 'jpg' || e === 'jpeg' || e === 'webp' || e === 'gif') {
        if (typeof createImageBitmap === 'function') { const bm = await createImageBitmap(rec.blob); v.width = bm.width; v.height = bm.height; bm.close && bm.close(); }
      } else if (e === 'mp4' || e === 'webm') {
        const pv = await probeVideo(rec.blob);
        if (pv.error) { v.ok = false; v.warnings.push('Video problem: ' + pv.error); } else { v.width = pv.width; v.height = pv.height; v.duration = pv.duration; if (!pv.width) v.warnings.push('Video has no picture track'); }
      } else if (e === 'svg') {
        const t = await rec.blob.text();
        const d = new DOMParser().parseFromString(t, 'image/svg+xml');
        if (d.querySelector('parsererror')) { v.ok = false; v.warnings.push('SVG is not valid XML: ' + d.querySelector('parsererror').textContent.slice(0, 120)); }
      } else if (e === 'json') {
        try { JSON.parse(await rec.blob.text()); } catch (er) { v.ok = false; v.warnings.push('Invalid JSON: ' + er.message); }
      } else if (e === 'html' || e === 'htm') {
        const t = await rec.blob.text();
        if (!/<html|<body|<!doctype/i.test(t)) v.warnings.push('HTML has no <html>/<body>; may be a fragment');
        const d = new DOMParser().parseFromString(t, 'text/html');
        v.title = d.title || undefined;
      } else if (e === 'js' || e === 'mjs') {
        const t = await rec.blob.text();
        if (!/^\s*(import|export)\s/m.test(t)) { try { new Function(t); } catch (er) { v.ok = false; v.warnings.push('JavaScript syntax error: ' + er.message); } }
      } else if (e === 'csv') {
        const t = await rec.blob.text();
        const lines = t.trim().split(/\r?\n/);
        v.rows = lines.length;
      }
    } catch (err) {
      v.ok = false;
      v.warnings.push('Could not be opened: ' + (err && err.message ? err.message : err));
    }
    if (v.warnings.length === 0) delete v.warnings;
    return v;
  }

  OS.verify = { verify, extract, isTextExt, words, docxText, pptxText, xlsxInfo, pdfText, loadPdfJs, zipOf };
})(typeof window !== 'undefined' ? window : globalThis);
