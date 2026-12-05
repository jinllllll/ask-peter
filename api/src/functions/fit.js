import { app } from '@azure/functions';
import { fitHandlers } from '../fit_http.js';

// The fit check (api/src/fit.js, api/src/fit_http.js). Off unless FIT_ENABLED=true.
app.http('fit', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'fit',
  handler: fitHandlers().fit,
});
