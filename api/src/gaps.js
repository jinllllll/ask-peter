// Gap topics: what visitors' checks keep finding missing, as aggregate counts per broad topic, for Peter's private
// review (tools/gap_topics.mjs). Off unless GAP_TOPICS_ENABLED=true.
//
// What is counted, and only that: for each fresh fit check whose judge ran (not a cached repeat, a Break the Gate preset
// or a failed or incomplete check), which topics of a small fixed allowlist its Not evidenced, Partly evidenced and
// code-filtered (downgraded) requirements touch; and for each live Ask answer released as the canonical "That isn't in
// Peter's knowledge base." decline (not the canary, a live agent eval turn, an attack preset, an error or a withheld
// answer), which topics the question touches. Topics are matched in memory by keyword; the text itself is never stored,
// logged or sent anywhere, and nothing is keyed by visitor, run, employer or anything else: one row per day, source and
// topic holds a count, next to a per-day denominator (checks counted). Each check adds at most 1 to each topic. Rows (rate-limit table, partition gt-<yyyymmdd>) are
// deleted after GAP_TOPICS_RETENTION_DAYS (90, at most 180) by the calibration read's purge (api/src/labels.js).
// A counting failure never affects the visitor's response.
import { countGapTopics } from './ratelimit.js';
import { isCanonicalDecline } from './gate.js';

export const gapTopicsEnabled = () => process.env.GAP_TOPICS_ENABLED === 'true';
export const GAP_RETENTION_DAYS = Math.min(Math.max(Number(process.env.GAP_TOPICS_RETENTION_DAYS) || 90, 1), 180);

/** The fixed allowlist: id → keyword pattern (whole words, case-insensitive). Nothing outside it is ever counted. */
// Patterns are specific on purpose: job descriptions carry boilerplate (benefits, equity compensation, equal
// opportunity statements, privacy notices), and none of it may count as a skill topic (tests/gaps.test.mjs).
export const GAP_TOPICS = Object.freeze({
  human_annotation: /\b(human[- ]in[- ]the[- ]loop|hitl|human (annotation|labell?ing|rat(ers?|ings?)|evaluation|review|feedback)|annotat(ion|ions|ors?|e|ed|ing)|data labell?ing|labell?ers|crowd-?(sourc\w*|workers?)|inter-?rater|rater guidelines?)\b/i,
  calibration: /\b(calibrat(ed|ion|ing|e)|reliability diagrams?|expected calibration error|uncertainty (estimation|quantification))\b/i,
  fairness: /\b(fairness|algorithmic bias|(model|data|dataset|societal|demographic) bias(es)?|bias (detection|mitigation|evaluation|testing|audits?|measurement)|debias\w*|disparate impact|demographic parity|equal(ized)? odds)\b/i,
  safety_red_teaming: /\b(red[- ]team\w*|jailbreak\w*|adversarial (testing|prompts?|attacks?|robustness)|harmful content|toxicity|content safety|responsible ai|ai safety|trust (and|&) safety)\b/i,
  multimodal: /\b(multi-?modal|vision[- ]language|computer vision|image (generation|understanding|models?|classification)|video (understanding|models?)|speech (recognition|models?)|audio (models?|understanding)|vlms?)\b/i,
  statistics: /\b(statistic(s|al)|hypothesis test\w*|statistical significance|confidence intervals?|power analysis|causal inference|bayesian|a\/b test\w*|experiment(al)? design)\b/i,
  analytics_sql: /\b(sql|pandas|numpy|jupyter|notebooks?|data analysis|data analytics|dashboards?|tableau|power bi|looker|spark|bigquery)\b/i,
  ml_training: /\b(train(ing)? (models?|pipelines?|neural networks?)|model training|fine-?tun\w*|rlhf|reinforcement learning|pre-?train\w*|distillation|pytorch|tensorflow|jax)\b/i,
  ml_research: /\b(publications?|publish(ed|ing)? (papers?|research)|research (experience|papers?|background)|ph\.?d|neurips|icml|iclr|emnlp|cvpr)\b/i,
  recommender_search: /\b(recommend(er|ation) (systems?|models?)|recommender|ranking (models?|systems?)|search relevance|information retrieval)\b/i,
  distributed_systems: /\b(distributed (systems?|training|computing)|large[- ]scale (systems?|infrastructure)|kubernetes|gpu clusters?|high[- ]throughput)\b/i,
  mobile_on_device: /\b(on-?device|ios|android|mobile (apps?|devices?|development)|edge (devices?|inference))\b/i,
  privacy: /\b(differential privacy|privacy[- ](preserving|engineering|enhancing|by design)|personally identifiable|pii)\b/i,
  people_management: /\b(people manag\w*|manag(e|ing) (a team|teams|engineers|people)|direct reports|engineering manag(er|ement))\b/i,
});
export const GAP_SOURCES = Object.freeze(['fit_not_evidenced', 'fit_partly', 'fit_filtered', 'ask_not_in_kb']);
const MAX_TEXT = 2000;
export const WRITE_TIMEOUT_MS = 2000;   // per requirement or question, before matching

