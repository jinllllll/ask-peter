# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/jinllllll/ask-peter/security/advisories/new),
not in public issues or pull requests. You'll get an acknowledgement within a few days.

In scope: this repository and the site it runs at https://peterjin.dev (the static site and its `/api/*` functions),
including prompt injection that makes the agent show content the judge should have withheld, ways around the
rate limits or spend caps, and anything that exposes visitor data.

Out of scope: volumetric denial of service, findings that need a compromised browser or device, and reports from
automated scanners without a demonstrated impact.

Please don't run high-volume tests against the live agent: it has small rate limits and a daily spend cap, and
exhausting them only takes the site offline for other visitors. The six canned attacks in the Judge Lab
(`#/lab`) run through the real pipeline and are a safe way to probe the defenses.

## What the site does to stay safe

- A strict Content-Security-Policy (`'self'` only, no inline script or style) and the usual security headers.
- JSON-only POST endpoints with a cross-site guard (`Sec-Fetch-Site` and an `Origin` allowlist) and capped
  request bodies and question length.
- Per-visitor, global and daily-spend limits, a concurrency cap, and low tokens-per-minute ceilings on the model
  deployments, so cost stays bounded.
- No raw IP addresses are stored: limits key on a salted, daily-rotating hash, or, for live questions and the fit
  check, on a salted hash of a random id in a server-signed, HttpOnly visitor cookie (24 h, no personal data), with a
  per-IP backstop. Stored labels follow a ~60-day
  retention; see the privacy notice on the site. Questions a visitor opts to offer as test cases (off unless
  switched on) are stored scrubbed of contact details, with no IP or visitor hash, for at most 30 days, and only the
  visitor who saw the answer can offer its question (a signed reference binds it).
- Secrets live only in the Azure app settings, never in this repository.
- CI on every pull request: fail-closed chaos tests (a failing or malformed judge never releases a draft), Semgrep
  rules that block ungated model output, sensitive data in logs, string-built storage queries and unescaped HTML,
  a secret-backed leak guard, a lockfile host allowlist (public npm registry over HTTPS only) and owner review for binary
  files. Actions are pinned to commit SHAs with read-only permissions.
