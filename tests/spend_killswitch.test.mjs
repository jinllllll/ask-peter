// The monthly spend kill switch (tools/spend_killswitch.mjs, .github/workflows/spend-guard.yml) against a scripted
// `az` and `gh`: the cap boundary, the merge that keeps every other app setting, one issue only, nothing deleted, nothing
// printed but names and amounts, dry runs that write nothing, and the budget fallback when Cost Management only ever
// throttles. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const K = await import('../tools/spend_killswitch.mjs');

const SECRET = 'sekrit-value-31337';
const costRes = (...rows) => JSON.stringify({ properties: { columns: [{ name: 'Cost' }, { name: 'Currency' }], rows } });
/** A scripted az/gh: `cost` is the query reply (or a function), `settings` the app settings, `issues` the open ones. */
function world({ cost = costRes([12.5, 'USD']), budget = () => { throw new Error('the budget must not be read'); }, settings = { RATE_SALT: SECRET, OTHER: 'v' }, issues = [], putDrops = null } = {}) {
  const w = { calls: [], logs: [], settings: { ...settings }, issues: [...issues], bodies: [] };
  w.run = async (cmd, args, opts = {}) => {
    const line = `${cmd} ${args.join(' ')}`;
    w.calls.push(line);
    if (cmd === 'az' && line.includes('CostManagement/query')) return typeof cost === 'function' ? cost() : cost;
    if (cmd === 'az' && line.includes('--method get') && line.includes('Microsoft.Consumption/budgets/')) return typeof budget === 'function' ? budget(line) : budget;
    if (cmd === 'az' && line.includes('listAppSettings')) return JSON.stringify({ properties: w.settings });
    if (cmd === 'az' && line.includes('--method put') && line.includes('config/appsettings')) {
      w.bodies.push(opts.file);
      w.settings = { ...opts.file.properties };
      if (putDrops) delete w.settings[putDrops];
      return '{}';
    }
    if (cmd === 'gh' && args[1] === 'list') return JSON.stringify(w.issues);
    if (cmd === 'gh' && args[1] === 'create') { w.issues.push({ number: 7, title: args[args.indexOf('--title') + 1] }); return 'https://github.com/o/r/issues/7\n'; }
    throw new Error(`unexpected command: ${line}`);
  };
  w.warns = [];
  w.opts = (o = {}) => ({ run: w.run, sleep: async () => {}, log: m => w.logs.push(m), warn: m => w.warns.push(m), now: () => NOW, ...o, env: { AZURE_SUBSCRIPTION_ID: 'sub', MONTHLY_HARD_CAP_USD: '60', ...o.env } });
  return w;
}
const NOW = new Date('2026-12-16T03:15:00Z');
const BUDGET_ID = '/subscriptions/sub/resourceGroups/rg-ask-peter/providers/Microsoft.Consumption/budgets/ask-peter-monthly';
const NO_SPEND = Symbol('no currentSpend');
/** A budget GET reply like Azure's (the amount is the budget's own, which the check must ignore); `over` patches it. */
const budgetRes = (spend = { amount: 30.1293, unit: 'USD' }, over = {}) => {
  const b = { id: BUDGET_ID, name: 'ask-peter-monthly', type: 'Microsoft.Consumption/budgets',
    properties: { amount: 60, category: 'Cost', timeGrain: 'Monthly', timePeriod: { startDate: '2026-11-01T00:00:00Z', endDate: '2028-11-30T00:00:00Z' }, filter: {}, currentSpend: spend } };
  const out = { ...b, ...over, properties: { ...b.properties, ...over.properties } };
  if (spend === NO_SPEND) delete out.properties.currentSpend;
  return JSON.stringify(out);
};
const throttle = () => { throw new Error('az rest --method failed: ERROR: Too Many Requests({"error":{"code":"429","message":"Too many requests. Please retry."}})'); };
const queries = w => w.calls.filter(c => c.includes('CostManagement/query')).length;
const budgetReads = w => w.calls.filter(c => c.includes('Microsoft.Consumption/budgets/')).length;
const writes = w => w.calls.filter(c => c.includes('--method put') || c.startsWith('gh issue create') || /\bdelete\b/.test(c));

test('under the cap: reads only, changes nothing', async () => {
  const w = world({ cost: costRes([59.99, 'USD']) });
  const r = await K.check(w.opts());
  assert.deepEqual([r.trip, r.setStop, r.issue], [false, false, null]);
  assert.deepEqual(writes(w), []);
  assert.match(w.logs.join('\n'), /\$59\.99 of the \$60\.00 hard cap/);
});

