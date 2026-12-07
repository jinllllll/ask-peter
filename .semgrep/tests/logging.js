// Test cases for .semgrep/rules/logging.yaml (semgrep --test).
async function handler(req, ctx) {
  const body = JSON.parse(await readBody(req, 2000));
  const question = body.question;
  const client = clientIp(req);
  // ruleid: sensitive-data-in-logs
  ctx.log('question', question);
  // ruleid: sensitive-data-in-logs
  ctx.error(`bad request from ${client.ip}`);
  // ruleid: sensitive-data-in-logs
  console.log('xff', req.headers.get('x-forwarded-for'));
  // ruleid: sensitive-data-in-logs
  context.warn('salt', process.env.RATE_SALT);
  for await (const ev of runAgent(question)) {
    // ruleid: sensitive-data-in-logs
    if (ev.type === 'answer') console.debug(ev.text);
  }
  // ok: sensitive-data-in-logs
  ctx.log('question length', question.length);
  // ok: sensitive-data-in-logs
  ctx.log('visitor', visitorHash(client.ip, '20260101'));
  // ok: sensitive-data-in-logs
  ctx.error('rate limiter unavailable', new Error('timeout'));
  // ok: sensitive-data-in-logs
  console.log(`retention purge: ${3} label rows deleted`);
  // ok: sensitive-data-in-logs
  ctx.log('endpoint', process.env.AZURE_OPENAI_ENDPOINT);
  // ok: sensitive-data-in-logs
  ctx.log(runLogLine({ runId: req.headers.get('x-ms-invocation-id'), outcome: 'released', events: [] }));
  // ok: sensitive-data-in-logs
  ctx.log(fitLogLine({ runId: req.headers.get('x-ms-invocation-id'), outcome: 'released', calls: [] }));
  // ruleid: object-dump-in-api-logs
  console.log('state', JSON.stringify({ n: 1 }));
}
