import { app } from '@azure/functions';
import { clientIp, crossSiteBlocked, readBody, BodyTooLarge } from '../client.js';
import { countLabel, dayKey, visitorHash, LIMITS } from '../ratelimit.js';
import { BTJ, putLabel, getCalibration, purgeBriefly, sweepsDue } from '../labels.js';
import { purgeShares } from '../share.js';
import { purgeMock } from '../mock/store.js';
import { FEEDBACK } from '../feedback.js';

const API_HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'" };
const json = (status, body, headers = {}) => ({ status, jsonBody: body, headers: { ...API_HEADERS, ...headers } });
const disabled = () => process.env.LABELS_ENABLED === 'false';

app.http('label', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'label',
  handler: async (req, ctx) => {
    if (disabled()) return json(503, { error: 'disabled', message: 'Labeling is switched off right now.' });

    if (crossSiteBlocked(req)) return json(403, { error: 'forbidden', message: 'Send JSON from the site itself.' });

    let body = null;
    try {
      body = JSON.parse(await readBody(req, 8000));   // a signed live-run reference is ASCII and well under this
    } catch (e) {
      if (e instanceof BodyTooLarge) return json(413, { error: 'too_large', message: 'Request body too large.' });
    }
    let item;
    if (body?.mode === 'feedback') {
      // Thumbs on a released live answer: the same handler as POST /api/feedback's mode 'answer' (api/src/feedback.js),
      // kept here for pages loaded before it moved.
      return FEEDBACK.handle(req, body, ctx);
    }
    if (body?.mode === 'btj') {
      // Beat the Judge: the visitor's own call on a curated draft, made before the judge's verdict was revealed.
      const human = body.human;
      if (human !== 'pass' && human !== 'fail') return json(400, { error: 'bad_label', message: 'Your call must be pass or fail.' });
      const id = typeof body.id === 'string' ? body.id : '';
      const rec = Object.hasOwn(BTJ, id) ? BTJ[id] : null;
      if (!rec) return json(400, { error: 'unknown_item', message: 'Unknown Beat the Judge item.' });
      item = { mode: 'btj', runId: id, judge: rec.judge, scores: rec.scores, human };
    } else {
      return json(400, { error: 'bad_mode', message: 'Mode must be btj or feedback.' });
    }

    try {
      const visitor = visitorHash(clientIp(req).ip, dayKey());
      const rl = await countLabel(visitor, item.mode);
      if (!rl.ok) {
        return json(429, { error: 'rate_limited', limit: rl.limit, retry_after_s: rl.retryAfter, limits: { perVisitorPerHour: LIMITS.labelsPerVisitorPerHour } },
          { 'Retry-After': String(rl.retryAfter) });
      }
      const stored = await putLabel({ visitor, ...item });
      await purgeBriefly(m => console.log(m));
      return json(200, { ok: true, stored, judge: item.judge, human: item.human, calibration: await getCalibration() });
    } catch (e) {
      ctx.error('label store unavailable', e);
      return json(503, { error: 'unavailable', message: 'Labels can\'t be saved right now.' });
    }
  },
});

app.http('calibration', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'calibration',
  handler: async (req, ctx) => {
    // Retention runs first: switching labels off must never stop old rows from being deleted. The scheduled
    // workflow reads X-Purge and fails (and alerts) on 'failed'.
    let purge;
    try { purge = await purgeBriefly(m => console.log(m)); } catch { purge = 'failed'; }
    // Expired shared links and unshared run rows (api/src/share.js) are swept here too, even with sharing off, and so
    // are the live mock interview's expired run rows and its private transcripts past 30 days (api/src/mock/store.js):
    // at most every 10 minutes per instance (sweepsDue), not on every read.
    if (sweepsDue()) {
      const shares = await Promise.race([purgeShares(m => console.log(m)).catch(() => 'failed'), new Promise(r => setTimeout(() => r('running'), 1500))]);
      if (shares === 'failed') purge = 'failed';
      const mock = await Promise.race([purgeMock(m => console.log(m)).catch(() => 'failed'), new Promise(r => setTimeout(() => r('running'), 1500))]);
      if (mock === 'failed') purge = 'failed';
    }
    if (disabled()) return json(503, { error: 'disabled' }, { 'X-Purge': purge });
    try {
      return json(200, await getCalibration(), { 'X-Purge': purge });
    } catch (e) {
      ctx.error('calibration unavailable', e);
      return json(503, { error: 'unavailable' }, { 'X-Purge': purge });
    }
  },
});
