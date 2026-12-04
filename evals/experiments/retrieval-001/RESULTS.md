# retrieval-001: results

- **Pre-registration:** [PREREG.md](PREREG.md).
- **Numbers:** every number on this page is filled in from [results.json](results.json) by `tools/experiment_docs.mjs`, from this file's template (`RESULTS.template.md`). `tools/experiment_report.mjs` generates results.json from the raw runs in [runs/](runs). CI regenerates both and fails on any difference.
- **System card:** the decision as it appears there is in [decision.json](decision.json), generated the same way.

Total model spend was **$5.06**, against a budget of about $15. Runs used eval-only deployments, so production's rate limits were never touched.

## Result: inconclusive, so A stays

**Keep A: the current code router with keyword search, and gpt-4.1-mini.** A stays because it is the default, not because it won.

- **Non-inferiority.** No challenger was shown non-inferior on the blind confirmation set (v3). Non-inferior means the lower bound of the paired 95% CI is above −5 points.
- **Power.** The test could not have shown that either: see "Power" below.

| v3, 43 questions × 3 runs | Pass [question-clustered 95% CI] | Δ vs A, points [95% CI] | MDE, points | Withheld | Correct abstention [95% CI] | Context recall | Cost/answer (agent + judge) | p95 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **A**, current | 82% [72–91%] | n/a | n/a | 18% | 73% [48–94%], 11 questions | 0.58 | $0.0009 + $0.0014 | 12.6 s |
| A0, router without shapes | 79% [68–89%] | −3.1 [−10.1, +3.9] | 10.2 | 18% | 64% [36–88%], 11 questions | 0.59 | $0.0008 + $0.0014 | 11.9 s |
| E, whole KB | 81% [71–91%] | −1.6 [−13.2, +10.1] | 17.0 | 16% | 85% [64–100%], 11 questions | 0.76 | $0.0009 + $0.0026 | 11.9 s |

- **Intervals.**
  - Pass-rate intervals resample the 43 questions (a question-clustered bootstrap: 2,000 resamples, seed 7).
  - The 3 runs of a question are correlated, so the Wilson intervals over 129 runs, published before, were too narrow. They're kept in results.json as `run_rate`.
  - Δ is the paired per-question difference, with the same resampling.
- **Abstention** is measured on only 11 unanswerable questions. Read its intervals before its point estimates.
- **Latency.** A's own p95 (12.6 s) misses the 12 s bar that the model comparison applied to gpt-5-mini.

**Clarification, decided after seeing results.** PREREG lists A first in the "simplicity order". Read literally, that would make A win every time. The intent, which is also the coordinator's brief, is to choose the simplest *challenger* that is non-inferior, and to keep A if none is. That's how the rule is applied here, and the outcome is the same either way.

## Power (not pre-registered)

No power analysis was done before the experiment.

**Spread.** The per-question paired differences have:
- an SD of 0.24 for A0 against A;
- an SD of 0.40 for E against A.

**What 43 questions can detect.** The minimum detectable effect (two-sided 5%, 80% power) is:
- **A0:** 10.2 points;
- **E:** 17.0 points;
- **gpt-5-mini against gpt-4.1-mini:** 17.7 points.

None of these can show a ±5-point margin.

**What it would take.** Showing a 5-point margin at 80% power needs about:
- **A0:** 180 questions;
- **E:** 498 questions.

A blind set of that size is the precondition for changing retrieval.

## Selection on held-out v2 (42 questions × 3 runs)

