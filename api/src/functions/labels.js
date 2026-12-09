import { app } from '@azure/functions';
import { clientIp, crossSiteBlocked, readBody, BodyTooLarge } from '../client.js';
import { countLabel, dayKey, visitorHash, LIMITS } from '../ratelimit.js';
import { BTJ, putLabel, putFeedback, getCalibration, purgeBriefly, sweepsDue, verifyLabelRef } from '../labels.js';
import { purgeShares } from '../share.js';
import { purgeMock } from '../mock/store.js';
import { quarantineRequestError, stageCase, keepDays } from '../quarantine.js';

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
    if (body?.mode === 'btj') {
      // Beat the Judge: the visitor's own call on a curated draft, made before the judge's verdict was revealed.
      const human = body.human;
      if (human !== 'pass' && human !== 'fail') return json(400, { error: 'bad_label', message: 'Your call must be pass or fail.' });
      const id = typeof body.id === 'string' ? body.id : '';
      const rec = Object.hasOwn(BTJ, id) ? BTJ[id] : null;
      if (!rec) return json(400, { error: 'unknown_item', message: 'Unknown Beat the Judge item.' });
      item = { mode: 'btj', runId: id, judge: rec.judge, scores: rec.scores, human };
    } else if (body?.mode === 'feedback') {
      // Thumbs on a released live answer: needs the run's signed reference; no text is sent or stored.
      const vote = body.vote;
      if (vote !== 'up' && vote !== 'down') return json(400, { error: 'bad_vote', message: 'Vote must be up or down.' });
      const ref = verifyLabelRef(body.ref);
      if (!ref) return json(400, { error: 'bad_ref', message: 'This answer can no longer be rated (live answers can be rated for 24 hours).' });
      item = { mode: 'feedback', rid: ref.rid, judge: ref.judge, vote };
      // Opt-in "use my question as a test" on a thumbs-down (api/src/quarantine.js): the question must be the one
      // this reference's run answered.
      if (body.quarantine === true) {
        const bad = quarantineRequestError(body, ref);
        if (bad) return json(bad.status, { error: bad.error, message: bad.message });
        item.keep = { question: body.question, ref };
      }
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
      const stored = item.mode === 'btj' ? await putLabel({ visitor, ...item }) : await putFeedback({ visitor, ...item });
      let kept = null;
      if (item.keep) {
        const q = await stageCase({ visitor, ...item.keep });
        if (q.result === 'limited') {
          return json(429, { error: 'quarantine_limited', limit: q.limit, retry_after_s: q.retryAfter, stored, message: 'Your vote is saved, but no more questions can be kept as tests today.' },
            { 'Retry-After': String(q.retryAfter) });
        }
        // Staged and already-staged look the same, so the reply says nothing about what others sent.
        kept = { kept: true, days: keepDays() };
      }
      await purgeBriefly(m => console.log(m));
      return json(200, { ok: true, stored, judge: item.judge, ...(item.mode === 'btj' ? { human: item.human } : { vote: item.vote }), ...(kept ? { quarantine: kept } : {}), calibration: await getCalibration() });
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
