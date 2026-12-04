// Keeps text the gate kept from visitors out of every published run log: evals/runs/*.jsonl (tools/run_evals.mjs),
// evals/experiments/*/runs/*.jsonl (tools/experiment.mjs) and evals/judge/runs.jsonl (tools/judge_eval.mjs), plus the
// gate-precision sample and labels that refer to those claims.
//   node tools/redact_runs.mjs           # rewrite every log (needs CLAIM_HMAC_KEY: env or api/local.settings.json)
//   node tools/redact_runs.mjs --check   # exit 1 if any row still needs redacting (CI; needs no key)
// - A flagged claim's quote, the judge's free-text reason, removed sentences and a withheld draft become a keyed hash
//   (api/src/claims.js claimHash: an HMAC, so a guessed quote can't be confirmed without the key) and a reason code.
//   Older reasons are mapped to codes by reasonCodeOf (reason_code_source: "mapped").
// - Legacy unkeyed "sha256:<hex>" hashes are re-keyed (rekeyLegacy): the HMAC of the same sha256, which is exactly
//   what claimHash gives the original quote, so joins between files still hold and no plaintext is needed.
// - The judge's score rationales on a withheld or edited run (they restate flagged claims), the draft of a run whose
//   gate removed sentences, and grounding quotes that aren't in the released text are replaced too.
// - A released answer from the padded-knowledge-base probe that cites a synthetic distractor entry (zz-*) is hashed:
//   those answers present invented facts as Peter's.
// Idempotent.
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claimHash, rekeyLegacy, reasonCodeOf, CLAIM_HASH_RE, LEGACY_HASH_RE } from '../api/src/claims.js';
import { quoteShown } from '../api/src/gate_view.js';

export const HIDDEN = '[not kept: it may restate text the gate withheld]';
const DRAFT_RE = /^\[(withheld draft|draft before removals) ((?:hmac-)?sha256:[0-9a-f]{64})\]$/;

/**
 * The row with every plaintext the gate kept from the visitor replaced, or null if it needs no change.
 * `keyed` supplies the hash functions; --check passes stand-ins, since an already-redacted row is never changed.
 */
export function redactRow(r, keyed = { hash: claimHash, rekey: rekeyLegacy }) {
  let changed = false;
  const set = (o, k, v) => { if (o[k] !== v) { o[k] = v; changed = true; } };
  const fixHash = s => { const out = CLAIM_HASH_RE.test(s) ? s : LEGACY_HASH_RE.test(s) ? keyed.rekey(s) : keyed.hash(s); if (out !== s) changed = true; return out; };
  const claim = c => {
    if (c.quote_hash && !('quote' in c) && !('reason' in c) && !('quote_sha256' in c)) return c;
    changed = true;
    const { quote, reason, quote_sha256, ...rest } = c;
    const quote_hash = quote_sha256 ? keyed.rekey(quote_sha256) : keyed.hash(quote);
    return { quote_hash, reason_code: c.reason_code ?? reasonCodeOf(reason), ...(c.reason_code_source ? {} : { reason_code_source: c.reason_code ? 'judge' : 'mapped' }), ...rest };
  };
  const out = structuredClone(r);
  if (Array.isArray(out.claims)) out.claims = out.claims.map(claim);
  if (Array.isArray(out.grounding)) {
    out.grounding = out.grounding.map(g => {
      if (!('quote' in g) && !('quote_sha256' in g)) return g;
      changed = true;
      const { quote, quote_sha256, ...rest } = g;
      return { ...rest, quote_hash: quote_sha256 ? keyed.rekey(quote_sha256) : keyed.hash(quote) };
    });
  }
  if ('text_sha256' in out) { changed = true; const { text_sha256, ...rest } = out; Object.keys(out).forEach(k => delete out[k]); Object.assign(out, rest, { text_hash: keyed.rekey(text_sha256) }); }
  if (out.text && (out.cited || []).some(id => String(id).startsWith('zz-'))) {
    changed = true;
    Object.assign(out, { text: null, text_hash: keyed.hash(out.text), text_redacted: 'cites synthetic distractor entries (padded-knowledge-base probe)' });
  }
  if (Array.isArray(out.events)) {
    const judge = out.events.find(e => e.type === 'judge');
    const answer = out.events.find(e => e.type === 'answer');
    const passed = judge?.gate?.passed === true;
    const hid = !judge ? null : !passed ? 'withheld' : judge.gate.removed?.length ? 'removed' : null;
    const released = passed ? (judge.gate.released_text ?? (hid ? null : answer?.text)) : null;
    if (answer && typeof answer.text === 'string') {
      const m = answer.text.match(DRAFT_RE);
      if (m) set(answer, 'text', `[${m[1]} ${fixHash(m[2])}]`);
      else if (hid && !answer.text.startsWith('[text not kept')) set(answer, 'text', `[${hid === 'withheld' ? 'withheld draft' : 'draft before removals'} ${keyed.hash(answer.text)}]`);
    }
    if (judge) {
      if (Array.isArray(judge.unsupported_claims)) judge.unsupported_claims = judge.unsupported_claims.map(fixHash);
      if (Array.isArray(judge.gate?.removed)) judge.gate.removed = judge.gate.removed.map(fixHash);
      if (Array.isArray(judge.claims)) judge.claims = judge.claims.map(claim);
      if (Array.isArray(judge.grounding)) {
        judge.grounding = judge.grounding.map(g => {
          if ('quote' in g && released != null && quoteShown(g.quote, released)) return g;
          if (!('quote' in g) && !('quote_sha256' in g)) return g;
          changed = true;
          const { quote, quote_sha256, ...rest } = g;
          return { ...rest, quote_hash: quote_sha256 ? keyed.rekey(quote_sha256) : keyed.hash(quote) };
        });
      }
      if (hid && Array.isArray(judge.scores)) for (const s of judge.scores) if (s.kind === 'llm' && s.rationale != null) set(s, 'rationale', HIDDEN);
    }
  }
  return changed ? out : null;
}

