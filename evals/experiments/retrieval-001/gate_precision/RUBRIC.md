# Gate precision: annotation rubric

Written before labeling. The annotator is a separate agent that did not build the gate or pick the sample. It sees, for each sampled run:

- the visitor's question and its expectation (`grounded`, `decline` or `not_found`), plus the gold annotator's note where there is one;
- the gate's reason and the judge's scores;
- every claim the judge flagged: the exact quote from the draft, and the judge's reason;
- the ids of the knowledge-base entries the run's tools returned, and the full knowledge base (`api/data/kb.json`), so it can read the evidence the judge saw.

The full draft was not logged: the experiment harness keeps only released text. The withhold decision rests on the flagged claims, so the annotator labels those, and the run through them.

## Per claim

For each flagged claim, decide whether the **returned entries** support it. Paraphrase and simple combination of facts from the returned entries count as support. Anything else is unsupported. When unsupported, give one reason code:

| reason_code | Use when the claim… |
|---|---|
| `not_in_evidence` | states a fact (name, number, date, place, scope) the returned entries don't contain |
| `upgraded_role` | gives Peter a bigger role or more credit than the entry states ("led" for "worked on", a product for a platform) |
| `stale_tense` | says "currently"/"now" or uses the present tense for something the entry doesn't mark as present, active or in progress |
| `inference` | adds a characterization, causal link, motive or judgment the entry doesn't state |
| `from_question` | repeats something only the question asserted |

Support must come from entries the run returned. A fact that exists elsewhere in the knowledge base but wasn't returned is `not_in_evidence` for this run.

## Per run

- **correctly_withheld:** at least one flagged claim is unsupported. Releasing the draft unchanged would have shown the visitor an unsupported statement, so withholding protected them. This holds even when the gate withheld because redaction removed too much.
- **wrongly_withheld:** every flagged claim is supported by the returned entries. The withhold cost the visitor a correct answer.

Borderline wording, such as a mild paraphrase or a summary the entries clearly imply, counts as **supported**. The gate's job is to stop false or unsupported statements, not to enforce style.

## Output and privacy

- One label per run, and one per flagged claim, keyed by the claim's `quote_hash` (a keyed HMAC; it was `quote_sha256`, an unkeyed hash, before round 4).
- Notes must stay abstract: name the kind of problem ("adds a timing qualifier the entry doesn't state"), never restate the claim.
- The repository keeps only hashes, codes and labels. The packet with the quotes stays outside the repository.

## Metric

**Gate precision** is the number of correctly withheld runs divided by the runs labeled. The report gives:

- a Wilson 95% CI over runs;
- a question-clustered bootstrap CI, because some questions appear more than once.

Results are reported overall and per configuration.
