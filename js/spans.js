// The span model of one run's trace, shared by the waterfall (js/waterfall.js) and the OTLP export (js/otlp.js).
// Pure: no DOM, so it runs in Node tests and on a read-only page from a stored event list.
export const KIND_TONE = { agent: 'slate', server: 'grey', router: 'slate', tool: 'blue', chat: 'purple', judge: 'orange', check: 'orange' };
export const PHASE_LABEL = {
  rate_limit: 'rate limit', spend_reservation: 'spend reservation', claim_check: 'claim check', alignment: 'alignment',
  gate: 'code checks + gate', checks: 'code checks',
};
// The gate phase times the citation check, the gate, its echo filter and the confidence tint. Runs recorded before
// it was named for that call it citation_check; both are the same span.
const PHASE_NAME = { citation_check: 'gate' };
// Critical-path groups for the caption.
const GROUP = { judge: 'judge', check: 'judge', chat: 'model calls', tool: 'tools', router: 'router', server: 'server checks' };

export const fmtSpanMs = ms => (ms >= 1000 ? `${(ms / 1000).toFixed(ms >= 10000 ? 0 : 1)} s` : ms < 10 ? `${ms.toFixed(1)} ms` : `${Math.round(ms)} ms`);
const num = x => (Number.isFinite(x) ? x : 0);

/**
 * The span tree of a run, in display order (depth-first, children by start time). Times are ms on the request's
 * clock when the stream has a `server` event (the agent's own t_ms are shifted by its agent_start_ms), else on the
 * agent's clock. Each span: { i, key, name, label, op, kind, tone, parent, depth, start, end, ms, ev, critical }.
 */
