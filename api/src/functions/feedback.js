import { app } from '@azure/functions';
import { FEEDBACK } from '../feedback.js';

// 👍/👎 on released answers (Ask and live-eval turns) and "Disagree?" on goal-checker verdicts (api/src/feedback.js).
app.http('feedback', { methods: ['POST'], authLevel: 'anonymous', route: 'feedback', handler: (req, ctx) => FEEDBACK.post(req, ctx) });
