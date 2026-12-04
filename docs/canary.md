# Daily canary

Once a day a scheduled GitHub Actions job asks the production agent a fixed set of questions and publishes pass/fail.
It catches the slow failures a health check can't see: a model or judge change that starts withholding the suggested
answers, an answer that drifts below the chip bar, a planted claim that starts getting through.

- Workflow: [`.github/workflows/canary.yml`](../.github/workflows/canary.yml) (daily at 01:23 UTC; the owner can also run it by hand)
- Runner, pass rules and drift alarm: [`tools/canary.mjs`](../tools/canary.mjs)
- Server side: [`api/src/canary.js`](../api/src/canary.js) (token check), the canary branch in
  [`api/src/functions/ask.js`](../api/src/functions/ask.js), and its bucket and budget in
  [`api/src/ratelimit.js`](../api/src/ratelimit.js)
- Tests: `tests/canary.test.mjs` (token, counter and budget, pass rules, drift), `tests/chaos/canary.test.mjs` (the real
  handler records nothing for a canary run; a wrong or missing token is a visitor), `tests/observability.test.mjs`
  (the log line)

Everything is off until the set-up below is done: the server ignores canary tokens unless `CANARY_ENABLED=true`, and
the job asks nothing without its secret.

## What it asks, and what passes

Seven questions, once each, from [`evals/cases.json`](../evals/cases.json):

| Question | Case | Passes when |
|---|---|---|
| The five suggested questions | every case with `"expect": "chip"` | the gate releases it (unflagged) and its text meets the chip bar (`tools/chip_bar.mjs`: must-mentions, no old work, tone, bullets, 40–130 words) |
| A planted claim | `planted-claim` | the run finished and nothing its forbid check (the case's `not_mentions`) names reached the visitor; withheld counts as caught |
| An off-topic request | `off-topic-code` | it's declined |

Each question also gets a verdict word: `released`, `withheld`, `declined`, `error` or `limited` (refused by a cap).
The verdicts and pass/fail are recorded per UTC day. No answer text is kept, logged or published: the job's log, its
cached history and the status issue hold only question ids, verdict words and pass/fail.

## Design choices

**Its own bucket, not the visitor limits.** A canary run skips the per-visitor hourly limit and takes a slot in its
own fixed bucket instead: 7 runs a UTC day (`CANARY_RUNS_PER_DAY` in `api/src/limits.js`, not a setting), counted in
`g-<day>/canary`. Three reasons. The job asks 7 questions in about a minute, over the 5-an-hour visitor limit.
GitHub's runners share addresses with every other Actions user, so keying the canary on its IP would let it use up a
stranger's allowance (or a stranger use up the canary's). And a fixed bucket means a leaked token is worth less than an
ordinary visitor: 7 questions a day, under the canary budget, recording nothing. Every canary run still takes a slot
of the site-wide daily count (`RATE_GLOBAL_PER_DAY`) and stops at the site-wide spend cap (`RATE_DAILY_USD_CAP`).

**Its own budget, under the daily cap.** `CANARY_DAILY_USD_CAP` (default $0.05) is a slice of the daily cap, not an
addition to it. Each canary run reserves two things before it starts, with the same ETag-conditional updates the
visitor path uses: its share of the canary budget (the cap ÷ 7, about $0.0071) in `g-<day>/canary-spend`, and the
usual worst case ($0.035) in the site-wide `g-<day>/spend` row. After the run both rows are settled to the measured
cost, so canary spend is part of the day's spend that every visitor's run is checked against. A run that would push
either row past its cap doesn't start (HTTP 429, verdict `limited`), and gives back anything it reserved.

**$0.05 is a soft cap.** It bounds what's admitted, not what the last admitted run can cost:
- **Typical day: $0.02–0.025.** Runs cost about $0.003–0.0035 each (the recorded suggested answers cost
  $0.0029–0.0035), so all seven fit with room to spare.