test('the cap boundary: exactly $60.00 trips; the stop goes on with every other setting kept, and one issue opens', async () => {
  const w = world({ cost: costRes([40, 'USD'], [20, 'USD']) });
  const r = await K.check(w.opts());
  assert.deepEqual([r.cost, r.trip, r.setStop], [60, true, true]);
  assert.deepEqual(w.bodies, [{ properties: { RATE_SALT: SECRET, OTHER: 'v', SPEND_HARD_STOP: 'on' } }], 'the whole settings object goes back, plus the stop');
  assert.equal(w.settings.SPEND_HARD_STOP, 'on');
  assert.equal(w.calls.filter(c => c.startsWith('gh issue create')).length, 1);
  assert.equal(r.issue, 'https://github.com/o/r/issues/7');
  assert.ok(!w.calls.some(c => /\bdelete\b|--method delete/i.test(c)), 'nothing is ever deleted');
  assert.ok(!w.logs.join('\n').includes(SECRET) && !w.calls.join('\n').includes(SECRET), 'setting values never reach a log or a command line');
});

test('already stopped, issue already open: no second write, no second issue', async () => {
  const w = world({ cost: costRes([75, 'USD']), settings: { OTHER: 'v', SPEND_HARD_STOP: 'on' }, issues: [{ number: 3, title: K.ISSUE_TITLE }] });
  const r = await K.check(w.opts());
  assert.deepEqual([r.trip, r.alreadyStopped, r.setStop, r.issue], [true, true, false, 3]);
  assert.deepEqual(writes(w), []);
});

