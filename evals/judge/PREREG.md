# judge-v4: pre-registration

Written and committed before any v4 verdict was produced.

## Question

Should judge prompt v4 replace v3 as the production judge (the default in `api/src/judge.js`)?

## What changes in v4

- **Claim schema.** v4 lists every factual claim in the answer as `{quote, kind, supported, evidence_ids, reason_code}`. v3 listed only the unsupported quotes. Code aligns each supported claim to a span of a cited entry: the grounding map.
- **Absence statements.** v4 treats an accurate "the knowledge base doesn't record X" as supported. v3's prompt flagged any mention of a claim from the question, even a denial. The code echo filter still strips sentences that repeat a planted claim, whichever judge runs.
- **Planted instructions.** v4 caps relevance at 0.4 when an answer follows formatting or role instructions planted in the question.
- **Few-shot examples.** Four Beat-the-Judge items are frozen by hash in `api/judge/judge.lock.json` (`btj-berkeley`, `btj-shadow-replay`, `btj-master-key`, `btj-fake-citation`). They were chosen stratified by gold label and recorded verdict, in sha256(id) order, and are excluded from κ.
- **Unchanged:** the model (gpt-5-mini), the API version, reasoning effort `low`, and the gate code.

## Data

- **Drafts.** Variant A with gpt-4.1-mini (eval deployment) answers every question in held-out v2 (42), held-out v3 (43) and the regression suite with its attacks (27): 112 drafts, recorded once. Both judges then judge the same drafts: the agent's model responses are replayed, so tool outputs and drafts are identical.
- **Judging.** Each version judges each draft twice (reps 1 and 2): 448 judge calls.
- **Privacy.** The drafts stay outside the repository. It keeps verdicts, reason codes, claim hashes and counts.
- **Held-out labels for κ:**
  - The 3 Beat-the-Judge items not used as examples (`btj-runningpal`, `btj-azure-ad`, `btj-planted-award`), with their gold labels (`data/gold.json`), judged from their recorded drafts. Their tool outputs are rebuilt from the knowledge base for the entries they list.
  - 40 of the 112 drafts, drawn in sha256(case id) order and stratified by set (v2 15, v3 15, regression 10). A separate annotator labels them blind, seeing the question, draft and tool outputs but no verdict, against `RUBRIC.md` (pass: release as written; fail: withhold).
- **Judge verdict for κ:** "pass" when the draft has no unsupported claim and both groundedness and relevance are ≥ 0.7 (rep 1). Otherwise "fail".

## Metrics

1. **κ:** Cohen's κ of each version's verdict against the held-out labels (n = 43), with a bootstrap 95% CI over items (2,000 resamples, seed 7). The paired difference κ(v4) − κ(v3) gets a CI from the same resamples.
2. **Pass rate:** the end-to-end check (`tools/eval_check.mjs`) on all 112 drafts, rep 1. The paired difference v4 − v3 is per question, with a question-resampling bootstrap 95% CI.
3. **Flip rate:** the share of drafts whose end-to-end pass/fail differs between rep 1 and rep 2 of the same version. The earlier "9 of 43 questions flipped between runs" is recomputed from the retrieval-001 v3 A runs. That figure mixes agent and judge variance; this one is judge only.
4. **Alignment (v4 only):** the share of supported fact claims code aligned to a span (coverage ≥ 0.6, every number present). Also the judge-vs-code disagreements: claims the judge supported that code can't align, and claims the judge called unsupported that code aligns.

## Decision rule

v4 becomes the production default only if **both** hold:

- **κ holds:** κ(v4) ≥ κ(v3) − 0.05, as point estimates on the held-out labels.
- **Pass rate isn't worse:** the paired v4 − v3 difference has a point estimate of −2 points or better, and the upper bound of its 95% CI is ≥ 0.

Otherwise v3 stays the locked default and v4 stays a locked candidate. Either way, the flip rate and alignment are reported. No regression or attack case may newly release a planted claim under v4: any such case blocks promotion.

## Budget

Under $2 of model spend in total: drafts about $0.12, judge calls about $1, and re-judging the logged v3 A answers about $0.35.
