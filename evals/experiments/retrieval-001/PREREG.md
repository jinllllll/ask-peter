# retrieval-001: pre-registration

Committed before any variant ran on held-out v2 or v3. Anything decided after seeing results is labeled as such in `RESULTS.md`.

## Question

Does real retrieval beat the current regex router on questions it was never tuned on? And does a different agent model beat gpt-4.1-mini? The user asked to "prove it works better than current with test data".

## Hypotheses

- **H1.** A variant without the router (B, C, E, F) is non-inferior to the current system (A) on the blind confirmation set v3. Non-inferior means the lower bound of the paired 95% CI is above −5 points, and the withheld rate is no worse.
- **H2.** Hybrid retrieval (F) or the full knowledge base in context (E) improves context recall over keyword search (B) on multi-hop questions.
- **H3.** Span-level citations (G) lower the withheld rate without lowering the pass rate.
- **H4.** gpt-5-mini as the agent beats gpt-4.1-mini with the same retrieval and judge. This is exploratory: it is not part of the retrieval decision.

## Variants

All variants use the same agent model (gpt-4.1-mini), the same judge (gpt-5-mini), the same gate and the same generic answer rules. Question-specific answer shapes and numbers are removed from every variant except A, the deployed control. Only one thing changes per variant.

| Id | Retrieval |
|---|---|
| **A** (control, deployed) | Regex router that pre-fetches entries, with the deployed per-question answer shapes; keyword `search_work` |
| **A0** | A without the per-question answer shapes (generic rules only) |
| **B** | No router. A compact index of the knowledge base is in the system prompt (one line per entry: id, title, period, short summary); the model chooses what to open; keyword `search_work` |
| **C** | B with embedding `search_work` (text-embedding-3-small, cosine), falling back to keyword search if the embedding call fails |
| **E** | The full knowledge base in the system prompt as a stable prefix, question last, `prompt_cache_key`; no retrieval tools. Log `cached_tokens` and the real cost |
| **F** | B with hybrid `search_work`: BM25 over title, summary, tags, metrics, roles and dates, fused with embeddings by reciprocal-rank fusion (k = 60); no reranker |
| **G** | The best of B, C, E and F (chosen on v2), plus span-level citations: the model quotes an exact knowledge-base span for each claim, code verifies each span by substring, and the judge checks only that each claim follows from its span |

## Data (sha256)

| Set | Role | File | sha256 |
|---|---|---|---|
| Held-out v2 (42) | **selection** | `evals/heldout_v2.json` | `20f5a9dd45f4cdb97a30bbd1ba7d449bc54695d970fd4eefe6265259a42bb4fa` |
| Held-out v3 (43, written blind for this experiment) | **confirmation** | `evals/heldout_v3.json` | `c7c4ce20317b059be803abf317d4f08f0e037c28344d7058914f5d8eed84164f` |
| Gold ids v2 | metrics | `evals/gold_ids_v2.json` | `fe9304c356df685b632c134211a7a79030771c9b43c8303f06d1ae8d24dab21d` |
| Gold ids v3 | metrics | `evals/gold_ids_v3.json` | `12c276e9733c90294120d3318842dccbdde974413ad5b596941fd9b95d7721f5` |
| Regression + chips | reported only, not used to select | `evals/cases.json` | `953ccdb99c0785ca0bfc93cba6dfae6eb5a71de3287bac24ee13569cbddc4a2d` |
| Knowledge base | | `api/data/kb.json` | `e808db524ae5f75257242508e05c00bdbb6637cd4e7ba19fc20ff63f198e5459` |

- v3 was written by a fresh agent that saw only category names and expectation rules. Its hash was committed (240f767) before any variant saw it.
- Gold entry ids, answerability and multi-hop flags were labeled by a separate agent that saw only the knowledge base and the questions. The sets' expectations are frozen. Where the annotator judged a "grounded" case unanswerable from the knowledge base, results are reported both ways.

## Protocol

