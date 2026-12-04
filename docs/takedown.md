# Taking down a shared run

Use this when someone asks for a `/t/{id}` link to come down (their own question, someone else's details, or anything that shouldn't be public). A visitor who still has the delete token can remove their own link from the share panel; this runbook is for the owner, who doesn't need the token.

1. **Get the id.** It's the 22 characters after `/t/` in the link. Don't paste the link's content into issues or chat.
2. **Run the takedown** from a checkout with `api/local.settings.json` (it needs `RATE_STORAGE_TABLE_URL`) and the Azure CLI signed in:

   ```
   node tools/share_takedown.mjs <id>
   ```

   It deletes the share row (the link then shows "This link doesn't exist."), removes the id from `data/breaks.json` if a "Reported break" banner was published for it, and deletes the private snapshot `.private/breaks/<id>.json`. Add `--keep-snapshot` to keep the snapshot when it's evidence for a fix that hasn't shipped. It prints only the id and what it removed, never the question or the answer. Running it again is safe: it reports that nothing is left.
3. **If `data/breaks.json` changed,** commit it and deploy, so the banner goes too. Remove any matching `data/hall_of_fame.json` entry by hand only if the person asked for their credit to go as well (entries hold a GitHub login, not the share id).
4. **Check** that `https://peterjin.dev/t/<id>` shows "This link doesn't exist."

Expired links need nothing: the daily sweep deletes rows after their 1–90 days. A question the same visitor offered as a test (a thumbs-down with "use my question as a test") is a separate, scrubbed row with its own 30-day expiry: `node tools/quarantine.mjs list`, then `node tools/quarantine.mjs discard <key>` (or `drop-case <id>` for a case already added to `evals/cases.json`).
