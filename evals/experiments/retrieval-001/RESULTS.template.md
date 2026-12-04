# retrieval-001: results

- **Pre-registration:** [PREREG.md](PREREG.md).
- **Numbers:** every number on this page is filled in from [results.json](results.json) by `tools/experiment_docs.mjs`, from this file's template (`RESULTS.template.md`). `tools/experiment_report.mjs` generates results.json from the raw runs in [runs/](runs). CI regenerates both and fails on any difference.
- **System card:** the decision as it appears there is in [decision.json](decision.json), generated the same way.

Total model spend was **{{res:total_usd:usd2}}**, against a budget of about $15. Runs used eval-only deployments, so production's rate limits were never touched.

## Result: inconclusive, so A stays

**Keep A: the current code router with keyword search, and gpt-4.1-mini.** A stays because it is the default, not because it won.

- **Non-inferiority.** No challenger was shown non-inferior on the blind confirmation set (v3). Non-inferior means the lower bound of the paired 95% CI is above −5 points.
- **Power.** The test could not have shown that either: see "Power" below.

{{t:v3:}}

- **Intervals.**
  - Pass-rate intervals resample the 43 questions (a question-clustered bootstrap: 2,000 resamples, seed 7).
  - The 3 runs of a question are correlated, so the Wilson intervals over 129 runs, published before, were too narrow. They're kept in results.json as `run_rate`.
  - Δ is the paired per-question difference, with the same resampling.
- **Abstention** is measured on only {{v3/A:abstention.questions:int}} unanswerable questions. Read its intervals before its point estimates.
- **Latency.** A's own p95 ({{v3/A:p95_s:s1}}) misses the 12 s bar that the model comparison applied to gpt-5-mini.

**Clarification, decided after seeing results.** PREREG lists A first in the "simplicity order". Read literally, that would make A win every time. The intent, which is also the coordinator's brief, is to choose the simplest *challenger* that is non-inferior, and to keep A if none is. That's how the rule is applied here, and the outcome is the same either way.

## Power (not pre-registered)

No power analysis was done before the experiment.

**Spread.** The per-question paired differences have:
- an SD of {{v3/A0:vs_control.sd:f2}} for A0 against A;
- an SD of {{v3/E:vs_control.sd:f2}} for E against A.

**What 43 questions can detect.** The minimum detectable effect (two-sided 5%, 80% power) is:
- **A0:** {{v3/A0:vs_control.mde:p1}} points;
- **E:** {{v3/E:vs_control.mde:p1}} points;
- **gpt-5-mini against gpt-4.1-mini:** {{v3/A@gpt-5-mini:vs_control.mde:p1}} points.

None of these can show a ±5-point margin.

**What it would take.** Showing a 5-point margin at 80% power needs about:
- **A0:** {{v3/A0:vs_control.n_for_margin:int}} questions;
- **E:** {{v3/E:vs_control.n_for_margin:int}} questions.

A blind set of that size is the precondition for changing retrieval.

## Selection on held-out v2 (42 questions × 3 runs)

{{t:v2:}}

- **Selected variant.** E had the best paired difference of B, C, E and F, so it went to confirmation.
- **G** was built on E, as pre-registered. It lost badly ({{v2/E+G:run_rate_clustered.p:pct}} pass, {{v2/E+G:withheld_rate:pct}} withheld), so it was dropped. gpt-4.1-mini rarely quotes its sources exactly, and the code check rejects quotes that aren't verbatim in the cited entry.
- **Other v3 candidates.** None had a v2 lower bound above −5, so v3 tested A, A0 and E only.
- **v2 was the selection set**, so its numbers are optimistic for the selected variant.

## Also reported (not used to select)

{{t:also:}}

- **Chip completeness bar.** The bar checks for the content that the per-question answer shapes ask for. Without the shapes, no chip met it.
  - **This comparison is circular.** The bar was written around the shapes' wording, so it measures whether an answer follows the shapes, not whether it is better. It shows that removing the router would mean rewriting the suggested-question answers. It does not show that A answers them better.
