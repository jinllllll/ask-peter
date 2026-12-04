import { app } from '@azure/functions';
import { shareHandlers } from '../share.js';

// Shared run links (api/src/share.js). No list route: a link can only be read with its id.
const h = shareHandlers({ log: m => console.log(m) });

app.http('share', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'share',
  handler: h.create,
});

app.http('share-link', {
  methods: ['GET', 'DELETE'],
  authLevel: 'anonymous',
  route: 'share/{id}',
  handler: h.item,
});
