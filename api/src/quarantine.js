import { createHmac, timingSafeEqual } from 'node:crypto';
import { odata } from '@azure/data-tables';
import { salt, dayKey, tableClient, countQuarantine } from './ratelimit.js';
import { cleanQuestion } from './client.js';
import { scrubQuestion } from './share.js';

/*
 * "Use my question as a test": opt-in, and off unless QUARANTINE_ENABLED=true.
 *
 * With it on, a released live answer's label_ref also carries qh, an HMAC of the question the run answered (key
 * derived from RATE_SALT), so the browser can offer the checkbox and the server can check that the question it is
 * sent is the one this visitor asked. A thumbs-down with `quarantine: true` stages the question for Peter's review
 * in a private table (QUARANTINE_TABLE, default 'quarantine', created on first use):
 *   question  scrubbed of emails, phone numbers, links and @handles (share.js scrubQuestion), at most 300 characters
 *   day       the UTC day it was staged (YYYYMMDD); expires: the day it is deleted (at most 30 days later)
 *   judge     the judge's verdict and scores from the signed reference
 * No IP, visitor hash, run id, user agent or time of day (Table Storage keeps its own last-write Timestamp on every
 * row; nothing here reads it). The row key is an HMAC (same secret) of the normalized
 * scrubbed text, so one question is staged once however many visitors send it; it isn't the visitor hash.
 * Rows are deleted once expired: when a duplicate finds one, and by the retention sweep (labels.js maybePurge),
 * which runs from API traffic and the daily GET /api/calibration. Peter turns a staged question into a synthetic
 * test case with tools/quarantine.mjs, which never writes the staged wording to the repository and deletes the row.
 */

export const quarantineEnabled = () => process.env.QUARANTINE_ENABLED === 'true';
export const MAX_DAYS = 30;
/** Days a staged question is kept: QUARANTINE_DAYS, clamped to 1–30 (the consent text promises at most 30). */
export const keepDays = () => Math.min(MAX_DAYS, Math.max(1, Math.round(Number(process.env.QUARANTINE_DAYS) || MAX_DAYS)));
const TABLE = process.env.QUARANTINE_TABLE || 'quarantine';
export const PK = 'case';
const DAY_MS = 86400 * 1000;
const MAX_Q = 300;

const qKey = () => createHmac('sha256', salt()).update('quarantine-question-v1').digest();
/** The label_ref's qh: binds a reference to the question its run answered, as the agent ran it. */
export const questionTag = q => createHmac('sha256', qKey()).update(cleanQuestion(q)).digest('base64url').slice(0, 22);

/** Scrubbed text folded for de-duplication: case, punctuation and spacing don't make a new case. */
export const normalizeCase = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
export const caseKey = scrubbed => createHmac('sha256', salt()).update(`quarantine-case|${normalizeCase(scrubbed)}`).digest('hex').slice(0, 32);

/** The row a staged question becomes. Nothing about the visitor goes in. */
export function caseRow({ question, ref, now = new Date() }) {
  const text = scrubQuestion(cleanQuestion(question));
  return {
    partitionKey: PK, rowKey: caseKey(text), v: 1, question: text,
    day: dayKey(now), expires: dayKey(new Date(now.getTime() + keepDays() * DAY_MS)),
    judge: ref.judge, scores: JSON.stringify(ref.scores ?? {}),
  };
}

/**
 * Checks an opt-in that came with a vote, given its verified label_ref. Null when it can be staged; otherwise
 * { status, error, message }. The kill switch comes first.
 */
export function quarantineRequestError(body, ref) {
  if (!quarantineEnabled()) return { status: 503, error: 'quarantine_disabled', message: 'Keeping questions as tests is switched off right now.' };
  if (body?.vote !== 'down') return { status: 400, error: 'bad_quarantine', message: 'Only a thumbs-down can be kept as a test.' };
  if (typeof ref?.qh !== 'string') return { status: 400, error: 'bad_quarantine', message: "This answer can't be kept as a test." };
  const q = typeof body.question === 'string' ? body.question : '';
  if (!cleanQuestion(q) || q.length > MAX_Q * 2) return { status: 400, error: 'question_mismatch', message: "That isn't the question this answer was for." };
  const want = Buffer.from(ref.qh), got = Buffer.from(questionTag(q));
  if (want.length !== got.length || !timingSafeEqual(want, got)) return { status: 400, error: 'question_mismatch', message: "That isn't the question this answer was for." };
  return null;
}

let client, ready;
async function table() {
  client ??= tableClient(TABLE);
  // Create on first use; an existing table (or a role that can't create tables) is fine.
  ready ??= client.createTable().catch(() => {});
  await ready;
  return client;
}

/**
 * Stages one question: { result: 'staged' | 'duplicate' } or, past a daily cap, { result: 'limited', limit, retryAfter }.
 * `visitor` (the daily visitor hash) is used only for the per-visitor cap and is never stored with the case.
 * A duplicate counts toward the caps too, so the response can't tell anyone what others have sent.
 */
export async function stageCase({ visitor, question, ref, now = new Date() }, deps = {}) {
  const t = deps.table ?? await table();
  const count = deps.count ?? countQuarantine;
  const row = caseRow({ question, ref, now });
  const rl = await count(visitor, now);
  if (!rl.ok) return { result: 'limited', limit: rl.limit, retryAfter: rl.retryAfter };
  try {
    await t.createEntity(row);
    return { result: 'staged' };
  } catch (e) {
    if (e.statusCode !== 409) throw e;
  }
  // Already staged. An expired copy the sweep hasn't reached yet is replaced, so the new one gets its full time.
  let old = null;
  try { old = await t.getEntity(PK, row.rowKey); } catch (e) { if (e.statusCode !== 404) throw e; }
  if (old && old.expires <= row.day) {
    try { await t.updateEntity(row, 'Replace', { etag: old.etag }); return { result: 'staged' }; } catch (e) { if (e.statusCode !== 404 && e.statusCode !== 412) throw e; }
  }
  return { result: 'duplicate' };
}

/**
 * Deletes staged questions whose expiry day has come (in batches of 500). Never creates the table: with nothing
 * ever staged there is nothing to delete. { deleted, failed, done }.
 */
export async function purgeQuarantine(now = new Date(), deps = {}) {
  const t = deps.table ?? (client ??= tableClient(TABLE));
  const today = dayKey(now);
  let deleted = 0, failed = 0;
  try {
    const old = t.listEntities({ queryOptions: { filter: odata`PartitionKey eq ${PK} and expires le ${today}`, select: ['RowKey'] } });
    for await (const e of old) {
      try { await t.deleteEntity(PK, e.rowKey); deleted++; } catch (err) { if (err.statusCode !== 404) failed++; }
      if (deleted + failed >= 500) break;
    }
  } catch (e) {
    if (e.statusCode !== 404) throw e;   // no table yet
  }
  return { deleted, failed, done: deleted + failed < 500 };
}