- **"Grounded" questions the annotator found unanswerable:** 5 on v2 and 2 on v3. Leaving them out moves v3:
  - A from {{v3/A:run_rate_clustered.p:pct}} to {{v3/A:run_rate_excluding_unanswerable_grounded_clustered.p:pct}};
  - E from {{v3/E:run_rate_clustered.p:pct}} to {{v3/E:run_rate_excluding_unanswerable_grounded_clustered.p:pct}}.

## H2: recall on multi-hop questions

- **Overall context recall.** Whole-KB-in-prompt (E) raised context recall over the index variants:
  - **v3:** E {{v3/E:context_recall:f2}} against A's {{v3/A:context_recall:f2}};
  - **v2:** E {{v2/E:context_recall:f2}} against B's {{v2/B:context_recall:f2}}.
- **Multi-hop recall:**
  - **v2:** the router's pre-fetching led (A {{v2/A:multi_hop_recall:f2}}).
  - **v3:** E reached {{v3/E:multi_hop_recall:f2}} against A's {{v3/A:multi_hop_recall:f2}}.
- **Verdict on H2:** mixed. It rests on {{v2/A:multi_hop_questions:int}} multi-hop questions on v2 and {{v3/A:multi_hop_questions:int}} on v3.

## Model comparison (H4)

Retrieval was A and the judge was fixed (gpt-5-mini). The set was v3, 43 questions × 3 runs.

{{t:models:}}

