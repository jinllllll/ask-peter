// Shared limits that the agent, the eval bar and the tools must agree on.
export const WORD_LIMIT = 130;   // max words in a suggested-question answer (the completeness bar)
// The daily canary (tools/canary.mjs, api/src/canary.js): the questions it asks a day, which is also the size of the
// canary's own daily bucket on the server.
export const CANARY_RUNS_PER_DAY = 7;