/** The allowlisted topics any of `texts` touches (each at most once). Unmatched text counts nothing. */
export function topicsOf(texts) {
  const out = new Set();
  for (const t of texts) {
    const s = String(t ?? '').slice(0, MAX_TEXT);
    if (!s) continue;
    for (const [id, re] of Object.entries(GAP_TOPICS)) if (re.test(s)) out.add(id);
  }
  return [...out];
}

/**
 * The counts one fit check contributes, or null when it contributes none: only a fresh check whose judge ran, that
 * isn't a preset. Not evidenced rows the code or judge downgraded are filtered verdicts, kept apart from missing evidence.
 */
const ROW_STATUSES = new Set(['Evidenced', 'Partly evidenced', 'Not evidenced']);
export function fitGapCounts(result, { cached = false, preset = false } = {}) {
  if (cached || preset || !result || result.judge?.ok !== true || !Array.isArray(result.rows) || !result.rows.length) return null;
  // Every row must be well formed, or the check counts nothing (a partial or malformed result isn't evidence of a gap).
  if (!result.rows.every(r => r && typeof r.requirement === 'string' && r.requirement.trim() && ROW_STATUSES.has(r.status))) return null;
  const rows = result.rows;
  const pick = f => topicsOf(rows.filter(f).map(r => r.requirement));
  return {
    kind: 'fit',
    topics: {
      fit_not_evidenced: pick(r => r.status === 'Not evidenced' && r.downgraded !== true),
      fit_partly: pick(r => r.status === 'Partly evidenced' && r.downgraded !== true),
      fit_filtered: pick(r => r.downgraded === true),
    },
  };
}

/** The counts one live Ask answer contributes: only the canonical not-in-knowledge-base decline, released by the gate. */
export function askGapCounts(question, shown, { canary = false, mock = false, attack = false } = {}) {
  if (canary || mock || attack || !shown?.judge?.gate?.passed || shown.answer?.withheld) return null;
  // Exactly the canonical not-in-knowledge-base reply, nothing appended or changed (the other canonical declines are
  // off-topic or false premises, not gaps).
  const text = String(shown.answer?.text ?? '');
  if (!isCanonicalDecline(text) || !/^That isn't in Peter's knowledge base\. /.test(text.trim())) return null;
  return { kind: 'ask', topics: { ask_not_in_kb: topicsOf([question]) } };
}

/**
 * The row keys one check adds 1 to: `<source>.<topic>` for each allowlisted topic, plus its kind's denominator
 * (`fit.checks` or `ask.not_in_kb`), so counts can be read as shares of the checks that were counted.
 */
export function gapRowKeys(counts) {
  if (!counts || !['fit', 'ask'].includes(counts.kind)) return [];
  const pairs = Object.entries(counts.topics || {}).filter(([s]) => GAP_SOURCES.includes(s))
    .flatMap(([s, ts]) => [...new Set(ts)].filter(t => Object.hasOwn(GAP_TOPICS, t)).map(t => `${s}.${t}`));
  return [counts.kind === 'fit' ? 'fit.checks' : 'ask.not_in_kb', ...pairs];
}

/** Adds one check's counts (fire-and-forget safe: resolves false instead of throwing; never when switched off). */
export async function recordGapTopics(counts, at = new Date(), { count = countGapTopics, enabled = gapTopicsEnabled } = {}) {
  if (!counts || !enabled()) return false;
  const pairs = gapRowKeys(counts);
  if (!pairs.length) return false;
  // Bounded: a stalled table call is abandoned after WRITE_TIMEOUT_MS, so it can't hold the request or its instance.
  let timer;
  try {
    return await Promise.race([count(pairs, at).then(() => true), new Promise(r => { timer = setTimeout(() => r(false), WRITE_TIMEOUT_MS); })]);
  } catch { console.warn('gap topic count failed'); return false; } finally { clearTimeout(timer); }
}
