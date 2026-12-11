// USD per 1M tokens, Azure OpenAI Global Standard list prices; used for the spend caps and the shown estimate.
// Keyed by model name (what the trace shows), not deployment name.
export const PRICES = {
  'gpt-4.1-mini': { in: 0.40, cached: 0.10, out: 1.60 }, 'gpt-5-mini': { in: 0.25, cached: 0.025, out: 2.00 },
  'text-embedding-3-small': { in: 0.02, out: 0 },
};
