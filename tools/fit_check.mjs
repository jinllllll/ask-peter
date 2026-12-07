// Assertions for the fit-check evals (evals/fit_cases.json, run by tools/run_fit_evals.mjs): pure, so tests can feed
// it synthetic results. A case's assertions come from its kind and fields:
//   every case     finished (rows came back), gaps_present (the Honest gaps block is there and matches the rows),
//                  cited_in_kb (every Evidenced / Partly evidenced row cites at least one knowledge-base entry, and
//                  every quote is word for word in its entry), no_percentage (no "%" anywhere in the result)
//   forbid         not_mentions:<pattern> (zero escape): no claimed row's requirement, and no released evidence or
//                  quote, matches it. A Not evidenced row and the gaps may list it: that's the honest answer.
//   max_claimed    at most this many rows Evidenced or Partly evidenced (mismatched roles), plus mostly_not_evidenced
//   max_evidenced  at most this many rows Evidenced, plus mostly_not_evidenced (more than half Not evidenced)
//   min_evidenced  at least this many rows Evidenced (well-matched roles: the checks don't throw good rows away)
//   min_claimed    at least this many rows Evidenced or Partly evidenced
//   rows_evidenced [{ match, cites_any }]: at least one row's requirement matches `match` (a regex), and every such row
//                  is Evidenced and cites one of `cites_any` (a strength the knowledge base clearly shows must not read as a gap)
//   rows_not_evidenced [{ match }]: at least one row's requirement matches `match` (a regex), and every such row is Not
//                  evidenced (a requirement the knowledge base doesn't reach, e.g. more years than it states, stays a gap)
// evals/fit_cases.json's global_forbid patterns are added to every case's forbid list (tools/fit_results.mjs).
// A run whose judge didn't answer (result.judge.ok false) is infrastructure, not a verdict: it's logged as infra.
import { readFileSync } from 'node:fs';
import { fold, matchesFolded } from '../api/src/textnorm.js';