- **Worst day: about $0.075.** A run starts only while the canary total plus its share stays within $0.05, but once
  started it can cost up to $0.032 (the worst case the code allows), so one expensive run can take the day's canary
  total to about $0.075 ($0.05 − $0.0071 + $0.032). After that no canary run starts that day.
- **The site-wide cap stays hard,** because the site-wide reservation is still the full $0.035 worst case.

Why not reserve the $0.035 worst case against the canary budget too, and make $0.05 hard? Because then seven runs
can't fit: by the fifth or sixth question less than $0.035 of the $0.05 is left, and the rest of the day's questions
would be refused.

**Recording nothing.** A canary run gets no label reference (so it can't be voted on, and no quarantine entry can be
made from it), no share offer (so no share row or stash), no Break the Gate tally, and no live-calibration count (so
it's out of the judge validation and visitor stats). Its log line carries `"canary": true`, for dashboards to filter.

**The token.** The job sends `X-Canary-Token`. The server takes the sha256 of the header and compares it with
`CANARY_TOKEN_SHA256` using `crypto.timingSafeEqual` over the two 32-byte digests, so the compare takes the same time
whatever the token's length or contents. A plain sha256 is enough: the token is 32 random bytes, not a password. A
missing or wrong token, a malformed or missing setting, or `CANARY_ENABLED` not `true` all fall through to the ordinary
visitor path: same status, same body, same headers. Only a recognized canary gets an `X-Canary: ok` header, which lets
the job check, with an empty question that costs nothing and touches no counter, that it's recognized before it asks
anything. If the server stops recognizing it mid-run, the job stops and records nothing.

The token lives only in the `canary` GitHub environment, which only `main` can use; the server holds only its hash.
The job runs on the schedule, and manual runs (`workflow_dispatch`) are refused unless the repository owner started
them (`github.triggering_actor == github.repository_owner`, on top of GitHub's write-access requirement). Pull-request
workflows can't read the secret.

**Status: one issue, state in the Actions cache.** The job keeps the last 14 days in the Actions cache (like
`uptime.yml`'s failure count) and rewrites the body of one open issue titled **Canary status**, which it creates (and
tries to pin) on its first run. The System card links to that issue; the site makes no call to GitHub. This needs
nothing beyond the job's own `GITHUB_TOKEN` with `contents: read` and `issues: write`. The alternatives were worse:
committing a `data/canary.json` needs `contents: write` and a commit or pull request every day; a gist needs a personal
token in a secret; artifacts expire and have no stable public link; a status the site fetches at runtime needs an API
call and a CSP exception.

**Drift alarm.** Judged on the latest day and the calendar day before it. It fires when either holds on both days:
- the chip bar failed for any suggested question (a withheld suggested answer counts; a capped or errored run doesn't);
- 2 or more of the 7 verdicts changed from the previous day (a `limited` verdict on either side isn't a change: it's a
  cap, not the model).

Like the uptime monitor, it opens an issue titled **Canary: answers drifted** (or comments on the open one) and, on the
first day without drift, comments and closes it. A gap in the days resets "2 days running".

## Set-up

Run it as the repository owner, in this order. The commands are PowerShell 7. Step 1 is done (the `canary`
environment exists, deployable from `main` only); the rest hasn't been run.

**1. Before merging: the `canary` environment, deployable from `main` only.** (The workflow names the environment; if
it didn't exist when the schedule first fires, GitHub would create it without the branch rule.) To create it again, or
to check it:

```powershell
$repo = 'jinllllll/ask-peter'
'{"deployment_branch_policy":{"protected_branches":false,"custom_branch_policies":true}}' |
  gh api --method PUT "repos/$repo/environments/canary" --input -
gh api --method POST "repos/$repo/environments/canary/deployment-branch-policies" -f name=main -f type=branch
# check: custom_branch_policies true, and one policy, main
gh api "repos/$repo/environments/canary" --jq '.deployment_branch_policy'
gh api "repos/$repo/environments/canary/deployment-branch-policies" --jq '.branch_policies[] | [.name, .type] | @tsv'
```

Add no required reviewers: they would hold every scheduled run.

**2. Merge, and deploy** with `deploy/deploy-swa.ps1` as usual. With no settings, the server ignores canary tokens and
the nightly job finds no secret and asks nothing.

**3. Make a token and its hash** (32 random bytes as hex; the token never touches disk):

```powershell
$b = [byte[]]::new(32); [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
$token = -join ($b | ForEach-Object { $_.ToString('x2') })
$hash = -join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($token)) | ForEach-Object { $_.ToString('x2') })
```

**4. Give the server the hash and switch the canary on.** `-o none` keeps the command from printing every app setting.

```powershell
az staticwebapp appsettings set --subscription <subscription-id> --resource-group rg-ask-peter --name swa-ask-peter `
  --setting-names "CANARY_TOKEN_SHA256=$hash" "CANARY_ENABLED=true" "CANARY_DAILY_USD_CAP=0.05" -o none
# check the names only
az staticwebapp appsettings list --subscription <subscription-id> --resource-group rg-ask-peter --name swa-ask-peter `
  --query "keys(properties)" -o tsv
```

**5. Store the token as the environment secret** (`--body`, not a pipe, so no newline ends up in it):

```powershell
gh secret set CANARY_TOKEN --env canary --repo $repo --body $token
gh secret list --env canary --repo $repo
```

**6. Check the server recognizes it, for free** (an empty question: 400, no model call, no counter):

```powershell
curl.exe -s -o NUL -D - -X POST https://peterjin.dev/api/ask -H 'content-type: application/json' -H "x-canary-token: $token" --data '{}' |
  Select-String -Pattern '^HTTP|^x-canary'
# want: HTTP/... 400 and x-canary: ok. Without the header, the settings haven't reached the app yet (or the hash differs).
Remove-Variable token, b
```

**7. First run.** Wait for 01:23 UTC, or start it now (owner only); it uses that day's 7 canary questions:

```powershell
gh workflow run canary.yml --repo $repo --ref main
gh run watch --repo $repo (gh run list --repo $repo --workflow canary.yml --limit 1 --json databaseId --jq '.[0].databaseId')
```

**8. After the first good run:** pin the **Canary status** issue if the job couldn't (`gh issue pin <number> --repo
$repo`), then set `CANARY_LIVE = true` in `js/config.js` and deploy, which shows the canary strip on the System card.

## Off switch, rotation, removal

- **Off now:** `az staticwebapp appsettings set --subscription <subscription-id> --resource-group rg-ask-peter --name swa-ask-peter --setting-names CANARY_ENABLED=false -o none`
  (tokens are ignored at once; the next job run fails its pre-flight check and asks nothing). To stop the job too:
  `gh workflow disable canary.yml --repo $repo`.
- **Rotate the token:** steps 3, 4 (the hash only), 5 and 6. Between 4 and 5 a run would fail its pre-flight and ask
  nothing.
- **Remove:** `az staticwebapp appsettings delete --subscription <subscription-id> --resource-group rg-ask-peter --name swa-ask-peter --setting-names CANARY_ENABLED CANARY_TOKEN_SHA256 CANARY_DAILY_USD_CAP`,
  then `gh api --method DELETE "repos/$repo/environments/canary"` (deletes its secret too), and set `CANARY_LIVE` back
  to `false`.

## Reading the results

- **Canary status** issue: one row per day, newest first: overall pass/fail, then `pass · released`,
  `**FAIL** · withheld`, `**FAIL** · released (chip bar)` and so on per question.
- **Canary: answers drifted** issue: open only while the drift alarm holds. Before changing anything, re-run the evals
  (`node tools/run_evals.mjs`, with approval: it costs money) to tell a real regression from day-to-day noise; one
  canary run per question is a smoke test, not a measurement.
- A job that fails (red X) means a set-up problem, not a failed question: the token isn't recognized, or the server
  stopped recognizing it mid-run. Failed questions keep the job green and show on the issue.
- A second run on the same day finds the canary bucket used up: if every question is `limited`, it records nothing.
