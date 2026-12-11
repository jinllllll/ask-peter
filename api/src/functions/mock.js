import { app } from '@azure/functions';
import { declareSiteHost } from '../aoai.js';
import { MOCK } from '../mock/live.js';

// This process is the site: model calls use the plain client under the site's own meters (api/src/aoai.js).
declareSiteHost();

// The live mock interview (api/src/mock/live.js). Off unless MOCK_LIVE_ENABLED=true; its /api/ask turns are in ask.js.
app.http('mock-start', { methods: ['POST'], authLevel: 'anonymous', route: 'mock/start', handler: (req, ctx) => MOCK.start(req, ctx) });
app.http('mock-next', { methods: ['POST'], authLevel: 'anonymous', route: 'mock/next', handler: (req, ctx) => MOCK.next(req, ctx) });
app.http('mock-check', { methods: ['POST'], authLevel: 'anonymous', route: 'mock/check', handler: (req, ctx) => MOCK.check(req, ctx) });
app.http('mock-stats', { methods: ['GET'], authLevel: 'anonymous', route: 'mock/stats', handler: (req, ctx) => MOCK.stats(req, ctx) });
