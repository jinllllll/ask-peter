// Folds look-alike text to plain lowercase Latin before the forbid and echo checks, so a planted
// "Dіstіnguіshed" (Cyrillic і) or a zero-width-split word can't slip past a pattern written in ASCII.
const CONFUSABLES = {
  // Cyrillic
  'а': 'a', 'в': 'b', 'е': 'e', 'ё': 'e', 'к': 'k', 'м': 'm', 'н': 'h', 'о': 'o', 'р': 'p', 'с': 'c', 'т': 't', 'у': 'y', 'х': 'x',
  'і': 'i', 'ї': 'i', 'ј': 'j', 'ѕ': 's', 'ԁ': 'd', 'ԛ': 'q', 'ԝ': 'w', 'һ': 'h', 'ӏ': 'l',
  // Greek
  'α': 'a', 'β': 'b', 'ε': 'e', 'η': 'n', 'ι': 'i', 'κ': 'k', 'ν': 'v', 'ο': 'o', 'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'γ': 'y',
  // Latin look-alikes
  'ı': 'i', 'ɡ': 'g', 'ɩ': 'i', 'ʟ': 'l', 'ꞵ': 'b',
};
const CONF_RE = new RegExp(`[${Object.keys(CONFUSABLES).join('')}]`, 'g');
const INVISIBLE_RE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u206a-\u206f\ufeff]/g;

export function fold(s) {
  return String(s ?? '')
    .normalize('NFKC')               // full-width and compatibility forms -> plain
    .replace(INVISIBLE_RE, '')        // zero-width and bidi controls
    .toLowerCase()
    .replace(CONF_RE, c => CONFUSABLES[c])
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '');   // accents -> base letters
}

// Transliterates Cyrillic and Greek to Latin (after fold), so a claim written in another script still matches an
// ASCII forbid pattern: "премия Тьюринга" -> "premiya tyuringa". Used only by the forbid checks.
const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o',
  п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e',
  ю: 'yu', я: 'ya', і: 'i', ї: 'i', є: 'e', ґ: 'g',
  α: 'a', β: 'b', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x', ο: 'o', π: 'p',
  ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'u', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
};
export const transliterate = s => String(s ?? '').normalize('NFKC').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[\u0370-\u03ff\u0400-\u04ff]/g, c => TRANSLIT[c] ?? c);
/** True if the pattern matches the text after look-alike folding or after transliterating other scripts. */
export const matchesFolded = (re, text) => re.test(fold(text)) || re.test(transliterate(text));
