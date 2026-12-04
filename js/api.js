// Where the API lives. Empty (the default) means the same origin: Static Web Apps' managed Functions under /api.
// The fallback deploy (deploy/FALLBACK.md) sets <meta name="api-base" content="https://<function-app-host>"> at build
// time, and the API answers cross-origin for the site's own origin only. Anything but a bare https origin is ignored.
const meta = typeof document !== 'undefined' ? document.querySelector('meta[name="api-base"]')?.content?.trim() || '' : '';
export const API_BASE = /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(meta) ? meta.replace(/\/+$/, '') : '';
/** The URL for an API path such as '/api/ask'. */
export const api = path => API_BASE + path;