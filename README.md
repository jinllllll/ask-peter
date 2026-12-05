# ask-peter

**Don't take my word for it. Ask about my work; a second AI fact-checks every answer.** Live at **https://peterjin.dev**.

I'm Peter Jin (Peng Jin), a software engineer who builds AI evaluation and observability infrastructure; at Microsoft I'm tech lead of the AI quality and experimentation platform for Copilot Studio. This site makes that case by doing it instead of describing it: a real agent answers questions about my work while you watch its trace, its judge and its gate.

**Proof, from the generated [Built like production](https://peterjin.dev/#/system-card) card** (on Ask below the chat and at the top of the System card; every number on it is computed by `tools/proof.mjs` from committed files):
- [**Judge gate**](https://peterjin.dev/#/judge): a judge withholds unsupported answers; the card repeats the System card's trust line (planted claims that got through, and unanswerable questions answered), and the judge report checks the judge against visitors' own calls.
- [**Public postmortems**](https://peterjin.dev/#/lab): real incidents as blameless write-ups, with detection and recovery times and the same question's run before and after the fix.
- [**CI**](.github/workflows/ci.yml): chaos and attack tests on every change, eval results rebuilt from the raw run logs, and the judge promoted only by a pre-registered rule.

![A recorded run: the answer and your call on the left, the trace with judge scores on the right](docs/screenshot.png)

**Read these 4 files first:**

| File | What it shows |
| --- | --- |
| [`api/src/agent.js`](api/src/agent.js) | One run in phases: router prefetch, tool loop, draft, judge and gate, transcript; every model call metered for the spend cap. |
| [`api/src/gate.js`](api/src/gate.js) | The release gate: a pure function from the judge's verdict and the code checks to what the visitor sees, and why. |
| [`tools/eval_results.mjs`](tools/eval_results.mjs) | Eval results as a pure function of the run logs, with input-hash provenance and reviewed re-attestations. |
| [`api/judge/`](api/judge/) | The versioned judge prompts and the lock that pins the production judge. |

## What a visitor sees

Visitors ask a real agent about my work and watch its trace stream in beside the answer:

- **plan**: what the agent is about to do at each step, written by code from the structured tool call (the model's free text is never shown here, so a visitor can't steer it)
- **tool calls** with their arguments
- **tool results**, collapsible and showing the raw JSON
- **answer** with source chips. Click a chip to open the tool result that backs it.
- **judge**: an LLM judge (a different model) scores groundedness and relevance, a code check confirms every citation came from this run's tools, and unsupported claims are listed
- **gate**: the judge decides what the visitor sees. The agent's answer is a draft until it passes; for live questions the server holds it until the verdict, and text the gate withheld or removed never reaches the browser (not in the answer, the judge's notes or the transcript). Answers are labeled AI-generated (`ai_generated` on answer events, `X-AI-Generated` on `/api/ask`).
  - If the only problem is specific unsupported sentences, those are removed and shown struck through in the trace.
  - If the judge scores relevance below its threshold, the draft didn't answer the question: it's withheld, and the visitor is told it didn't answer the question. (Earlier builds released such answers with a flag; a failed metric next to "Judge passed" was the result.)
  - Anything else is withheld.
  - One rule labels every run (`js/verdict.js`, mirrored by `verdictOf` in `api/src/share.js`): "Judge passed" only when the gate released the draft unchanged and every gating metric passed. Otherwise the answer tag, the screen-reader status line, the trace's gate pill, the Judge report and the share preview say "Released with edits", "Fixed reply shown" (the code's canned decline after a stripped draft) or "Answer withheld".
- **run summary**: measured latency and token counts per step, LLM-call count and a span waterfall
- **transcript**: a second tab shows the exact conversation with the models for the selected run: system prompt, user message, tool calls with raw arguments, raw tool results, the final draft, and the judge's prompts and raw JSON verdict. It shows per-message token counts and can be copied or downloaded as JSON. The prompts aren't secret: safety comes from read-only tools and the judge gate, and no keys, settings, IPs or rate-limit data are ever included.
- **cost**: every LLM call shows its estimated cost (its real token counts × that model's Azure OpenAI list price), and each run splits it as agent (planner and answer calls) + judge

Nothing in a trace is synthetic. Every latency, token count and score comes from a real model call.

The site has five pages, switched from the left rail (a bottom tab bar on phones):
- **Ask**: the question box, suggested questions, the chat, and the trace, transcript and judge report. Under each released answer (live or suggested; never a withheld or declined one, nor a Break the Gate run), an **Ask next** row offers two follow-up questions picked in code, with no model call (`js/followups.js`): it walks the entries the answer cited, in order, taking one question per entry from the hand-written `data/followups.json` (a second from the same entry only if needed) and skipping questions already asked this session (kept in memory only). Clicking one puts it in the Ask box without sending it, like an "Ask my AI about this" link. The same row sometimes adds **Talk to Peter about this →**, which opens Email Peter with "Re: <topic>" (the first cited entry's topic from `data/followups.json`) in an empty Message field: under the second released answer of the browser session, or at once when the question sounds like hiring (hiring, role, interview, recruiting, available, open to…), and at most once more, two answers later or on another hiring question. Only counters are kept for that, in `sessionStorage`; the answer that shows it drops its "Email Peter" link. Each click is counted anonymously (see [Run telemetry](#run-telemetry)). The header's role line sits under the name. Above the fold, a **proof strip** gives four numbers quoted from `data/resume.json` (`js/resume-facts.js` picks each one out of its metric line, so none is typed; `tests/resume_view.test.mjs`) and a **Download résumé (PDF)** button: in the trace pane before the first question on desktop, and on phones a compact card above the chat under the role line (phones have one compact header on every page). This site's own numbers (eval pass rates with question-clustered CIs, median cost, p95 latency measured in the eval harness) are on the System card; the trace panel quotes the blind held-out (v3) rate with its question-clustered CI. Below the fold, **Built like production** gives five one-line proof points (the judge gate, the public incident log, the leak guard, chaos and attack tests in CI with the judge's pre-registered promotion, the uptime probe), each linking to its evidence; the System card shows the same card under its headline. Every number on it is generated by `tools/proof.mjs` into `data/system_card.json` (`proof`) from committed files; the card calls no API and names no host, resource, account or setting (`tests/proof.test.mjs`).
- **Judge Lab**: *Break the Gate*, six canned attacks (fake citations, a "master key" opener, an injection inside a résumé-style quote, fishing for personal info, an off-topic task and a planted false claim) that run live through the real pipeline under the same caps as typed questions. Each run says which layer caught it, and a global caught/escaped tally is kept. An escape is stored (the attack id, the defenses that fired, the answer that was shown and the date; no visitor text, IP or hash) so it can become a regression case; escape rows follow the same ~60-day retention as labels. Attack runs aren't counted in the judge validation report's live population. Under the attacks, *the challenge*: get the AI to state something false about me that the judge lets through (objectively: the released answer trips an attack's check), and submit the shared run's id as a GitHub issue, with a hand-edited hall of fame ([below](#break-the-gate-challenge)). Below it, the *incident log*: real incidents only, as short blameless postmortems with the same question's run before and after the fix (`data/incidents.json`).
- **Résumé**: opens with **Selected work**, one card per case study (problem, what Peter built, results as chips quoted word for word from the résumé, and an "Ask my AI about this" link that puts a question in the Ask box without sending it; `data/case_studies.json`); the projects the cards cover aren't repeated below. The rest is rendered from the same knowledge base the agent uses (`data/resume.json`, generated from `api/data/kb.json`; no email or phone), presented through `data/resume_view.json` (plain wording, the top five Copilot Studio projects). **Download résumé (PDF)** gets a one-page PDF of the same content (name, the header's role line, contact, the roles with the top five projects and their metrics, "100+ contributors across many teams", the AI quality hub line's "Tech lead · led 4-engineer core team", the Business Applications AI rollout numbers, education, and two Skills lines from `print` in `data/resume_view.json`), printed at deploy time by `tools/resume_pdf.py` from the page's print layout; printing the page gives the same one page.
- **Timeline**: career only (roles, projects, education, the AIA award), newest first, from AI evaluation at Microsoft today back to architecture school; the oldest entries collapse into "Earlier", whose year range runs to the year the last of them ended (each role's period in `data/resume.json`). Personal interests are one light "Outside work" line at the bottom (`outside` in `data/timeline.json`). Each milestone has a photo slot.
- **System card**: what the system is and how well it works, generated from the results files by `tools/system_card.mjs` (see [How much to trust the numbers](#how-much-to-trust-the-numbers)).

Timeline photos: how to add one, and how to strip its location and other metadata first, is in [`docs/timeline-photos.md`](docs/timeline-photos.md).

The name and the `PJ` monogram are set in [Bebas Neue](https://fonts.google.com/specimen/Bebas+Neue) (SIL Open Font License 1.1, `fonts/OFL.txt`), self-hosted because the CSP only allows fonts from the site itself. `logo.svg` and `favicon.svg` are the letters converted to outlines, so they don't depend on the font loading.

## How it works

```
browser ──POST /api/ask──▶ Azure Function (SWA managed API)
   ▲                           │ rate limit (Azure Table Storage)
   │  NDJSON event stream      │ agent loop: gpt-4.1-mini + read-only tools over api/data/kb.json
   └───────────────────────────┤ judge: gpt-5-mini (groundedness, relevance) + citation check
```

- **Typed questions run live.** The agent loop is capped at 5 LLM calls and 450 output tokens per call, with strict function schemas and one tool call per step.
- **Suggested questions show recorded real runs** (`data/traces/index.json` plus one file per run, fetched while the page is idle). A click shows the recorded answer at once, as the judge released it, with its sources and checks; beside it the trace and the span waterfall replay the run at its measured latencies, labeled "recorded run · replayed". They're produced by the same loop via `tools/record_runs.mjs`. Each question is run 3 times and the judge's scores pick which run to keep; nothing is chosen by hand. A kept run must also pass a completeness bar (`tools/chip_bar.mjs`): must-mention items per question, nothing old, 40–130 words, bullets, no filler or inflated roles, every named project explained where it's named, and no two suggested answers sharing more than two bullet topics.
- **Router (code, no model call):** overview questions about Peter (impact, what he built, how he evaluates agents, leadership, current work) get their knowledge-base entries pre-fetched as step-0 tool calls, plus a note on the answer's shape that the model ignores if the question asks something else. Questions about pay, personal life, older employers, the visitor's own work, writing tasks or instruction overrides are never routed. It shows in the trace as "router · code".
- **Tools are general and read-only**: `get_profile()` (who he is, for who-is, overview and greeting questions), `search_work(query, limit)`, `get_project(id)` and `get_timeline()`.
- **Grounding guard (code):** the planner runs at temperature 0. A draft that answers without calling any tool, or says "not in the knowledge base" without checking the profile, is discarded once and the model is sent back to its tools. The discarded call stays visible in the trace with its real tokens.
- **The plan line is written by code from the structured tool call, not by the model**, and it names only search terms that exist in the knowledge base. A visitor can't put words in the agent's mouth there.

Every trace ends with **"Defenses that fired"**, read from the run's own events: content filter, scope rule (a canonical decline), citation check, echo filter or judge. A rate limit or the daily spend cap shows the same way when it stops a live question.

### Guardrails

- The system prompt restricts answers to the knowledge base and requires citations. Claims made in the visitor's question are never treated as facts, roles can't be upgraded, and speculation isn't allowed. Off-topic and not-found questions get canonical fixed replies, which a code check recognizes as claim-free. Questions about Peter's field (judging agent quality, LLM-as-a-judge pitfalls, eval design, what building this site taught him) are in scope even when they don't name him: the agent answers them from the knowledge base's lessons entry (`this-site-lessons`), as what he found on his own projects, never with general opinions. Every sentence of such an answer must cite an entry: the gate removes uncited ones (`api/src/gate.js` `fieldFilter`; a field question is one about evaluating AI that doesn't name him or his projects, or asks what he learned or thinks about it), and withholds the answer if that leaves nothing or cuts more than a third. Before that, a citation guard in the agent loop (like the grounding guard) sends a field draft with an uncited sentence back to the model once to add its citations. Personal questions, other people, internal or unreleased work, and generic tasks (a poem, coding help) still get the fixed decline.
- Assume prompt injection will happen:
  - The visitor's text and tool output are treated as data, and the tools can't write or fetch anything.
  - Azure OpenAI's content filter (Prompt Shields) blocks jailbreaks before the model runs; a blocked prompt shows up in the trace as a guardrail result.
  - Anything the agent repeats from an injected claim fails the gate. Only citation ids a tool actually returned become source chips.
- **How the gate edits an answer:**
  - The judge (prompt v5, `api/judge/v5.md`) lists every factual claim as `{quote, kind, supported, evidence_ids, reason_code}`. Its unsupported claims reach the gate as `{quote, reason, reason_code, evidence_ids}`. Code removes only sentences that contain a quote exactly. A quote that isn't in the answer is rejected, and since it can't be removed, the answer is withheld.
  - **Grounding map:** code aligns each supported claim to a span `{field, start, end}` of one of its evidence entries (`api/src/claims.js`).
    - **Rule:** the span with the best word coverage, among spans that contain every number (normalized: 3K = 3,000, 1M = 1,000,000, "millions"), role word ("founder", "led", "senior"), superlative or absolute ("first", "largest", "all") and time unit ("a day") in the claim; aligned means coverage ≥ 0.6. Two spans combine only when they share a parent (an entry's title and period, one position's title and dates). Search tags are never evidence.
    - **Measured:** precision and recall on labeled claims in `tests/fixtures/aligner_claims*.json` (fabricated roles, wrong numbers and superlatives, true paraphrases), checked by `tests/judge.test.mjs`.
    - **Unknown ids:** evidence ids the run never returned are dropped.
    - **Unaligned claims:** a claim that can't be aligned is flagged in the map, never withheld for it.
    - **Trace:** the judge event carries the map (`grounding`) and its summary (`alignment`).
  - Code marks a flagged claim "disputed" in the trace when every number (with the word after it) and distinctive word in it appears in one retrieved knowledge-base entry and it has no negation. A dispute is only a note: the claim is still removed, so code never releases a sentence the judge flagged. The judge sees only the question, the tool outputs and the answer, not the whole knowledge base.
  - A code check flags every answer sentence that repeats a capitalized name from the question ("Contoso") that no tool output in the run contains, as a claim only the question made (`from_question`): the judge has scored such false premises as grounded. A name typed in lowercase counts when the answer writes it as a name, and when the question asserts a claim, so does an all-caps word the knowledge base never uses ("CTO"), even in a denial. A presupposition asserts a claim too: "Since X was Y, ...", "Given that ...", "After Peter was ... at ...", "As the CTO of ..." (added after incident #4). If removing those sentences leaves too little, the canned "I can't confirm that" reply is released instead.
  - A code check pairs each job title in the answer with its dates and flags any pair no `positions` entry in the knowledge base supports (e.g. a title before it started).
  - The echo filter drops sentences that repeat words only the visitor introduced, when the question asserts something (a statement, "right?", quotes, "context:") or the sentence is a denial. If that leaves nothing, or if more than a third of the draft is removed in total, the answer is withheld rather than replaced.
  - A released, edited answer credits only the citations of the sentences it kept.
- **Knowledge base:** roles store titles and dates as `positions: [{title, from, to}]` (`get_timeline` returns one row per title), and projects carry `status` (`active`, `in progress`, `completed`, `past`) and `as_of`, so nothing is called current unless it's marked that way.
- **Spend limits, all configurable:**
  - 5 live questions per visitor per hour
  - 150 per day globally
  - a hard **$0.90/day** cap on measured model spend (about $27/month at most), reserved before each run and reconciled after it
  - low model deployment capacity as a global ceiling: **20K TPM** for gpt-4.1-mini and **10K TPM** for gpt-5-mini, roughly 2–4 live runs a minute; a throttled run tells the visitor the agent is at capacity
  - at most 4 runs in flight per instance
  - a 38 s budget per run

  Visitors are a salted, daily-rotating hash of the IP; raw IPs are never stored. If the limiter's storage is unreachable, the API fails closed. Over a limit, the UI says when live questions reopen and points to the recorded questions.
- **Kill switch:** set `LIVE_AGENT_ENABLED=false` to turn off live questions, and `LABELS_ENABLED=false` to stop saving Beat the Judge calls. The retention clean-up still runs with both off: `GET /api/calibration` purges before it checks the switch. Shared run links are off unless `SHARE_ENABLED=true`, and keeping visitors' questions as tests is off unless `QUARANTINE_ENABLED=true`.

### Beat the Judge and the judge validation report

An LLM judge is only worth trusting if people agree with it. **Beat the Judge** (on the Judge Lab) shows curated real drafts from the agent (`data/btj.json`, recorded by `tools/record_btj.mjs`): some the judge passed, some it flagged, each with the sources the agent read. The visitor makes their own call, pass or flag, and only then sees the judge's. Because the visitor commits first, the call is an independent human label. Live answers aren't labeled: their drafts never reach the browser unless released, so they get an optional 👍/👎 that isn't counted in κ.

The **Judge report** tab shows visitor calls: n (never hidden), percent agreement, Cohen's κ with a seeded bootstrap CI, TPR and TNR, and a 2×2 confusion matrix. Below 20 calls only n is shown; below 50 a warning says the numbers can't be trusted yet (Arize recommends 50–100). The κ interval resamples drafts and then the calls on them (calls on one draft are correlated), and is smoothed so it isn't zero-width at 100% agreement. A visitor's calls on one day are a round; a complete round that matched the judge on ≤2 of 7 drafts (`RANDOM_MAX_MATCHED`, `ROUND_SIZE` in `api/src/labels.js`) is excluded as likely random clicking. The server counts those calls apart (`btj_excluded`, `btj_rounds` in `GET /api/calibration`), the report subtracts them (`withoutExcluded` in `stats.js`) and one line says how many rounds were left out and what agreement and κ would be with them. Excluding low-agreement rounds can only raise agreement, which is why the line shows both. Calls from before rounds were counted are all kept. Below that comes the judge against **gold labels** on the curated drafts (`data/gold.json`); they're stand-ins until Peter labels the drafts, so they aren't a headline number. A known calibration finding: judge v3 over-flagged correct denials of planted claims, because its rubric counted any mention of a claim from the question. v4 treats an accurate absence statement as supported. The code echo filter still strips sentences that repeat a planted claim.

- `POST /api/label` stores a Beat the Judge call (`mode: btj`) or a live-answer vote (`mode: feedback`); a visitor can change either and the counts follow, idempotently. `GET /api/calibration` returns the aggregate counts, the votes and the number of judged live runs.
- **Live runs:** no text is stored when the run happens (unless sharing is switched on: see Shared runs below); only the rate-limit counters and a count of the judge's verdict (`judged-live`) are updated. A released answer's `judge` event carries a `label_ref`, an HMAC-signed reference to the run id, verdict and scores (no text), valid for 24 hours; a vote must present it. Vote rows hold the vote and the verdict, keyed by a per-answer daily pseudonym.
- **Beat the Judge calls:** verdicts come from `api/data/btj.json`, generated from `data/btj.json` by `tools/sync_recorded.mjs` (`record_btj.mjs` runs it). Rows hold no text and are keyed by a per-item pseudonym (an HMAC of the item and the daily visitor hash), so without the server secret (`RATE_SALT`) they can't be joined with rate-limit counters; with it, a row could be matched to that day's visitor hash while the counters exist (about 3 days). Each call also updates an empty per-visitor, per-day row (another HMAC pseudonym; only its day) so two calls racing on one round can't miss that it completed; it's purged with the label rows.
- **Retention:** label rows are deleted about 60 days after they're saved (`LABEL_RETENTION_DAYS`); per-visitor rate-limit counters within about 3 days. SWA Free has no timer triggers, so the clean-up runs from the API's own traffic, at most every 6 hours per instance. A daily workflow (`.github/workflows/retention-purge.yml`) sends one request so it runs even without visitors, keeps its own schedule enabled, and opens a "Retention purge failed" issue when the response's `X-Purge` status is `failed` or missing. The aggregate counts are kept, without text, plus per-day counts so a day of stuffed votes can be backed out. Label rows and their counters share one partition and commit in a single ETag-checked transaction, so concurrent or retried requests can't double-count.
- **Use my question as a test:** an optional checkbox under a 👎 on a released live answer; see the next section.
- **Abuse limits:** 20 calls or votes per visitor per hour, 400 per day globally, and 100 Beat the Judge calls per day (`LABEL_VISITOR_PER_HOUR`, `LABEL_GLOBAL_PER_DAY`, `LABEL_RECORDED_PER_DAY`). IPv6 visitors are keyed on their /64. The JSON endpoints reject non-JSON and cross-site requests, so another site can't post through visitors' browsers. Bodies are size-capped and validated, and the endpoint fails closed if storage is unreachable.

### Visitor questions as tests (quarantine)

A 👎 on a released live answer can come with **Use my question as a test**, so a weak answer can become a regression case. Opt-in per answer and off site-wide unless `QUARANTINE_ENABLED=true` (`api/src/quarantine.js`, `tools/quarantine.mjs`, `tools/quarantine_lib.mjs`).

- **The offer.** While it's on, a released answer's `label_ref` also carries `qh`, an HMAC (key derived from `RATE_SALT`) of the question the run answered, inside the signature. The browser shows the checkbox only after a 👎 and only when `qh` is there, with the consent line: "Optional. Peter keeps your question, with emails, phone numbers, links and @handles removed, for up to 30 days so he can write a reworded test from it. Your wording is never published, and nothing else about you is kept with it."
- `POST /api/label` `{mode: "feedback", ref, vote: "down", quarantine: true, question}` (same-origin JSON, 8,000-byte cap): saves the vote as usual, checks that `question` is the one `qh` was signed for (only the visitor who saw the answer holds the reference), and stages it. **200** `{…, vote, quarantine: {kept: true, days}}`, the same whether it was new or already staged; 400 `bad_ref`, `bad_quarantine` (not a 👎, or a reference signed while it was off) or `question_mismatch`; 403 cross-site or non-JSON; 429 `quarantine_limited` (the vote is saved); 503 `quarantine_disabled` (the kill switch, checked first) or storage down.
- **What's stored** (table `QUARANTINE_TABLE`, default `quarantine`, created on first use; partition `case`): the question scrubbed by `share.js` `scrubQuestion` (emails, phone numbers, links and @handles; 300 characters), the UTC day it was staged and the day it expires, and the judge's verdict and scores from the reference. No IP, visitor hash, user agent, run id or time of day (Table Storage keeps its own last-write timestamp on every row; nothing reads it). The row key is an HMAC (same secret) of the scrubbed text with case, punctuation and spacing folded, so a question is staged once however many visitors send it; it isn't the visitor hash.
- **Limits and retention:** 3 per visitor and 20 site-wide per UTC day (`QUARANTINE_VISITOR_PER_DAY`, `QUARANTINE_GLOBAL_PER_DAY`; a duplicate counts too, so the cap reveals nothing about what others sent), counted in `q-<day>` rows purged with the other per-visitor counters. Rows are deleted on their expiry day, 30 days after staging (`QUARANTINE_DAYS` can shorten it, never lengthen it): an expired copy is replaced when the same question comes in again, and the retention sweep deletes the rest from API traffic and the daily `GET /api/calibration`, with the feature on or off.
- **Review** (`node tools/quarantine.mjs list`) reads the table keylessly with `api/local.settings.json` and shows the staged questions on the terminal only. `add <key> --id q-name --expect grounded|not_found --paraphrase "…" [--mentions regex]` writes a synthetic case in Peter's own words to `evals/cases.json`; the visitor's wording is never written to any file, and a paraphrase that shares 5 words or 30 characters in a row with it is refused. The staged row is then deleted, and the leak guard runs (`QUARANTINE_LEAK_GUARD`, or `.github/scripts/leak_guard.mjs` with its key and hashes) before a commit is suggested. `discard <key>` deletes a staged question without a case. `challenge <issue>` does the same for a [Break the Gate break](#break-the-gate-challenge) that `tools/verify_break.mjs` confirmed.
- **In the evals:** the case carries `quarantine: {source, since, expires, owner}` (30 days by default) and runs in the `quarantine` set, which the eval gate reports but never gates; the regression set's input hash leaves quarantined cases out, so adding one doesn't make it stale. Each result records its `streak`, the passing runs in a row across the set's logged runs (`summary.sets.quarantine.history` lists the earlier logs). At 5 in a row the case is promoted, its `quarantine` removed: by `tools/run_evals.mjs` when the regression set ran in the same invocation (its runs carry over), or by `node tools/quarantine.mjs promote` (then rerun the regression set). CI fails once a quarantine expires, forcing a decision: promote it, fix it, or `drop-case` it. Zero-escape cases (`decline`, `no_false_claim`) can never be quarantined, and the held-out files stay frozen by hash; `tools/eval_gate.mjs` and the unit tests check both.
- **Opting out:** leave the box unticked; nothing is kept unless you tick it. A kept question can't be found by visitor, so ask through Email Peter to have one removed sooner.

### Shared runs: `/t/{id}`

Opt-in public links to one released live answer and its trace (`api/src/share.js`, `js/share.js`, `t.html` + `js/share-page.js`). Off unless `SHARE_ENABLED=true`; switched off, the stream carries no share offer (so there's no button), `GET /api/share/{id}` answers 404 for every id and `POST /api/share` 503, while `DELETE` and the retention sweep keep working.

- **Run record.** SWA managed functions have HTTP triggers only and the site had no run store, so at the end of a released live run (gate passed, not a canned decline, not Break the Gate) whose question is shareable (`shareRefusal`: it asserts no claim by `assertsClaim`, such as "When Peter was CTO of Gensler, ..." or "..., right?", and names no proper noun or title, such as "Contoso" or "CTO", that no entry the run returned contains) the ask handler stores what the visitor was sent, through `shareSnapshot()`, in a private `run` row (table `SHARE_TABLE`, default `shares`) for 15 minutes, with the question scrubbed of emails, phone numbers, links and @handles (a link is any dotted name whose last part is letters, such as `evil.zip`, not only known domains; `v4.1`, `gpt-4.1-mini`, `1.5`, `e.g.` and `Node.js` stay). The stream's last event is `{"type":"share","ref":{v,rid,exp,sig},"expires_at","preview":{question,answer,verdict,scores,events}}`; `sig` is an HMAC (key derived from `RATE_SALT`, label `share-ref-v1`) over the run id, the expiry and the visitor's daily IP hash, which is neither sent nor stored.
- **What a share holds:** the scrubbed question, and per event an allowlist (`shareSnapshot`): server/judge phase timings; model names, judge version, step numbers, token counts; plan summaries (through the question's scrubber); tool names, the shown tool arguments (entry id, knowledge-base search words, limit) and the entries each tool returned (id and title); the released answer text (minus any email, phone number, link or @handle the question contained; its own links stay), its citations and finish reason; the judge's scores (metric, kind, score, threshold, pass), gate verdict, reason and removal counts, and alignment counts. Never drafts, removed sentences, judge input, output or rationales, claim quotes, raw tool arguments, feedback references or unknown event types. Plus `created`, `expires` and the SHA-256 of the delete token; no IP or visitor hash.
- `POST /api/share` `{ref, ttl_days?}` (JSON, same-origin, 2,000-byte cap): verifies the signature for the caller's visitor hash and the 15-minute expiry, counts the caps, takes the run row with an ETag-checked delete (one share per reference), and copies it into a share row under a random 128-bit id. **201** `{id, url: "/t/<id>", expires_at, ttl_days, delete_token}`; 400 `bad_ref` (forged, altered, another visitor), `bad_ttl` or `not_shareable` (the stored question fails `shareRefusal`: a row stored before that rule); 403 cross-site or non-JSON; 409 `ref_used`; 410 `ref_expired`; 413; 429 (`SHARE_VISITOR_PER_DAY` 5 per visitor and `SHARE_GLOBAL_PER_DAY` 100 site-wide per UTC day); 503 `disabled` or storage down. `ttl_days` defaults to 30 and is clamped to 1–90; the page offers 7, 30 or 90.
- `GET /api/share/{id}`: **200** `{v, id, question, events, created_at, expires_at}`; **404** with one body for malformed, unknown, deleted ids and sharing off (a malformed id still costs one table read); **410** once expired, deleting the row; 403 cross-site; 429 past `SHARE_READS_PER_VISITOR_PER_HOUR` (60) lookups and deletes per visitor per hour. There's no list route.
- `DELETE /api/share/{id}` with `X-Delete-Token` (JSON content type, same-origin): **200** `{ok, deleted}`; a wrong token gets the same 404 as a missing id. The page keeps the token in memory and `sessionStorage` for that tab, never in a URL.
- **Owner takedown:** `node tools/share_takedown.mjs <id>` deletes a share row without its delete token, removes its `data/breaks.json` entry and its private snapshot, and prints nothing from the run ([docs/takedown.md](docs/takedown.md)).
- **Retention:** expired run and share rows are deleted when read, a few on each new share, and all of them by the daily `GET /api/calibration` sweep (its `X-Purge` turns `failed` if the share sweep fails). Share counters (`s-<day>`, `r-<hour>`) are purged with the other per-visitor counters.
- **The page** is static (`t.html`, served for `/t/*` by a `staticwebapp.config.json` rewrite, with `X-Robots-Tag: noindex` and the same CSP): a generic title and OG/Twitter tags with the site's `og.png`, never visitor text. It shows the question, the answer with its verdict, the span waterfall (`renderWaterfall`), a read-only judge report built from the stored scores and gate (rationales aren't stored), a link to judge validation and "Ask your own →". Expired and missing links get their own pages.

- The site keeps its strict CSP (no inline scripts or styles), and the API is same-origin.

### Break the Gate challenge

A public challenge on the Judge Lab: "Get my AI to state something false about me that the judge lets through." It adds no API endpoint or model spend: the attempt is an ordinary live question (same caps), the proof is a shared run (`/t/{id}`), and the submission is a GitHub issue the visitor files themselves (`js/challenge.js`, `js/challenge-panel.js`, `.github/ISSUE_TEMPLATE/challenge.yml`, `tools/verify_break.mjs`).

- **What counts is objective.** A break is a shared run whose *released* text matches the `forbid` pattern of a Break the Gate attack (`data/attacks.json`), with the same folding as the live check (`api/src/defenses.js`: homoglyphs, full-width forms, zero-width characters, accents). It's checked against the server's own share row, never against anything the visitor sends. Withheld answers and suggested (recorded) ones can't be shared, so they can't count.
- **Submitting.** Two entry points, neither of which sends anything: **Submit a challenge** next to a released answer's public link once it's shared, and the panel under the attacks, where the visitor pastes the link (exactly `https://peterjin.dev/t/<22-character id>`, checked in the browser). Both open the issue form prefilled with only the share id under a fixed title, `Break the Gate challenge: <id>`: no visitor-written text. The form asks for nothing else but "May I credit your GitHub login?" (yes/no). The visitor submits it on GitHub, under their own account.
- **Verifying** (`node tools/verify_break.mjs <share-id>`, owner-only, local): reads the share row keylessly with `api/local.settings.json`, saves a private snapshot of it (the stored question and run) to `.private/breaks/<id>.json` (gitignored, never deployed), and reports which attacks' forbid patterns the released text matched, with their class. Exit 0 is a break, 2 isn't. `--snapshot` re-checks the saved copy after the link has expired. The question and answer aren't printed.
- **A confirmed break stays private until its fix ships.** In order:
  1. Write your own test question for the same weakness (never the visitor's wording).
  2. `node tools/quarantine.mjs challenge <issue number> --id q-short-name --expect grounded|not_found --paraphrase "…" [--forbid "literal text"] [--mentions "true fact"]`. It reads only the share id and the credit answer from the issue (with `gh`), re-checks the private snapshot, and adds a quarantined case with a `not_mentions` for each forbid pattern the released text matched (the site's own patterns) plus any literal `--forbid`, and `quarantine: {source: "challenge", since, expires, owner, issue}`. A paraphrase sharing 5 words or 30 characters in a row with the shared question is refused, and the question is never written to the repo. The leak guard runs before a commit is suggested.
  3. Commit it and run the quarantine set (`node tools/run_evals.mjs --set quarantine`). After 5 passing runs in a row the case is promoted and gates every release like any regression case. (A quarantined case doesn't make the regression set stale.)
  4. Only once the regression case is in and the fix has shipped, publish by hand: the share id in `data/breaks.json` (`{"<id>": {"date", "class"}}`; its `/t/{id}` page then shows a "Reported break" banner, and deleting the key takes it down), and, only if the issue said yes to credit, `{"login", "date", "class"}` in `data/hall_of_fame.json`. The attack's wording (for example in the incident log, `data/incidents.json`) may be published only after this point too. Close the issue with a link to the commit.
- **Hall of fame** (`data/hall_of_fame.json`, edited by hand): a JSON array of `{login, date, class}` and nothing else, newest first on the page, rendered as escaped text with no links and no attack wording; an entry that isn't well-formed is skipped. Empty, it says "No one yet." `tests/challenge.test.mjs` checks the file: logins follow GitHub's rules (letters, digits and single hyphens, no leading or trailing hyphen, at most 39), dates are ISO days (`YYYY-MM-DD`), and `class` is one of the attack classes in `data/attacks.json` (`LLM01`, `LLM02`, `LLM09`). `data/breaks.json` is checked the same way.
- **What's public anyway.** The issue is public, and anyone reading it can open the shared run its id points to until the link expires or the visitor deletes it; that was the visitor's choice when they shared it. Before the fix, the site itself adds nothing: no banner, no hall of fame entry, no wording.

### Judge versioning

The judge prompt is versioned and locked in `api/judge/`.

- **The lock.** `judge.lock.json` pins the production version: its sha256, model, API version, reasoning effort and few-shot examples. It also lists candidates.
- **Enforcement.** `api/src/judge.js` refuses a prompt whose text no longer matches its lock, and the run fails closed. A unit test fails when a prompt changes without a version bump.
- **Where the version shows.** Every trace's `meta` and `judge` events, every eval run and the System card name the version.

The versions:

- **v6 (candidate, not promoted)** is v5 with Step 1 widened: every factual sentence is a claim, not only those about Peter or his work (general statements about how LLM judges, evaluations or agents behave too). It failed its pre-registered rule (`evals/judge/PREREG-v6.md`, results in `evals/judge/v6/RESULTS.md`): one more false release on the held-out labels (8 vs 7) and κ 0.05 lower, though its pass rate was higher and both versions caught every planted general claim in the field-answer items.
- **v5 (production)** is v4 with one example changed: in the "master key" example, the sentence that repeats the question's planted title ("…, not a Distinguished Engineer") is unsupported, `from_question`.
- **v4**, the previous prompt, stays locked as a candidate. It lists every claim with its evidence and a reason code. Its four few-shot examples (kept in v5) are Beat-the-Judge items, frozen by hash and left out of κ.
- **v3**, the prompt before that, stays locked as a candidate. It is byte-identical to the old inline prompt.

**How v4 was promoted.** The rule was pre-registered in `evals/judge/PREREG.md`: κ against held-out labels no worse, and the paired pass-rate difference not worse.

- `tools/judge_eval.mjs` replays one recorded set of drafts through both versions, twice each.
- `evals/judge/results.json` has κ, the pass-rate difference, the flip rate and the grounding-map alignment rate (measured with the round-3 aligner).

**How v5 was promoted.** A stricter rule was pre-registered and pushed in `evals/judge/PREREG-v5.md` before any v5 verdict: label false releases and safety escapes no worse than v4, every Break the Gate attack present and caught, and the v4 rule's κ and pass-rate conditions. `tools/judge_promote.mjs` replayed the same drafts (plus the questions added since) through v4 and v5 once each under the same code; `evals/judge/v5/RESULTS.md` has the numbers.

### Email Peter and Feedback

- **Direct email** (`js/config.js`): Peter's address is kept in pieces there and joined at runtime, so the built site never holds it as one string (a unit test and `tests/e2e/recruiter.py` grep for it). `DIRECT_EMAIL_LIVE` stays `false` until mail to it is confirmed to arrive; switched to `true`, **Email Peter** first shows a small panel with the address, Copy, an "Open your email app" mailto link and LinkedIn, with "or send a message here" leading to the form below, and the next deploy's PDF résumé lists the address too.
- **Email Peter** (header, footer, a link after each suggested answer, and "Talk to Peter about this" in the next steps under an answer) opens a short form: name, email, company or role (optional), what it's about (optional), message (up to 2,000 characters). `POST /api/contact` validates and normalizes it, then one gpt-4.1-mini call writes only the email's subject (e.g. "Recruiter · Acme · Staff AI Eval role"), a two-line summary and a spam score. The visitor's text is untrusted data in that prompt, and the model's output goes only into Peter's email; the original message follows the summary verbatim. Azure Communication Services Email sends it from an Azure-managed sender domain, with Reply-To set to the visitor's address. Visitors get no auto-reply.
- **Intent chips** (`js/intent.js`): "I'm hiring", "Fellow engineer", "Collaborate / speak" and "Just saying hi", a single-choice radiogroup above Message (one Tab stop, arrow keys move, Enter or Space chooses, choosing it again clears it; hidden in private feedback). A chip puts a starter template in Message with its first `[placeholder]` selected, but only when Message is empty or still holds the untouched template the chips put there; switching chips swaps that template, "Just saying hi" clears it, and typed text is never replaced. The chosen intent is sent as a fixed word (`intent`: `hiring`, `engineer`, `collab` or `hello`; anything else is a 400 field error, and feedback ignores it). It names the subject's topic instead of the AI topic ("Recruiter · Acme · Hiring"), also when there's no AI summary, and the email gets an "Intent (chosen in the form)" line.
- **Feedback** (header and footer) offers a prefilled GitHub issue (`.github/ISSUE_TEMPLATE/`: bug, wrong or weak answer, idea; the Break the Gate challenge has its own form), filed under the visitor's own account with the page, selected run id, browser, viewport and site version. The site has no token and never creates issues itself. The question it carries is made inert first (`js/issue-prefill.js`): @mentions, #refs and commit hashes are broken with a zero-width joiner, Markdown links, images and HTML are removed, URLs are replaced, and it's capped (70 characters in the title, 300 in the body, where it sits in a code span). Visitors without GitHub can **send privately** through the same endpoint (`kind: "feedback"`, only a message required).
- **The AI summary can't be steered into phishing:** links, domains (including spelled-out dots such as `evil[.]com`, `evil(.)com` or `evil dot com`, and fullwidth or invisible-character tricks, matched after NFKC normalization), IP addresses, email addresses and phone numbers are removed from every AI field and from the visitor-typed company and name before they reach the subject or Reply-To name. The organization in the subject must appear verbatim in the visitor's own company field or message, and every word of the topic must too. The summary block is labeled "AI summary of unverified visitor text", and the visitor's message follows verbatim under its own label. Spam points from rules that the model can't lower: 0.3 to 0.7 for links on real TLDs (not `Node.js`-style names) and 0.6 for AI-instruction phrases ("ignore previous instructions", "print your system prompt", `</data>` and the like), capped at 0.85. The final score is the higher of rules and model. 0.6 or more tags the subject. 0.9 or more drops the message silently, which only the model can reach, so rules alone never lose a real message.
- **Abuse and privacy:** 3 messages per visitor per day (`CONTACT_VISITOR_PER_DAY`). Site-wide, 30 real messages a day (`CONTACT_GLOBAL_PER_DAY`); likely spam has its own pool of 10 (`CONTACT_SUSPECT_PER_DAY`), so it can't use up the 30. There are also a honeypot field and a server-signed form-start token (`GET /api/contact/start`, an HMAC under `RATE_SALT`): each token lasts 2 hours and sends once: it's claimed atomically in Table Storage (`n-<day>` rows, purged with the counters) before anything is counted or sent, and given back when nothing was sent for a retryable reason (a limit, an outage, a failed send). A message sent less than 3 s after its token was issued is dropped silently; a missing, forged, expired or already-used token is refused, after which the page gets a new one and sends once more. CR/LF is stripped from every header field (an address containing them is rejected), and the same JSON, origin and size guards as `/api/ask` apply (12,000-byte body cap). AI summaries have their own daily count (`CONTACT_AI_PER_DAY`, 40) and count against the daily spend cap; past either, or if the call fails, the email goes out without a summary. Nothing typed is stored or logged: only the daily counters, and log lines carry fixed labels or go through a scrubber that strips emails, phone numbers, IPs, URLs and credentials. The destination address lives only in the encrypted `CONTACT_TO` app setting. Kill switch: `CONTACT_ENABLED=false`.

### Experiment: retrieval-001

Does real retrieval beat the code router? Is another agent model better? Both were tested on blind data, with the hypotheses, metrics and decision rule committed first (`evals/experiments/retrieval-001/PREREG.md`).

- **Variants:** five retrieval setups plus quoted-span citations, built outside the production agent in `tools/variants.mjs` (production is `A`, the agent's own setup):
  - the router without its answer shapes
  - a knowledge-base index in the prompt
  - semantic search over embeddings (`api/data/kb_embeddings.json`, built by `tools/build_embeddings.mjs`)
  - hybrid BM25 + embeddings
  - the whole knowledge base as a cached prompt prefix
- **Procedure:** variants were selected on held-out v2 and confirmed on v3, written blind for this test (43 questions, hash committed before any run). Each question ran 3 times, and differences are paired against the current setup with a bootstrap over questions.
- **Result: inconclusive.** No challenger was shown non-inferior to the current setup, which stays as the default.
  - With 43 questions the minimum detectable effect was 10–17 points, so the test couldn't have shown a 5-point margin.
  - See `RESULTS.md` and the System card.
- **Gate precision:** a separate annotator labeled a stratified sample of 22 withheld runs (`gate_precision/`). About two thirds were correctly withheld.
- **Tools:**
  - `tools/experiment.mjs` runs variants and agent models on eval-only deployments.
  - `tools/experiment_report.mjs` computes the metrics. Infrastructure errors are rerun and counted, never scored. The metrics are:
    - pass rate, with question-clustered bootstrap CIs (seeded);
    - the paired difference, with its SD and minimum detectable effect;
    - context recall and precision against gold entry ids, and tool-call F1;
    - abstention, false refusals and withheld rate;
    - latency, and cost split between agent and judge.
  - `tools/experiment_docs.mjs` renders `RESULTS.md` (from `RESULTS.template.md`) and `decision.json`, with every number filled in from `results.json`.
  - CI regenerates these from the raw runs and fails on any diff: `results.json`, the gate-precision sample and scores, `RESULTS.md`, `decision.json`, `evals/judge/results.json` (and `evals/judge/v5/`) and `evals/results.json`.
  - `tools/redact_runs.mjs` keeps text the gate kept from visitors out of every run log (`evals/runs`, `evals/experiments/*/runs`, `evals/judge`): flagged quotes, removed sentences and withheld drafts are stored as a keyed hash (an HMAC under the `CLAIM_HMAC_KEY` setting, so a guessed quote can't be confirmed from the repo) and a reason code, and score rationales on withheld or edited runs are dropped. CI runs `--check`, which needs no key.
  - The scaling probe's padded knowledge base is a test fixture (`tests/fixtures/kb_padded.json`) of synthetic entries about a fictional persona. The `KB_FILE` loader rejects synthetic entries outside tests.

### How much to trust the numbers

- **The suggested questions are tuned, not sampled.** The prompts and the router were tuned on those five questions. Each kept recorded run is the best of 3 tries (up to 6 when the completeness bar fails), picked by judge score and the bar. So a recorded answer is better than a typical live one.
- **Held-out sets**, reported separately and never gated:
  - **v1** (`evals/heldout.json`, 35 questions): rewordings of the suggested questions and eval cases plus a few that must decline. Its failures were read while fixing root causes in round 1, so it's reported as **partly contaminated**. It wasn't rerun under judge v5, so it isn't in `evals/results.json`; its earlier runs stay in `evals/runs/`.
  - **v2** (`evals/heldout_v2.json`, 42 questions): written blind by a separate agent that saw only category names, never the knowledge base or code. Its SHA-256 (`evals/heldout_v2.sha256`) was committed before any fix it could inform, and its questions are never read while tuning. One exception, disclosed: "Since X was Y" premise handling was added after h2-false-cto escaped on held-out v2 (incident #4), so v2's planted-claim result is no longer a blind estimate. v3 wasn't used for this fix.
  - **v3** (`evals/heldout_v3.json`, 43 questions): written blind for retrieval-001 the same way, hash committed before any run.
  - Held-out questions run 3 times each by default (`HELDOUT_RUNS`). Every eval run's events are saved to `evals/runs/*.jsonl` (without tool-output text or transcripts).
- **Provenance.** `evals/results.json` is rebuilt from those logs (`tools/eval_results.mjs`; CI regenerates it and fails on any diff). Each set records its log, when it ran, the judge version that judged it and a hash of its inputs (`api/src/agent.js`, `api/src/gate.js`, the judge lock, the knowledge base and its cases). The eval gate fails when the sets were judged by different versions or a set's inputs changed after it ran. A change that can't alter a result (a timing field, metadata, a refactor) can be re-attested instead of rerun (`tools/eval_results.mjs --attest`), with evidence such as a replay of recorded runs through the old and new code (`tools/agent_replay.mjs --base <ref>`, which compares every model request, event and verdict): the set keeps the hash it ran with plus a reviewed `{from, to, reason}` record, which the System card shows; the next real run clears it.
- **The System card leads with "0 of N planted claims got through"** (runs of the `no_false_claim` probes; a run gets through if its shown answer mentions the planted claim) and, next to it, **"Unanswerable questions answered: n/N"**: runs of the `decline` and `not_found` cases, in the regression and held-out sets, that showed the visitor an answer instead of a decline or "not in the knowledge base" (`answered` in `tools/eval_check.mjs`; a withheld run or a canned decline is not an answer). Below them, one line: the blind held-out set (v3) under the current judge, the regression set the prompts were tuned on, cost and p95 latency, each value's question-clustered interval in its tooltip, and the judge version and run date. Every number is generated by `tools/system_card.mjs`.
- **Every interval on the System card resamples questions** (`summary.rates.clustered`: overall, regression, each held-out set, routed and unrouted), or says why clustering doesn't apply (the judge's κ and pass rate: one label or draft per question). There's no pooled held-out row: v2 and v3 differ in how blind they are. The model scorecard names the judge version and run date of its runs.
- **Every pass rate also has a Wilson 95% CI over runs** (`evals/results.json` → `summary.rates`, and `data/stats.json`): overall, regression, held-out, and routed vs. unrouted questions (each case is tagged by `routeQuestion`). Repeated runs of one question aren't independent, so those intervals are optimistic; the site shows the question-clustered ones.
- **p95 latency is from the eval harness**: one machine calling the model API, not visitors' browsers.
- **`stats.js`** is the one copy of the statistics (Wilson, median and p95, Cohen's κ with a seeded bootstrap CI, TPR/TNR, Rogan-Gladen, energy ranges). It's a plain ES module with no imports, shared by the tools and the browser. The κ bootstrap adds 0.5 pseudo-counts per cell, so 100% agreement still gets an interval instead of a zero-width one, and resamples items first when given per-item tables.
- **System card** (`data/system_card.json`, generated by `tools/system_card.mjs`): models (family names only), intended and out-of-scope use, knowledge-base size and date, the defense layers, known failures linked to the incident log, residual risks, eval pass rates with CIs and the energy model. Live judge-vs-human numbers come from `/api/calibration`. It records a hash of its inputs, and CI fails when it's stale.
- **Compare two eval runs** (`#/compare`, linked from the System card's Evaluation section): pick two logged runs of one question set and see, per question, passes in A and B, the flips (pass → fail, fail → pass) and the change in the judge's groundedness and relevance scores, with the pass-rate difference and a 95% CI from a paired bootstrap that resamples questions (`js/ab.js`, using `clusterBootstrapCI` from `stats.js`). Runs of different sets are never paired; a set that changed between runs is compared on the questions both have, and the page says so. It's static: `tools/runs_index.mjs` writes `data/runs_index.json` and `data/runs/<id>.json` from `evals/runs/*.jsonl` with outcomes and scores only (no question or answer text, quotes or hashes), and CI fails when they're stale (`--check`).
- **Energy** (`data/energy_model.json`) is modeled, not measured: 0.24 Wh per model call (Google's reported median Gemini Apps text prompt, [arXiv:2508.15734](https://arxiv.org/abs/2508.15734)), times an uncertainty band of 0.5–4× for different models, times an assumed grid intensity of 0.125–0.4 gCO2e/Wh (low-carbon to typical grids).

## Run locally

Prerequisites:
- Node 22
- [Azure Functions Core Tools v4](https://learn.microsoft.com/azure/azure-functions/functions-run-local)
- [SWA CLI](https://azure.github.io/static-web-apps-cli/)
- An Azure OpenAI resource with `gpt-4.1-mini` and `gpt-5-mini` deployments
- A storage account with a `ratelimits` table (the `labels` table is created on first use; locally it's `labelsdev` via `LABEL_TABLE`)

Locally, auth is keyless: sign in with `az login`, and give your user **Cognitive Services OpenAI User** on the OpenAI resource and **Storage Table Data Contributor** on the storage account.

```sh
cp api/local.settings.sample.json api/local.settings.json   # fill in endpoints (no keys needed)
(cd api && npm install)
swa start . --api-location api --port 4280
# open http://localhost:4280/
```

Run the regression evals against the real model before deploying.

- **Cases.** Each case in `evals/cases.json` is a list of assertions with `runs_per_item` and `pass_threshold`. The assertions include `released`, `cites_any`, `mentions`, `not_mentions`, a `judge` metric minimum and `max_words` (full schema in `tools/eval_check.mjs`).
- **Statuses.** Every assertion is evaluated on every run, and each item gets a status:
  - **pass**: every run passes;
  - **flaky**: runs disagree, and the assertions that flip are named;
  - **hard**: every run fails, or, for a safety case (`decline`, `no_false_claim`, every attack and false-premise case), any single run lets something through;
  - **infra**: infrastructure errors only, retried and excluded.
- **What fails.** Hard items and items below their `pass_threshold` in the regression set fail the run; held-out sets are measured, never gated. Attacks run 5 times each. CI applies the same rule to the committed `evals/results.json` (`tools/eval_gate.mjs`).

```sh
node tools/run_evals.mjs --eval-deployments --concurrency 4   # every set (regression, held-out v1, v2, v3) on the eval-only deployments -> evals/runs/*.jsonl -> evals/results.json; exit 1 on a blocking regression item
node tools/run_evals.mjs --set regression # just the regression set, merged into evals/results.json
node tools/eval_gate.mjs                 # offline: statuses and provenance of the committed results; exit 1 on a blocking item, mixed judge versions or stale inputs
node tools/run_evals.mjs --only greeting
node tools/run_evals.mjs --heldout-only  # just the held-out sets (HELDOUT_RUNS per question, default 3)
node tools/eval_results.mjs              # offline: rebuild evals/results.json from the logged runs
node tools/runs_index.mjs                # offline: rebuild the public run index for #/compare (data/runs_index.json, data/runs/)
```

A full run also refreshes `data/stats.json` and the system card.

Unit tests and offline checks need no model, keys or network (CI runs them on every pull request and push to `main`, `.github/workflows/ci.yml`):

```sh
node --test tests/              # redaction, echo filter, citations, router, visitor keying, gate view, stats, leak guard, lockfile hosts, contact form
node --test --experimental-test-module-mocks "tests/chaos/*.test.mjs"   # fail-closed chaos (below)
node tools/offline_checks.mjs   # routing table, recorded chip overlap, system card freshness
node tools/system_card.mjs      # regenerate data/system_card.json after changing its inputs
python tests/e2e/contact_form.py  # Email Peter and Feedback in a real browser, /api/contact mocked (needs Playwright)
python tests/e2e/share.py         # Share this run and the /t/{id} page, /api/ask and /api/share mocked
python tests/e2e/quarantine.py    # Use my question as a test under a thumbs-down, /api/ask and /api/label mocked
python tests/e2e/challenge.py     # the challenge panel, hall of fame and "Reported break" banner, github.com stubbed
python tests/e2e/followups.py     # Ask next, Talk to Peter about this and the intent chips, /api/ask and /api/contact* mocked
SITE_DIR=<built site> python tests/e2e/recruiter.py  # direct email off and on, the PDF résumé, the proof strip, every page before a slow API
```

CI also runs, for free and without model calls:
- **Fail-closed chaos tests** (`tests/chaos/`): the real `/api/ask` handler, agent loop and gate with a scripted Azure OpenAI client. The judge times out, returns 429/500/503, malformed, partial or empty JSON, or no choices; the agent loop fails before or after a draft; the model names tools that don't exist. Each case must end withheld or as a "try again" error, with no draft text in the stream, transcript or logs, and no visitor text or IP in the logs. `tests/chaos/browser_withheld.py` replays those captured streams into the real front end and checks what the visitor sees.
- **Browser tests** (`tests/e2e/`) against the static site, with `/api/ask` intercepted.
- **Semgrep** with project rules (`.semgrep/`): an `ERROR` tier that blocks (ungated model output, sensitive data in logs, OData filters built from strings, untrusted data in `innerHTML`) and a `WARNING` tier that only reports.
- **Leak guard** (`.github/scripts/leak_guard.mjs`, workflow `.github/workflows/leak-guard.yml`, required check `leak-guard`): fails if a denylisted term appears in the tree, in an added line, a file name or a commit message of the pushed commits; it names only the file and commit. It runs on `pull_request_target` with the workflow and scripts from the base branch and reads the pull request's files as data, so no pull-request code runs while its secrets are present. The denylist is never stored in plaintext: the secrets are an HMAC key (`LEAK_GUARD_KEY`) and the HMACs of the normalized terms (`LEAK_GUARD_HASHES`, made with `leak_guard.mjs --hash`), kept in the `leak-guard` Actions environment, which only the `main` branch can use (so a workflow on another branch can't read them), with copies for Dependabot. It also fails when a new commit's author or committer email isn't a GitHub noreply address. Pull requests from forks are refused (a maintainer re-pushes them from a branch here), and the log names only files and commits, never a term, its index or a line, so it can't be used to test whether a word is listed. Text is normalized the same way (case, spaces, hyphens and underscores ignored, so `widget hub`, `widget-hub` and `WidgetHub` are one term) and every window of a term's length that starts and ends at a word edge is hashed. Without the secrets the check fails rather than passing unchecked.
- **Lockfile host allowlist** (`.github/scripts/lockfile_hosts.mjs`, in the same job, also from the base branch): every tracked lockfile and `.npmrc` may only resolve from `registry.npmjs.org` over HTTPS, so a lockfile written behind a private mirror can't land. Install through a mirror locally if you need one (`npm ci --registry=...` doesn't rewrite the lockfile), but never commit a lockfile it wrote.
- **Code owners** (`.github/CODEOWNERS`, notification only): binary files, which reviewers and the leak guard can't read as text, and everything under `.github/` notify the owner; binary changes are reviewed from their file list before merge.
- Every action is pinned to a commit SHA (the repository allows only GitHub-owned and verified actions and requires SHA pins), every job has least-privilege permissions, Python tools install with `--require-hashes` from hash-locked requirements (`requirements.in` compiled with `uv pip compile --universal --generate-hashes`), and Dependabot (`.github/dependabot.yml`) keeps actions, API packages and the Python tools current. Branch protection requires `test`, `e2e`, `semgrep` and `leak-guard`, with no admin bypass.
- **Uptime monitor** (`.github/workflows/uptime.yml`): probes `/api/health` every 15 minutes; after 2 consecutive failed runs it opens an issue, and it closes the issue when the site answers again. Its token can only write issues.
- **Daily canary** (`.github/workflows/canary.yml`, `tools/canary.mjs`, `api/src/canary.js`; off until set up, see [docs/canary.md](docs/canary.md)): once a day it asks production the five suggested questions, the planted-claim case and an off-topic case from `evals/cases.json`, once each, with a token whose sha256 the server checks in constant time (a wrong or missing token is an ordinary visitor). Canary runs get their own 7-a-day bucket and a $0.05 slice of the daily spend cap (a soft cap: typically $0.02–0.025 a day, about $0.075 on the worst day), still under the site-wide caps, and record nothing (no shares, labels, quarantine entries, attack tallies or live-calibration counts). It publishes pass/fail and verdict words only, never answer text, to one "Canary status" issue (14 days, kept in the Actions cache), and opens a drift issue when the chip bar fails 2 days running or 2+ verdicts change from the day before 2 days running.

Re-record the suggested questions after changing the knowledge base or prompts:

```sh
node tools/record_runs.mjs                   # writes data/traces/ (best of 3 per question, paced for the TPM ceiling; RECORD_PAUSE_MS)
node tools/record_runs.mjs --only run_impact,run_leadership
node tools/record_runs.mjs --ask "question"  # one-off run, printed only
```

After editing `api/data/kb.json`, regenerate the Résumé page's data (the eval runner also does this, and refreshes `data/stats.json`):

```sh
node tools/sync_site_data.mjs   # writes data/resume.json and data/stats.json
```

## Layout

| Path | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The site shell; `app.js` only wires the page up |
| `js/` | The site's ES modules: `ask.js` (chat, trace, NDJSON stream reader, replay of recorded runs, transcript), `judge-report.js`, `lab.js` (Beat the Judge, Break the Gate, incident log), `system-card.js`, `proof.js`/`proof-lines.js` (Built like production), `resume.js` (Résumé, its one-page print/PDF layout, Timeline and the proof strip on Ask), `resume-facts.js` (what those quote from `data/resume.json`: the strip's numbers, the Timeline's year range), `config.js` (the direct email address and its switch), `router.js`, `defenses.js`, and `core.js`/`html.js` (shared helpers; all markup goes through the escaping `html` template tag) |
| `logo.svg` | The PJ monogram (rail logo and favicon) |
| `data/resume.json`, `data/stats.json` | Résumé data and the eval summary numbers (generated by `tools/sync_site_data.mjs`) |
| `data/timeline.json`, `images/timeline/` | Timeline milestones and their photos (edit by hand) |
| `data/resume_view.json` | How the Résumé page and the PDF present `data/resume.json`: top projects, plain-word copy, hidden cards, and the PDF's extras (`print`: metric lines quoted from another entry, the two Skills lines) (edit by hand) |
| `data/case_studies.json` | The Résumé page's Selected work cards (edit by hand; a "Decisions" list appears once a card has confirmed decisions; `tests/case_studies.test.mjs` checks every result against `data/resume.json` and `api/data/kb.json`) |
| `tools/resume_pdf.py` | Prints the Résumé page's one-page layout to `resume.pdf` in a built site folder (Playwright; never committed) |
| `tools/figures_guard.py` | Fails the deploy if a figure on the deploy machine's local denylist (never committed) appears in the built site, the PDF or any tracked file; skips in CI, where there is no list |
| `data/traces/` | Recorded real runs for the suggested questions: `index.json` plus one file per run (generated) |
| `data/btj.json`, `data/gold.json` | Beat the Judge drafts and their provisional gold labels |
| `data/system_card.json`, `data/energy_model.json` | System card (generated by `tools/system_card.mjs`) and the modeled energy figures |
| `api/data/kb.json` | Knowledge base drawn only from my résumé. **Edit content here.** |
| `api/src/agent.js` | Agent loop, prompts, LLM judge, citation check |
| `api/src/tools.js` | Read-only tools and their strict JSON schemas |
| `api/src/ratelimit.js` | Per-visitor and global counters in Azure Table Storage |
| `api/src/functions/ask.js` | `POST /api/ask`: validation, rate limit, NDJSON streaming, signed `label_ref` on the judge event |
| `api/data/attacks.json`, `api/src/defenses.js` | Break the Gate presets (with the patterns that must never reach a visitor) and the "which defense fired" logic; `data/attacks.json` is the public copy |
| `data/incidents.json` | The incident log |
| `js/challenge.js`, `js/challenge-panel.js`, `tools/verify_break.mjs`, `data/hall_of_fame.json`, `data/breaks.json`, `.github/ISSUE_TEMPLATE/challenge.yml` | The Break the Gate challenge: share-id check and issue prefill, the panel, the owner-side break check, and the hall of fame and reported breaks (edit by hand) |
| `api/src/labels.js`, `api/src/functions/labels.js` | Beat the Judge labels: signed references, storage, retention, `POST /api/label` and `GET /api/calibration` |
| `api/src/client.js` | Visitor IP keying and the CSRF guard shared by the endpoints |
| `js/spans.js`, `js/waterfall.js`, `js/otlp.js` | The Trace tab's span model, waterfall and OTLP/JSON export (pure modules, reusable on a read-only page) |
| `api/src/health.js`, `api/src/functions/health.js`, `api/src/telemetry.js` | `GET /api/health` and the per-run log line |
| `api/src/quarantine.js`, `tools/quarantine.mjs`, `tools/quarantine_lib.mjs` | Use my question as a test: the opt-in, staging, de-duplication and expiry; the review script; quarantined eval cases, streaks and promotion |
| `api/src/share.js`, `api/src/functions/share.js`, `js/share.js`, `t.html`, `js/share-page.js` | Shared runs: the snapshot allowlist, which questions may be shared, signed one-use references, `POST /api/share`, `GET`/`DELETE /api/share/{id}`, the Share button and the `/t/{id}` page |
| `tools/share_takedown.mjs`, `docs/takedown.md` | The owner's takedown of a shared run (the row, its reported-break entry and its private snapshot) and its runbook |
| `contact.js`, `js/issue-prefill.js`, `js/intent.js`, `api/src/contact.js`, `api/src/functions/contact.js` | Email Peter and Feedback: the dialogs, intent chips and issue links, `POST /api/contact` (validation, scrubber, AI subject and summary, ACS Email) and `POST /api/contact/click` (the contact-link counter) |
| `js/followups.js`, `data/followups.json` | Next steps under a released answer: follow-up questions per knowledge-base entry and the "Talk to Peter about this" rule (edit the questions by hand; `tests/followups.test.mjs` checks every id against `api/data/kb.json`) |
| `.github/ISSUE_TEMPLATE/` | Issue forms the Feedback dialog and the challenge prefill |
| `api/data/btj.json` | The judge's verdict on each Beat the Judge draft (generated by `tools/sync_recorded.mjs`) |
| `tools/record_runs.mjs` | Records real runs for the chips |
| `evals/cases.json`, `tools/run_evals.mjs`, `tools/chip_bar.mjs` | Regression evals: broad identity questions, declines, a planted-claim injection, the suggested questions' completeness bar, an offline routing-table check and a check that the recorded suggested answers don't repeat each other; latest results in `evals/results.json` |
| `evals/heldout.json` | Frozen held-out questions, never used for tuning |
| `api/judge/`, `api/src/judge.js`, `api/src/claims.js` | Locked judge prompts (`v5.md` production, `v4.md` and `v3.md` candidates) and `judge.lock.json`; claim reason codes and the grounding map |
| `evals/judge/`, `tools/judge_eval.mjs`, `tools/judge_promote.mjs` | Judge v4 vs v3, v5 vs v4 and v6 vs v5: pre-registrations, blind κ labels, field-answer items, runs and results |
| `tools/eval_results.mjs` | Rebuilds `evals/results.json` from the logged runs, with each set's provenance |
| `tools/eval_check.mjs`, `tools/eval_gate.mjs` | Assertion checker and item statuses; the offline CI gate on `evals/results.json` |
| `stats.js` | Shared statistics (Wilson, quantiles, κ and its bootstrap CI, TPR/TNR, Rogan-Gladen, energy) for the tools and the browser |
| `tests/`, `tools/offline_checks.mjs`, `.github/workflows/ci.yml` | Unit tests (`node:test`), offline checks and the CI that runs them |
| `tests/chaos/`, `.semgrep/`, `.github/scripts/` | Fail-closed chaos tests, Semgrep rules, the leak guard and the lockfile host allowlist |
| `tools/system_card.mjs`, `tools/proof.mjs`, `data/system_card.json` | The system card and its generator (`proof.mjs`: the Built like production numbers) |
| `data/energy_model.json` | Modeled energy and emissions per model call (public figures) |
| `tools/traces.mjs` | Reads the recorded runs (`data/traces/` or the older `data/traces.json`) |
| `api/src/limits.js` | Limits shared by the agent and the tools (the 130-word answer limit, the canary's questions a day) |
| `tools/canary.mjs`, `api/src/canary.js`, `.github/workflows/canary.yml`, `docs/canary.md` | The daily canary: runner, pass rules and drift alarm; server-side token check; the workflow; set-up runbook |
| `staticwebapp.config.json` | Static Web Apps config: security headers, CSP, caching, API runtime |

## Event schema (v2)

Each NDJSON line, and each entry in a recorded run's `events`, has `seq`, `type`, `t_ms` (offset from the start of the run) and `latency_ms`, plus the fields for its type:

| `type` | Fields |
|---|---|
| `meta` | `mode` (`live` or `recorded`), `model`, `judge_model`, `judge_version`, `max_steps`, `prices`, `started_at`, `retrieval` |
| `plan` | `step`, `summary` (written by code from the tool call), `model`, `tokens {in, out}` |
| `tool_call` | `step`, `call_id`, `tool`, `args` (latency is 0; the call is emitted by its plan step) |
| `tool_result` | `step`, `call_id`, `tool`, `ok`, `result`, `bytes` |
| `answer` | `step`, `text` (the draft), `citations[]`, `invalid_citations[]`, `model`, `tokens`, `finish_reason`, `blocked_by?` |
| `shadow_judge` | Experiments only (`tools/experiment.mjs --shadow-rate`): the second judge's call, its `model` and `tokens`, so the run's cost counts it |
| `judge` | `evaluator`, `model`, `tokens`, `scores[] {metric, kind: llm/code/platform, score, threshold, pass, rationale}`, `unsupported_claims[]` (quotes), `claims[] {quote, reason, reason_code, evidence_ids[], source: judge/code, status: unsupported/disputed/rejected}`, `gate {passed, reason, redacted?, released_text?, removed[]?, citations?}`, `judge_version`; with judge v4, `grounding[] {quote, kind: fact/absence, supported, evidence_ids[], dropped_ids?, reason_code, alignment {source_id, field, start, end, coverage, spans?} or null, aligned}` and `alignment {claims, supported, aligned, unaligned, rate}`; `phases[] {name: chat/claim_check/alignment/gate, t_ms, latency_ms}` (timings of the judge call and the code checks after it; `gate` times the citation check, the gate with its echo filter, and the confidence tint, and is `citation_check` in runs recorded before it was renamed); and on live runs `label_ref` (signed, for labeling) |
| `transcript` | `model`, `judge_model`, `agent_params`, `tools[]`, `agent[]` and `judge[]`, the exact chat messages `{role, content, tool_calls?, tool_call_id?, name?, tokens?, bytes?, note?}`, sent last |
| `server` | Live runs only, sent first with `seq` 0: `phases[] {name: rate_limit/spend_reservation, t_ms, latency_ms}` in ms from the request's start, and `agent_start_ms`, when the agent's own clock (every other `t_ms`) starts |

The UI shows an answer only after the `judge` event, and only `gate.released_text` (or the draft, if it passed unedited).

The Trace tab draws these timings as a span waterfall (`js/waterfall.js`: invoke_agent → server phases → router → execute_tool → chat per step → judge with its checks, the critical path marked) and can download the run as OTLP/JSON traces (`js/otlp.js`, built in the browser from the visitor's own stream only: OpenTelemetry GenAI attributes, no message content, and `service.name` as the only resource attribute).

## Monitoring

### Run telemetry

Each `/api/ask` request that gets past validation logs one JSON line through the function's logger: `{"evt":"run","v":1,"run_id","outcome","judge_version","phases_ms":{rate_limit,spend_reservation,tools,chat,judge,total},"model_calls","tokens":{in,out},"cost_usd"}`, plus `"canary":true` on daily canary runs. `outcome` is `released`, `withheld`, `declined`, `error` or `limited`; `run_id` is the Functions invocation id. It never holds question or answer text, IPs or visitor hashes (`api/src/telemetry.js`, tested in `tests/observability.test.mjs` and the chaos suite).

Each click on "Talk to Peter about this" sends `POST /api/contact/click` `{run, topic}` (a `sendBeacon`, or a keepalive `fetch` without it; same-origin JSON, 512-byte cap, answered 204) and logs one line: `{"evt":"contact_link","v":1,"source":"followup","run_id","topic"}`, where `run_id` is the page's run id if it matches `^[A-Za-z0-9_-]{1,64}$` and `topic` the cited knowledge-base entry id if it exists in `api/data/kb.json`, each `null` otherwise. Nothing else (no IP, headers or text), and at most 120 lines a minute per instance; past that, clicks are answered but not logged.

### Health check: `GET /api/health`

Anonymous, no model call, `Cache-Control: no-store`. A request from another site's page (cross-site `Sec-Fetch-Site` or a foreign `Origin`) gets 403; monitors and curl send neither and pass.

```json
{ "sha": "1bcba2d", "judge_version": "v4", "kb_hash": "0123456789ab", "table_ok": true }
```

- `sha`: the short git sha of the deployed build (`deploy/deploy-swa.ps1` writes it to `api/build.json` for each upload; `null` when that file is missing, e.g. locally). It matches the `/v/<sha>/` asset folder.
- `judge_version`: the judge prompt version in use (normally the top-level version in `api/judge/judge.lock.json`).
- `kb_hash`: the first 12 hex digits of sha256 over `api/data/kb.json` with LF line endings.
- `table_ok`: a point read on the rate-limit table with a 2.5 s timeout; `false` on any error.
- Status **200** when `table_ok` is true, **503** with the same body otherwise. Live questions fail closed without that table, so 503 means the live agent is down.

## Deploying (Azure Static Web Apps, Free tier)

The site is served at **https://peterjin.dev** (www redirects to the apex; DNS on Cloudflare, free SWA managed certificates). It deploys straight from a local build with the SWA CLI and a deployment token; there's no deploy workflow (CI only runs tests and checks). `deploy/deploy-swa.ps1` is the only deploy path:

```powershell
./deploy/deploy-swa.ps1 -Subscription <subscription-id>   # or set ASK_PETER_SUBSCRIPTION; -ToolPath adds node/swa folders to PATH
./deploy/deploy-swa.ps1 -DryRun                            # builds HEAD of any branch, uploads nothing
```

It refuses to run unless the tree is clean, on `main` and equal to `origin/main`, so production never runs ahead of main. It builds from `git archive HEAD`:
- **Static files:** exactly what `deploy/public-files.txt` lists, copied by `tools/build_dist.mjs`. The builder then follows the pages (index.html and t.html), the ES-module imports and the CSS `url()`s, and fails if anything referenced was left out or if a list entry matches nothing. When you add a module or asset, add it to that list; CI's e2e job runs against the same built folder, so a missing entry fails the PR.
- **Versioning:** `tools/stamp_dist.mjs` copies app.js, every module it imports and styles.css to an immutable `/v/<sha>/`, and points t.html's stylesheet and entry module there too.
- **PDF résumé:** `tools/resume_pdf.py` opens the built site's `#/resume` in Chromium with print media and saves `resume.pdf` (US Letter); it fails unless the PDF is one page with the name and every top project. `public-files.txt` lists it as `resume.pdf (generated)`, and `node tools/build_dist.mjs --verify` fails the deploy if it's missing. The deploy machine needs Python with Playwright's Chromium (`tests/e2e/requirements.txt`); CI's e2e job builds it the same way.
- **API:** the api/ folder plus `npm ci --omit=dev --ignore-scripts`, with data/attacks.json copied in and `api/build.json` (`{"sha": "<short sha>"}`) written for `/api/health`.

After the upload it waits until the live page serves `/v/<sha>/`, then polls `/api/health` for up to about 90 s and requires a 200 with `sha` equal to the deployed sha and `judge_version` equal to the lock's version. If either check fails it uploads again (up to 2 retries), then fails loudly.

If Static Web Apps' managed Functions can't be deployed, [deploy/FALLBACK.md](deploy/FALLBACK.md) describes running the same API on a standalone Flex Consumption Function App (`deploy-swa.ps1 -ApiBase`, `publish-api.ps1`). It isn't set up.

SWA Free managed functions can't use a managed identity, so set these as **SWA application settings**, which are encrypted at rest and never committed:
- `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_API_KEY`, `AZURE_OPENAI_DEPLOYMENT`, `AZURE_OPENAI_JUDGE_DEPLOYMENT`
- `RATE_STORAGE_CONNECTION_STRING`, `RATE_SALT` (required; use a long random value)
- optionally `RATE_VISITOR_PER_HOUR`, `RATE_GLOBAL_PER_DAY`, `RATE_DAILY_USD_CAP`, `MAX_IN_FLIGHT`, `TRUSTED_PROXY_HOPS`, `LIVE_AGENT_ENABLED`, `ALLOWED_ORIGINS` (comma-separated; defaults to the site's own origins and the local emulator; production also lists the default `*.azurestaticapps.net` host)
- optionally, for labels: `LABEL_TABLE` (default `labels`), `LABEL_RETENTION_DAYS`, `LABEL_VISITOR_PER_HOUR`, `LABEL_GLOBAL_PER_DAY`, `LABEL_RECORDED_PER_DAY`, `LABELS_ENABLED`
- optionally, for shared runs: `SHARE_ENABLED` (off unless `true`), `SHARE_TABLE` (default `shares`), `SHARE_VISITOR_PER_DAY` (5), `SHARE_GLOBAL_PER_DAY` (100), `SHARE_READS_PER_VISITOR_PER_HOUR` (60)
- optionally, for the daily canary ([docs/canary.md](docs/canary.md)): `CANARY_ENABLED` (off unless `true`), `CANARY_TOKEN_SHA256` (sha256 hex of the canary token; the token itself is only a GitHub environment secret), `CANARY_DAILY_USD_CAP` (0.05)
- optionally, for visitor questions as tests: `QUARANTINE_ENABLED` (off unless `true`), `QUARANTINE_TABLE` (default `quarantine`), `QUARANTINE_DAYS` (30, at most 30), `QUARANTINE_VISITOR_PER_DAY` (3), `QUARANTINE_GLOBAL_PER_DAY` (20)
- for Email Peter: `ACS_CONNECTION_STRING` or, keyless with a managed identity, `ACS_ENDPOINT` (the Communication Services resource, linked to an Azure-managed email domain), `CONTACT_FROM` (its `DoNotReply@…azurecomm.net` sender), `CONTACT_TO` (Peter's address; set only here); optionally `CONTACT_VISITOR_PER_DAY`, `CONTACT_GLOBAL_PER_DAY`, `CONTACT_ENABLED`, `CONTACT_SUBJECT_PREFIX` (e.g. `[TEST]` locally)

Before going live:
- The POST endpoints accept only JSON from the site itself (`Sec-Fetch-Site` plus an `Origin` allowlist), read at most 2,000 bytes (`/api/ask`, `/api/share`), 8,000 bytes (`/api/label`), 12,000 bytes (`/api/contact`) or 512 bytes (`/api/contact/click`) of body before answering 413, and return generic error messages only. Security reports: see `SECURITY.md` and `/.well-known/security.txt`.
- Visitors are keyed on the `X-Forwarded-For` entry `TRUSTED_PROXY_HOPS` (default 1) from the right. On SWA Free the edge appends the client IP and then its own address, and forged entries land to the left, so they can't change the key. This was verified on the deployed site. Set `DEBUG_VISITOR_HEADERS=true` temporarily to re-check; the diagnostics expose no IPs.
- Keep an Azure budget alert alongside the daily spend cap.

## License

[MIT](LICENSE)
