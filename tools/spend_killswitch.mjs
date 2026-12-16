// The monthly spend kill switch (.github/workflows/spend-guard.yml, daily). It reads the resource group's billed cost for
// this month so far (Azure Cost Management) and, once that reaches MONTHLY_HARD_CAP_USD ($60 by default), sets the
// site's SPEND_HARD_STOP=on app setting, which turns live AI off: every live check answers as a spent day does, so
// visitors get the recorded replays (api/src/ratelimit.js hardStopped). Then it opens a "Spend hard stop" issue.
//
// It never deletes anything and never turns live AI back on: only a person does that, by removing the setting. Cost
// Management lags a day or two, so this is a backstop; the real stops are the in-code meters (the site's daily cap, the
// monthly dev cap for tools) and the deployments' small rate limits. See README "Spend controls".
//
//   node tools/spend_killswitch.mjs                        # the real check (az logged in; GH_TOKEN for the issue)
//   node tools/spend_killswitch.mjs --dry-run              # reads the real cost, writes nothing, prints what it'd do
//   node tools/spend_killswitch.mjs --dry-run --mock-cost 61.5
//                                                          # a mocked cost response and app settings: no az call at all
//
// If Cost Management only ever answers "too many requests" (every one of its 5 spaced attempts throttled), it reads
// the resource group's monthly cost budget instead (SPEND_BUDGET_NAME, ask-peter-monthly): its currentSpend is Azure's
// last budget evaluation, not a fresh query, so it can lag further, and the log says so. The budget must be this
// resource group's, unfiltered, monthly, active and in USD; its own amount is ignored (the cap is MONTHLY_HARD_CAP_USD).
// Nothing else falls back: an authorization error, any other failure or a malformed Cost Management answer fails the
// run, and a budget that can't be read or doesn't validate fails it too. A failed run writes nothing.
//
// Settings: AZURE_SUBSCRIPTION_ID, SPEND_RESOURCE_GROUP (rg-ask-peter), SPEND_SITE_NAME (swa-ask-peter),
// SPEND_BUDGET_NAME (ask-peter-monthly), MONTHLY_HARD_CAP_USD, GH_REPO, RUN_URL. Prints amounts and setting names only, never setting values.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const STOP_SETTING = 'SPEND_HARD_STOP';
export const ISSUE_TITLE = 'Spend hard stop: live AI is off';
export const DEFAULT_CAP_USD = 60;
const COST_API = '2023-11-01';
const SITE_API = '2023-01-01';
const BUDGET_API = '2024-08-01';
export const COST_ATTEMPTS = 5;
const THROTTLED = /\b429\b|Too Many Requests|throttl/i;

export function capUsd(v = process.env.MONTHLY_HARD_CAP_USD) {
  if (v == null || String(v).trim() === '') return DEFAULT_CAP_USD;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) throw new Error('MONTHLY_HARD_CAP_USD must be a number above 0');
  return n;
}

/** Month-to-date cost (USD) from a Cost Management query response; throws on anything it can't read as USD. */
export function parseCost(res) {
  const cols = res?.properties?.columns, rows = res?.properties?.rows;
  if (!Array.isArray(cols) || !Array.isArray(rows)) throw new Error('unexpected Cost Management response');
  const c = cols.findIndex(x => /^(Cost|PreTaxCost|CostUSD)$/i.test(x?.name)), cur = cols.findIndex(x => /^Currency$/i.test(x?.name));
  if (c < 0) throw new Error('no cost column in the Cost Management response');
  let total = 0;
  for (const r of rows) {
    const v = Number(r[c]);
    if (!Number.isFinite(v)) throw new Error('a cost that is not a number');
    if (cur >= 0 && String(r[cur]).toUpperCase() !== 'USD') throw new Error(`cost reported in ${r[cur]}, not USD: compare it by hand`);
    total += v;
  }
  return total;
}

/**
 * Month-to-date cost (USD) from the resource group's monthly cost budget (a Microsoft.Consumption budget GET): Azure's
 * last evaluation of it. Throws unless it's exactly the expected budget (this subscription, resource group and name),
 * a Cost budget with a Monthly grain, unfiltered, active at `now`, with a currentSpend amount that is a finite number
 * of 0 or more in USD. A missing or null amount is an error, never 0.
 */
