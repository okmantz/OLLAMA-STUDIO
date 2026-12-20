/* Lazy CDN loader. Libraries are fetched only when a tool or preview needs them. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const PY = 'https://cdn.jsdelivr.net/pyodide/v0.26.4/full/';
  const CDN = {
    jszip: { url: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js', global: 'JSZip' },
    docx: { url: 'https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.js', global: 'docx' },
    jspdf: { url: 'https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js', global: 'jspdf' },
    autotable: {
      url: 'https://cdn.jsdelivr.net/npm/jspdf-autotable@3.8.2/dist/jspdf.plugin.autotable.min.js',
      needs: 'jspdf',
      ready: () => g.jspdf && g.jspdf.jsPDF && g.jspdf.jsPDF.API && g.jspdf.jsPDF.API.autoTable,
    },
    xlsx: { url: 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js', global: 'XLSX' },
    pptx: { url: 'https://cdn.jsdelivr.net/npm/pptxgenjs@3.12.0/dist/pptxgen.bundle.js', global: 'PptxGenJS' },
    pdfjs: { url: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js', global: 'pdfjsLib' },
    mp4muxer: { url: 'https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.js', global: 'Mp4Muxer' },
    pyodide: { url: PY + 'pyodide.js', global: 'loadPyodide', noAlt: true },
  };
  const cache = {};

  function isReady(name) {
    const c = CDN[name];
    if (c.ready) return !!c.ready();
    return !!g[c.global];
  }
  function inject(url) {
    return new Promise((res, rej) => {
      const s = document.createElement('script');
      const t = setTimeout(() => { s.remove(); rej(new Error('Timed out loading ' + url)); }, 25000);
      s.src = url;
      s.async = true;
      s.onload = () => { clearTimeout(t); res(); };
      s.onerror = () => { clearTimeout(t); s.remove(); rej(new Error('Failed to load ' + url + ' — check your internet connection')); };
      document.head.appendChild(s);
    });
  }
  async function load(name) {
    const c = CDN[name];
    if (!c) throw new Error('Unknown library: ' + name);
    if (isReady(name)) return result(name);
    if (!cache[name]) {
      cache[name] = (async () => {
        if (c.needs) await load(c.needs);
        const urls = [c.url];
        if (!c.noAlt) urls.push(c.url.replace('https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/'));
        let err;
        for (const u of urls) {
          try {
            await inject(u);
            if (isReady(name)) return;
          } catch (e) {
            err = e;
          }
        }
        delete cache[name];
        throw err || new Error('Library did not initialise: ' + name);
      })();
    }
    await cache[name];
    return result(name);
  }
  function result(name) {
    const c = CDN[name];
    return c.global ? g[c.global] : true;
  }

  OS.libs = { load, CDN, PY };
})(typeof window !== 'undefined' ? window : globalThis);
