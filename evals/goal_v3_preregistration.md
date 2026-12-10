# Pre-registration: goal checker goal-v3 (written before any goal-v3 call)

**Change.** goal-v2 asks for ONE sentence as an "answered" quote, and calls an answer that gives only part of a two-part
item "missed". On a live run (2026-12-10, judge-wrong, turn 3) the agent stated the case and what Peter did about it in
two adjacent sentences, and goal-v2 marked Example "missed". goal-v3 (`api/judge/goal-v3.md`, sha256 `c445080ecb39e76f64f0914f941752d82617cc7c46e4a5d6ab878f3fb7c2b7d6`)
lets an item the code marks as two-part (`two_parts: true` in the checker input; `TWO_PART` in `api/src/mock/core.js`:
"… and what he did") be quoted by two consecutive sentences. Code verifies that the two are adjacent sentence units of
the released answer and that each passes every quote rule (`matchQuote`). Same model, effort and token cap as goal-v2.
The same commit also changes two code checks for every version: the negation guard ignores contrastive tails
("…, not X", "— not X", "rather than X"), and a rejected or demoted quote is kept in the private transcript.

**Cases.** `evals/mock_checker_cases.json` (sha256 of its LF text `87c6f4122a63d2044bf82b9637259e3c0c4343ed28fa3972e9993930fa5ee9f9`): 15 tuning and 8 held-out cases; the
held-out cases stay frozen by `evals/mock_checker_heldout.sha256` (`2a6fc42b0b31aa4dc9b3358136f5988c368649f66462b82b258117db3224b93f`). No case is added or edited for this run.

**Baseline.** goal-v2's recorded tuning results in `evals/mock_checker_results.json` (ran 2026-12-07, 14 of 15
cases matched; `t-labeled-bullets` did not). goal-v2 has no held-out run.

**Rule (decided now, applied as written).** goal-v3 replaces goal-v2 only if, with the code in this commit:
1. every tuning case goal-v2 matched is matched by goal-v3 (it may also fix `t-labeled-bullets`);
2. no item whose expected status isn't "answered" ends "answered" under goal-v3 unless it did under goal-v2 (no new
   false "answered"), on tuning and held-out cases;
3. all 8 held-out cases match their expected statuses. If any held-out case misses, goal-v3 is not adopted on this run:
   the result is reported, and a goal-v2 held-out baseline is run only with the owner's approval.

**Run.** Once per split: `node tools/run_mock_checker.mjs --eval-deployments --lock evals/goal_v3_candidate.lock.json
--out evals/mock_checker_results_goal-v3.json --max-usd 0.035`, then the same with `--heldout --final`. Every call is
reserved in the build ledger (`data/mock/spend.json`) first. Results are published either way.
