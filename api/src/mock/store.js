// Storage for the live mock interview (api/src/mock/live.js): three kinds of rows, each built from an allowlist.
//
// - Run state (table MOCK_TABLE, default "mockruns", partition "run", row key = the run's random 128-bit id): only what
//   the server itself produced: the interviewer's cleaned questions and reasons, each turn's answer as the visitor was
//   shown it (released text, or "[withheld]"), its verdict word, the checker's results, timings and costs. Never a
//   draft, judge text or anything a client sent. Deleted an hour after the run expires (30 minutes after it starts).
// - Outcome records (same table, partition "outcome"): one per finished or stopped run, numbers and fixed words only
//   (date, goal, outcome, turns, item counts, per-turn verdict words, escapes, latency, cost). No text, no visitor or
//   run id. GET /api/mock/stats aggregates them. Kept, like the site's other counts.
// - Transcripts (table MOCK_TRANSCRIPT_TABLE, default "mocktranscripts", never served by any endpoint): the same
//   questions and shown answers with the checker's results, kept 30 days for Peter's review, then deleted by the
//   retention sweep. No visitor data. A visitor's 👍/👎 on a turn, "suggest this as a test case" and "Disagree?" on a
//   verdict (api/src/feedback.js) are checked against the run's row, or this transcript once the row is gone, and refer
//   to it by run id and turn.
import { odata } from '@azure/data-tables';
import { randomBytes } from 'node:crypto';
import { tableClient } from '../ratelimit.js';
import { pickState, outcomeRecord, transcriptDoc } from './state.js';

const RUNS = process.env.MOCK_TABLE || 'mockruns';
const TRANSCRIPTS = process.env.MOCK_TRANSCRIPT_TABLE || 'mocktranscripts';
export const TRANSCRIPT_DAYS = 30;
export const RUN_TTL_MS = 30 * 60 * 1000;
const PURGE_GRACE_MS = 60 * 60 * 1000;

const missing = e => e?.statusCode === 404;
const dayOf = ms => new Date(ms).toISOString().slice(0, 10);

/** A fresh run id: 128 random bits, base64url (22 characters). */
export const newRunId = () => randomBytes(16).toString('base64url');

