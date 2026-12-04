import { app } from '@azure/functions';
import { handleContact, handleFormStart } from '../contact.js';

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
