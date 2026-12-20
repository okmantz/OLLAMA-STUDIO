/* Guided Ollama setup: environment detection, real diagnosis of WHY a connection fails,
   one-paste fix commands per OS, and a starter model list. UI is plain HTML strings; app.js wires the actions. */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const esc = (s) => OS.md.esc(s);
  const ic = (n, c) => OS.ui.icon(n, c);

  /* ---------- environment ---------- */
  function env() {
    const ua = navigator.userAgent || '';
    const plat = (navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '';
    let os = 'other';
    if (/iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(plat) && navigator.maxTouchPoints > 1)) os = 'ios';
    else if (/Android/i.test(ua)) os = 'android';
    else if (/Win/i.test(plat) || /Windows/i.test(ua)) os = 'windows';
    else if (/Mac/i.test(plat) || /Macintosh/i.test(ua)) os = 'mac';
    else if (/Linux|X11|CrOS/i.test(plat + ua)) os = 'linux';
    let browser = 'other';
    if (navigator.brave) browser = 'brave';
    else if (/Edg\//.test(ua)) browser = 'edge';
    else if (/Firefox\//.test(ua)) browser = 'firefox';
    else if (/Safari\//.test(ua) && !/Chrome|Chromium|CriOS|OPR/.test(ua)) browser = 'safari';
    else if (/Chrome\/|CriOS/.test(ua)) browser = 'chrome';
    const origin = location.origin && location.origin !== 'null' ? location.origin : '';
    return { os, browser, origin, secure: location.protocol === 'https:', mobile: os === 'ios' || os === 'android' };
  }
  const OS_NAME = { windows: 'Windows', mac: 'macOS', linux: 'Linux', ios: 'iPhone/iPad', android: 'Android', other: 'your computer' };
  const SHELL_NAME = { windows: 'PowerShell', mac: 'Terminal', linux: 'a terminal', other: 'a terminal' };

  /* ---------- commands ---------- */
  function commands(origin) {
    const O = origin || 'https://YOUR-NAME.github.io';
    return {
      windows: `setx OLLAMA_ORIGINS "${O}"; $env:OLLAMA_ORIGINS="${O}"; Get-Process -Name "ollama*" -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 2; Start-Process "$env:LOCALAPPDATA\\Programs\\Ollama\\ollama app.exe"`,
      mac: `launchctl setenv OLLAMA_ORIGINS "${O}" && osascript -e 'quit app "Ollama"'; sleep 2; open -a Ollama`,
      linux: `sudo mkdir -p /etc/systemd/system/ollama.service.d && printf '[Service]\\nEnvironment="OLLAMA_ORIGINS=${O}"\\n' | sudo tee /etc/systemd/system/ollama.service.d/studio.conf >/dev/null && sudo systemctl daemon-reload && sudo systemctl restart ollama`,
      manual: `OLLAMA_ORIGINS="${O}" ollama serve`,
      manualWin: `$env:OLLAMA_ORIGINS="${O}"; ollama serve`,
    };
  }
  const INSTALL_LINUX = 'curl -fsSL https://ollama.com/install.sh | sh';

  /* A double-click fix for Windows users who'd rather not paste commands. */
  function windowsScript(origin) {
    const O = origin || 'https://YOUR-NAME.github.io';
    return [
      '@echo off', 'title Ollama Studio - allow this website', 'echo.',
      `setx OLLAMA_ORIGINS "${O}" >nul`, `set OLLAMA_ORIGINS=${O}`,
      'taskkill /F /IM "ollama app.exe" >nul 2>&1', 'taskkill /F /IM ollama.exe >nul 2>&1', 'timeout /t 2 /nobreak >nul',
      'if exist "%LOCALAPPDATA%\\Programs\\Ollama\\ollama app.exe" (',
      '  start "" "%LOCALAPPDATA%\\Programs\\Ollama\\ollama app.exe"',
      '  echo Done. Ollama was restarted and now allows Ollama Studio.',
      '  echo Go back to your browser - it connects by itself within a few seconds.',
      ') else (',
      '  where ollama >nul 2>&1 && (start "Ollama" ollama serve & echo Done. Ollama started and allows Ollama Studio.) || (echo Ollama is not installed yet. Opening the download page... & start https://ollama.com/download)',
      ')', 'echo.', 'pause', '',
    ].join('\r\n');
  }

  /* ---------- diagnosis ---------- */
  const tmo = (ms) => (typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(ms) : undefined);
  /* kinds: ok | origin (running, but blocks this site) | down (nothing answers) | mixed | http (something else answers) */
  async function diagnose(base) {
    const url = OS.ollama.normBase(base);
    try { new URL(url); } catch (e) { return { kind: 'badurl', url }; }
    if (OS.ollama.isMixedContent(url)) return { kind: 'mixed', url };
    let r;
    try { r = await fetch(url + '/api/version', { signal: tmo(4500), cache: 'no-store' }); }
    catch (e) {
      // CORS failures and "nothing listening" look identical to fetch. A no-cors probe tells them apart:
      // it succeeds (opaque) whenever *something* answers, regardless of CORS.
      try { await fetch(url + '/api/version', { mode: 'no-cors', signal: tmo(4500), cache: 'no-store' }); return { kind: 'origin', url }; }
      catch (e2) { return { kind: 'down', url, err: String((e2 && e2.message) || e2) }; }
    }
    if (!r.ok) return { kind: 'http', url, status: r.status };
    try { const j = await r.json(); if (j && j.version) return { kind: 'ok', url, version: j.version }; } catch (e) {}
    return { kind: 'http', url, status: r.status, other: true };
  }
  /* localhost vs 127.0.0.1 can behave differently (IPv6, browser rules); try the sibling before giving up. */
  async function probe(base) {
    let alt = null;
    try {
      const u = new URL(OS.ollama.normBase(base));
      if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
      else if (u.hostname === '127.0.0.1') u.hostname = 'localhost';
      else u.hostname = '';
      alt = u.hostname ? u.origin : null;
    } catch (e) {}
    // Probe both spellings in parallel so a fix is noticed quickly.
    const pa = diagnose(base), pb = alt ? diagnose(alt) : Promise.resolve(null);
    const a = await pa;
    if (a.kind === 'ok' || a.kind === 'mixed' || a.kind === 'badurl' || !alt) return a;
    const b = await pb;
    if (b && b.kind === 'ok') return { ...b, switched: true };
    // prefer the more informative result ("origin" means Ollama IS running)
    return b && b.kind === 'origin' && a.kind === 'down' ? b : a;
  }

  /* ---------- starter models (verified against ollama.com on 2026-12-20; the catalog moves fast) ---------- */
  const STARTERS = [
    { id: 'bonsai-2:9b', tier: 'Balanced', size: '3.2 GB', note: 'Recommended start. Tools + thinking + vision, 256K context. Runs on most laptops (8 GB+ RAM).' },
    { id: 'bonsai-2:4b', tier: 'Light', size: '1.6 GB', note: 'Fast and tiny. Good for chat and simple files on older or low-memory computers.' },
    { id: 'bonsai-2:27b', tier: 'Powerful', size: '8.3 GB', note: 'Best quality in this family for long documents, code and multi-step agents (16 GB+ RAM).' },
    { id: 'qwen3.8:27b', tier: 'Large', size: '27B', note: 'Most popular tool-calling model right now. Needs a strong machine (24 GB+ RAM or a good GPU).' },
  ];
  const UNCENSORED = [
    { id: 'huihui_ai/Qwen3.8-abliterated', tier: 'Uncensored', size: '27B', note: 'Community "abliterated" build of Qwen3.8 — refusals removed. Tools + thinking + vision.' },
    { id: 'orcarouter/Qwen3.8-27B-Uncensored', tier: 'Uncensored', size: '27B', note: 'Another popular uncensored Qwen3.8 build (262K context).' },
  ];
  const CATALOG_URL = 'https://ollama.com/search?c=tools';

  /* ---------- UI ---------- */
  const cmdBlock = (t, big) => `<div class="cmd${big ? ' big' : ''}"><code>${esc(t)}</code><button data-copy="${esc(t)}" title="Copy">${ic('copy')}</button></div>`;

  function banner(d, e, nModels) {
    if (!d) return { cls: 'wait', title: 'Checking for Ollama…', text: 'This takes a few seconds.' };
    switch (d.kind) {
      case 'ok': return { cls: 'ok', title: 'Connected to Ollama ' + (d.version || ''), text: nModels ? `${nModels} model${nModels > 1 ? 's' : ''} ready to use.` : 'Connected — you just need to download a model (step 3).' };
      case 'origin': return { cls: 'warn', title: 'Ollama is running — but it isn\'t allowing this website yet', text: 'That is the one thing left to fix: step 2 (one copy-and-paste).' };
      case 'down': return { cls: 'bad', title: 'Can\'t find Ollama on ' + esc(d.url || 'this computer'), text: 'It is either not installed yet or not running. Start at step 1.' };
      case 'mixed': return { cls: 'bad', title: 'This address can\'t be used from an https website', text: 'Browsers block plain http:// addresses (other than localhost) from https pages. Use http://localhost:11434, or an https tunnel URL.' };
      case 'http': return { cls: 'bad', title: d.other ? 'Something else is answering at that address' : 'That address answered with an error (' + d.status + ')', text: d.status === 403 ? 'A 403 usually means a tunnel/proxy is rewriting the Host header — see "Using a tunnel" below.' : 'Check the URL — it should be your Ollama server (default http://localhost:11434).' };
      case 'badurl': return { cls: 'bad', title: 'That doesn\'t look like a valid URL', text: 'Example: http://localhost:11434' };
    }
    return { cls: 'wait', title: 'Checking…', text: '' };
  }

  function stepStates(d, nModels) {
    const k = d && d.kind;
    if (k === 'ok') return nModels ? ['done', 'done', 'done'] : ['done', 'done', 'active'];
    if (k === 'origin') return ['done', 'active', 'todo'];
    if (k === 'down' || !k) return ['active', 'todo', 'todo'];
    return ['todo', 'todo', 'todo'];
  }

  function browserTips(e, d) {
    const tips = [];
    if (e.browser === 'safari') tips.push('<b>Safari blocks websites from reaching your own computer.</b> Use Chrome, Edge or Firefox for Ollama Studio (or run it from <code>http://localhost</code>).');
    if (e.browser === 'brave') tips.push('<b>Brave:</b> click the lion icon in the address bar and turn Shields off for this site (Brave blocks requests to localhost by default).');
    if (e.browser === 'chrome' || e.browser === 'edge') tips.push('<b>Chrome / Edge:</b> if the browser asked to <i>"access devices on your local network"</i>, choose <b>Allow</b>. If you clicked Block: click the lock icon in the address bar → Site settings → set <b>Local network access</b> to Allow, then reload.');
    if (e.browser === 'firefox') tips.push('<b>Firefox:</b> if a privacy extension (uBlock, NoScript, Privacy Badger) is active, allow requests to localhost for this site.');
    tips.push('A VPN or security suite can also block localhost. Try pausing it briefly.');
    return tips.map((t) => `<li>${t}</li>`).join('');
  }

  function step(n, st, title, summary, body) {
    return `<li class="wstep ${st}"><span class="wn">${st === 'done' ? ic('check') : n}</span><div class="wb"><h5>${title}${st === 'done' && summary ? `<small>${summary}</small>` : ''}</h5>${st === 'active' ? `<div class="wbody">${body}</div>` : ''}</div></li>`;
  }

  function modelRow(m, installed, pulls) {
    const have = installed.includes(m.id) || installed.some((n) => n === m.id + ':latest');
    const pl = pulls && pulls.get(m.id);
    const right = have ? `<span class="pill ok">${ic('check')} Installed</span>`
      : pl ? `<div class="pbar" data-pm="${esc(m.id)}"><i style="width:${pl.pct || 3}%"></i></div><span class="ptxt" data-pt="${esc(m.id)}">${esc(pl.text || 'Starting…')}</span><button class="btn ghost sm" data-action="cancel-pull" data-model="${esc(m.id)}">Cancel</button>`
      : `<button class="btn primary sm" data-action="pull-model" data-model="${esc(m.id)}">${ic('download')}Download</button>`;
    return `<div class="mrow"><div class="minfo"><b>${esc(m.id)}</b><span class="tier">${esc(m.tier)}</span><small>${esc(m.size)} · ${esc(m.note)}</small></div><div class="mact">${right}</div></div>`;
  }
  function modelPicker(installed, pulls, o = {}) {
    return `<div class="mlist">${STARTERS.map((m) => modelRow(m, installed, pulls)).join('')}</div>
      ${o.uncensored !== false ? `<details class="more"><summary>Uncensored / unrestricted models</summary><p class="muted" style="font-size:12.5px;margin:8px 0">Studio adds no filters of its own — what a model will do is decided by the model. These community builds have refusals removed. Quality and safety are the publisher's responsibility.</p><div class="mlist">${UNCENSORED.map((m) => modelRow(m, installed, pulls)).join('')}</div></details>` : ''}
      <div class="inline" style="margin-top:10px"><input type="text" id="pullName" placeholder="…or type any model name, e.g. llama3.2:3b" autocapitalize="off" spellcheck="false" style="flex:1;min-width:200px"><button class="btn ghost sm" data-action="pull-custom">${ic('download')}Download</button></div>
      <small class="muted">The model catalog changes fast — <a href="${CATALOG_URL}" target="_blank" rel="noopener">browse models with tool support on ollama.com</a>. Pick a model tagged <b>tools</b>.</small>`;
  }

  /* The wizard. ctx: {diag, env, models:[names], pulls:Map, base} */
  function wizardHTML(ctx) {
    const e = ctx.env || env(), d = ctx.diag, installed = ctx.models || [];
    const bn = banner(d, e, installed.length);
    const [s1, s2, s3] = stepStates(d, installed.length);
    const cmds = commands(e.origin);
    const primary = cmds[e.os] || cmds.manual;
    const shell = SHELL_NAME[e.os];
    const dl = e.os === 'linux' ? cmdBlock(INSTALL_LINUX) : `<a class="btn primary" href="https://ollama.com/download" target="_blank" rel="noopener">${ic('download')}Download Ollama for ${OS_NAME[e.os] === 'your computer' ? 'your computer' : OS_NAME[e.os]}</a>`;

    const body1 = `<p>Ollama is the free app that runs AI models on <i>your</i> computer. Studio talks to it.</p>
      <div class="inline">${dl}</div>
      <p class="muted" style="font-size:13px">After installing, <b>open the Ollama app</b> (${e.os === 'windows' ? 'Start menu → Ollama — a llama icon appears by the clock' : e.os === 'mac' ? 'Applications → Ollama — a llama icon appears in the menu bar' : 'it starts automatically; or run <code>ollama serve</code>'}). This page notices it within a few seconds.</p>
      <p class="muted" style="font-size:13px">Already installed? <a href="http://localhost:11434" target="_blank" rel="noopener">Open localhost:11434</a> in a new tab. If it says <i>"Ollama is running"</i>, Ollama is fine — jump to step 2. If nothing loads, Ollama isn't running.</p>
      <details class="more"><summary>Ollama is running but this still says "can't find Ollama"</summary><ul class="tips">${browserTips(e, d)}</ul></details>`;

    const body2 = `<p>For safety, browsers only let a website talk to Ollama if Ollama is told to allow it. Copy this, paste it into <b>${shell}</b>, press Enter. It also restarts Ollama for you.</p>
      ${e.origin ? '' : `<p class="warnline">${ic('alert')} You opened Studio from a local file. Open it from its https address (e.g. https://YOUR-NAME.github.io/OLLAMA-STUDIO/) so the command contains the right address.</p>`}
      ${cmdBlock(primary, true)}
      ${e.os === 'windows' ? `<div class="inline"><button class="btn ghost sm" data-action="dl-script">${ic('download')}Or download a file you can double-click</button></div>` : ''}
      <p class="muted" style="font-size:13px">Allowed address: <code>${esc(e.origin || '(unknown)')}</code> — only this website, nothing else. Then switch back here; Studio connects by itself.</p>
      <details class="more"><summary>Other systems / I start Ollama from a terminal</summary>
        <div class="cmdlabel">Windows (PowerShell)</div>${cmdBlock(cmds.windows)}
        <div class="cmdlabel">macOS (Terminal)</div>${cmdBlock(cmds.mac)}
        <div class="cmdlabel">Linux (systemd)</div>${cmdBlock(cmds.linux)}
        <div class="cmdlabel">Starting it by hand in a terminal (macOS / Linux)</div>${cmdBlock(cmds.manual)}
        <div class="cmdlabel">Starting it by hand in PowerShell</div>${cmdBlock(cmds.manualWin)}
      </details>`;

    const body3 = `<p>Ollama has no models yet. Download one — it takes a few minutes the first time. <b>Not sure? Choose Balanced.</b></p>${modelPicker(installed, ctx.pulls)}`;

    const tunnel = `<details class="more"><summary>Using a tunnel / phone / another computer</summary><div class="note" style="margin-top:8px">A phone can't reach <code>localhost</code> on your computer, and an https page can't call a plain <code>http://192.168…</code> address, so you need an <b>https</b> address for Ollama. Use a <b>private</b> tunnel — e.g. Tailscale <code>tailscale serve</code> (only your own devices can reach it). <b>Avoid public tunnels (Tailscale Funnel, open ngrok links)</b>: Ollama has no password, so anyone with the link could use your computer. Paste the https address into <i>Ollama URL</i>. If you get a <b>403</b> through a tunnel, the tunnel must rewrite the Host header to <code>localhost:11434</code> (for cloudflared: <code>--http-host-header localhost:11434</code>), or start Ollama with <code>OLLAMA_HOST=0.0.0.0</code> on a trusted network.</div></details>`;

    return `<div class="wiz">
      <div class="wstat ${bn.cls}"><i class="wdot"></i><div><b>${bn.title}</b><span>${bn.text}</span></div><button class="btn ghost sm" data-action="recheck">${ic('refresh')}Check now</button></div>
      <ol class="wsteps">
        ${step(1, s1, 'Install & start Ollama', 'Ollama is running on this computer', body1)}
        ${step(2, s2, 'Allow this website to use it', 'This website is allowed', body2)}
        ${step(3, s3, 'Download a model', installed.length + ' model' + (installed.length === 1 ? '' : 's') + ' installed', body3)}
      </ol>
      ${tunnel}
      <div class="wfoot"><span class="muted">Detected: ${esc(OS_NAME[e.os])} · ${esc(e.browser)}</span><button class="btn ghost sm" data-copy="${esc(diagText(ctx))}">${ic('copy')}Copy diagnostics</button></div>
    </div>`;
  }

  function diagText(ctx) {
    const e = ctx.env || env(), d = ctx.diag || {};
    return ['Ollama Studio diagnostics', 'page: ' + location.href, 'os: ' + e.os, 'browser: ' + e.browser + ' | ' + navigator.userAgent, 'url: ' + (d.url || ''), 'result: ' + (d.kind || 'unknown') + (d.status ? ' (' + d.status + ')' : '') + (d.version ? ' v' + d.version : ''), 'models: ' + ((ctx.models || []).join(', ') || 'none')].join('\n');
  }

  OS.setup = { env, commands, windowsScript, diagnose, probe, wizardHTML, modelPicker, banner, diagText, STARTERS, UNCENSORED, INSTALL_LINUX, OS_NAME, CATALOG_URL };
})(typeof window !== 'undefined' ? window : globalThis);