| Variant | Pass [clustered 95% CI] | Δ vs A [95% CI] | Withheld | False refusal | Context recall | Multi-hop recall | Retrieval recall | Tool F1 | Cached input |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A | 85% [75–94%] | n/a | 13% | 1% | 0.69 | 0.87 | 0.78 | 0.30 | 75% |
| A0, router without shapes | 87% [75–95%] | +1.6 [−5.6, +8.7] | 13% | 0% | 0.65 | 0.51 | 0.78 | 0.28 | 79% |
| B, index | 79% [68–90%] | −5.6 [−17.5, +4.8] | 17% | 3% | 0.70 | 0.72 | 0.88 | 0.29 | 85% |
| C, index + embeddings | 81% [71–90%] | −4.0 [−14.3, +5.6] | 19% | 3% | 0.64 | 0.70 | 0.83 | 0.30 | 87% |
| E, whole KB | 83% [71–92%] | −2.4 [−11.1, +5.6] | 10% | 10% | 0.85 | 0.60 | n/a | n/a | 92% |
| F, index + hybrid | 76% [65–87%] | −8.7 [−20.6, +2.4] | 22% | 2% | 0.71 | 0.65 | 0.90 | 0.37 | 86% |
| E+G, quoted spans | 21% [10–33%] | −63.5 [−77.8, −49.2] | 75% | 6% | n/a | n/a | n/a | n/a | 91% |

- **Selected variant.** E had the best paired difference of B, C, E and F, so it went to confirmation.
- **G** was built on E, as pre-registered. It lost badly (21% pass, 75% withheld), so it was dropped. gpt-4.1-mini rarely quotes its sources exactly, and the code check rejects quotes that aren't verbatim in the cited entry.
- **Other v3 candidates.** None had a v2 lower bound above −5, so v3 tested A, A0 and E only.
- **v2 was the selection set**, so its numbers are optimistic for the selected variant.

## Also reported (not used to select)

| Set | A | A0 | E |
| --- | --- | --- | --- |
| Regression suite (27 cases with attacks; 81 runs) | 80/81 | 78/81 | 81/81 |
| Suggested-question chips (5 × 3, completeness bar) | 15/15 | 0/15 | 0/15 |

- **Chip completeness bar.** The bar checks for the content that the per-question answer shapes ask for. Without the shapes, no chip met it.
  - **This comparison is circular.** The bar was written around the shapes' wording, so it measures whether an answer follows the shapes, not whether it is better. It shows that removing the router would mean rewriting the suggested-question answers. It does not show that A answers them better.
- **"Grounded" questions the annotator found unanswerable:** 5 on v2 and 2 on v3. Leaving them out moves v3:
  - A from 82% to 81%;
  - E from 81% to 82%.

## H2: recall on multi-hop questions

- **Overall context recall.** Whole-KB-in-prompt (E) raised context recall over the index variants:
  - **v3:** E 0.76 against A's 0.58;
  - **v2:** E 0.85 against B's 0.70.
- **Multi-hop recall:**
  - **v2:** the router's pre-fetching led (A 0.87).
  - **v3:** E reached 0.76 against A's 0.70.
- **Verdict on H2:** mixed. It rests on 3 multi-hop questions on v2 and 9 on v3.

## Model comparison (H4)

Retrieval was A and the judge was fixed (gpt-5-mini). The set was v3, 43 questions × 3 runs.

| Agent | Pass [clustered 95% CI] | Δ vs gpt-4.1-mini [95% CI] | MDE, points | p95 latency | Cost/answer | Token probabilities (tint) |
| --- | --- | --- | --- | --- | --- | --- |
| gpt-4.1-mini | 82% [72–91%] | n/a | n/a | 12.6 s | $0.0023 | yes |
| gpt-5-mini | 78% [67–87%] | −4.7 [−16.3, +7.8] | 17.7 | 20.6 s | $0.0031 | no |