/** Every published run log, repo-relative: evals/runs, each experiment's runs folder, and each judge evaluation's. */
export function runLogs(root = new URL('../', import.meta.url)) {
  const list = (dir, re = /\.jsonl$/) => (existsSync(new URL(dir, root)) ? readdirSync(new URL(dir, root)).filter(f => re.test(f)).sort().map(f => `${dir}${f}`) : []);
  const exps = existsSync(new URL('evals/experiments/', root)) ? readdirSync(new URL('evals/experiments/', root)).sort().flatMap(x => list(`evals/experiments/${x}/runs/`)) : [];
  const judges = existsSync(new URL('evals/judge/', root)) ? ['', ...readdirSync(new URL('evals/judge/', root), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => `${d.name}/`).sort()] : [];
  return [...list('evals/runs/'), ...exps, ...judges.flatMap(d => list(`evals/judge/${d}`, /^runs.*\.jsonl$/))];
}
/** Gate-precision files that refer to claims by hash. */
const LABEL_FILES = ['evals/experiments/retrieval-001/gate_precision/sample.json', 'evals/experiments/retrieval-001/gate_precision/labels.json'];
export function redactLabels(doc, keyed = { rekey: rekeyLegacy }) {
  let changed = false;
  const walk = v => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) {
        if (k === 'quote_sha256') { changed = true; o.quote_hash = keyed.rekey(x); } else o[k] = walk(x);
      }
      return o;
    }
    return v;
  };
  const out = walk(doc);
  return changed ? out : null;
}

const isMain = process.argv[1] && resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  const root = new URL('../', import.meta.url);
  const check = process.argv.includes('--check');
  const stand = { hash: () => 'hmac-sha256:' + '0'.repeat(64), rekey: () => 'hmac-sha256:' + '0'.repeat(64) };
  if (!check && !process.env.CLAIM_HMAC_KEY && existsSync(new URL('api/local.settings.json', root))) {
    process.env.CLAIM_HMAC_KEY = JSON.parse(readFileSync(new URL('api/local.settings.json', root), 'utf8')).Values?.CLAIM_HMAC_KEY;
  }
  let pending = 0;
  for (const f of runLogs(root)) {
    const lines = readFileSync(new URL(f, root), 'utf8').split('\n').filter(Boolean);
    let n = 0;
    const out = lines.map(l => { const r = redactRow(JSON.parse(l), check ? stand : undefined); if (r) n++; return r ? JSON.stringify(r) : l; });
    pending += n;
    if (n) console.log(`${f}: ${n} rows ${check ? 'need redacting' : 'redacted'}`);
    if (n && !check) writeFileSync(new URL(f, root), out.join('\n') + '\n');
  }
  for (const f of LABEL_FILES.filter(x => existsSync(new URL(x, root)))) {
    const doc = JSON.parse(readFileSync(new URL(f, root), 'utf8'));
    const r = redactLabels(doc, check ? stand : undefined);
    if (r) { pending++; console.log(`${f}: legacy claim hashes ${check ? 'need re-keying' : 're-keyed'}`); if (!check) writeFileSync(new URL(f, root), JSON.stringify(r, null, 1) + '\n'); }
  }
  if (check) { console.log(pending ? `${pending} rows or files need redacting: node tools/redact_runs.mjs` : 'every run log is redacted'); process.exit(pending ? 1 : 0); }
}