test('a write that lost another setting, or a stop that did not take, fails the run', async () => {
  const lossy = world({ cost: costRes([61, 'USD']), putDrops: 'OTHER' });
  await assert.rejects(K.check(lossy.opts()), /settings changed: OTHER/);
  const noop = world({ cost: costRes([61, 'USD']), putDrops: 'SPEND_HARD_STOP' });
  await assert.rejects(K.check(noop.opts()), /isn't on/);
});

test('fail safe on unreadable cost: retries a throttled query, never flips on an error or a non-USD total', async () => {
  let n = 0;
  const throttled = world({ cost: () => { if (++n < 3) throw new Error('Too Many Requests({"error":{"code":"429"}})'); return costRes([10, 'USD']); } });
  assert.equal((await K.check(throttled.opts())).cost, 10);
  assert.equal(n, 3);

  const broken = world({ cost: () => { throw new Error('AuthorizationFailed'); } });
  await assert.rejects(K.check(broken.opts()), /couldn't read this month's cost/);
  assert.deepEqual(writes(broken), []);

  const eur = world({ cost: costRes([99, 'EUR']) });
  await assert.rejects(K.check(eur.opts()), /EUR, not USD/);
  assert.deepEqual(writes(eur), []);
  assert.throws(() => K.parseCost({}), /unexpected/);
});

test('dry runs write nothing: with a mocked cost they call nothing at all', async () => {
  const w = world({ cost: costRes([80, 'USD']) });
  const r = await K.check(w.opts({ dryRun: true }));
  assert.equal(r.setStop, true);
  assert.deepEqual(writes(w), [], 'no PUT, no issue');
  assert.match(w.logs.join('\n'), /dry run: would set SPEND_HARD_STOP=on \(keeping the other 2 settings\)/);

  const m = world();
  const r2 = await K.check(m.opts({ mockCost: '61.5', env: { AZURE_SUBSCRIPTION_ID: '' } }));
  assert.deepEqual([r2.cost, r2.trip], [61.5, true]);
  assert.deepEqual(m.calls, [], 'a mocked cost runs no az or gh command');
  assert.match(m.logs.join('\n'), /would open the issue/);
});

test('the cap setting: $60 by default; anything that is not a positive number is refused', () => {
  assert.equal(K.capUsd(undefined), 60);
  assert.equal(K.capUsd(''), 60);
  assert.equal(K.capUsd('45'), 45);
  for (const bad of ['0', '-5', 'abc']) assert.throws(() => K.capUsd(bad), /above 0/);
});

test("Cost Management throttled every attempt: the budget's last evaluation is used, said so, and nothing is written under the cap", async () => {
  const w = world({ cost: throttle, budget: budgetRes() });
  const r = await K.check(w.opts());
  assert.deepEqual([queries(w), budgetReads(w)], [K.COST_ATTEMPTS, 1], 'all 5 spaced attempts first, then one budget read');
  assert.deepEqual([r.source, r.cost, r.trip], ['budget', 30.1293, false]);
  assert.deepEqual(writes(w), []);
  assert.match(w.warns.join('\n'), /throttled all 5 attempts.*last budget evaluation, not a fresh query/s);
  assert.match(w.logs.join('\n'), /\$30\.13 of the \$60\.00 hard cap \(from the budget's last evaluation, not a fresh query\)/);
  assert.ok(!`${w.logs}${w.warns}`.includes('/subscriptions/'), 'no resource IDs in the output');
});

test("the budget fallback trips against the configured cap, not the budget's own amount", async () => {
  const over = world({ cost: throttle, budget: budgetRes({ amount: 61.5, unit: 'USD' }) });
  const r = await K.check(over.opts());
  assert.deepEqual([r.source, r.trip, r.setStop], ['budget', true, true]);
  assert.equal(over.settings.SPEND_HARD_STOP, 'on');
  assert.equal(over.calls.filter(c => c.startsWith('gh issue create')).length, 1);
  assert.match(over.calls.find(c => c.startsWith('gh issue create')), /last budget evaluation, not a fresh query/);
  const lowCap = world({ cost: throttle, budget: budgetRes({ amount: 45, unit: 'USD' }) });
  assert.equal((await K.check(lowCap.opts({ env: { MONTHLY_HARD_CAP_USD: '40' } }))).trip, true, '$45 trips a $40 cap although the budget is $60');
});

test('no fallback for anything but throttling: an authorization error, another failure or a malformed answer fails the run', async () => {
  for (const [what, cost] of [
    ['authorization', () => { throw new Error('az rest --method failed: ERROR: (AuthorizationFailed) The client does not have authorization'); }],
    ['server error', () => { throw new Error('az rest --method failed: ERROR: (InternalServerError) 500'); }],
    ['throttled, then forbidden', (() => { let n = 0; return () => { if (++n < 3) throttle(); throw new Error('az rest --method failed: ERROR: (AuthorizationFailed) 403'); }; })()],
    ['malformed', () => JSON.stringify({ properties: { rows: [] } })],
    ['not JSON', () => 'Bad Gateway'],
  ]) {
    const w = world({ cost });
    await assert.rejects(K.check(w.opts()), /./, what);
    assert.equal(budgetReads(w), 0, `${what}: the budget is never read`);
    assert.deepEqual(writes(w), [], `${what}: nothing written`);
  }
});

test("a budget that can't be read or doesn't validate fails the run and writes nothing (absent or null is never 0)", async () => {
  const bad = {
    'GET throttled': throttle,
    'GET forbidden': () => { throw new Error('az rest --method failed: ERROR: (AuthorizationFailed) 403'); },
    'not JSON': () => 'oops',
    'no currentSpend': budgetRes(NO_SPEND),
    'null currentSpend': budgetRes(null),
    'null amount': budgetRes({ amount: null, unit: 'USD' }),
    'no amount': budgetRes({ unit: 'USD' }),
    'amount as text': budgetRes({ amount: '30.13', unit: 'USD' }),
    'negative': budgetRes({ amount: -1, unit: 'USD' }),
    'infinite': budgetRes({ amount: 1e400, unit: 'USD' }).replace('null', '1e400'),
    'EUR': budgetRes({ amount: 30, unit: 'EUR' }),
    'no unit': budgetRes({ amount: 30 }),
    'usage budget': budgetRes({ amount: 30, unit: 'USD' }, { properties: { category: 'Usage' } }),
    'quarterly': budgetRes({ amount: 30, unit: 'USD' }, { properties: { timeGrain: 'Quarterly' } }),
    'filtered': budgetRes({ amount: 30, unit: 'USD' }, { properties: { filter: { dimensions: { name: 'ResourceId', operator: 'In', values: ['x'] } } } }),
    'not started': budgetRes({ amount: 30, unit: 'USD' }, { properties: { timePeriod: { startDate: '2027-01-01T00:00:00Z' } } }),
    'expired': budgetRes({ amount: 30, unit: 'USD' }, { properties: { timePeriod: { startDate: '2025-01-01T00:00:00Z', endDate: '2026-12-01T00:00:00Z' } } }),
    'another budget': budgetRes({ amount: 30, unit: 'USD' }, { name: 'other', id: BUDGET_ID.replace('ask-peter-monthly', 'other') }),
    'another group': budgetRes({ amount: 30, unit: 'USD' }, { id: BUDGET_ID.replace('rg-ask-peter', 'rg-other') }),
    'another subscription': budgetRes({ amount: 30, unit: 'USD' }, { id: BUDGET_ID.replace('/sub/', '/sub2/') }),
    'subscription scope': budgetRes({ amount: 30, unit: 'USD' }, { id: '/subscriptions/sub/providers/Microsoft.Consumption/budgets/ask-peter-monthly' }),
  };
  for (const [what, budget] of Object.entries(bad)) {
    const w = world({ cost: throttle, budget });
    await assert.rejects(K.check(w.opts()), /throttled all 5 attempts, and the budget fallback failed/, what);
    assert.deepEqual(writes(w), [], `${what}: nothing written`);
    assert.equal(w.calls.filter(c => c.includes('listAppSettings')).length, 0, `${what}: not even the settings were read`);
  }
  assert.throws(() => K.parseBudget(JSON.parse(budgetRes(NO_SPEND)), { sub: 'sub', rg: 'rg-ask-peter', name: 'ask-peter-monthly', now: NOW }), /no current spend/);
  assert.equal(K.parseBudget(JSON.parse(budgetRes({ amount: 0, unit: 'USD' })), { sub: 'sub', rg: 'rg-ask-peter', name: 'ask-peter-monthly', now: NOW }), 0, 'a real 0 is fine');
});

test('a fresh Cost Management answer after a few throttles is used as before, without the budget', async () => {
  let n = 0;
  const w = world({ cost: () => { if (++n < 5) throttle(); return costRes([20, 'USD']); } });
  const r = await K.check(w.opts());
  assert.deepEqual([r.source, r.cost, queries(w), budgetReads(w), w.warns.length], ['cost-management', 20, 5, 0, 0]);
});
