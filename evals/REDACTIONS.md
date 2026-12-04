# Redactions in tracked eval logs and traces

**Dec 4, 2026 (PR M).** The owner chose to publish only generic numbers about Peter's work. The knowledge base, the
site and the PDF now use the generic wording, and the same substitution was applied to the text already in this
repository's tracked files: the eval run logs (`evals/runs/`), the retrieval experiment's run logs
(`evals/experiments/retrieval-001/runs/`), `evals/results.json` and the recorded suggested-question traces
(`data/traces/`).

What was substituted, by kind (never the original values):

- counts of evaluation runs and scenarios → "thousands of"
- the count of shadow experiments → removed; the number of services → "multiple"
- the contributor and team counts → "100+ contributors" and "many teams"
- the share of pull requests with AI code review → "nearly every"
- monthly users and the count of merged pull requests → "hundreds of"
- a launch time in days and minutes → "multi-day" and "in minutes"
- the count of customer environments → "millions of"; a rollout duration → "weeks to days"
- an internal tool's name → "AI quality hub"

Only answer, draft, claim and assertion-pattern text changed. Every pass/fail verdict, score, count, rate, cost and
timing is unchanged: CI's regeneration (`tools/eval_results.mjs`, the experiment and judge reports) reproduces
`evals/results.json` and every report from the redacted logs with identical numbers. Claim hashes recorded in older
logs were computed from the original text and were left as they were.

Older commits still contain the original text; this note covers the current tree only. A local check
(`tools/figures_guard.py`, run by every deploy) fails if any of those figures reappears in a tracked file, the built
site or the PDF.