/** Row-level store over two lazily created tables (`runs()`, `transcripts()` resolve to Table clients). */
export function mockStore({ runs, transcripts }) {
  const get = async (pk, rk) => { try { return await (await runs()).getEntity(pk, rk); } catch (e) { if (missing(e)) return null; throw e; } };
  return {
    async createRun(id, state) {
      await (await runs()).createEntity({ partitionKey: 'run', rowKey: id, state: JSON.stringify(state), expires: new Date(state.expires_at) });
    },
    /** { state, etag } or null when there is no such run. */
    async getRun(id) {
      const row = await get('run', id);
      if (!row) return null;
      let state;
      try { state = JSON.parse(row.state); } catch { return null; }
      return { state, etag: row.etag };
    },
    /** Replaces the run's state if nobody wrote it since `etag`: the new etag, or null (nothing written) when someone did. */
    async putRun(id, state, etag) {
      try {
        const r = await (await runs()).updateEntity({ partitionKey: 'run', rowKey: id, state: JSON.stringify(state), expires: new Date(state.expires_at) }, 'Replace', { etag });
        return r?.etag || 'written';
      } catch (e) { if (e?.statusCode === 412 || missing(e)) return null; throw e; }
    },
    async putOutcome(record, at = Date.now()) {
      const rk = `${String(9999999999999 - at).padStart(13, '0')}-${randomBytes(4).toString('hex')}`;
      await (await runs()).createEntity({ partitionKey: 'outcome', rowKey: rk, rec: JSON.stringify(record) });
    },
    /** Every outcome record, newest first (at most `max`). */
    async listOutcomes(max = 5000) {
      const out = [];
      const rows = (await runs()).listEntities({ queryOptions: { filter: odata`PartitionKey eq 'outcome'`, select: ['RowKey', 'rec'] } });
      for await (const r of rows) {
        if (r.partitionKey && r.partitionKey !== 'outcome') continue;
        try { out.push({ rk: r.rowKey, rec: JSON.parse(r.rec) }); } catch { /* skip a damaged row */ }
        if (out.length >= max) break;
      }
      return out.sort((a, b) => (a.rk < b.rk ? -1 : 1)).map(x => x.rec);
    },
    async putTranscript(id, doc, at = Date.now()) {
      const t = await transcripts();
      await t.upsertEntity({ partitionKey: 'run', rowKey: id, doc: JSON.stringify(doc), day: dayOf(at), expires: dayOf(at + TRANSCRIPT_DAYS * 86400000) }, 'Replace');
    },
    /** A finished run's private transcript, or null when there is none (never served; feedback checks turns against it). */
    async getTranscript(id) {
      let row;
      try { row = await (await transcripts()).getEntity('run', id); } catch (e) { if (missing(e)) return null; throw e; }
      try { return JSON.parse(row.doc); } catch { return null; }
    },
    /**
     * Deletes up to `max` run rows past their expiry (plus an hour) and transcripts past their 30 days. A run still
     * active when it expired (the visitor left mid-run) first gets its outcome record and transcript, as stopped.
     */
    async purgeExpired(now = Date.now(), max = 50) {
      let deleted = 0, failed = 0;
      const self = this;
      const sweep = async (client, filter, keep, pk, before = null) => {
        let t;
        try { t = await client(); } catch { failed++; return; }
        try {
          for await (const r of t.listEntities({ queryOptions: { filter, select: ['PartitionKey', 'RowKey', 'expires', ...(before ? ['state'] : [])] } })) {
            if (deleted + failed >= max) break;
            if ((r.partitionKey && r.partitionKey !== pk) || keep(r)) continue;
            try { if (before) await before(r); await t.deleteEntity(pk, r.rowKey); deleted++; } catch (e) { if (!missing(e)) failed++; }
          }
        } catch (e) { if (!missing(e)) failed++; }
      };
      const abandoned = async r => {
        const cur = await self.getRun(r.rowKey);
        if (!cur) return;
        let s;
        try { s = pickState(cur.state); } catch { return; }
        if (s.status !== 'active' || s.recorded || !s.goal) return;
        Object.assign(s, { status: 'stopped', stop_reason: 'expired', termination: 'stopped', recorded: true });
        // Claim the run before recording it: of two purges that read the same row, only the one whose ETag-checked
        // write lands records it; the other writes nothing.
        if (!(await self.putRun(r.rowKey, s, cur.etag))) return;
        await self.putOutcome(outcomeRecord(s, now), now);
        await self.putTranscript(r.rowKey, transcriptDoc(s), now);
      };
      const cutoff = new Date(now - PURGE_GRACE_MS);
      await sweep(runs, odata`PartitionKey eq 'run' and expires lt ${cutoff}`, r => !(new Date(r.expires) < cutoff), 'run', abandoned);
      const today = dayOf(now);
      await sweep(transcripts, odata`PartitionKey eq 'run' and expires le ${today}`, r => !(String(r.expires) <= today), 'run');
      return { deleted, failed, done: deleted + failed < max };
    },
  };
}

let runsClient, transcriptsClient, runsReady, transcriptsReady;
async function runsTable() {
  runsClient ??= tableClient(RUNS);
  runsReady ??= runsClient.createTable().catch(() => {});   // created on first use; an existing table is fine
  await runsReady;
  return runsClient;
}
async function transcriptsTable() {
  transcriptsClient ??= tableClient(TRANSCRIPTS);
  transcriptsReady ??= transcriptsClient.createTable().catch(() => {});
  await transcriptsReady;
  return transcriptsClient;
}
export const STORE = mockStore({ runs: runsTable, transcripts: transcriptsTable });

/** The daily retention sweep (GET /api/calibration): expired run rows and transcripts, without creating either table. */
export async function purgeMock(log = () => {}, max = 500) {
  let r, t;
  try { r = tableClient(RUNS); t = tableClient(TRANSCRIPTS); } catch { return 'ok'; }
  const res = await mockStore({ runs: async () => r, transcripts: async () => t }).purgeExpired(Date.now(), max);
  if (res.deleted || res.failed) log(`mock purge: ${res.deleted} expired rows deleted${res.failed ? `, ${res.failed} failed` : ''}`);
  return res.failed ? 'failed' : 'ok';
}

