/* Sub-agents: the lead agent can outsource self-contained jobs to specialist workers,
   optionally running on a different installed model (e.g. a coding model). */
(function (g) {
  const OS = (g.OS = g.OS || {});
  const { P, def, parseMaybe } = OS.tools.h;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  const ROLES = {
    general: 'a capable generalist who finishes tasks end to end',
    researcher: 'a meticulous researcher: gather facts with web_search / web_fetch (when available), cross-check them, and write findings with their source URLs to a file. Never invent sources or numbers; say what you could not verify.',
    coder: 'a senior software engineer: write complete, runnable, well-structured code (no stubs or elisions) with create_website / create_code_project / write_file, and test logic with run_javascript before saving.',
    writer: 'a professional writer and editor: clear structure, concrete specifics, consistent voice, no filler or placeholders; deliver with create_document.',
    designer: 'a visual designer: refined typography, spacing and palette; produce SVG graphics with create_image, charts with create_chart, polished responsive pages with create_website.',
    analyst: 'a data and finance analyst: build spreadsheets with live formulas and clear assumptions (create_spreadsheet), verify numbers with run_javascript / run_python, and add charts.',
    reviewer: 'a strict QA reviewer: open the named files with inspect_file / read_file, find concrete errors (missing parts, wrong numbers, broken links, inconsistencies), fix clear mistakes with edit_file, and report exactly what you changed or what still needs fixing.',
  };
  const SKIP = /^(update_plan|deliver|memory_save|memory_forget)$/;
  const strip = (t) => String(t || '').replace(/<think>[\s\S]*?(<\/think>|$)/g, '').replace(/<tool_call>[\s\S]*?(<\/tool_call>|$)/g, '').trim();

  async function runSub({ task, role, model, context, ctx }) {
    const s = ctx.settings, client = ctx.client;
    role = ROLES[role] ? role : 'general';
    const models = await ctx.listModels();
    let useModel = s.model, note = '';
    if (model) {
      const hit = models.find((m) => m === model) || models.find((m) => m.split(':')[0] === String(model).split(':')[0]);
      if (hit) useModel = hit; else note = `model "${model}" is not installed — used ${useModel}`;
    }
    const caps = await client.show(useModel);
    let mode = s.toolMode === 'prompt' ? 'prompt' : s.toolMode === 'native' ? 'native' : caps.tools === false ? 'prompt' : 'native';
    const tools = OS.agent.toolsFor(s, 1).filter((d) => !SKIP.test(d.function.name));
    const names = tools.map((d) => d.function.name);
    const messages = [{ role: 'user', content: String(task) + (context ? '\n\nCONTEXT FROM THE LEAD AGENT:\n' + context : '') }];
    const files = new Set(), trace = [];
    const sub = { ...ctx, depth: 1, onFile: (rec, v) => { files.add(rec.path); ctx.onFile && ctx.onFile(rec, v); }, status: (t) => ctx.status && ctx.status(`Sub-agent · ${role}: ${t}`), onPlan: undefined, onDeliver: undefined };
    const numCtx = s.numCtx || 16384;
    const options = { temperature: Math.min(s.temperature, 0.5), num_ctx: numCtx, num_predict: s.numPredict || -1 };
    const maxSteps = clamp(+s.subMaxSteps || 10, 3, 30);
    const system = async () => {
      let t = `SUB-AGENT — ${role}\nYou are ${ROLES[role]}\nThe lead agent hired you for ONE self-contained job. Do it completely with tools, saving every deliverable in the shared workspace (outputs/…). Never ask questions: make sensible assumptions and state them. When finished, reply with a SHORT report (under 150 words): files created (exact paths), key facts and numbers, assumptions, known issues. Do not paste file contents into the report.`;
      try { const mb = await OS.memory.promptBlock(s); if (mb) t += '\n\n' + mb; } catch (e) {}
      t += '\n\n' + (await OS.agent.workspaceListing()) + '\nToday: ' + new Date().toString().slice(0, 33);
      if (mode === 'prompt') t += OS.agent.PROMPT_MODE(tools);
      return t;
    };
    let final = '', steps = 0;
    for (; steps < maxSteps; steps++) {
      if (ctx.signal && ctx.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const req = [{ role: 'system', content: await system() }, ...OS.agent.fit(messages, numCtx)];
      let content = '', calls = [];
      const doChat = async (m) => {
        for await (const part of client.chat({ model: useModel, messages: req, tools: m === 'native' ? tools : undefined, options, think: caps.thinking === true ? false : undefined, keepAlive: s.keepAlive, signal: ctx.signal })) {
          const mm = part.message || {};
          if (mm.content) content += mm.content;
          if (mm.tool_calls && mm.tool_calls.length) calls.push(...mm.tool_calls);
        }
      };
      try { await doChat(mode); }
      catch (e) {
        if (e.status === 400 && /tool/i.test(e.message) && mode === 'native') { mode = 'prompt'; req[0] = { role: 'system', content: await system() }; content = ''; calls = []; await doChat(mode); }
        else throw e;
      }
      if (!calls.length && content) { const pr = OS.ollama.parseTextToolCalls(content, names); if (pr.calls.length) { calls = pr.calls; if (mode === 'native') content = pr.text; } }
      const asst = { role: 'assistant', content };
      if (mode === 'native' && calls.length) asst.tool_calls = calls.map((c) => ({ function: { name: c.function.name, arguments: typeof c.function.arguments === 'string' ? OS.agent.safeParse(c.function.arguments) : c.function.arguments || {} } }));
      messages.push(asst);
      if (!calls.length) { final = strip(content); steps++; break; }
      const results = [];
      for (const c of calls) {
        const name = c.function.name;
        let args = c.function.arguments;
        if (typeof args === 'string') args = OS.agent.safeParse(args);
        sub.status(name + (args && args.path ? ' ' + args.path : '') + '…');
        const res = names.includes(name) ? await OS.tools.run(name, args, sub) : { ok: false, error: 'Tool not available to sub-agents: ' + name, summary: '✗ unavailable' };
        trace.push(`${res.ok === false ? '✗' : '✓'} ${name}${args && args.path ? ' ' + args.path : ''}`);
        results.push({ name, res });
      }
      if (mode === 'native') for (const { name, res } of results) messages.push({ role: 'tool', tool_name: name, content: OS.agent.compactResult(res) });
      else messages.push({ role: 'user', content: results.map(({ name, res }) => `<tool_response name="${name}">${OS.agent.compactResult(res)}</tool_response>`).join('\n') + '\nContinue. When the job is done, reply with your short report (no tool call).' });
    }
    const limited = !final;
    const list = [...files];
    return {
      ok: true, role, model: useModel, steps, files: list, trace: trace.slice(-12), note: note || undefined,
      report: (final || '(The sub-agent hit its step limit without a written report — check the files it created.)').slice(0, 2500),
      summary: `${role} sub-agent${useModel !== s.model ? ' (' + useModel + ')' : ''} · ${steps} step${steps === 1 ? '' : 's'} · ${list.length} file${list.length === 1 ? '' : 's'}${limited ? ' · ⚠ step limit' : ''}${note ? ' · ' + note : ''}`,
    };
  }

  async function delegate(a, ctx) {
    if ((ctx.depth || 0) > 0) throw new Error('Sub-agents cannot delegate further. Do the work yourself.');
    let jobs = parseMaybe(a.tasks);
    if (!Array.isArray(jobs) || !jobs.length) {
      if (!a.task) throw new Error('Pass `task` (one job) or `tasks` (a list of jobs).');
      jobs = [{ task: a.task, role: a.role, model: a.model, context: a.context }];
    }
    if (jobs.length > 6) throw new Error('At most 6 jobs per delegate call.');
    const out = [];
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i] || {};
      if (!j.task) { out.push({ ok: false, role: j.role, error: 'missing task' }); continue; }
      ctx.status && ctx.status(`Delegating job ${i + 1}/${jobs.length} to a ${ROLES[j.role] ? j.role : 'general'} sub-agent…`);
      try { out.push(await runSub({ task: j.task, role: j.role, model: j.model, context: j.context || a.context, ctx })); }
      catch (e) { if (e && e.name === 'AbortError') throw e; out.push({ ok: false, role: j.role, error: OS.ollama.friendly(e, j.model), summary: '✗ ' + (e && e.message ? e.message.slice(0, 100) : e) }); }
    }
    if (out.length === 1) return out[0];
    return { ok: out.every((o) => o.ok), reports: out, files: [...new Set(out.flatMap((o) => o.files || []))], summary: out.map((o, i) => `#${i + 1} ${o.summary || o.error}`).join('\n') };
  }

  OS.tools.register(def('delegate', 'Outsource self-contained job(s) to specialist sub-agents that work in the same workspace and report back. Write each task so it can be done with NO other context: goal, input file paths, exact output path(s), quality bar, facts/numbers to stay consistent with. Roles: general, researcher, coder, writer, designer, analyst, reviewer. Optionally pick an installed `model` per job (e.g. a coding model for coder jobs). Several jobs run one after another via `tasks`. Afterwards YOU must inspect the files and fix problems before calling deliver.', {
    task: P.s('Complete, self-contained instructions for one job'),
    role: P.s('general | researcher | coder | writer | designer | analyst | reviewer'),
    model: P.s('Optional installed model name for this job'),
    context: P.s('Shared facts the job(s) need (names, numbers, style)'),
    tasks: P.a('Optional: several jobs [{task, role, model, context}] run in order', P.o('Job')),
  }, []), delegate);

  OS.agent.runSub = runSub;
  OS.agent.ROLES = ROLES;
})(typeof window !== 'undefined' ? window : globalThis);
