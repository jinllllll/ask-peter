// The System card's commit stamp (git_sha). The committed data/system_card.json carries none: a file can't name the
// commit it's committed in, and a stamp of the commit before is stale the moment it lands, so "regenerate after
// commit" would never end. The committed card is checked fresh by its input hash instead (tools/offline_checks.mjs),
// and the served copy is stamped at build time with the commit being deployed (tools/stamp_dist.mjs, the same version
// the assets get); build_dist --verify checks the two agree. A stamp therefore always names a commit whose CI checked
// the card against its inputs.
export const CARD = 'data/system_card.json';
export const STAMP = 'git_sha';

/** The served card's text with the deployed commit stamped in. */
export function stampCard(text, version) {
  const card = JSON.parse(text);
  if (!/^[0-9a-f]{7,40}$/.test(String(version))) throw new Error(`not a git sha: ${version}`);
  return JSON.stringify({ ...card, [STAMP]: version }, null, 2) + '\n';
}

/** Problems with a committed card's stamp: it must have none. */
export function committedStampProblems(card) {
  return card && STAMP in card ? [`${CARD} carries a ${STAMP} stamp: the committed card has none (it would name the commit before); regenerate it with node tools/system_card.mjs`] : [];
}

/** Problems with a built site's card: stamped, with the version its assets were stamped with (the v/<version>/ folders). */
export function servedStampProblems(card, versions) {
  if (!versions.length) return [`${CARD} is not stamped with the deployed commit: run tools/stamp_dist.mjs`];
  if (versions.length > 1) return [`more than one asset version in the deploy folder (${versions.join(', ')}): build into an empty folder`];
  return card?.[STAMP] === versions[0] ? [] : [`${CARD} is stamped ${card?.[STAMP] ?? 'with nothing'}, but the assets are ${versions[0]}: run tools/stamp_dist.mjs`];
}
