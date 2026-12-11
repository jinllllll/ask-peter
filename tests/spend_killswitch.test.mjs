// The monthly spend kill switch (tools/spend_killswitch.mjs, .github/workflows/spend-guard.yml) against a scripted
// `az` and `gh`: the cap boundary, the merge that keeps every other app setting, one issue only, nothing deleted, nothing
// printed but names and amounts, and dry runs that write nothing. No network.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const K = await import('../tools/spend_killswitch.mjs');

const SECRET = 'sekrit-value-31337';
const costRes = (...rows) => JSON.stringify({ properties: { columns: [{ name: 'Cost' }, { name: 'Currency' }], rows } });
/** A scripted az/gh: `cost` is the query reply (or a function), `settings` the app settings, `issues` the open ones. */
function world({ cost = costRes([12.5, 'USD']), settings = { RATE_SALT: SECRET, OTHER: 'v' }, issues = [], putDrops = null } = {}) {
  const w = { calls: [], logs: [], settings: { ...settings }, issues: [...issues], bodies: [] };
  w.run = async (cmd, args, opts = {}) => {
    const line = `${cmd} ${args.join(' ')}`;
    w.calls.push(line);
    if (cmd === 'az' && line.includes('CostManagement/query')) return typeof cost === 'function' ? cost() : cost;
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
  w.opts = (o = {}) => ({ run: w.run, sleep: async () => {}, log: m => w.logs.push(m), ...o, env: { AZURE_SUBSCRIPTION_ID: 'sub', MONTHLY_HARD_CAP_USD: '60', ...o.env } });
  return w;
}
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
