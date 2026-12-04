// Book language support for the print engine.
// Korean stays the default. English books get Latin typography: an OFL Latin face, dictionary
// hyphenation (Liang patterns via the ISC-licensed `hyphen` package), English front/back-matter
// labels, and the Amazon KDP paperback target (no interior bleed, 0.125" cover bleed, KDP spine).
import hyphenEnUs from 'hyphen/en-us/index.js';

export { detectBookLanguage, resolveBookLanguage } from './languageDetect';

export const BOOK_LABELS = {
  ko: {
    contents: '차례',
    untitled: '제목 없음',
    firstEdition: '초판 1쇄 펴낸날',
    author: '지은이',
    publisher: '펴낸곳',
    registration: '출판등록',
    contact: '연락처',
    price: '값'
  },
  en: {
    contents: 'Contents',
    untitled: 'Untitled',
    firstEdition: 'First edition',
    author: 'Author',
    publisher: 'Publisher',
    registration: 'Registration',
    contact: 'Contact',
    price: 'Price'
  }
};

export function labelsFor(language) {
  return BOOK_LABELS[language] || BOOK_LABELS.ko;
}

/** Price as printed in the colophon and on the back cover. */
export function priceText(language, price) {
  const raw = String(price ?? '').trim();
  if (!raw) return '';
  if (language === 'en') return raw;
  return `${raw.replace(/[^0-9,]/g, '')}원`;
}

const WORD_CORE_RE = /^([^A-Za-zÀ-ɏ]*)([A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’]*[A-Za-zÀ-ɏ])([^A-Za-zÀ-ɏ]*)$/;
const HYPHEN_MARK = '­';
const cache = new Map();

/**
 * Allowed hyphenation offsets (character indices into `word`, break before that index).
 * Words that already contain a hyphen, digits, capitalised short words, URLs etc. are left whole.
 * At least 2 letters stay before a break and 3 after it (English book convention).
 */
export function hyphenationPoints(word) {
  const value = String(word || '');
  if (cache.has(value)) return cache.get(value);
  let points = [];
  const m = value.match(WORD_CORE_RE);
  if (m && m[2].length >= 6 && !/[-–—/@.:0-9]/.test(m[2])) {
    const marked = hyphenEnUs.hyphenateSync(m[2], { hyphenChar: HYPHEN_MARK, minWordLength: 6 });
    let offset = m[1].length;
    let letters = 0;
    for (const ch of Array.from(marked)) {
      if (ch === HYPHEN_MARK) {
        const after = m[2].length - letters;
        if (letters >= 2 && after >= 3) points.push(offset);
        continue;
      }
      offset += 1;
      letters += 1;
    }
  }
  cache.set(value, points);
  return points;
}

// Amazon KDP paperback (black & white interior). Source: KDP Help "Set Trim Size, Bleed, and Margins"
// and "Paperback cover" pages: interior pages are single pages at trim size (no bleed for text-only
// books), cover bleed is 0.125" (3.2 mm), spine = page count × 0.002252" white / 0.0025" cream.
export const KDP_COVER_BLEED_MM = 3.175;
export const KDP_SPINE_MM_PER_PAGE = { white: 0.0572, cream: 0.0635 };

/** KDP minimum inside (gutter) margin in mm for a page count; outside/top/bottom minimum is 6.4 mm. */
export function kdpMinimumGutterMm(pageCount) {
  const n = Number(pageCount) || 0;
  if (n <= 150) return 9.6;
  if (n <= 300) return 12.7;
  if (n <= 500) return 15.9;
  if (n <= 700) return 19.1;
  return 22.3;
}
export const KDP_MIN_OUTSIDE_MM = 6.4;
export const KDP_PAGE_RANGE = { min: 24, max: 828 };

const OPENING_CONTEXT = new Set(Array.from(' \t\n([{<—–-/“‘"\''));

/**
 * Typographer's quotes for English text: "…" → “…”, '…' → ‘…’, it's → it’s.
 * Display-only: the manuscript keeps its characters, so the text-preservation check is unaffected.
 */
export function smartQuotes(value) {
  const list = Array.from(String(value ?? ''));
  if (!list.some((ch) => ch === '"' || ch === "'")) return String(value ?? '');
  return list.map((ch, i) => {
    if (ch !== '"' && ch !== "'") return ch;
    const prev = i === 0 ? ' ' : list[i - 1];
    const opening = OPENING_CONTEXT.has(prev);
    if (ch === '"') return opening ? '“' : '”';
    // Apostrophe inside or after a word; opening single quote only at a word start.
    return opening ? '‘' : '’';
  }).join('');
}
