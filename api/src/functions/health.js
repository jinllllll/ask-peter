import { app } from '@azure/functions';
import { healthHandler } from '../health.js';

app.http('health', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'health',
  handler: healthHandler(),
});
