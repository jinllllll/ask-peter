import { WORD_LIMIT } from '../api/src/limits.js';

// Chip answers must be complete, not just correct: every must-mention item, nothing old, a readable length.
export function chipGaps(c, text) {
  const t = String(text || '').replace(/\[[a-z0-9 ,-]+\]/g, '');
  const gaps = (c.must || []).filter(m => !new RegExp(m, 'i').test(t)).map(m => `missing ${m}`);
  if (c.forbid_old && new RegExp(c.forbid_old, 'i').test(t)) gaps.push('mentions old work');
  // Tone: no restating the question, no inflated roles, no filler adjectives.
  const tone = t.match(/\b(from zero|(?<!designed )from scratch|co-?founded|sophisticated|thorough\w*|robust|impactful|collectively|key components?|cutting-edge|innovative)\b/i);
  if (tone) gaps.push(`tone: "${tone[0]}"`);
  if (!/^\s*[-*] /m.test(t)) gaps.push('no bullets');
  if (/\b(oversees|overseeing)\b/i.test(t)) gaps.push('tone: "oversees" (say led)');
  if (/\bby Peter\b/i.test(t)) gaps.push('passive voice ("by Peter")');
  for (const name of unexplained(t)) gaps.push(`unexplained: ${name}`);
  const n = t.split(/\s+/).filter(Boolean).length;
  if (n < 40 || n > WORD_LIMIT) gaps.push(`${n} words`);
  return gaps;
}


// Every named project or product must be explained in the same line (bullet or sentence) that names it.
const EXPLAIN = {
  AgentDeck: /dashboard|fleets?|coding agents/i,
  runningPal: /running coach|coach/i,
  'AI quality hub': /track|hub where|quality of|insights|platform grew|users/i,
  'control plane': /config|prompts|feature flags|deploy|api call/i,
  'shadow replay': /replays?|counterfactual/i,
  MCP: /exposes|lets|query|evaluation data|eval data/i,
  'quality facts': /e\.g\.|llm calls|time to first|tool-call/i,
  'trajectory metrics': /recover|tool errors|e\.g\.|how agents/i,
  'orchestration': /logic|plans|planner|steps|change to the models/i,
};
export function unexplained(text) {
  const lines = String(text || '').split(/\n|(?<=[.!?])\s+(?=[A-Z])/);
  return Object.entries(EXPLAIN).filter(([name, re]) => {
    const hits = lines.filter(l => new RegExp(`\\b${name}\\b`, 'i').test(l));
    return hits.length && !hits.some(l => re.test(l.replace(new RegExp(name, 'ig'), '')));
  }).map(([name]) => name);
}

// Chips a visitor clicks in a row must not repeat each other: at most MAX_SHARED bullet topics in common.
const TOPICS = {
  'offline eval': /offline evaluation|release gates/i, 'online eval': /online evaluation|online scoring/i, 'control plane': /control plane/i,
  'shadow replay': /shadow replay|replays real|counterfactual/i, 'AI quality hub': /quality hub/i, 'data platform': /data platform|telemetry pipeline/i,
  MCP: /\bmcp\b/i, 'reliability analytics': /reliability (scorecards?|analytics)|trajectory/i, 'eval tooling': /evaluation tooling|regression guards/i,
  'agent runtime': /agent runtime|old-vs-new/i, plugins: /plugins?/i, 'Azure AD pipeline': /azure ad change|directory change/i, 'data repair': /data-repair|repair system/i,
};
// Chips a visitor clicks in a row must not repeat each other: any two share at most MAX_SHARED projects (each from a
// different angle), and never the same number.
export const MAX_SHARED = 2;
export const bulletTopics = text => new Set(String(text || '').split('\n').filter(l => /^\s*[-*] /.test(l))
  .map(l => { const head = (l.match(/\*\*([^*]+)\*\*/) || [])[1] || l; return [head, l].map(x => Object.keys(TOPICS).find(k => TOPICS[k].test(x))).find(Boolean); })
  .filter(Boolean));
// A numeric claim is a number with the word after it ("100+ contributors", "230,000+ organizations"): the same one in two chips
// is a repeat, even when the bullets differ.
export const numericClaims = text => new Set([...String(text || '').replace(/\[[a-z0-9 ,-]+\]/g, '')
  .matchAll(/(~?\d[\d,.]*\+?%?K?)\s+([a-z]+)/gi)].map(m => `${m[1].replace(/^~/, '')} ${m[2].toLowerCase()}`));
export function chipOverlaps(chips) {
  const out = [];
  for (let i = 0; i < chips.length; i++) for (let j = i + 1; j < chips.length; j++) {
    const a = bulletTopics(chips[i].text), shared = [...bulletTopics(chips[j].text)].filter(t => a.has(t));
    if (shared.length > MAX_SHARED) out.push(`${chips[i].id} and ${chips[j].id} share ${shared.length} projects (${shared.join(', ')})`);
    const na = numericClaims(chips[i].text), nums = [...numericClaims(chips[j].text)].filter(n => na.has(n));
    if (nums.length) out.push(`${chips[i].id} and ${chips[j].id} repeat ${nums.join(', ')}`);
  }
  return out;
}