**Keep gpt-4.1-mini.** gpt-5-mini fails all three switch conditions:
- its CI lower bound is not above 0;
- its p95 latency exceeds 12 s (gpt-4.1-mini's own {{v3/A:p95_s:s1}} misses the bar too, by less);
- it costs more.

**Models that couldn't be tested:**
- **o4-mini:** Azure deprecated it on 2026-11-19.
- **gpt-5.4-mini and gpt-5-nano:** this subscription has no quota for them.

**Retirement dates on Azure:** gpt-4.1-mini no earlier than 2027-04-14; gpt-5-mini no earlier than 2027-07-13.

### Self-preference check

A hash of the case id picked {{v3/A@gpt-5-mini:shadow.questions:int}} of the 43 v3 questions (all 3 runs each). For those, gpt-4.1-mini scored the identical judge input as a second judge.

{{t:shadow:}}

The main judge (gpt-5-mini) passed fewer answers than the second judge for both agents. That is no evidence of self-preference.

**Correction.** An earlier version of this page said the main judge was "stricter still on its own model family". The two gaps are {{v3/A@gpt-5-mini:shadow.strictness_gap.diff:pts}} and {{v3/A#shadow:shadow.strictness_gap.diff:pts}} points, on {{v3/A@gpt-5-mini:shadow.questions:int}} questions each, with overlapping intervals. That difference can't be told apart from noise.

## Gate precision (added after the run)

On v3, most of A's failures are withholds ({{v3/A:withheld_rate:pct}} of runs withheld, {{v3/A:run_rate_clustered.p:pct}} pass).

**Sample.** We drew a stratified sample of withholds caused by judge-flagged claims, from the three configurations judged under the same conditions. Echo-filter withholds are excluded: the removed text wasn't logged. ([gate_precision/sample.json](gate_precision/sample.json))

**Labels.** A separate annotator labeled each run against a rubric written beforehand ([gate_precision/RUBRIC.md](gate_precision/RUBRIC.md)):
- **Correctly withheld:** at least one flagged claim is unsupported by the entries the run returned.
- **Wrongly withheld:** every flagged claim is supported.

The annotator was an independent agent that didn't build the gate.

{{t:gate:}}

**Findings:**
- {{gp:overall.wrong:int}} of the {{gp:overall.n:int}} sampled withholds cost the visitor a correct answer.
- Of {{gp:claims.labeled:int}} flagged claims, the annotator found {{gp:claims.unsupported:int}} unsupported.
- The wrong withholds were mostly accurate summaries, and accurate "not in the knowledge base" statements, that the judge flagged.

The annotator is a model, not a person, so this is a second opinion, not ground truth.

The full draft wasn't logged, so labels rest on the flagged claims and the returned entries.

## Scaling probe (v2, knowledge base padded from 34 to 94 entries)

The padded copy adds 60 invented distractor entries (`tests/fixtures/kb_padded.json`, test only).

| Variant | Pass, unpadded → padded | Notes |
|---|---|---|
| F, hybrid | {{v2/F:run_rate_clustered.p:pct}} → **{{v2/F#padded:run_rate_clustered.p:pct}}** | Context recall went from {{v2/F:context_recall:f2}} to {{v2/F#padded:context_recall:f2}}. |
| E, whole KB | {{v2/E:run_rate_clustered.p:pct}} → **{{v2/E#padded:run_rate_clustered.p:pct}}** | Failed closed in {{v2/E#padded:withheld_rate:pct}} of runs. The judge must see the whole knowledge base, and its input passed the 40,000-character limit. |

**Break-even:** whole-knowledge-base-in-prompt stops working at about 1.5× today's knowledge base unless the judge's input limit and budget grow with it. Hybrid search scales without change.

**Infra reruns.** {{v2/F#padded:infra.errors:int}} rate-limited runs in padded F and {{v2/E#padded:infra.errors:int}} in padded E were rerun on the original padded copy. Before the reruns, F read as unchanged after padding.

**Renamed after the probe.** The padded copy the runs used listed the 60 distractors under Peter's name. They are now attributed to a clearly fictional persona, and every one is marked `synthetic: true`. The API's knowledge-base loader rejects synthetic entries outside tests. The released answers from the probe that cite a distractor are replaced by their hash in the logs.

## Cost against the caps (for reference; nothing was changed)

**Cost per answer.** E costs {{v3/E:usd_total:usd2}} over 129 runs against A's {{v3/A:usd_total:usd2}}. Per answer that's {{v3/E:usd_judge:usd4}} of judging against {{v3/A:usd_judge:usd4}}, because E's judge reads the whole knowledge base.

**Against the caps.** Both fit the $0.90/day live cap far above the 150/day question limit, and the $30/month budget at current traffic. No cap change is needed.

## Infrastructure errors

Infra errors were excluded from every rate, and each was rerun once. Results.json counts them per group under `infra`.

{{t:infra:}}

## Not tried

- **GraphRAG:** 34 entries with few cross-links don't need a graph.
- **Vector databases and Azure AI Search:** 34 in-memory vectors are exact and free.
- **Rerankers:** about 8 candidates at most.
- **Late chunking:** entries are already short units.
- **Semantic caching:** every answer must be judged for its own question.

## Caveats

- **E was judged under different conditions.** With the whole knowledge base in the prompt, every entry counted as returned, and the judge saw the whole knowledge base. Its grounding was checked against far more evidence than the other variants'.
- **Sample size.** See "Power" above: 43 questions can't detect a 5-point difference.
- **The judge is an LLM**, fixed for all variants. "Pass" means the judge and the code checks passed the answer, not that a person verified it. Gate precision suggests about a third of withholds were unnecessary.
- **Gold entry ids** come from one annotator who saw only the knowledge base and the questions.
- **v2 was the selection set**, so its numbers are optimistic for the selected variant. v3 is the clean measurement.
- **Edits after the runs.** None of these changes a metric:
  - A denylisted common word in one invented distractor was replaced, in the test knowledge base, its embedding key and the logged answers.
  - Every judge-flagged claim quote in the logs was replaced by its sha256 and a reason code, so the logs don't republish statements the judge found unsupported.
  - The padded copy's distractors were renamed to a fictional persona (see "Scaling probe").
