import { app } from '@azure/functions';
import { declareSiteHost } from '../aoai.js';
import { fitHandlers } from '../fit_http.js';

// This process is the site: model calls use the plain client under the site's own meters (api/src/aoai.js).
declareSiteHost();

// The fit check (api/src/fit.js, api/src/fit_http.js). Off unless FIT_ENABLED=true.
app.http('fit', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'fit',
  handler: fitHandlers().fit,
});
