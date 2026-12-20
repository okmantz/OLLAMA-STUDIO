/* File previews: documents, PDFs, sheets, slides, images, code, archives and live HTML apps. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const esc = (s) => OS.md.esc(s);
  const ext = (p) => (p.split('.').pop() || '').toLowerCase();
  const dirname = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
  const colLetter = (i) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
  const urls = [];
  const blobUrl = (b) => { const u = URL.createObjectURL(b); urls.push(u); return u; };
  const cleanups = [];
  function cleanup() { while (urls.length) URL.revokeObjectURL(urls.pop()); while (cleanups.length) { try { cleanups.pop()(); } catch (e) {} } }

  const SHIM = `<script>(function(){function mk(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
try{window.localStorage.getItem('x')}catch(e){try{Object.defineProperty(window,'localStorage',{value:mk()});Object.defineProperty(window,'sessionStorage',{value:mk()})}catch(_){}}})();<\/script>`;
  /* Lets multi-page sites work inside the sandboxed preview: local links are routed to the parent, which swaps the page. */
  const NAV = `<script>document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href');if(!h||h.charAt(0)==='#'||/^(mailto:|tel:|javascript:)/i.test(h))return;e.preventDefault();if(/^(https?:)?\\/\\//i.test(h)){window.open(h,'_blank','noopener');return}parent.postMessage({osnav:h},'*')},true);<\/script>`;

  async function projectHtml(rec) {
    const html = await rec.blob.text();
    const dir = dirname(rec.path);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const resolve = (href) => {
      if (!href || /^(https?:|data:|blob:|\/\/|#|mailto:|javascript:)/i.test(href)) return null;
      const parts = dir ? dir.split('/') : [];
      for (const seg of href.split('?')[0].split('#')[0].split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
      return parts.join('/');
    };
    const get = async (href) => { const p = resolve(href); if (!p) return null; try { return await OS.store.get(p); } catch (e) { return null; } };
    for (const l of [...doc.querySelectorAll('link[rel~="stylesheet"][href]')]) {
      const f = await get(l.getAttribute('href'));
      if (f) { const s = doc.createElement('style'); s.textContent = await f.blob.text(); l.replaceWith(s); }
    }
    for (const s of [...doc.querySelectorAll('script[src]')]) {
      const f = await get(s.getAttribute('src'));
      if (f) { s.removeAttribute('src'); s.textContent = (await f.blob.text()).replace(/<\/script/gi, '<\\/script'); }
    }
    for (const el of [...doc.querySelectorAll('img[src],source[src],video[src],audio[src],link[rel~="icon"][href]')]) {
      const attr = el.hasAttribute('src') ? 'src' : 'href';
      const f = await get(el.getAttribute(attr));
      if (f) el.setAttribute(attr, await OS.builders.toDataURL(f.blob, f.blob.type || OS.store.mimeOf(f.path)));
    }
    doc.head.insertAdjacentHTML('afterbegin', SHIM + NAV);
    return '<!doctype html>' + doc.documentElement.outerHTML;
  }

  const fmtNum = (v) => (Number.isInteger(v) ? v.toLocaleString('en-US') : (+v.toFixed(4)).toLocaleString('en-US', { maximumFractionDigits: 4 }));
  function sheetHtml(sheets, vals) {
    const tabs = sheets.map((s, i) => `<button class="tab${i ? '' : ' on'}" data-sheet="${i}">${esc(s.name)}</button>`).join('');
    const panes = sheets
      .map((s, i) => {
        const rows = s.rows.slice(0, 300);
        const nc = Math.min(40, Math.max(1, ...rows.map((r) => r.length)));
        let h = `<div class="sheet${i ? '' : ' on'}" data-pane="${i}"><div class="sheetwrap"><table class="grid"><thead><tr><th></th>${Array.from({ length: nc }, (_, c) => `<th>${colLetter(c)}</th>`).join('')}</tr></thead><tbody>`;
        rows.forEach((r, ri) => {
          h += `<tr><th>${ri + 1}</th>` + Array.from({ length: nc }, (_, c) => { const v = r[c]; const f = typeof v === 'string' && v.startsWith('='); let disp = v == null ? '' : String(v), num = typeof v === 'number';
          if (f && vals && vals[i]) { const cv = vals[i][ri + ',' + c]; if (cv && cv.v !== undefined) { num = typeof cv.v === 'number'; disp = num ? fmtNum(cv.v) : String(cv.v); } else if (cv && cv.err && cv.err !== 'n/a') disp = cv.err; }
          else if (num) disp = fmtNum(v);
          return `<td class="${num ? 'num' : ''}${f ? ' fx' : ''}${ri === 0 ? ' hd' : ''}"${f ? ` title="${esc(v)}"` : ''}>${esc(disp)}</td>`; }).join('') + '</tr>';
        });
        return h + '</tbody></table></div>' + (s.rows.length > 300 ? `<p class="muted pad">Showing 300 of ${s.rows.length} rows</p>` : '') + '</div>';
      })
      .join('');
    return `<div class="tabs">${tabs}</div>${panes}`;
  }

  function slideHtml(sl, T, n, total, title) {
    const L = sl.layout || sl.type || (n === 1 ? 'title' : 'bullets');
    const li = (arr) => '<ul>' + (arr || []).map((b) => { const t = typeof b === 'string' ? b : b.text || b.title || ''; return `<li class="${/^\s{2,}/.test(t) ? 'sub' : ''}">${esc(t.trim())}</li>`; }).join('') + '</ul>';
    let inner = '';
    if (L === 'title') inner = `<div class="s-title big">${esc(sl.title || '')}</div><div class="s-sub">${esc(sl.subtitle || '')}</div>`;
    else if (L === 'section') inner = `<div class="s-num">${String(n).padStart(2, '0')}</div><div class="s-title big">${esc(sl.title || '')}</div><div class="s-sub">${esc(sl.subtitle || '')}</div>`;
    else if (L === 'quote') inner = `<div class="s-q">“</div><div class="s-quote">${esc(sl.quote || sl.title || '')}</div><div class="s-sub ac">${sl.author ? '— ' + esc(sl.author) : ''}</div>`;
    else {
      inner = `<div class="s-head"><i></i>${esc(sl.title || '')}</div>`;
      if (L === 'two_column') inner += `<div class="s-cols"><div><b>${esc(sl.left_title || '')}</b>${li(sl.left)}</div><div><b>${esc(sl.right_title || '')}</b>${li(sl.right)}</div></div>`;
      else if (L === 'table') { const t = sl.table || {}; inner += `<table class="s-table"><tr>${(t.header || t.head || []).map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${(t.rows || []).map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`; }
      else if (L === 'chart') { const c = sl.chart || {}; inner += `<div class="s-chart">${OS.builders.chartSvg({ type: c.type, labels: c.labels, series: c.series, show_values: c.show_values, width: 1000, height: 520 })}</div>`; }
      else if (L === 'stats' || L === 'kpi') inner += `<div class="s-stats">${(sl.metrics || sl.stats || []).slice(0, 4).map((m) => `<div><b>${esc(m.value)}</b><span>${esc(m.label || '')}</span></div>`).join('')}</div>` + (sl.bullets ? li(sl.bullets) : '');
      else if (L === 'image') inner += `<div class="s-img" data-img="${esc(sl.image || '')}">${esc(sl.image || '')}</div><div class="s-sub">${esc(sl.caption || '')}</div>`;
      else inner += li(sl.bullets || sl.content);
    }
    return `<div class="slidebox"><div class="slide" style="--sbg:#${T.bg};--sfg:#${T.fg};--sac:#${T.accent};--smu:#${T.muted};--scard:#${T.card}">${inner}${L === 'title' ? '' : `<div class="s-foot"><span>${esc(title || '')}</span><span>${n} / ${total}</span></div>`}</div>${sl.notes ? `<div class="s-notes"><b>Notes</b> ${esc(sl.notes)}</div>` : ''}</div>`;
  }

  async function renderPdf(blob, el) {
    const lib = await OS.verify.loadPdfJs();
    const pdf = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    const wrap = document.createElement('div');
    wrap.className = 'pdfpages';
    el.appendChild(wrap);
    const width = Math.max(280, el.clientWidth - 32);
    for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
      const page = await pdf.getPage(i);
      const v1 = page.getViewport({ scale: 1 });
      const scale = (width / v1.width) * Math.min(2, g.devicePixelRatio || 1);
      const vp = page.getViewport({ scale });
      const cv = document.createElement('canvas');
      cv.width = vp.width; cv.height = vp.height;
      cv.style.width = '100%';
      wrap.appendChild(cv);
      await page.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise;
    }
    if (pdf.numPages > 40) wrap.insertAdjacentHTML('beforeend', `<p class="muted pad">Showing 40 of ${pdf.numPages} pages — download to read the rest.</p>`);
  }

  /* Render a preview of rec into el. Returns {actions:[...]} extra toolbar buttons. */
  async function render(rec, el) {
    cleanup();
    el.innerHTML = '<div class="loading"><span class="spin"></span> Loading preview…</div>';
    const e = ext(rec.path), src = rec.source, extra = [];
    try {
      const out = document.createElement('div');
      out.className = 'pv';
      if (e === 'docx') {
        if (src && src.tool === 'create_document') out.innerHTML = `<div class="paper md">${OS.md.toHTML(src.args.content)}</div>`;
        else { const x = await OS.verify.extract(rec); out.innerHTML = `<pre class="code wrap">${esc(x.text)}</pre>`; }
      } else if (e === 'pdf') {
        el.innerHTML = '';
        el.appendChild(out);
        await renderPdf(rec.blob, out);
        return { extra };
      } else if (e === 'html' || e === 'htm') {
        const code = await rec.blob.text();
        const bar = document.createElement('div');
        bar.className = 'navbar';
        bar.innerHTML = '<button class="iconbtn" data-nav="back" title="Back">' + OS.ui.icon('chev', 'flip') + '</button><span class="navpath"></span>';
        const frame = document.createElement('iframe');
        frame.className = 'appframe';
        frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals allow-popups allow-downloads');
        const hist = [rec.path];
        const show = async (p) => {
          const r2 = p === rec.path ? rec : await OS.store.get(p);
          if (!r2) { frame.srcdoc = '<body style="font:15px system-ui;padding:24px;color:#888">Page not found in the workspace: ' + esc(p) + '</body>'; }
          else frame.srcdoc = await projectHtml(r2);
          bar.querySelector('.navpath').textContent = p;
          bar.querySelector('[data-nav=back]').disabled = hist.length < 2;
        };
        bar.querySelector('[data-nav=back]').onclick = () => { if (hist.length > 1) { hist.pop(); show(hist[hist.length - 1]); } };
        const onMsg = (ev) => {
          if (ev.source !== frame.contentWindow || !ev.data || typeof ev.data.osnav !== 'string') return;
          const cur = hist[hist.length - 1];
          const parts = dirname(cur) ? dirname(cur).split('/') : [];
          let h = ev.data.osnav.split('#')[0].split('?')[0];
          if (h.startsWith('/')) { parts.length = 0; }
          for (const seg of h.split('/')) { if (seg === '..') parts.pop(); else if (seg && seg !== '.') parts.push(seg); }
          let target = parts.join('/');
          if (!/\.html?$/i.test(target)) target = target ? target.replace(/\/$/, '') + '/index.html' : 'index.html';
          hist.push(target); show(target);
        };
        window.addEventListener('message', onMsg);
        cleanups.push(() => window.removeEventListener('message', onMsg));
        out.appendChild(bar);
        out.appendChild(frame);
        await show(rec.path);
        extra.push({ label: 'Source', icon: 'code', run: () => { out.innerHTML = `<pre class="code">${esc(code)}</pre>`; } });
        extra.push({ label: 'Fullscreen', icon: 'eye', run: () => frame.requestFullscreen && frame.requestFullscreen() });
      } else if (e === 'mp4' || e === 'webm') {
        out.innerHTML = `<div class="imgwrap"><video controls playsinline preload="metadata" src="${blobUrl(rec.blob)}" style="max-width:100%;max-height:100%;border-radius:10px;background:#000"></video></div>`;
      } else if (e === 'xlsx' || e === 'xls' || e === 'csv') {
        let sheets;
        if (src && src.tool === 'create_spreadsheet') sheets = src.args.sheets.map((s, i) => OS.builders.normSheet(s, i));
        else {
          const X = await OS.libs.load('xlsx');
          const wb = X.read(e === 'csv' ? await rec.blob.text() : await rec.blob.arrayBuffer(), { type: e === 'csv' ? 'string' : 'array' });
          sheets = wb.SheetNames.map((n) => ({ name: n, rows: X.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: null }) }));
        }
        let vals = null;
        try { vals = OS.builders.evalSheets(sheets.map((s2) => ({ name: s2.name, rows: s2.rows }))); } catch (er) {}
        out.innerHTML = sheetHtml(sheets, vals);
        out.addEventListener('click', (ev) => {
          const b = ev.target.closest('[data-sheet]');
          if (!b) return;
          out.querySelectorAll('.tab,.sheet').forEach((n) => n.classList.remove('on'));
          b.classList.add('on');
          out.querySelector(`[data-pane="${b.dataset.sheet}"]`).classList.add('on');
        });
      } else if (e === 'pptx') {
        if (src && src.tool === 'create_presentation') {
          const T = OS.builders.THEMES[src.args.theme] || OS.builders.THEMES.midnight;
          const sl = src.args.slides;
          out.innerHTML = `<div class="slides">${sl.map((s, i) => slideHtml(s, T, i + 1, sl.length, src.args.title)).join('')}</div>`;
          out.querySelectorAll('[data-img]').forEach(async (d) => { try { const f = await OS.store.get(d.dataset.img); if (f) d.innerHTML = `<img src="${blobUrl(f.blob)}">`; } catch (er) {} });
        } else { const x = await OS.verify.extract(rec); out.innerHTML = `<pre class="code wrap">${esc(x.text)}</pre>`; }
      } else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg'].includes(e)) {
        out.innerHTML = `<div class="imgwrap"><img src="${blobUrl(rec.blob)}" alt="${esc(rec.path)}"></div>`;
        if (e === 'svg') { const code = await rec.blob.text(); extra.push({ label: 'Source', icon: 'code', run: () => { out.innerHTML = `<pre class="code">${esc(code)}</pre>`; } }); }
      } else if (e === 'zip') {
        const z = await OS.verify.zipOf(rec.blob);
        const names = Object.keys(z.files).filter((n) => !z.files[n].dir);
        out.innerHTML = `<div class="ziplist">${names.map((n) => `<div class="zrow">${OS.ui.icon('file')}<span>${esc(n)}</span><em>${OS.tools.kb(z.files[n]._data ? z.files[n]._data.uncompressedSize || 0 : 0)}</em></div>`).join('') || '<p class="muted pad">Empty archive</p>'}</div>`;
        extra.push({ label: 'Extract to workspace', icon: 'upload', run: async () => { const base = rec.path.replace(/\.zip$/i, ''); for (const n of names) await OS.store.put(base + '/' + n, await z.file(n).async('blob')); OS.ui.toast(`Extracted ${names.length} files to ${base}/`); } });
      } else if (e === 'md') {
        const t = await rec.blob.text();
        out.innerHTML = `<div class="paper md">${OS.md.toHTML(t)}</div>`;
        extra.push({ label: 'Source', icon: 'code', run: () => { out.innerHTML = `<pre class="code wrap">${esc(t)}</pre>`; } });
      } else {
        const x = await OS.verify.extract(rec);
        out.innerHTML = `<pre class="code ${e === 'txt' ? 'wrap' : ''}">${esc(x.text.slice(0, 200000))}</pre>`;
      }
      el.innerHTML = '';
      el.appendChild(out);
    } catch (err) {
      el.innerHTML = `<div class="pad"><p class="err">Preview failed: ${esc(err.message || err)}</p><p class="muted">You can still download the file.</p></div>`;
    }
    return { extra };
  }

  OS.viewer = { render, cleanup, projectHtml };
})(typeof window !== 'undefined' ? window : globalThis);
