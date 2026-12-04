# Semgrep rules

Project-specific rules for the invariants this site depends on. CI runs them on every pull request and push to
`main` (`.github/workflows/ci.yml`, job `semgrep`).

| Tier | Effect | Rules |
|---|---|---|
| `ERROR` | blocks the PR | `ungated-model-output`, `sensitive-data-in-logs`, `odata-filter-string-building`, `untrusted-data-in-innerhtml` |
| `WARNING` | reported as annotations, never blocks | `model-output-read-outside-agent`, `object-dump-in-api-logs`, `odata-filter-from-variable`, `innerhtml-from-variable` |

- **Gate** (`rules/gate.yaml`): agent or model output may reach a client response only through `visitorView()`,
  `visitorTranscript()` or `traceEvent()` (`api/src/gate_view.js`).
- **Logging** (`rules/logging.yaml`): no visitor text, drafts, prompts, IPs, request bodies or secrets in API log
  calls; log counts, ids or `visitorHash()` instead.
- **OData** (`rules/odata.yaml`): Table storage filters use the `odata` tagged template, never string building.
- **Front end** (`rules/frontend-xss.yaml`): fetched data, the URL and form input are written as HTML only through
  `esc()` or `md()`.

Each rule file has annotated cases in `tests/` (`// ruleid:` must match, `// ok:` must not). Run locally:

```sh
pip install -r .semgrep/requirements.txt
semgrep --test --config .semgrep/rules/ .semgrep/tests/
semgrep scan --config .semgrep/rules/ --exclude .semgrep --metrics=off
```

