// Lightweight language detection (no hyphenation patterns) so the /os UI can use it without the print engine.

const HANGUL_RE = /[가-힯ᄀ-ᇿ㄰-㆏]/g;
const LATIN_RE = /[A-Za-zÀ-ɏ]/g;

/** 'en' when the manuscript is essentially Latin script; otherwise 'ko'. */
export function detectBookLanguage(text = '') {
  const value = String(text || '');
  const hangul = (value.match(HANGUL_RE) || []).length;
  const latin = (value.match(LATIN_RE) || []).length;
  if (latin < 40) return 'ko';
  return hangul / (hangul + latin) < 0.02 ? 'en' : 'ko';
}

export function resolveBookLanguage(requested, text) {
  return requested === 'en' || requested === 'ko' ? requested : detectBookLanguage(text);
}