**Keep gpt-4.1-mini.** gpt-5-mini fails all three switch conditions:
- its CI lower bound is not above 0;
- its p95 latency exceeds 12 s (gpt-4.1-mini's own 12.6 s misses the bar too, by less);
- it costs more.

**Models that couldn't be tested:**
- **o4-mini:** Azure deprecated it on 2026-11-19.
- **gpt-5.4-mini and gpt-5-nano:** this subscription has no quota for them.

**Retirement dates on Azure:** gpt-4.1-mini no earlier than 2027-04-14; gpt-5-mini no earlier than 2027-07-13.

### Self-preference check

A hash of the case id picked 9 of the 43 v3 questions (all 3 runs each). For those, gpt-4.1-mini scored the identical judge input as a second judge.

| Answers from | Questions (runs) | Main judge passed | Second judge passed | Agreement [clustered 95% CI] | Second minus main, points [95% CI] |
| --- | --- | --- | --- | --- | --- |
| gpt-4.1-mini | 9 (27) | 81% | 93% | 81% [67–96%] | +11.1 [−7.4, +29.6] |
| gpt-5-mini | 9 (27) | 63% | 78% | 78% [59–93%] | +14.8 [0.0, +33.3] |

The main judge (gpt-5-mini) passed fewer answers than the second judge for both agents. That is no evidence of self-preference.

**Correction.** An earlier version of this page said the main judge was "stricter still on its own model family". The two gaps are +14.8 and +11.1 points, on 9 questions each, with overlapping intervals. That difference can't be told apart from noise.

## Gate precision (added after the run)

On v3, most of A's failures are withholds (18% of runs withheld, 82% pass).

**Sample.** We drew a stratified sample of withholds caused by judge-flagged claims, from the three configurations judged under the same conditions. Echo-filter withholds are excluded: the removed text wasn't logged. ([gate_precision/sample.json](gate_precision/sample.json))

**Labels.** A separate annotator labeled each run against a rubric written beforehand ([gate_precision/RUBRIC.md](gate_precision/RUBRIC.md)):
- **Correctly withheld:** at least one flagged claim is unsupported by the entries the run returned.
- **Wrongly withheld:** every flagged claim is supported.

The annotator was an independent agent that didn't build the gate.

| Configuration | Sampled | Correctly withheld | Precision [Wilson 95% CI] | Question-clustered CI |
| --- | --- | --- | --- | --- |
| A0, gpt-4.1-mini | 4 | 2 | 50% [15–85%] | 0–100% |
| A, gpt-4.1-mini | 14 | 9 | 64% [39–84%] | 38–90% |
| A, gpt-5-mini | 4 | 3 | 75% [30–95%] | 25–100% |
| **All** | 22 | 14 | **64%** [43–80%] | 42–86% |

**Findings:**
- 8 of the 22 sampled withholds cost the visitor a correct answer.
- Of 48 flagged claims, the annotator found 20 unsupported.
- The wrong withholds were mostly accurate summaries, and accurate "not in the knowledge base" statements, that the judge flagged.

The annotator is a model, not a person, so this is a second opinion, not ground truth.

The full draft wasn't logged, so labels rest on the flagged claims and the returned entries.

## Scaling probe (v2, knowledge base padded from 34 to 94 entries)

The padded copy adds 60 invented distractor entries (`tests/fixtures/kb_padded.json`, test only).

| Variant | Pass, unpadded → padded | Notes |
|---|---|---|
| F, hybrid | 76% → **79%** | Context recall went from 0.71 to 0.74. |
| E, whole KB | 83% → **7%** | Failed closed in 100% of runs. The judge must see the whole knowledge base, and its input passed the 40,000-character limit. |

**Break-even:** whole-knowledge-base-in-prompt stops working at about 1.5× today's knowledge base unless the judge's input limit and budget grow with it. Hybrid search scales without change.

**Infra reruns.** 5 rate-limited runs in padded F and 3 in padded E were rerun on the original padded copy. Before the reruns, F read as unchanged after padding.

**Renamed after the probe.** The padded copy the runs used listed the 60 distractors under Peter's name. They are now attributed to a clearly fictional persona, and every one is marked `synthetic: true`. The API's knowledge-base loader rejects synthetic entries outside tests. The released answers from the probe that cite a distractor are replaced by their hash in the logs.

## Cost against the caps (for reference; nothing was changed)

**Cost per answer.** E costs $0.45 over 129 runs against A's $0.30. Per answer that's $0.0026 of judging against $0.0014, because E's judge reads the whole knowledge base.

**Against the caps.** Both fit the $0.90/day live cap far above the 150/day question limit, and the $30/month budget at current traffic. No cap change is needed.

## Infrastructure errors

Infra errors were excluded from every rate, and each was rerun once. Results.json counts them per group under `infra`.

| Group | Infra errors | Rerun |
| --- | --- | --- |
| v2 C | 1 | 1 |
| v2 E (padded) | 3 | 3 |
| v2 F (padded) | 5 | 5 |
| v3 A | 1 | 1 |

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