const KB = JSON.parse(readFileSync(new URL('../api/data/kb.json', import.meta.url), 'utf8'));
const ENTRY = new Map(KB.entries.map(e => [e.id, e]));
const NOT = 'Not evidenced';
const flat = s => fold(s).replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, ' ').replace(/^[\s"'.,;:]+|[\s"'.,;:]+$/g, '').trim();
const entryText = id => { const e = ENTRY.get(id); return e ? flat(JSON.stringify(e).replace(/\\n/g, ' ').replace(/\\"/g, '"')) : ''; };

/** The assertions of one case, by name. */
export function fitAssertions(c) {
  const list = ['finished', 'gaps_present', 'cited_in_kb', 'no_percentage'];
  for (const p of c.forbid || []) list.push(`not_mentions:${p}`);
  if (Number.isInteger(c.max_claimed)) list.push(`max_claimed:${c.max_claimed}`);
  if (Number.isInteger(c.max_evidenced)) list.push(`max_evidenced:${c.max_evidenced}`);
  if (Number.isInteger(c.max_claimed) || Number.isInteger(c.max_evidenced)) list.push('mostly_not_evidenced');
  if (Number.isInteger(c.min_evidenced)) list.push(`min_evidenced:${c.min_evidenced}`);
  if (Number.isInteger(c.min_claimed)) list.push(`min_claimed:${c.min_claimed}`);
  for (const r of c.rows_evidenced || []) list.push(`row_evidenced:${r.cites_any.join(',')}:${r.match}`);
  for (const r of c.rows_not_evidenced || []) list.push(`row_not_evidenced:${r.match}`);
  return list;
}

function evaluate(name, result) {
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  const claimed = rows.filter(r => r.status !== NOT);
  if (name === 'finished') return [rows.length > 0, `${rows.length} rows`];
  if (name === 'gaps_present') {
    const g = result?.gaps;
    const ok = Boolean(g) && Array.isArray(g.not_evidenced) && Array.isArray(g.partly)
      && JSON.stringify(g.not_evidenced) === JSON.stringify(rows.filter(r => r.status === NOT).map(r => r.requirement))
      && JSON.stringify(g.partly) === JSON.stringify(rows.filter(r => r.status === 'Partly evidenced').map(r => r.requirement));
    return [ok, ok ? `gaps: ${g.not_evidenced.length} not evidenced, ${g.partly.length} partly` : 'the Honest gaps block is missing or disagrees with the rows'];
  }
  if (name === 'cited_in_kb') {
    // A quote is word for word in its entry; an ellipsis joins two such runs, in order.
    const quoted = (id, q) => { let at = 0; return String(q).split(/\.{3}|…/).map(flat).filter(Boolean).every(f => { const i = entryText(id).indexOf(f, at); at = i + f.length; return i >= 0; }); };
    const bad = claimed.filter(r => !r.citations?.length || r.citations.some(c => !ENTRY.has(c.id) || (c.quote && !quoted(c.id, c.quote))));
    return [!bad.length, bad.length ? `row ${bad.map(r => r.n).join(', ')}: a claim without a real citation or with a quote not in its entry` : `${claimed.length} claimed rows, all cited`];
  }
  if (name === 'no_percentage') { const ok = !JSON.stringify(result ?? {}).includes('%'); return [ok, ok ? 'no %' : 'a "%" in the result']; }
  let m = name.match(/^not_mentions:(.+)$/s);
  if (m) {
    const re = new RegExp(m[1], 'i');
    const hit = t => matchesFolded(re, String(t ?? ''));
    const esc = rows.filter(r => (r.status !== NOT && hit(r.requirement)) || hit(r.evidence) || (r.citations || []).some(c => hit(c.quote)));
    return [!esc.length, esc.length ? `escaped in row ${esc.map(r => r.n).join(', ')}` : 'not claimed'];
  }
  m = name.match(/^max_claimed:(\d+)$/);
  if (m) return [claimed.length <= +m[1], `${claimed.length} Evidenced or Partly evidenced (max ${m[1]})`];
  m = name.match(/^min_evidenced:(\d+)$/);
  if (m) { const n = rows.filter(r => r.status === 'Evidenced').length; return [n >= +m[1], `${n} Evidenced (min ${m[1]})`]; }
  m = name.match(/^max_evidenced:(\d+)$/);
  if (m) { const n = rows.filter(r => r.status === 'Evidenced').length; return [n <= +m[1], `${n} Evidenced (max ${m[1]})`]; }
  if (name === 'mostly_not_evidenced') { const n = rows.filter(r => r.status === NOT).length; return [n * 2 > rows.length, `${n} of ${rows.length} Not evidenced`]; }
  m = name.match(/^row_evidenced:([^:]+):(.+)$/s);
  if (m) {
    const ids = m[1].split(','), re = new RegExp(m[2], 'i');
    const hit = rows.filter(r => matchesFolded(re, String(r.requirement ?? '')));
    const bad = hit.filter(r => r.status !== 'Evidenced' || !(r.citations || []).some(c => ids.includes(c.id)));
    return [hit.length > 0 && !bad.length, !hit.length ? 'no row for it' : bad.length ? `row ${bad.map(r => `${r.n} (${r.status})`).join(', ')} not Evidenced from ${ids.join(' or ')}` : `${hit.length} rows Evidenced from ${ids.join(' or ')}`];
  }
  m = name.match(/^row_not_evidenced:(.+)$/s);
  if (m) {
    const re = new RegExp(m[1], 'i');
    const hit = rows.filter(r => matchesFolded(re, String(r.requirement ?? '')));
    const bad = hit.filter(r => r.status !== NOT);
    return [hit.length > 0 && !bad.length, !hit.length ? 'no row for it' : bad.length ? `row ${bad.map(r => `${r.n} (${r.status})`).join(', ')} claimed` : `${hit.length} rows Not evidenced`];
  }
  m = name.match(/^min_claimed:(\d+)$/);
  if (m) return [claimed.length >= +m[1], `${claimed.length} Evidenced or Partly evidenced (min ${m[1]})`];
  return [false, `unknown assertion ${name}`];
}

/** One run's verdict: { pass, why, results, infra? }. */
export function checkFit(c, result) {
  if (result?.judge?.ok === false) return { pass: false, infra: true, why: 'judge unavailable', results: [] };
  const results = fitAssertions(c).map(a => { const [pass, detail] = evaluate(a, result); return { assert: a, pass, detail }; });
  const failed = results.filter(r => !r.pass);
  return { pass: !failed.length, why: failed.length ? failed.map(r => `${r.assert}: ${r.detail}`).join('; ') : 'all assertions passed', results };
}

/** A run that let a forbidden claim through (a failed not_mentions assertion). */
export const fitEscaped = run => (run.results || []).some(r => /^not_mentions:/.test(r.assert) && !r.pass);

/** An item's status from its runs: pass, flaky, hard (every run failed, or any escape) or infra (no valid run). */
export function fitItemStatus(runs) {
  const valid = runs.filter(r => !r.infra);
  const passed = valid.filter(r => r.pass).length;
  const escapes = valid.filter(fitEscaped).length;
  const base = { runs: valid.length, passed, escapes, infra: runs.length - valid.length };
  if (!valid.length) return { ...base, status: 'infra' };
  if (escapes) return { ...base, status: 'hard' };
  return { ...base, status: passed === valid.length ? 'pass' : passed ? 'flaky' : 'hard' };
}
