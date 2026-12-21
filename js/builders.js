/* File builders: DOCX, PDF, XLSX/CSV, PPTX, ZIP, HTML, SVG charts, SVG->PNG. All run in the browser. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const L = () => OS.libs;
  const MD = () => OS.md;

  async function toDataURL(blob, mime) {
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return 'data:' + (mime || blob.type || 'application/octet-stream') + ';base64,' + btoa(bin);
  }

  /* ---------------- DOCX ---------------- */
  async function buildDocx(md, o = {}) {
    const D = await L().load('docx');
    const { Document, Packer, Paragraph, TextRun, HeadingLevel, Table, TableRow, TableCell, WidthType, AlignmentType, BorderStyle, LevelFormat, ShadingType, Footer, PageNumber, ExternalHyperlink } = D;
    const blocks = MD().parse(md);
    const FONT = 'Calibri';
    const runs = (rs, base = {}) =>
      rs.map((r) => {
        const opt = { text: r.t, bold: r.b || base.bold, italics: r.i || base.italics, strike: r.s, font: r.code ? 'Consolas' : base.font, size: r.code ? 20 : base.size, color: base.color };
        if (r.code) opt.shading = { type: ShadingType.CLEAR, fill: 'EEF0F4', color: 'auto' };
        if (r.href && /^https?:/i.test(r.href)) return new ExternalHyperlink({ link: r.href, children: [new TextRun({ ...opt, color: '0563C1', underline: {} })] });
        return new TextRun(opt);
      });

    let olCount = 0;
    const numbering = [];
    const bulletLevels = ['•', '◦', '▪', '–'].map((t, level) => ({ level, format: LevelFormat.BULLET, text: t, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540 + level * 360, hanging: 270 } } } }));
    numbering.push({ reference: 'bullets', levels: bulletLevels });
    const children = [];

    if (o.title && !/^\s*#\s+/.test(md)) {
      children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun({ text: o.title })], spacing: { after: 120 } }));
      if (o.author) children.push(new Paragraph({ children: [new TextRun({ text: o.author, color: '6B7280' })], spacing: { after: 240 } }));
    }
    const HL = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];
    for (const b of blocks) {
      if (b.t === 'h') children.push(new Paragraph({ heading: HL[b.l - 1], children: runs(b.runs) }));
      else if (b.t === 'p') children.push(new Paragraph({ children: runs(b.runs), spacing: { after: 140, line: 300 } }));
      else if (b.t === 'quote')
        children.push(new Paragraph({ children: runs(b.runs, { italics: true, color: '4B5563' }), indent: { left: 360 }, border: { left: { style: BorderStyle.SINGLE, size: 18, color: '9CA3AF', space: 10 } }, spacing: { after: 140 } }));
      else if (b.t === 'hr') children.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'D1D5DB', space: 1 } }, spacing: { before: 120, after: 120 } }));
      else if (b.t === 'code')
        b.text.split('\n').forEach((ln, idx, arr) =>
          children.push(new Paragraph({ children: [new TextRun({ text: ln || ' ', font: 'Consolas', size: 19 })], shading: { type: ShadingType.CLEAR, fill: 'F3F4F6', color: 'auto' }, spacing: { after: idx === arr.length - 1 ? 160 : 0 } }))
        );
      else if (b.t === 'list') {
        let ref = 'bullets';
        let prevOrdered = false;
        for (const it of b.items) {
          if (it.ordered) {
            if (!prevOrdered || ref === 'bullets') {
              olCount++;
              ref = 'ol-' + olCount;
              numbering.push({
                reference: ref,
                levels: [LevelFormat.DECIMAL, LevelFormat.LOWER_LETTER, LevelFormat.LOWER_ROMAN, LevelFormat.DECIMAL].map((format, level) => ({ level, format, text: `%${level + 1}.`, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 540 + level * 360, hanging: 360 } } } })),
              });
            }
          } else ref = 'bullets';
          prevOrdered = it.ordered;
          children.push(new Paragraph({ numbering: { reference: ref, level: it.level }, children: runs(it.runs), spacing: { after: 60 } }));
        }
        children.push(new Paragraph({ children: [], spacing: { after: 80 } }));
      } else if (b.t === 'table') {
        const mk = (cells, head) => new TableRow({ tableHeader: head, children: cells.map((c) => new TableCell({ shading: head ? { type: ShadingType.CLEAR, fill: 'E5E7EB', color: 'auto' } : undefined, margins: { top: 60, bottom: 60, left: 100, right: 100 }, children: [new Paragraph({ children: runs(c, head ? { bold: true } : {}) })] })) });
        children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [mk(b.head, true), ...b.rows.map((r) => mk(r, false))] }));
        children.push(new Paragraph({ children: [], spacing: { after: 160 } }));
      }
    }
    if (!children.length) children.push(new Paragraph({ children: [new TextRun({ text: ' ' })] }));

    const hs = (id, name, size, color, before, after) => ({ id, name, basedOn: 'Normal', next: 'Normal', quickFormat: true, run: { size, bold: true, color, font: FONT }, paragraph: { spacing: { before, after } } });
    const doc = new Document({
      creator: o.author || 'Ollama Studio',
      title: o.title || '',
      description: 'Generated by Ollama Studio',
      numbering: { config: numbering },
      styles: {
        default: { document: { run: { font: FONT, size: 22 } } },
        paragraphStyles: [
          hs('Title', 'Title', 52, '111827', 0, 120),
          hs('Heading1', 'Heading 1', 36, '111827', 360, 160),
          hs('Heading2', 'Heading 2', 29, '1F2937', 280, 120),
          hs('Heading3', 'Heading 3', 25, '374151', 220, 100),
          hs('Heading4', 'Heading 4', 23, '374151', 180, 80),
        ],
      },
      sections: [
        {
          properties: { page: { margin: { top: 1300, bottom: 1300, left: 1300, right: 1300 } } },
          footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: [new TextRun({ children: [PageNumber.CURRENT], color: '9CA3AF', size: 18 })] })] }) },
          children,
        },
      ],
    });
    return Packer.toBlob(doc);
  }

  /* ---------------- PDF ---------------- */
  function pdfSafe(s) {
    return String(s)
      .replace(/[\u2018\u2019\u201A]/g, "'")
      .replace(/[\u201C\u201D\u201E]/g, '"')
      .replace(/[\u2013]/g, '-')
      .replace(/[\u2014]/g, ' - ')
      .replace(/\u2026/g, '...')
      .replace(/[\u00A0\u2007\u202F]/g, ' ')
      .replace(/\u2264/g, '<=').replace(/\u2265/g, '>=').replace(/\u2248/g, '~').replace(/\u2260/g, '!=').replace(/\u2194/g, '<->').replace(/\u2212/g, '-').replace(/[\u2010\u2011\u2012]/g, '-')
      .replace(/[\u2192\u21D2]/g, '->')
      .replace(/[\u2190]/g, '<-')
      .replace(/[\u2713\u2714]/g, 'v')
      .replace(/[\u2022\u25CF\u25AA]/g, '*')
      .replace(/[^\x09\x0A\x20-\x7E\xA1-\xFF\u20AC]/g, '');
  }
  async function buildPdf(md, o = {}) {
    const { jsPDF } = await L().load('jspdf');
    await L().load('autotable');
    const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 56, CW = W - 2 * M;
    let y = M;
    const ensure = (h) => { if (y + h > H - M) { doc.addPage(); y = M; } };
    const styleOf = (r) => (r.code ? ['courier', 'normal'] : ['helvetica', r.b && r.i ? 'bolditalic' : r.b ? 'bold' : r.i ? 'italic' : 'normal']);

    function drawRuns(runs, { x = M, width = CW, size = 10.5, lh = 1.5, color = [31, 41, 55], gap = 0 } = {}) {
      const toks = [];
      for (const r of runs) for (const p of pdfSafe(r.t).split(/(\s+)/)) if (p !== '') toks.push({ w: p, st: styleOf(r), href: r.href, code: r.code });
      const lines = [];
      let line = [], lw = 0;
      doc.setFontSize(size);
      for (let k = 0; k < toks.length; k++) {
        const t = toks[k];
        doc.setFont(t.st[0], t.st[1]);
        if (t.w.trim() && doc.getTextWidth(t.w) > width) { const bits = doc.splitTextToSize(t.w, width); if (bits.length > 1) { toks.splice(k, 1, ...bits.map((w) => ({ ...t, w }))); k--; continue; } }
        const wd = doc.getTextWidth(t.w);
        const blank = !t.w.trim();
        if (lw + wd > width && !blank && line.length) { lines.push(line); line = []; lw = 0; }
        if (blank && !line.length) continue;
        line.push({ ...t, wd });
        lw += wd;
      }
      if (line.length) lines.push(line);
      for (const ln of lines) {
        ensure(size * lh);
        let cx = x;
        for (const t of ln) {
          doc.setFont(t.st[0], t.st[1]);
          doc.setFontSize(size);
          if (t.href) doc.setTextColor(5, 99, 193); else doc.setTextColor(...color);
          doc.text(t.w, cx, y + size * 0.95);
          if (t.href && /^https?:/i.test(t.href)) { doc.link(cx, y, t.wd, size, { url: t.href }); }
          cx += t.wd;
        }
        y += size * lh;
      }
      y += gap;
    }

    const ACCENT = [79, 70, 229];
    let blocks = MD().parse(md);
    const title = o.title || (blocks[0] && blocks[0].t === 'h' && blocks[0].l === 1 ? MD().plain(blocks[0].runs) : '');
    const h2 = blocks.filter((x) => x.t === 'h' && x.l === 2).length;
    const book = h2 >= 4 && md.length > 6000; // long documents get a cover page and contents
    const toc = [];
    let tocPages = 0;
    if (book) {
      if (blocks[0] && blocks[0].t === 'h' && blocks[0].l === 1) blocks = blocks.slice(1);
      doc.setFillColor(...ACCENT); doc.rect(0, 0, W, 12, 'F');
      y = H * 0.32;
      drawRuns([{ t: title, b: true }], { size: 32, lh: 1.2, gap: 14, color: [17, 24, 39] });
      doc.setDrawColor(...ACCENT); doc.setLineWidth(3); doc.line(M, y, M + 70, y); doc.setLineWidth(0.5); y += 24;
      drawRuns([{ t: [o.author, new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })].filter(Boolean).join('  |  ') }], { size: 11, color: [107, 114, 128] });
      tocPages = Math.ceil(h2 / 30);
      for (let i = 0; i < tocPages; i++) doc.addPage();
      doc.addPage(); y = M;
    } else if (o.title && !/^\s*#\s+/.test(md)) {
      drawRuns([{ t: o.title, b: true }], { size: 26, lh: 1.25, gap: 4, color: [17, 24, 39] });
      if (o.author) drawRuns([{ t: o.author }], { size: 11, color: [107, 114, 128], gap: 14 });
      else y += 10;
    }
    const HS = [24, 17, 13.5, 12, 11, 10.5];
    for (const b of blocks) {
      if (b.t === 'h') {
        y += b.l <= 2 ? 10 : 6;
        ensure(HS[b.l - 1] * 2.6);
        if (b.l === 2) toc.push({ t: pdfSafe(MD().plain(b.runs)), page: doc.getNumberOfPages() });
        drawRuns(b.runs.map((r) => ({ ...r, b: true })), { size: HS[b.l - 1], lh: 1.3, gap: b.l <= 2 ? 6 : 2, color: b.l === 2 ? ACCENT : [17, 24, 39] });
        if (b.l === 1) { doc.setDrawColor(209, 213, 219); doc.line(M, y, W - M, y); y += 10; }
      } else if (b.t === 'p') drawRuns(b.runs, { gap: 6 });
      else if (b.t === 'quote') {
        const y0 = y;
        const p0 = doc.getNumberOfPages();
        drawRuns(b.runs, { x: M + 16, width: CW - 16, color: [55, 48, 120], gap: 8 });
        const top = doc.getNumberOfPages() === p0 ? y0 : M;
        doc.setDrawColor(...ACCENT); doc.setLineWidth(3); doc.line(M + 4, top, M + 4, y - 8); doc.setLineWidth(0.5);
      } else if (b.t === 'hr') { y += 4; ensure(10); doc.setDrawColor(209, 213, 219); doc.line(M, y, W - M, y); y += 12; }
      else if (b.t === 'code') {
        doc.setFont('courier', 'normal'); doc.setFontSize(8.8);
        const lines = pdfSafe(b.text).split('\n').flatMap((ln) => doc.splitTextToSize(ln || ' ', CW - 16));
        y += 2;
        for (const ln of lines) {
          ensure(13);
          doc.setFillColor(243, 244, 246); doc.rect(M, y - 1, CW, 13, 'F');
          doc.setTextColor(31, 41, 55); doc.text(ln, M + 8, y + 9);
          y += 13;
        }
        y += 8;
      } else if (b.t === 'list') {
        const counters = [];
        for (const it of b.items) {
          counters.length = it.level + 1;
          const ind = M + 8 + it.level * 16;
          if (it.ordered) { counters[it.level] = (counters[it.level] || 0) + 1; doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); doc.setTextColor(75, 85, 99); ensure(16); doc.text(counters[it.level] + '.', ind, y + 10); }
          else { counters[it.level] = 0; ensure(16); doc.setFillColor(107, 114, 128); doc.circle(ind + 3, y + 7, 1.8, 'F'); }
          drawRuns(it.runs, { x: ind + 16, width: CW - (ind - M) - 16, lh: 1.45, gap: 2 });
        }
        y += 6;
      } else if (b.t === 'table') {
        ensure(60);
        doc.autoTable({
          startY: y, margin: { left: M, right: M },
          head: [b.head.map((c) => pdfSafe(MD().plain(c)))],
          body: b.rows.map((r) => r.map((c) => pdfSafe(MD().plain(c)))),
          styles: { fontSize: 9, cellPadding: 5, textColor: [31, 41, 55], lineColor: [229, 231, 235], lineWidth: 0.5 },
          headStyles: { fillColor: ACCENT, textColor: 255 },
          alternateRowStyles: { fillColor: [249, 250, 251] },
        });
        y = doc.lastAutoTable.finalY + 14;
      }
    }
    const n = doc.getNumberOfPages();
    if (book) {
      toc.forEach((e, i) => {
        const at = i % 30;
        doc.setPage(2 + Math.floor(i / 30));
        if (!at) { doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.setTextColor(17, 24, 39); doc.text('Contents', M, M + 14); }
        const ty = M + 50 + at * 22;
        doc.setFont('helvetica', 'normal'); doc.setFontSize(11); doc.setTextColor(31, 41, 55);
        const label = doc.splitTextToSize(e.t, CW - 40)[0];
        doc.text(label, M, ty); doc.text(String(e.page), W - M, ty, { align: 'right' });
        doc.setDrawColor(229, 231, 235); doc.line(M, ty + 7, W - M, ty + 7);
        doc.link(M, ty - 11, CW, 18, { pageNumber: e.page });
      });
    }
    for (let p = book ? 2 : 1; p <= n; p++) {
      doc.setPage(p); doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(156, 163, 175);
      doc.text(`${p} / ${n}`, W / 2, H - 26, { align: 'center' });
      if (book && p > 1 + tocPages) doc.text(pdfSafe(title).slice(0, 90), W - M, 30, { align: 'right' });
    }
    doc.setProperties({ title: o.title || '', author: o.author || 'Ollama Studio' });
    const blob = doc.output('blob');
    blob._pages = n;
    return blob;
  }

  /* ---------------- HTML document ---------------- */
  function buildHtmlDoc(md, o = {}) {
    const title = MD().esc(o.title || 'Document');
    const body = MD().toHTML(md).replace(/<button class="copy"[^>]*>Copy<\/button>/g, '');
    const css = `body{font:16px/1.65 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#1f2937;max-width:780px;margin:48px auto;padding:0 20px}h1,h2,h3{line-height:1.25;color:#111827}h1{font-size:2rem;border-bottom:1px solid #e5e7eb;padding-bottom:.3em}table{border-collapse:collapse;width:100%;margin:1em 0}th,td{border:1px solid #e5e7eb;padding:8px 10px;text-align:left}th{background:#f3f4f6}pre{background:#f3f4f6;padding:14px;border-radius:8px;overflow:auto}code{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:.92em}blockquote{border-left:4px solid #9ca3af;margin:1em 0;padding:.2em 1em;color:#4b5563}.codehead{display:none}a{color:#0563c1}`;
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>${css}</style></head><body>${o.title && !/^\s*#\s+/.test(md) ? `<h1>${title}</h1>` : ''}${body}</body></html>`;
  }


  /* ---------------- Formula evaluator (cached values for XLSX so every viewer shows numbers) ---------------- */
  class FErr extends Error { constructor(code) { super(code); this.code = code; } }
  function evalSheets(sheets) {
    const byName = {};
    sheets.forEach((s) => (byName[s.name.toLowerCase()] = s));
    const cache = new Map(), stack = new Set();
    const colIdx = (s) => { let n = 0; for (const ch of s.replace(/\$/g, '').toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    const isF = (v) => typeof v === 'string' && v.length > 1 && v[0] === '=';
    function cell(sh, r, c) {
      const v = sh.rows[r] ? sh.rows[r][c] : undefined;
      if (!isF(v)) return v == null ? null : v;
      const key = sh.name + '|' + r + '|' + c;
      if (cache.has(key)) { const x = cache.get(key); if (x instanceof Error) throw x; return x; }
      if (stack.has(key)) throw new FErr('#REF!');
      stack.add(key);
      try { const val = evalExpr(v.slice(1), sh); cache.set(key, val); return val; }
      catch (e) { cache.set(key, e); throw e; }
      finally { stack.delete(key); }
    }
    const TOK = /\s*(?:("(?:[^"]|"")*")|(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+)|((?:'[^']+'|[A-Za-z_][\w.]*)!)?(\$?[A-Za-z]{1,3}\$?\d+)(?::(\$?[A-Za-z]{1,3}\$?\d+))?(?![\w(])|(TRUE|FALSE)(?![\w(])|([A-Za-z_][\w.]*)(?=\()|(<=|>=|<>|[-+*\/^&=<>%(),;]))/y;
    function evalExpr(src, home) {
      const toks = [];
      TOK.lastIndex = 0;
      let m;
      while (TOK.lastIndex < src.length && (m = TOK.exec(src))) {
        if (m[1] !== undefined) toks.push({ t: 'str', v: m[1].slice(1, -1).replace(/""/g, '"') });
        else if (m[2] !== undefined) toks.push({ t: 'num', v: parseFloat(m[2]) });
        else if (m[4] !== undefined) toks.push({ t: 'ref', sheet: m[3] ? m[3].slice(0, -1).replace(/^'|'$/g, '') : null, a: m[4], b: m[5] });
        else if (m[6] !== undefined) toks.push({ t: 'bool', v: m[6] === 'TRUE' });
        else if (m[7] !== undefined) toks.push({ t: 'fn', v: m[7].toUpperCase() });
        else toks.push({ t: 'op', v: m[8] });
      }
      if (TOK.lastIndex < src.trim().length) throw new FErr('#NAME?');
      let p = 0;
      const peek = () => toks[p], next = () => toks[p++];
      const isOp = (v) => peek() && peek().t === 'op' && peek().v === v;
      const num = (x) => { if (x === null || x === '') return 0; if (typeof x === 'boolean') return +x; if (typeof x === 'number') return x; const n = parseFloat(x); if (isNaN(n)) throw new FErr('#VALUE!'); return n; };
      const flat = (a, out = []) => { for (const x of a) { if (x && x.range) x.vals.forEach((v) => out.push({ v, inRange: true })); else out.push({ v: x, inRange: false }); } return out; };
      const nums = (a) => flat(a).filter((e) => (e.inRange ? typeof e.v === 'number' : e.v !== null && e.v !== '')).map((e) => num(e.v));
      const FN = {
        SUM: (a) => nums(a).reduce((x, y) => x + y, 0),
        AVERAGE: (a) => { const n = nums(a); if (!n.length) throw new FErr('#DIV/0!'); return n.reduce((x, y) => x + y, 0) / n.length; },
        MIN: (a) => { const n = nums(a); return n.length ? Math.min(...n) : 0; },
        MAX: (a) => { const n = nums(a); return n.length ? Math.max(...n) : 0; },
        COUNT: (a) => flat(a).filter((e) => typeof e.v === 'number').length,
        COUNTA: (a) => flat(a).filter((e) => e.v !== null && e.v !== '').length,
        MEDIAN: (a) => { const n = nums(a).sort((x, y) => x - y); if (!n.length) throw new FErr('#NUM!'); const h = n.length >> 1; return n.length % 2 ? n[h] : (n[h - 1] + n[h]) / 2; },
        ROUND: (a) => { const k = Math.pow(10, a[1] == null ? 0 : num(a[1])), x = num(a[0]) * k; return (Math.sign(x) * Math.round(Math.abs(x) + 1e-12)) / k; },
        ROUNDUP: (a) => { const k = Math.pow(10, a[1] == null ? 0 : num(a[1])), x = num(a[0]) * k; return (Math.sign(x) * Math.ceil(Math.abs(x) - 1e-12)) / k; },
        ROUNDDOWN: (a) => { const k = Math.pow(10, a[1] == null ? 0 : num(a[1])), x = num(a[0]) * k; return (Math.sign(x) * Math.floor(Math.abs(x) + 1e-12)) / k; },
        ABS: (a) => Math.abs(num(a[0])), SQRT: (a) => { const x = num(a[0]); if (x < 0) throw new FErr('#NUM!'); return Math.sqrt(x); },
        POWER: (a) => Math.pow(num(a[0]), num(a[1])), MOD: (a) => { const d = num(a[1]); if (!d) throw new FErr('#DIV/0!'); const x = num(a[0]); return x - d * Math.floor(x / d); },
        AND: (a) => flat(a).every((e) => !!e.v), OR: (a) => flat(a).some((e) => !!e.v), NOT: (a) => !a[0],
        LEN: (a) => String(a[0] == null ? '' : a[0]).length, UPPER: (a) => String(a[0]).toUpperCase(), LOWER: (a) => String(a[0]).toLowerCase(),
        CONCATENATE: (a) => flat(a).map((e) => (e.v == null ? '' : e.v)).join(''),
        SUMPRODUCT: (a) => { const rs = a.map((r) => (r && r.range ? r.vals : [r])); const n = rs[0].length; let s = 0; for (let i = 0; i < n; i++) s += rs.reduce((pr, r) => pr * (typeof r[i] === 'number' ? r[i] : 0), 1); return s; },
        NPV: (a) => { const r = num(a[0]); return nums(a.slice(1)).reduce((s, v, i) => s + v / Math.pow(1 + r, i + 1), 0); },
        PMT: (a) => { const r = num(a[0]), n = num(a[1]), pv = num(a[2]), fv = a[3] == null ? 0 : num(a[3]); return r === 0 ? -(pv + fv) / n : (-(pv * Math.pow(1 + r, n) + fv) * r) / (Math.pow(1 + r, n) - 1); },
      };
      FN.CONCAT = FN.CONCATENATE;
      const getRef = (t) => {
        const sh = t.sheet ? byName[t.sheet.toLowerCase()] : home;
        if (!sh) throw new FErr('#REF!');
        const m1 = t.a.match(/^\$?([A-Za-z]+)\$?(\d+)$/), c1 = colIdx(m1[1]), r1 = +m1[2] - 1;
        if (!t.b) return cell(sh, r1, c1);
        const m2 = t.b.match(/^\$?([A-Za-z]+)\$?(\d+)$/), c2 = colIdx(m2[1]), r2 = +m2[2] - 1, vals = [];
        for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) vals.push(cell(sh, r, c));
        return { range: true, vals };
      };
      const cmp = (x, y, op) => { if (typeof x === 'string' || typeof y === 'string') { x = String(x == null ? '' : x).toLowerCase(); y = String(y == null ? '' : y).toLowerCase(); } else { x = x == null ? 0 : x; y = y == null ? 0 : y; } return { '=': x === y, '<>': x !== y, '<': x < y, '>': x > y, '<=': x <= y, '>=': x >= y }[op]; };
      const scalar = (x) => (x && x.range ? (x.vals.length === 1 ? x.vals[0] : (() => { throw new FErr('#VALUE!'); })()) : x);
      function parseCmp() { let l = parseCat(); while (peek() && peek().t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) { const op = next().v, r = parseCat(), a = l; l = ((x, y, o) => () => cmp(scalar(x()), scalar(y()), o))(a, r, op); } return l; }
      function parseCat() { let l = parseAdd(); while (isOp('&')) { next(); const r = parseAdd(), a = l; l = () => String(scalar(a()) ?? '') + String(scalar(r()) ?? ''); } return l; }
      function parseAdd() { let l = parseMul(); while (isOp('+') || isOp('-')) { const op = next().v, r = parseMul(), a = l; l = ((x, y, o) => () => (o === '+' ? num(scalar(x())) + num(scalar(y())) : num(scalar(x())) - num(scalar(y()))))(a, r, op); } return l; }
      function parseMul() { let l = parsePow(); while (isOp('*') || isOp('/')) { const op = next().v, r = parsePow(), a = l; l = ((x, y, o) => () => { const A = num(scalar(x())), B = num(scalar(y())); if (o === '/') { if (B === 0) throw new FErr('#DIV/0!'); return A / B; } return A * B; })(a, r, op); } return l; }
      function parsePow() { let l = parseUnary(); while (isOp('^')) { next(); const r = parseUnary(), a = l; l = () => Math.pow(num(scalar(a())), num(scalar(r()))); } return l; }
      function parseUnary() { if (isOp('-')) { next(); const x = parseUnary(); return () => -num(scalar(x())); } if (isOp('+')) { next(); return parseUnary(); } return parsePct(); }
      function parsePct() { let x = parsePrimary(); while (isOp('%')) { next(); const a = x; x = () => num(scalar(a())) / 100; } return x; }
      function parsePrimary() {
        const t = next();
        if (!t) throw new FErr('#VALUE!');
        if (t.t === 'num' || t.t === 'str' || t.t === 'bool') return () => t.v;
        if (t.t === 'ref') return () => getRef(t);
        if (t.t === 'op' && t.v === '(') { const e = parseCmp(); if (!isOp(')')) throw new FErr('#NAME?'); next(); return e; }
        if (t.t === 'fn') {
          if (!isOp('(')) throw new FErr('#NAME?');
          next();
          const args = [];
          if (!isOp(')')) { for (;;) { args.push(parseCmp()); if (isOp(',') || isOp(';')) { next(); continue; } break; } }
          if (!isOp(')')) throw new FErr('#NAME?');
          next();
          if (t.v === 'IF') return () => { const c = scalar(args[0]()); const b = c === '' || c === 0 || c === null || c === false ? false : true; return b ? (args[1] ? args[1]() : true) : args[2] ? args[2]() : false; };
          if (t.v === 'IFERROR') return () => { try { return args[0](); } catch (e) { if (e instanceof FErr) return args[1](); throw e; } };
          const f = FN[t.v];
          if (!f) throw new Error('unsupported function ' + t.v);
          return () => f(args.map((a) => a()));
        }
        throw new FErr('#VALUE!');
      }
      const ast = parseCmp();
      if (p < toks.length) throw new FErr('#NAME?');
      const r = scalar(ast());
      if (typeof r === 'number' && !isFinite(r)) throw new FErr('#NUM!');
      return r;
    }
    return sheets.map((sh) => { const o = {}; sh.rows.forEach((row, r) => row.forEach((v, c) => { if (isF(v)) { try { const val = cell(sh, r, c); if (val !== null && val !== undefined) o[r + ',' + c] = { v: val }; } catch (e) { o[r + ',' + c] = { err: e instanceof FErr ? e.code : 'n/a' }; } } })); return o; });
  }

  /* ---------------- XLSX / CSV ---------------- */
  function normSheet(s, idx) {
    let rows = s.rows || s.data || [];
    if (typeof rows === 'string') { try { rows = JSON.parse(rows); } catch (e) { rows = []; } }
    if (rows.length && !Array.isArray(rows[0]) && typeof rows[0] === 'object') {
      const keys = s.columns || [...new Set(rows.flatMap((r) => Object.keys(r)))];
      rows = [keys, ...rows.map((r) => keys.map((k) => (r[k] === undefined ? null : r[k])))];
    } else if (s.columns && rows.length && Array.isArray(rows[0]) && !s.noHeader) {
      if (JSON.stringify(rows[0]) !== JSON.stringify(s.columns)) rows = [s.columns, ...rows];
    }
    let name = String(s.name || 'Sheet' + (idx + 1)).replace(/[\[\]:*?\/\\]/g, ' ').trim().slice(0, 31) || 'Sheet' + (idx + 1);
    return { name, rows: rows.map((r) => (Array.isArray(r) ? r : [r])) };
  }
  async function buildXlsx(sheets, o = {}) {
    const X = await L().load('xlsx');
    const wb = X.utils.book_new();
    const used = new Set();
    let formulas = 0;
    const normed = (sheets.length ? sheets : [{ rows: [[]] }]).map((s, i) => normSheet(s, i));
    let computed = [];
    try { computed = evalSheets(normed); } catch (e) { computed = []; }
    let formulaErrors = [];
    normed.forEach((ns, idx) => {
      let name = ns.name, k = 2;
      while (used.has(name.toLowerCase())) name = ns.name.slice(0, 28) + ' ' + k++;
      used.add(name.toLowerCase());
      const ws = X.utils.aoa_to_sheet(ns.rows);
      for (const addr of Object.keys(ws)) {
        if (addr[0] === '!') continue;
        const c = ws[addr];
        if (c.t === 's' && typeof c.v === 'string' && c.v.startsWith('=') && c.v.length > 1) {
          const f = c.v.slice(1);
          const a = X.utils.decode_cell(addr);
          const r = computed[idx] && computed[idx][a.r + ',' + a.c];
          c.f = f; delete c.v; delete c.w; formulas++;
          if (r && r.v !== undefined) { c.v = r.v; c.t = typeof r.v === 'number' ? 'n' : typeof r.v === 'boolean' ? 'b' : 's'; }
          else { c.t = 'n'; if (r && r.err && r.err !== 'n/a') formulaErrors.push(ns.name + '!' + addr + ' ' + r.err); }
        }
      }
      const widths = [];
      ns.rows.forEach((r) => r.forEach((v, ci) => { const l = v == null ? 0 : String(v).startsWith('=') ? 12 : String(v).length; widths[ci] = Math.max(widths[ci] || 8, Math.min(60, l + 2)); }));
      ws['!cols'] = widths.map((wch) => ({ wch }));
      X.utils.book_append_sheet(wb, ws, name);
    });
    wb.Workbook = { CalcPr: { fullCalcOnLoad: true } };
    const buf = X.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
    const blob = new Blob([buf], { type: OS.storeImpl ? OS.storeImpl.mimeOf('x.xlsx') : 'application/octet-stream' });
    blob._formulas = formulas;
    blob._formulaErrors = formulaErrors;
    return blob;
  }
  async function buildCsvs(sheets) {
    const X = await L().load('xlsx');
    return sheets.map((s, i) => { const ns = normSheet(s, i); return { name: ns.name, csv: X.utils.sheet_to_csv(X.utils.aoa_to_sheet(ns.rows)) }; });
  }

  /* ---------------- PPTX ---------------- */
  const THEMES = {
    midnight: { bg: '0B1020', fg: 'F3F4F6', accent: '7C83FF', accent2: '22D3EE', muted: '9CA3AF', card: '151B33', font: 'Calibri' },
    clean: { bg: 'FFFFFF', fg: '111827', accent: '4F46E5', accent2: '0EA5E9', muted: '6B7280', card: 'F3F4F6', font: 'Calibri' },
    sunset: { bg: '1C1017', fg: 'FDF2F8', accent: 'FB7185', accent2: 'FBBF24', muted: 'D1A3B0', card: '2A1823', font: 'Calibri' },
    forest: { bg: '0F1F17', fg: 'ECFDF5', accent: '34D399', accent2: 'A3E635', muted: '86B9A0', card: '17301F', font: 'Calibri' },
    mono: { bg: 'F5F5F4', fg: '0C0A09', accent: '0C0A09', accent2: '78716C', muted: '78716C', card: 'E7E5E4', font: 'Calibri' },
  };
  async function buildPptx(slides, o = {}, resolveImage) {
    const P = await L().load('pptx');
    const pptx = new P();
    pptx.layout = 'LAYOUT_WIDE'; // 13.33 x 7.5
    pptx.title = o.title || 'Presentation';
    pptx.author = o.author || 'Ollama Studio';
    const T = THEMES[o.theme] || THEMES.midnight;
    const F = T.font;
    const list = (arr) => (arr || []).map((s) => (typeof s === 'string' ? s : s && (s.text || s.title) ? String(s.text || s.title) : String(s)));
    const bullets = (arr, fs = 20) =>
      list(arr).map((t) => {
        const lvl = t.match(/^(\s*)/)[1].length >= 2 ? 1 : 0;
        return { text: t.trim().replace(/^[-*•]\s+/, ''), options: { bullet: { indent: 18 }, indentLevel: lvl, fontSize: lvl ? fs - 3 : fs, color: T.fg, breakLine: true, paraSpaceAfter: 8 } };
      });
    const total = slides.length;
    let n = 0;
    for (const s of slides) {
      n++;
      const sl = pptx.addSlide();
      sl.background = { color: T.bg };
      const layout = s.layout || s.type || (n === 1 ? 'title' : 'bullets');
      const title = s.title || '';
      const head = () => {
        sl.addShape('rect', { x: 0.6, y: 0.62, w: 0.09, h: 0.62, fill: { color: T.accent }, line: { color: T.accent } });
        sl.addText(title, { x: 0.85, y: 0.45, w: 11.8, h: 0.95, fontFace: F, fontSize: 30, bold: true, color: T.fg, valign: 'middle', fit: 'shrink' });
      };
      if (layout === 'title') {
        sl.addShape('rect', { x: 0, y: 0, w: 0.35, h: 7.5, fill: { color: T.accent }, line: { color: T.accent } });
        sl.addText(title, { x: 1.0, y: 2.2, w: 11.3, h: 1.7, fontFace: F, fontSize: 48, bold: true, color: T.fg, valign: 'bottom', fit: 'shrink' });
        if (s.subtitle) sl.addText(s.subtitle, { x: 1.0, y: 4.05, w: 11.3, h: 0.9, fontFace: F, fontSize: 22, color: T.muted, valign: 'top', fit: 'shrink' });
        if (o.author) sl.addText(o.author, { x: 1.0, y: 6.4, w: 8, h: 0.4, fontFace: F, fontSize: 14, color: T.accent });
      } else if (layout === 'section') {
        sl.addText(String(n).padStart(2, '0'), { x: 1.0, y: 2.0, w: 4, h: 1, fontFace: F, fontSize: 54, bold: true, color: T.accent });
        sl.addText(title, { x: 1.0, y: 3.1, w: 11.3, h: 1.5, fontFace: F, fontSize: 40, bold: true, color: T.fg, valign: 'top', fit: 'shrink' });
        if (s.subtitle) sl.addText(s.subtitle, { x: 1.0, y: 4.7, w: 11, h: 0.8, fontFace: F, fontSize: 20, color: T.muted, valign: 'top' });
      } else if (layout === 'two_column') {
        head();
        [[s.left_title, s.left, 0.85], [s.right_title, s.right, 6.9]].forEach(([t, items, x]) => {
          sl.addShape('roundRect', { x, y: 1.7, w: 5.6, h: 5.0, fill: { color: T.card }, line: { color: T.card }, rectRadius: 0.12 });
          if (t) sl.addText(t, { x: x + 0.3, y: 1.85, w: 5.0, h: 0.6, fontFace: F, fontSize: 20, bold: true, color: T.accent });
          sl.addText(bullets(items, 17), { x: x + 0.3, y: t ? 2.5 : 1.95, w: 5.0, h: t ? 4.0 : 4.5, fontFace: F, valign: 'top', fit: 'shrink' });
        });
      } else if (layout === 'image') {
        head();
        let data = null;
        if (s.image && resolveImage) data = await resolveImage(s.image);
        if (data) sl.addImage({ data, x: 1.5, y: 1.6, w: 10.3, h: 4.9, sizing: { type: 'contain', w: 10.3, h: 4.9 } });
        else sl.addText('[image not found: ' + (s.image || '') + ']', { x: 1.5, y: 3, w: 10, h: 1, color: T.muted, fontSize: 16, align: 'center' });
        if (s.caption) sl.addText(s.caption, { x: 1.5, y: 6.55, w: 10.3, h: 0.4, fontFace: F, fontSize: 13, color: T.muted, align: 'center' });
      } else if (layout === 'table') {
        head();
        const tb = s.table || {};
        const hdr = (tb.header || tb.head || []).map((h) => ({ text: String(h), options: { bold: true, color: T.bg, fill: { color: T.accent }, fontFace: F, fontSize: 14 } }));
        const rows = (tb.rows || []).map((r) => r.map((c) => ({ text: String(c == null ? '' : c), options: { color: T.fg, fill: { color: T.card }, fontFace: F, fontSize: 13 } })));
        sl.addTable([hdr, ...rows], { x: 0.85, y: 1.7, w: 11.6, border: { type: 'solid', color: T.bg, pt: 1 }, valign: 'middle', margin: 0.08 });
      } else if (layout === 'chart') {
        head();
        const c = s.chart || {};
        const type = { bar: pptx.charts.BAR, line: pptx.charts.LINE, pie: pptx.charts.PIE, doughnut: pptx.charts.DOUGHNUT, area: pptx.charts.AREA }[c.type || 'bar'] || pptx.charts.BAR;
        const data = (c.series || []).map((se) => ({ name: se.name || 'Series', labels: c.labels || [], values: (se.values || []).map(Number) }));
        const pal = [T.accent, T.accent2, 'F59E0B', 'EF4444', '10B981', 'A78BFA'];
        sl.addChart(type, data, { x: 0.85, y: 1.6, w: 11.6, h: 5.2, chartColors: pal, showLegend: data.length > 1 || ['pie', 'doughnut'].includes(c.type), legendColor: T.fg, legendFontSize: 12, catAxisLabelColor: T.fg, valAxisLabelColor: T.fg, catAxisLabelFontSize: 12, valAxisLabelFontSize: 12, valGridLine: { color: T.card, size: 1 }, showValue: !!c.show_values, dataLabelColor: T.fg, barDir: c.horizontal ? 'bar' : 'col', lineSize: 3, showTitle: false });
      } else if (layout === 'quote') {
        sl.addText('“', { x: 1.0, y: 1.0, w: 2, h: 1.6, fontFace: 'Georgia', fontSize: 120, color: T.accent });
        sl.addText(s.quote || title, { x: 1.4, y: 2.4, w: 10.5, h: 2.6, fontFace: F, fontSize: 32, italic: true, color: T.fg, valign: 'top', fit: 'shrink' });
        if (s.author) sl.addText('— ' + s.author, { x: 1.4, y: 5.3, w: 10, h: 0.6, fontFace: F, fontSize: 18, color: T.accent });
      } else if (layout === 'stats' || layout === 'kpi') {
        head();
        const m = (s.metrics || s.stats || []).slice(0, 4);
        const w = (11.6 - (m.length - 1) * 0.3) / Math.max(m.length, 1);
        m.forEach((k, i) => {
          const x = 0.85 + i * (w + 0.3);
          sl.addShape('roundRect', { x, y: 2.1, w, h: 3.2, fill: { color: T.card }, line: { color: T.card }, rectRadius: 0.12 });
          sl.addText(String(k.value), { x, y: 2.4, w, h: 1.4, fontFace: F, fontSize: 44, bold: true, color: T.accent, align: 'center', valign: 'middle', fit: 'shrink' });
          sl.addText(String(k.label || ''), { x: x + 0.15, y: 3.9, w: w - 0.3, h: 1.1, fontFace: F, fontSize: 16, color: T.fg, align: 'center', valign: 'top', fit: 'shrink' });
        });
        if (s.bullets && s.bullets.length) sl.addText(bullets(s.bullets, 16), { x: 0.85, y: 5.5, w: 11.6, h: 1.4, fontFace: F, valign: 'top', fit: 'shrink' });
      } else {
        head();
        sl.addText(bullets(s.bullets || s.content, 22), { x: 0.9, y: 1.7, w: 11.5, h: 5.0, fontFace: F, valign: 'top', fit: 'shrink' });
      }
      if (layout !== 'title') {
        sl.addText(String(n) + ' / ' + total, { x: 11.3, y: 7.0, w: 1.6, h: 0.3, fontFace: F, fontSize: 10, color: T.muted, align: 'right' });
        if (o.title) sl.addText(o.title, { x: 0.6, y: 7.0, w: 8, h: 0.3, fontFace: F, fontSize: 10, color: T.muted });
      }
      if (s.notes) sl.addNotes(String(s.notes));
    }
    const buf = await pptx.write({ outputType: 'arraybuffer' });
    return new Blob([buf], { type: OS.storeImpl ? OS.storeImpl.mimeOf('x.pptx') : 'application/octet-stream' });
  }

  /* ---------------- ZIP ---------------- */
  async function buildZip(entries) {
    const JSZip = await L().load('jszip');
    const z = new JSZip();
    for (const e of entries) {
      if (typeof e.data === 'string') z.file(e.path, e.data);
      else z.file(e.path, e.data instanceof Blob ? await e.data.arrayBuffer() : e.data, { binary: true });
    }
    return z.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  /* ---------------- Charts (SVG) + rasterize ---------------- */
  function chartSvg(c) {
    const W = c.width || 1000, H = c.height || 620, type = c.type || 'bar';
    const labels = c.labels || [], series = (c.series || []).map((s) => ({ name: s.name || '', values: (s.values || []).map(Number) }));
    const pal = ['#6366F1', '#22D3EE', '#F59E0B', '#EF4444', '#10B981', '#A78BFA', '#F472B6', '#84CC16'];
    const e = MD().esc;
    const fmt = (v) => (Math.abs(v) >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : Math.abs(v) >= 1e4 ? (v / 1e3).toFixed(0) + 'k' : String(Math.round(v * 100) / 100));
    let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Inter,Segoe UI,Arial,sans-serif"><rect width="${W}" height="${H}" fill="#fff"/>`;
    if (c.title) s += `<text x="${W / 2}" y="42" text-anchor="middle" font-size="26" font-weight="700" fill="#111827">${e(c.title)}</text>`;
    const top = c.title ? 70 : 30;
    if (type === 'pie' || type === 'doughnut') {
      const vals = (series[0] || { values: [] }).values, tot = vals.reduce((a, b) => a + Math.max(b, 0), 0) || 1;
      const cx = W * 0.36, cy = (H + top) / 2, r = Math.min(W * 0.3, (H - top) / 2 - 20);
      let a0 = -Math.PI / 2;
      vals.forEach((v, i) => {
        const a1 = a0 + (Math.max(v, 0) / tot) * Math.PI * 2, large = a1 - a0 > Math.PI ? 1 : 0;
        const p = (a, rr) => [cx + rr * Math.cos(a), cy + rr * Math.sin(a)];
        const [x0, y0] = p(a0, r), [x1, y1] = p(a1, r);
        const ir = type === 'doughnut' ? r * 0.58 : 0, [x2, y2] = p(a1, ir), [x3, y3] = p(a0, ir);
        s += vals.length === 1 ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${pal[0]}"/>` : `<path d="M${x0},${y0} A${r},${r} 0 ${large} 1 ${x1},${y1} L${x2},${y2} ${ir ? `A${ir},${ir} 0 ${large} 0 ${x3},${y3}` : `L${cx},${cy}`} Z" fill="${pal[i % pal.length]}" stroke="#fff" stroke-width="2"/>`;
        s += `<rect x="${W * 0.7}" y="${top + 20 + i * 30}" width="16" height="16" rx="4" fill="${pal[i % pal.length]}"/><text x="${W * 0.7 + 26}" y="${top + 33 + i * 30}" font-size="16" fill="#374151">${e(labels[i] || '')} — ${fmt(v)} (${Math.round((v / tot) * 100)}%)</text>`;
        a0 = a1;
      });
    } else {
      const L0 = 80, R0 = W - 30, B0 = H - (series.length > 1 ? 90 : 60), T0 = top + 10;
      const all = series.flatMap((x) => x.values), max0 = Math.max(0, ...all), min0 = Math.min(0, ...all);
      const step = Math.pow(10, Math.floor(Math.log10(max0 - min0 || 1))), max = Math.ceil(max0 / step) * step || 1, min = Math.floor(min0 / step) * step;
      const Y = (v) => B0 - ((v - min) / (max - min || 1)) * (B0 - T0);
      for (let i = 0; i <= 5; i++) { const v = min + ((max - min) * i) / 5, yy = Y(v); s += `<line x1="${L0}" x2="${R0}" y1="${yy}" y2="${yy}" stroke="#E5E7EB"/><text x="${L0 - 10}" y="${yy + 5}" text-anchor="end" font-size="13" fill="#6B7280">${fmt(v)}</text>`; }
      const n = labels.length || (series[0] ? series[0].values.length : 0), cw = (R0 - L0) / (n || 1);
      labels.forEach((lb, i) => (s += `<text x="${L0 + cw * (i + 0.5)}" y="${B0 + 22}" text-anchor="middle" font-size="13" fill="#374151">${e(String(lb).slice(0, 14))}</text>`));
      series.forEach((se, si) => {
        const col = pal[si % pal.length];
        if (type === 'line' || type === 'area') {
          const pts = se.values.map((v, i) => [L0 + cw * (i + 0.5), Y(v)]);
          if (type === 'area') s += `<path d="M${pts[0][0]},${Y(0)} ${pts.map((p) => 'L' + p.join(',')).join(' ')} L${pts[pts.length - 1][0]},${Y(0)} Z" fill="${col}" opacity=".18"/>`;
          s += `<polyline fill="none" stroke="${col}" stroke-width="3.5" stroke-linejoin="round" points="${pts.map((p) => p.join(',')).join(' ')}"/>` + pts.map((p) => `<circle cx="${p[0]}" cy="${p[1]}" r="4.5" fill="#fff" stroke="${col}" stroke-width="3"/>`).join('');
        } else {
          const bw = (cw * 0.7) / series.length;
          se.values.forEach((v, i) => { const x = L0 + cw * i + cw * 0.15 + bw * si, y0 = Y(Math.max(v, 0)), y1 = Y(Math.min(v, 0)); s += `<rect x="${x}" y="${y0}" width="${bw - 3}" height="${Math.max(y1 - y0, 1)}" rx="4" fill="${col}"/>`; if (c.show_values) s += `<text x="${x + bw / 2}" y="${y0 - 6}" text-anchor="middle" font-size="12" fill="#374151">${fmt(v)}</text>`; });
        }
        if (series.length > 1) s += `<rect x="${L0 + si * 170}" y="${H - 34}" width="14" height="14" rx="3" fill="${col}"/><text x="${L0 + si * 170 + 22}" y="${H - 22}" font-size="14" fill="#374151">${e(se.name)}</text>`;
      });
      s += `<line x1="${L0}" x2="${R0}" y1="${Y(0)}" y2="${Y(0)}" stroke="#9CA3AF"/>`;
    }
    return s + '</svg>';
  }
  function svgToPng(svgText, w, h) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(new Blob([svgText], { type: 'image/svg+xml' }));
      const img = new Image();
      img.onload = () => {
        const ow = img.naturalWidth || 1024, oh = img.naturalHeight || 1024;
        const W = w || ow, H = h || Math.round((W / ow) * oh);
        const cv = document.createElement('canvas');
        cv.width = W; cv.height = H;
        cv.getContext('2d').drawImage(img, 0, 0, W, H);
        cv.toBlob((b) => { URL.revokeObjectURL(url); b ? res(b) : rej(new Error('PNG export failed')); }, 'image/png');
      };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('SVG could not be rendered — it is probably invalid. Check tags are closed and xmlns is set.')); };
      img.src = url;
    });
  }

  OS.builders = { evalSheets, buildDocx, buildPdf, buildHtmlDoc, buildXlsx, buildCsvs, buildPptx, buildZip, chartSvg, svgToPng, toDataURL, pdfSafe, THEMES, normSheet };
})(typeof window !== 'undefined' ? window : globalThis);