export function parseBudget(res, { sub, rg, name, now = new Date() }) {
  const p = res?.properties;
  const want = `/subscriptions/${sub}/resourceGroups/${rg}/providers/Microsoft.Consumption/budgets/${name}`.toLowerCase();
  if (String(res?.id ?? '').toLowerCase() !== want || String(res?.name ?? '').toLowerCase() !== String(name).toLowerCase()
    || String(res?.type ?? '').toLowerCase() !== 'microsoft.consumption/budgets') throw new Error('the budget isn\'t the expected one for this resource group');
  if (p?.category !== 'Cost' || p?.timeGrain !== 'Monthly') throw new Error('the budget isn\'t a monthly cost budget');
  const f = p.filter;
  if (f != null && (typeof f !== 'object' || Object.keys(f).length)) throw new Error('the budget is filtered, so it may not cover the whole resource group');
  const start = Date.parse(p.timePeriod?.startDate), end = p.timePeriod?.endDate == null ? Infinity : Date.parse(p.timePeriod.endDate);
  if (!Number.isFinite(start) || Number.isNaN(end) || now.getTime() < start || now.getTime() >= end) throw new Error('the budget isn\'t active this month');
  const a = p.currentSpend?.amount;
  if (typeof a !== 'number' || !Number.isFinite(a) || a < 0) throw new Error('the budget has no current spend amount (a finite number of 0 or more)');
  if (String(p.currentSpend?.unit ?? '').toUpperCase() !== 'USD') throw new Error(`the budget's current spend isn't in USD: compare it by hand`);
  return a;
}

export const decide = (costUsd, cap, stopped) => ({ trip: costUsd >= cap, alreadyStopped: stopped, setStop: costUsd >= cap && !stopped });
const isOn = v => /^(on|true|1)$/i.test(String(v ?? '').trim());

const mockCostResponse = usd => ({ properties: { columns: [{ name: 'Cost', type: 'Number' }, { name: 'Currency', type: 'String' }], rows: [[usd, 'USD']] } });

/**
 * One pass. `run(cmd, args, { input })` runs a command and returns its stdout (throws on failure); `sleep(ms)`.
 * Dry run: no write is run (it prints them instead). Mock cost: no az call at all (the cost and the app settings are made up).
 */
