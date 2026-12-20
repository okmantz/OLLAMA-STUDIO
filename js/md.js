/* Small, safe Markdown engine: parse() -> blocks (used by docx/pdf builders), toHTML() for the UI. */
(function (g) {
  const OS = (g.OS = g.OS || {});

  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

  function inline(s, st = {}) {
    const runs = [];
    const re = /(`+)([\s\S]+?)\1|\*\*\*([^*]+?)\*\*\*|\*\*([\s\S]+?)\*\*|__([\s\S]+?)__|(?<![\w*])\*([^*\s][^*]*?)\*(?!\w)|(?<![\w_])_([^_\s][^_]*?)_(?![\w_])|~~([\s\S]+?)~~|\[([^\]]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>/g;
    let last = 0, m;
    const push = (t, extra = {}) => t && runs.push({ t, ...st, ...extra });
    while ((m = re.exec(s))) {
      if (m.index > last) push(s.slice(last, m.index));
      if (m[2] !== undefined) push(m[2], { code: true });
      else if (m[3] !== undefined) runs.push(...inline(m[3], { ...st, b: true, i: true }));
      else if (m[4] !== undefined) runs.push(...inline(m[4], { ...st, b: true }));
      else if (m[5] !== undefined) runs.push(...inline(m[5], { ...st, b: true }));
      else if (m[6] !== undefined) runs.push(...inline(m[6], { ...st, i: true }));
      else if (m[7] !== undefined) runs.push(...inline(m[7], { ...st, i: true }));
      else if (m[8] !== undefined) runs.push(...inline(m[8], { ...st, s: true }));
      else if (m[9] !== undefined) runs.push(...inline(m[9], { ...st, href: m[10] }));
      else if (m[11] !== undefined) push(m[11], { href: m[11] });
      last = re.lastIndex;
    }
    if (last < s.length) push(s.slice(last));
    return runs;
  }

  const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l || '');
  const splitRow = (l) => {
    l = l.trim();
    if (l.startsWith('|')) l = l.slice(1);
    if (l.endsWith('|') && !l.endsWith('\\|')) l = l.slice(0, -1);
    return l.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
  };

  function parse(md) {
    const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/))) {
        const fence = m[1], lang = m[2];
        const body = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(fence.slice(0, 3))) body.push(lines[i++]);
        i++;
        out.push({ t: 'code', lang, text: body.join('\n') });
        continue;
      }
      if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/))) {
        out.push({ t: 'h', l: m[1].length, runs: inline(m[2]) });
        i++;
        continue;
      }
      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push({ t: 'hr' }); i++; continue; }
      if (line.includes('|') && isTableSep(lines[i + 1])) {
        const head = splitRow(line);
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
        out.push({ t: 'table', head: head.map((c) => inline(c)), rows: rows.map((r) => head.map((_, k) => inline(r[k] || ''))) });
        continue;
      }
      if (/^\s*>/.test(line)) {
        const body = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
        out.push({ t: 'quote', runs: inline(body.join(' ')) });
        continue;
      }
      if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/))) {
        const items = [];
        let prev = -1;
        while (i < lines.length) {
          const mm = lines[i].match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
          if (mm) {
            let level = Math.floor(mm[1].replace(/\t/g, '    ').length / 2);
            level = Math.min(level, prev + 1, 3);
            prev = level;
            items.push({ level, ordered: /\d/.test(mm[2]), runs: inline(mm[3]) });
            i++;
          } else if (lines[i].trim() && /^\s{2,}\S/.test(lines[i]) && items.length) {
            const it = items[items.length - 1];
            it.runs.push(...inline(' ' + lines[i].trim()));
            i++;
          } else if (!lines[i].trim() && /^\s*([-*+]|\d+[.)])\s+/.test(lines[i + 1] || '')) i++;
          else break;
        }
        out.push({ t: 'list', items });
        continue;
      }
      const para = [line.trim()];
      i++;
      while (i < lines.length && lines[i].trim() && !/^(\s*(```|~~~)|#{1,6}\s|\s*>|\s*([-*+]|\d+[.)])\s+|\s*([-*_])(\s*\4){2,}\s*$)/.test(lines[i]) && !(lines[i].includes('|') && isTableSep(lines[i + 1]))) para.push(lines[i++].trim());
      out.push({ t: 'p', runs: inline(para.join(' ')) });
    }
    return out;
  }

  const safeHref = (h) => (/^(https?:|mailto:|#|\.{0,2}\/)/i.test(h) ? h : '#');
  function runsHTML(runs) {
    return runs
      .map((r) => {
        let h = esc(r.t);
        if (r.code) h = '<code>' + h + '</code>';
        if (r.b) h = '<strong>' + h + '</strong>';
        if (r.i) h = '<em>' + h + '</em>';
        if (r.s) h = '<del>' + h + '</del>';
        if (r.href) h = '<a href="' + esc(safeHref(r.href)) + '" target="_blank" rel="noopener noreferrer">' + h + '</a>';
        return h;
      })
      .join('');
  }
  const plain = (runs) => runs.map((r) => r.t).join('');

  function toHTML(md, opts = {}) {
    let html = '';
    for (const b of parse(md)) {
      if (b.t === 'h') html += `<h${b.l}>${runsHTML(b.runs)}</h${b.l}>`;
      else if (b.t === 'p') html += `<p>${runsHTML(b.runs)}</p>`;
      else if (b.t === 'hr') html += '<hr>';
      else if (b.t === 'quote') html += `<blockquote>${runsHTML(b.runs)}</blockquote>`;
      else if (b.t === 'code')
        html += `<div class="codeblock"><div class="codehead"><span>${esc(b.lang || 'code')}</span><button class="copy" data-action="copy-code">Copy</button></div><pre><code>${esc(b.text)}</code></pre></div>`;
      else if (b.t === 'table')
        html += `<div class="tablewrap"><table><thead><tr>${b.head.map((c) => `<th>${runsHTML(c)}</th>`).join('')}</tr></thead><tbody>${b.rows
          .map((r) => `<tr>${r.map((c) => `<td>${runsHTML(c)}</td>`).join('')}</tr>`)
          .join('')}</tbody></table></div>`;
      else if (b.t === 'list') {
        const stack = [];
        for (const it of b.items) {
          const tag = it.ordered ? 'ol' : 'ul';
          while (stack.length > it.level + 1) html += `</li></${stack.pop()}>`;
          if (stack.length === it.level + 1) html += '</li>';
          while (stack.length < it.level + 1) { html += `<${tag}>`; stack.push(tag); }
          html += `<li>${runsHTML(it.runs)}`;
        }
        while (stack.length) html += `</li></${stack.pop()}>`;
      }
    }
    return html;
  }

  OS.md = { parse, inline, toHTML, runsHTML, plain, esc };
})(typeof window !== 'undefined' ? window : globalThis);
