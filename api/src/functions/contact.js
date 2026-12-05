import { app } from '@azure/functions';
import { handleContact, handleContactClick, handleFormStart } from '../contact.js';

app.http('contact', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'contact',
  handler: (req, ctx) => handleContact(req, ctx),
});

app.http('contactStart', {
  methods: ['GET'],
  authLevel: 'anonymous',
  route: 'contact/start',
  handler: req => handleFormStart(req),
});

// Counts clicks on "Talk to Peter about this" under an answer (js/followups.js): one log line each, no visitor data.
app.http('contactClick', {
  methods: ['POST'],
  authLevel: 'anonymous',
  route: 'contact/click',
  handler: (req, ctx) => handleContactClick(req, ctx),
});