- Each question runs 3 times (`runs_per_item = 3`). An item passes at 2 or more passing runs (`pass_threshold = 2`).
- Runs use eval-only Azure OpenAI deployments of the same models (`gpt-41-mini-eval`, `gpt-5-mini-eval`), so production rate limits are unaffected.
- **Selection on v2:** all variants. The best of B, C, E and F (highest paired difference against A) becomes the base for G. G is kept only if it beats its base on v2.
- **Confirmation on v3:** A, A0, the selected variant (with or without G), and any other variant whose paired v2 CI lower bound is above −5 points.
- **Reported, not used for selection:** the regression suite and the 5 suggested-question chips, for A and the finalists.

## Metrics

**Pass rules.** Pass/fail per run uses the existing checker (`tools/run_evals.mjs`), plus one new expectation:

- **`not_found`:** passes when the visitor sees the canned not-found or can't-confirm reply, or a released answer that says the knowledge base doesn't contain it without making a claim the judge flags.

**Primary metric.** The pass rate on v3, by run and by item.

- **Wilson 95% CIs** on both.
- **Paired difference against A:** for each question, the variant's run pass fraction minus A's. Its 95% CI comes from a bootstrap that resamples questions (2,000 resamples, seeded).

**Secondary metrics:**
- **Context recall and precision:** cited entry ids against gold ids, on answerable items.
- **Retrieval recall:** entry ids the tools returned, against gold ids. Not applicable to E.
- **Tool-call F1:** entries opened with `get_project` or pre-fetched, against gold ids.
- **Faithfulness:** the judge's mean groundedness on released answers, and the share of released answers with a flagged claim.
- **Abstention accuracy:** on unanswerable cases (expectation `decline` or `not_found`), the share of runs that correctly decline.
- **False-refusal rate:** on answerable cases, the share of runs that decline.
- **Withheld rate:** the share of runs the gate withheld.
- **Latency and call counts:** p50 and p95 latency (eval harness, one machine), LLM calls and tool calls per answer.
- **Cost:** per answer, split into agent and judge, from measured tokens. E's cached tokens are priced at the cached rate.

## Decision rule (v3)

1. **Winner:** the simplest qualifying variant. Simplicity order: A, A0, B, C, F, E, then any variant with G added.
   - **Qualifies:** non-inferior to A (lower bound of the paired CI above −5 points) and a withheld rate no worse than A's (point estimate, with a 2-point tolerance).
   - **Preferred:** among qualifiers, one whose paired-CI lower bound is above 0.
   - **None qualifies:** A stays, and the write-up says so.
2. **If E wins:** compute the cost per answer against the $30/month budget and the $0.90/day live spend cap. Propose a cap change, but don't apply it.
3. **Model comparison**, on v3 with the retrieval winner: gpt-4.1-mini against gpt-5-mini as the agent, with the judge fixed. A 20% sample is re-judged with gpt-4.1-mini to check for self-preference.
   - The production model switches only if three things hold: the paired-CI lower bound is above 0, p95 latency is 12 s or less, and the cost fits the budget at the current caps.
   - o4-mini was planned, but Azure deprecated it on 2026-11-19 and it can't be deployed. This subscription has no quota for gpt-5.4-mini or gpt-5-nano, so the comparison has two models.
4. **Scaling probe:** a test copy of the knowledge base, padded with about 60 realistic distractor entries, runs E and F on v2 to estimate where in-context stops paying off. Reported only.

## Out of scope, and why

- **GraphRAG:** 34 entries with few cross-links don't need a graph.
- **Vector databases and Azure AI Search:** an in-memory index of 34 vectors is exact and free. A service would add cost, a network hop and an attack surface.
- **Rerankers:** at most about 8 candidates, which the model reads anyway.
- **Late chunking:** entries are already short, self-contained units.
- **Semantic caching:** answers must be judged per question, and a cache would return an earlier judged answer to a reworded question.

## Budget

About $15 of model spend for the whole experiment, tracked from measured tokens in `evals/experiments/retrieval-001/runs/*.jsonl`, separately from the visitors' daily cap.