export function buildSpans(events = []) {
  const evs = events.filter(e => e && typeof e === 'object');
  const server = evs.find(e => e.type === 'server');
  const meta = evs.find(e => e.type === 'meta');
  const judgeEv = evs.find(e => e.type === 'judge');
  const tx = evs.find(e => e.type === 'transcript');
  const shift = num(server?.agent_start_ms);
  const at = t => num(t) + shift;
  const list = [];
  const add = s => { list.push({ children: [], critical: false, ...s }); return list[list.length - 1]; };
  const agentName = 'ask-peter';
  const root = add({ key: 'root', name: `invoke_agent ${agentName}`, label: 'invoke_agent · ask-peter', op: 'invoke_agent', kind: 'agent', parent: null, start: 0, end: 0, ev: meta || null });

  for (const p of server?.phases || []) {
    add({ key: `server:${p.name}`, name: p.name, label: PHASE_LABEL[p.name] || p.name, op: null, kind: 'server', parent: root, start: num(p.t_ms), end: num(p.t_ms) + num(p.latency_ms), ev: p });
  }
  let router = null;
  const calls = new Map(evs.filter(e => e.type === 'tool_call').map(e => [e.call_id, e]));
  for (const e of evs) {
    if (e.type === 'plan' && e.step === 0) {
      router = add({ key: 'router', name: e.model === 'router' ? 'router' : 'knowledge base', label: e.model === 'router' ? 'router · code' : 'knowledge base · code', op: null, kind: 'router', parent: root, start: at(e.t_ms), end: at(e.t_ms + num(e.latency_ms)), ev: e });
    } else if (e.type === 'tool_result') {
      const parent = e.step === 0 && router ? router : root;
      const s = add({ key: `tool:${e.call_id ?? e.seq}`, name: `execute_tool ${e.tool}`, label: e.tool, op: 'execute_tool', kind: 'tool', parent, start: at(e.t_ms), end: at(e.t_ms + num(e.latency_ms)), ev: e, call: calls.get(e.call_id) || null });
      if (parent === router) router.end = Math.max(router.end, s.end);
    } else if ((e.type === 'plan' && e.step >= 1) || e.type === 'answer') {
      add({ key: `chat:${e.seq}`, name: `chat ${e.model || 'model'}`, label: e.type === 'answer' ? `answer · step ${e.step ?? '?'}` : `plan · step ${e.step}`, op: 'chat', kind: 'chat', parent: root, start: at(e.t_ms), end: at(e.t_ms + num(e.latency_ms)), ev: e, final: e.type === 'answer' });
    }
  }
  if (judgeEv) {
    const js = at(judgeEv.t_ms), je = at(judgeEv.t_ms + num(judgeEv.latency_ms));
    const judge = add({ key: 'judge', name: 'judge', label: 'judge', op: null, kind: 'judge', parent: root, start: js, end: je, ev: judgeEv });
    const phases = Array.isArray(judgeEv.phases) ? judgeEv.phases : null;
    if (phases) {
      for (const p of phases) {
        const chat = p.name === 'chat';
        const name = PHASE_NAME[p.name] || p.name;
        add({ key: `judge:${name}`, name: chat ? `chat ${judgeEv.model || 'judge'}` : name, label: chat ? `judge model · ${judgeEv.model || '?'}` : PHASE_LABEL[name] || name, op: chat ? 'chat' : null, kind: chat ? 'judge' : 'check', parent: judge, start: at(p.t_ms), end: at(p.t_ms + num(p.latency_ms)), ev: judgeEv, phase: name });
      }
    } else {
      if (judgeEv.model) add({ key: 'judge:chat', name: `chat ${judgeEv.model}`, label: `judge model · ${judgeEv.model}`, op: 'chat', kind: 'judge', parent: judge, start: js, end: je, ev: judgeEv, phase: 'chat' });
      // Older recordings have no judge phases: the code checks ran between the judge event and the transcript.
      if (tx && at(tx.t_ms) > je + 0.05) add({ key: 'judge:checks', name: 'checks', label: PHASE_LABEL.checks, op: null, kind: 'check', parent: judge, start: je, end: at(tx.t_ms), ev: judgeEv, phase: 'checks' });
    }
  }
  for (const s of list.slice(1)) s.parent.children.push(s);
  for (const s of list.slice(1).reverse()) if (s.children.length) s.end = Math.max(s.end, ...s.children.map(c => c.end));
  const rest = list.slice(1);
  root.start = Math.min(0, ...rest.map(s => s.start));
  root.end = Math.max(0, ...rest.map(s => s.end));

  // Display order: depth-first, siblings by start (stable).
  const out = [];
  const walk = (s, depth) => {
    s.depth = depth; s.i = out.length; out.push(s);
    [...s.children].sort((a, b) => a.start - b.start).forEach(c => walk(c, depth + 1));
  };
  walk(root, 0);
  for (const s of out) { s.ms = Math.max(0, s.end - s.start); s.tone = KIND_TONE[s.kind]; }
  markCritical(root);
  const total = root.end - root.start;
  return { spans: out, root, total, origin: root.start, shift, caption: criticalCaption(root, total) };
}

// The critical path: from the child that ends last, step back to the child that ended latest before it started.
function markCritical(span) {
  span.critical = true;
  const kids = [...span.children].sort((a, b) => b.end - a.end);
  let cur = kids[0];
  while (cur) {
    markCritical(cur);
    const before = cur.start + 0.05;
    cur = kids.filter(k => k !== cur && !k.critical && k.end <= before).sort((a, b) => b.end - a.end)[0];
  }
}

function criticalCaption(root, total) {
  if (!(total > 0)) return null;
  const sums = new Map();
  for (const s of root.children) if (s.critical) sums.set(GROUP[s.kind], (sums.get(GROUP[s.kind]) || 0) + s.ms);
  const [group, ms] = [...sums].sort((a, b) => b[1] - a[1])[0] || [];
  return group ? { group, ms, share: ms / total, text: `${group} = ${Math.round((100 * ms) / total)}% of ${fmtSpanMs(total)}` } : null;
}