export async function check({ run, sleep = ms => new Promise(r => setTimeout(r, ms)), log = console.log, warn = log, env = process.env, dryRun = false, mockCost = null, writeFile = defaultWriteFile, now = () => new Date() } = {}) {
  const sub = env.AZURE_SUBSCRIPTION_ID, rg = env.SPEND_RESOURCE_GROUP || 'rg-ask-peter', site = env.SPEND_SITE_NAME || 'swa-ask-peter';
  const budget = env.SPEND_BUDGET_NAME || 'ask-peter-monthly';
  const cap = capUsd(env.MONTHLY_HARD_CAP_USD);
  if (mockCost == null && !sub) throw new Error('AZURE_SUBSCRIPTION_ID is not set');
  const scope = `/subscriptions/${sub}/resourceGroups/${rg}`;
  const siteUrl = `https://management.azure.com${scope}/providers/Microsoft.Web/staticSites/${site}`;
  const write = async (what, cmd, args, opts) => {
    if (dryRun || mockCost != null) { log(`dry run: would ${what}`); return ''; }
    return run(cmd, args, opts);
  };

  // 1. This month's cost so far. Cost Management throttles hard (429), so a few spaced retries; only if every attempt was
  // throttled, the budget's last evaluation instead (see the top of this file).
  let cost, source = 'cost-management';
  if (mockCost != null) cost = parseCost(mockCostResponse(Number(mockCost)));
  else {
    const body = { type: 'ActualCost', timeframe: 'MonthToDate', dataset: { granularity: 'None', aggregation: { totalCost: { name: 'Cost', function: 'Sum' } } } };
    let res = null;
    for (let i = 0; ; i++) {
      try {
        res = JSON.parse(await run('az', ['rest', '--method', 'post', '--url', `https://management.azure.com${scope}/providers/Microsoft.CostManagement/query?api-version=${COST_API}`, '--body', JSON.stringify(body)]));
        break;
      } catch (e) {
        if (!THROTTLED.test(String(e?.message))) throw new Error(`couldn't read this month's cost: ${String(e?.message).split('\n')[0]}`);
        if (i >= COST_ATTEMPTS - 1) break;
        await sleep(20000 * (i + 1));
      }
    }
    if (res) cost = parseCost(res);
    else {
      try {
        const b = JSON.parse(await run('az', ['rest', '--method', 'get', '--url', `https://management.azure.com${scope}/providers/Microsoft.Consumption/budgets/${budget}?api-version=${BUDGET_API}`]));
        cost = parseBudget(b, { sub, rg, name: budget, now: now() });
      } catch (e) {
        throw new Error(`couldn't read this month's cost: Cost Management throttled all ${COST_ATTEMPTS} attempts, and the budget fallback failed: ${String(e?.message).split('\n')[0]}`);
      }
      source = 'budget';
      warn(`Cost Management throttled all ${COST_ATTEMPTS} attempts, so this uses the monthly budget's current spend: Azure's last budget evaluation, not a fresh query. It can lag further than Cost Management.`);
    }
  }

  // 2. The live-AI switch's current state (names and the one value only; values are never printed).
  const listSettings = async () => (mockCost != null
    ? { EXAMPLE_SETTING: 'x', ANOTHER_SETTING: 'y', ...(env.MOCK_STOPPED === 'true' ? { [STOP_SETTING]: 'on' } : {}) }
    : JSON.parse(await run('az', ['rest', '--method', 'post', '--url', `${siteUrl}/listAppSettings?api-version=${SITE_API}`])).properties || {});
  const settings = await listSettings();
  const d = decide(cost, cap, isOn(settings[STOP_SETTING]));
  const lag = source === 'budget' ? 'from the budget\'s last evaluation, not a fresh query' : 'Cost Management lags a day or two';
  log(`month to date: $${cost.toFixed(2)} of the $${cap.toFixed(2)} hard cap (${lag})${d.alreadyStopped ? '; live AI is already off' : ''}`);
  if (!d.trip) return { cost, cap, source, ...d, issue: null };

  // 3. Turn live AI off: the whole settings object goes back with one setting added, so nothing else changes.
  if (d.setStop) {
    const next = { properties: { ...settings, [STOP_SETTING]: 'on' } };
    await write(`set ${STOP_SETTING}=on (keeping the other ${Object.keys(settings).length} settings)`, 'az',
      ['rest', '--method', 'put', '--url', `${siteUrl}/config/appsettings?api-version=${SITE_API}`, '--body', `@${'{file}'}`], { file: next, writeFile });
    if (!dryRun && mockCost == null) {
      const after = await listSettings();
      const lost = Object.keys(settings).filter(k => after[k] !== settings[k]);
      if (!isOn(after[STOP_SETTING]) || lost.length) throw new Error(`the hard stop didn't take: ${!isOn(after[STOP_SETTING]) ? `${STOP_SETTING} isn't on` : `settings changed: ${lost.join(', ')}`}`);
      log(`${STOP_SETTING}=on: live AI is off; visitors get recorded replays`);
    }
  }

  // 4. One open issue says so (never a second one).
  const open = mockCost != null ? [] : JSON.parse(await run('gh', ['issue', 'list', '--state', 'open', '--search', `"${ISSUE_TITLE}" in:title`, '--json', 'number,title']) || '[]');
  const existing = open.find(i => i.title === ISSUE_TITLE);
  let issue = existing ? existing.number : null;
  if (!existing) {
    const body = [
      `This month's billed cost for the site's resource group reached **$${cost.toFixed(2)}**, at or past the **$${cap.toFixed(2)}** monthly hard cap.`,
      ...(source === 'budget' ? ['', `Cost Management throttled every attempt, so this figure is the monthly budget's current spend: Azure's last budget evaluation, not a fresh query.`] : []),
      '',
      `The spend guard set \`${STOP_SETTING}=on\` on the site${d.alreadyStopped ? ' (it was already on)' : ''}: live AI is off, and visitors get recorded replays as on a day the daily cap is reached. Nothing was deleted.`,
      '',
      `To turn live AI back on (by hand only): remove the \`${STOP_SETTING}\` app setting, or set it to \`off\`. Cost Management lags a day or two, so check the meters first (README "Spend controls").`,
      ...(env.RUN_URL ? ['', `Run: ${env.RUN_URL}`] : []),
    ].join('\n');
    const url = await write(`open the issue "${ISSUE_TITLE}"`, 'gh', ['issue', 'create', '--title', ISSUE_TITLE, '--body', body]);
    issue = url ? url.trim() : null;
  }
  return { cost, cap, source, ...d, issue };
}

// The settings body holds secrets: it goes through a private temp file (owner-only), removed right after the call.
function defaultWriteFile(obj) {
  const dir = mkdtempSync(join(tmpdir(), 'spend-guard-'));
  const file = join(dir, 'body.json');
  writeFileSync(file, JSON.stringify(obj), { mode: 0o600 });
  return { file, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

/** Runs a command; a `{file}` argument is replaced by a private temp file holding `opts.file` (removed after). */
export function realRun(cmd, args, opts = {}) {
  let tmp = null;
  try {
    if (opts.file) { tmp = opts.writeFile(opts.file); args = args.map(a => a.replace('{file}', tmp.file)); }
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 << 20 });
  } catch (e) {
    throw new Error(`${cmd} ${args[0]} ${args[1] ?? ''} failed: ${String(e?.stderr || e?.message).trim().split('\n')[0]}`);
  } finally { tmp?.cleanup(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const argv = process.argv.slice(2);
  const at = argv.indexOf('--mock-cost');
  const mockCost = at >= 0 ? argv[at + 1] : null;
  if (mockCost != null && !Number.isFinite(Number(mockCost))) { console.error('--mock-cost needs a number'); process.exit(2); }
  try {
    const warn = m => console.log(process.env.GITHUB_ACTIONS ? `::warning title=Spend guard used the budget fallback::${m}` : `warning: ${m}`);
    const r = await check({ run: realRun, dryRun: argv.includes('--dry-run'), mockCost, warn });
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `tripped=${r.trip}\ncost=${r.cost.toFixed(2)}\nsource=${r.source}\n`);
  } catch (e) {
    console.error(`spend guard: ${e.message}`);
    process.exit(1);
  }
}
