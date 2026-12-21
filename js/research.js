/* Research: web search + page reading that works from a static site, GitHub repo loading,
   attachment extraction, and keyword retrieval so small models only see the passages that matter. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const tmo = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  const both = (a, b) => (!a ? b : !b ? a : AbortSignal.any ? AbortSignal.any([a, b]) : a);
  const stop = (signal) => { if (signal && signal.aborted) throw new DOMException('Aborted', 'AbortError'); };
  const clean = (s) => String(s || '').replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  async function getText(url, { signal, ms = 15000, headers } = {}) {
    const r = await fetch(url, { signal: both(signal, tmo(ms)), headers });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.text();
  }
  const getJSON = async (url, o) => JSON.parse(await getText(url, o));

  function stripHtml(html) {
    if (typeof DOMParser === 'undefined') return clean(String(html).replace(/<[^>]+>/g, ' '));
    const d = new DOMParser().parseFromString(html, 'text/html');
    d.querySelectorAll('script,style,noscript,svg,iframe,nav,footer,header,aside,form,template').forEach((n) => n.remove());
    const root = d.querySelector('main,article,[role=main]') || d.body || d.documentElement;
    root.querySelectorAll('br').forEach((b) => b.replaceWith('\n'));
    root.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,tr,section,pre').forEach((n) => n.append('\n'));
    return clean(root.textContent || '');
  }

  /* Read one page: direct first (works for APIs and CORS-friendly sites), then public readers if the user opted in. */
  async function readPage(url, { signal, proxy } = {}) {
    if (!/^https?:\/\//i.test(url)) throw new Error('Only http(s) URLs can be fetched.');
    const tries = [['direct', url]];
    if (proxy) tries.push(
      ['reader', 'https://r.jina.ai/' + url],
      ['proxy', 'https://api.allorigins.win/raw?url=' + encodeURIComponent(url)],
      ['proxy', 'https://corsproxy.io/?url=' + encodeURIComponent(url)],
    );
    let last;
    for (const [via, u] of tries) {
      stop(signal);
      try {
        let text = await getText(u, { signal, ms: via === 'direct' ? 9000 : 20000 });
        if (/^\s*<(!doctype|html)/i.test(text)) text = stripHtml(text);
        if (text.trim().length > 40) return { text: clean(text), via };
        last = new Error('empty page');
      } catch (e) { stop(signal); last = e; }
    }
    throw new Error(`Couldn't read ${url} (${(last && last.message) || 'blocked'}).` + (proxy ? '' : ' Most sites block direct reads from a browser: turn on "Read any web page" in Settings → Agent.'));
  }

  /* ---------- search engines. All but DuckDuckGo allow direct browser calls and need no key. ---------- */
  const STOP = new Set('a an and are as at be best by can for from how in is it of on or that the this to vs what when which why with about into your their make create write pdf document report guide detailed overview'.split(' '));
  const terms = (s) => (String(s).toLowerCase().match(/[a-z0-9][a-z0-9+#.-]*[a-z0-9+#]|[a-z0-9]/g) || []).filter((w) => w.length > 1 && !STOP.has(w));

  const ENGINES = {
    async wikipedia(q, o) {
      const j = await getJSON('https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&origin=*&srlimit=4&srsearch=' + encodeURIComponent(q), o);
      return ((j.query && j.query.search) || []).map((h) => ({ engine: 'wikipedia', title: h.title, url: 'https://en.wikipedia.org/wiki/' + encodeURIComponent(h.title.replace(/ /g, '_')), snippet: stripHtml(h.snippet) }));
    },
    async stackexchange(q, o) {
      const out = [];
      for (const site of ['stackoverflow', /ethereum|solidity|defi|smart contract|evm|web3/i.test(q) ? 'ethereum' : null].filter(Boolean)) {
        const j = await getJSON(`https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&pagesize=3&answers=1&filter=withbody&site=${site}&q=${encodeURIComponent(q)}`, o);
        for (const h of j.items || []) out.push({ engine: 'stackexchange', title: stripHtml(h.title), url: h.link, snippet: stripHtml(h.body).slice(0, 300), body: stripHtml(h.body) });
      }
      return out;
    },
    async github(q, o) {
      const j = await getJSON('https://api.github.com/search/repositories?per_page=3&q=' + encodeURIComponent(terms(q).slice(0, 4).join(' ')), o);
      return (j.items || []).map((h) => ({ engine: 'github', title: h.full_name, url: h.html_url, snippet: h.description || '', readme: `https://raw.githubusercontent.com/${h.full_name}/${h.default_branch}/README.md` }));
    },
    async crossref(q, o) {
      const j = await getJSON('https://api.crossref.org/works?rows=4&filter=has-abstract:true&select=title,URL,abstract,issued&query=' + encodeURIComponent(q), o);
      return ((j.message && j.message.items) || []).map((h) => ({ engine: 'crossref', title: (h.title || [''])[0] + (h.issued && h.issued['date-parts'] && h.issued['date-parts'][0][0] ? ` (${h.issued['date-parts'][0][0]})` : ''), url: h.URL, snippet: stripHtml(h.abstract).slice(0, 300), body: stripHtml(h.abstract) }));
    },
    async web(q, o) {
      const { text } = await readPage('https://html.duckduckgo.com/html/?q=' + encodeURIComponent(q), o);
      const out = [], seen = new Set();
      const re = /uddg=([^&)\s"']+)/g; // the reader returns markdown links that redirect through uddg=
      let m;
      while ((m = re.exec(text)) && out.length < 6) {
        const url = decodeURIComponent(m[1]);
        if (seen.has(url) || /duckduckgo\.com/.test(url) || !/^https?:/.test(url)) continue;
        seen.add(url);
        out.push({ engine: 'web', title: new URL(url).hostname.replace(/^www\./, '') + ' — ' + decodeURIComponent(new URL(url).pathname).replace(/[/_-]+/g, ' ').trim().slice(0, 80), url, snippet: '' });
      }
      return out;
    },
  };

  async function search(q, { signal, proxy, limit = 8 } = {}) {
    stop(signal);
    const names = ['wikipedia', 'stackexchange', 'github', 'crossref'];
    if (proxy) names.unshift('web');
    const res = await Promise.allSettled(names.map((n) => ENGINES[n](q, { signal, proxy, ms: 15000 })));
    stop(signal);
    const lists = res.map((r) => (r.status === 'fulfilled' ? r.value : []));
    const out = [];
    for (let i = 0; out.length < limit && lists.some((l) => l[i]); i++) for (const l of lists) if (l[i] && out.length < limit) out.push(l[i]);
    return out;
  }

  /* Full text for a search hit (falls back to its snippet). */
  async function hydrate(hit, { signal, proxy } = {}) {
    try {
      if (hit.body) return hit.body;
      if (hit.engine === 'wikipedia') {
        const j = await getJSON('https://en.wikipedia.org/w/api.php?action=query&prop=extracts&explaintext=1&format=json&origin=*&titles=' + encodeURIComponent(hit.title), { signal });
        return clean(Object.values(j.query.pages)[0].extract).slice(0, 20000);
      }
      if (hit.readme) return clean(await getText(hit.readme, { signal })).slice(0, 12000);
      return (await readPage(hit.url, { signal, proxy })).text.slice(0, 14000);
    } catch (e) { stop(signal); return hit.snippet || ''; }
  }

  /* ---------- GitHub repositories (api + raw.githubusercontent both allow browser reads) ---------- */
  const REPO_RE = /(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([\w./-]+?))?(?=[\s)"'?#,]|\/?$|\/(?=\s|$))/i;
  const parseRepo = (t) => { const m = String(t).match(REPO_RE); return m ? { owner: m[1], repo: m[2].replace(/\.$/, ''), ref: m[3] } : null; };
  async function repoTree(r, { signal } = {}) {
    const api = `https://api.github.com/repos/${r.owner}/${r.repo}`;
    let ref = r.ref;
    try {
      if (!ref) ref = (await getJSON(api, { signal })).default_branch;
      const t = await getJSON(`${api}/git/trees/${encodeURIComponent(ref)}?recursive=1`, { signal });
      return { ref, truncated: !!t.truncated, files: (t.tree || []).filter((x) => x.type === 'blob') };
    } catch (e) {
      stop(signal);
      throw new Error(`Couldn't read github.com/${r.owner}/${r.repo} (${e.message}). Check the address. Private repos aren't supported, and GitHub allows about 60 requests an hour without signing in.`);
    }
  }
  const rawUrl = (r, ref, path) => `https://raw.githubusercontent.com/${r.owner}/${r.repo}/${ref}/${path.split('/').map(encodeURIComponent).join('/')}`;
  async function repoFiles(r, { signal, onProgress, maxFiles = 600, maxBytes = 60e6, filter } = {}) {
    const t = await repoTree(r, { signal });
    let pick = t.files;
    if (filter) pick = filter(pick);
    const skipped = [];
    let bytes = 0;
    pick = pick.filter((f) => { if (bytes + (f.size || 0) > maxBytes) { skipped.push(f.path); return false; } bytes += f.size || 0; return true; });
    if (pick.length > maxFiles) skipped.push(...pick.splice(maxFiles).map((f) => f.path));
    const out = [];
    let next = 0, done = 0;
    await Promise.all(Array.from({ length: Math.min(8, pick.length) }, async () => {
      while (next < pick.length) {
        const f = pick[next++];
        stop(signal);
        try {
          const res = await fetch(rawUrl(r, t.ref, f.path), { signal: both(signal, tmo(30000)) });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          out.push({ path: f.path, blob: await res.blob() });
        } catch (e) { stop(signal); skipped.push(f.path); }
        onProgress && onProgress(++done, pick.length);
      }
    }));
    out.sort((a, b) => a.path.localeCompare(b.path));
    return { ref: t.ref, files: out, skipped, truncated: t.truncated };
  }

  /* ---------- corpus: passages + BM25-style retrieval ---------- */
  function Corpus() {
    const sources = [], chunks = [];
    return {
      sources, chunks,
      add(title, text, url) {
        text = clean(text);
        if (text.length < 80) return 0;
        if (url && sources.some((s) => s.url === url)) return 0;
        const id = sources.push({ id: sources.length + 1, title: String(title || url || 'Source').slice(0, 140), url: url || '' });
        let buf = '';
        const flush = () => { if (buf.trim()) chunks.push({ id, text: buf.trim() }); buf = ''; };
        for (let para of text.split(/\n+/)) {
          while (para.length > 1400) { flush(); chunks.push({ id, text: para.slice(0, 1200) }); para = para.slice(1200); }
          if (buf.length + para.length > 1200) flush();
          buf += para + '\n';
        }
        flush();
        return id;
      },
      /* Best passages for a query within a character budget, each tagged with its source number. */
      pick(query, budget) {
        if (!chunks.length || budget < 300) return '';
        const q = [...new Set(terms(query))];
        const bags = chunks.map((c) => { const m = new Map(); for (const t of terms(c.text)) m.set(t, (m.get(t) || 0) + 1); return m; });
        const idf = q.map((t) => Math.log(1 + chunks.length / (1 + bags.filter((b) => b.has(t)).length)));
        const scored = chunks.map((c, i) => ({ c, i, s: q.reduce((n, t, k) => { const f = bags[i].get(t) || 0; return n + (idf[k] * f) / (f + 1.5); }, 0) }));
        scored.sort((a, b) => b.s - a.s || a.i - b.i);
        let used = 0;
        const out = [], per = new Map();
        for (const x of scored) {
          if (used + x.c.text.length > budget) { if (out.length) continue; }
          if ((per.get(x.c.id) || 0) >= 3 && sources.length > 2) continue;
          const t = x.c.text.slice(0, budget - used);
          out.push({ ...x.c, text: t, i: x.i });
          per.set(x.c.id, (per.get(x.c.id) || 0) + 1);
          used += t.length;
          if (used >= budget - 200) break;
        }
        out.sort((a, b) => a.i - b.i);
        return out.map((x) => `[${x.id}] ${sources[x.id - 1].title}\n${x.text}`).join('\n\n');
      },
    };
  }

  OS.research = { search, hydrate, readPage, parseRepo, repoTree, repoFiles, rawUrl, Corpus, terms, stripHtml };
})(typeof window !== 'undefined' ? window : globalThis);
