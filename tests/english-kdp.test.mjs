// English books and the Amazon KDP target. Run: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildPrintPackage } from '../src/utils/print/printPackage';
import { detectBookLanguage } from '../src/utils/print/languageDetect';
import { hyphenationPoints, smartQuotes, kdpMinimumGutterMm, priceText } from '../src/utils/print/language';
import { breakLine } from '../src/utils/print/koreanLineBreak';
import { parseBookStructure } from '../src/utils/print/bookStructure';

const font = (name) => new Uint8Array(fs.readFileSync(path.join('public/fonts', name)));
const FONTS = {
  regular: font('NanumMyeongjo-Regular.ttf'),
  bold: font('NanumMyeongjo-Bold.ttf'),
  extraBold: font('NanumMyeongjo-ExtraBold.ttf'),
  license: font('OFL-NanumMyeongjo.txt'),
  latinRegular: font('EBGaramond-Regular.ttf'),
  latinBold: font('EBGaramond-SemiBold.ttf'),
  latinExtraBold: font('EBGaramond-Bold.ttf'),
  latinLicense: font('OFL-EBGaramond.txt')
};

const PARA = 'Every conversation about money begins long before anyone opens their mouth. "How much do you actually need?" she asked, and the question hung in the air. Psychologists describe a pattern of anticipatory avoidance that is remarkably common among conscientious people, and Park Eungyu (박은규) has heard it for years.';

function englishManuscript(chapters = 5, paras = 12) {
  const out = ['The Money Interview'];
  for (let c = 1; c <= chapters; c += 1) {
    out.push(`Chapter ${c} The Question Behind the Question`);
    for (let p = 0; p < paras; p += 1) {
      if (p === 5) out.push('## A Short Exercise');
      if (p === 9) out.push('* * *');
      const words = PARA.split(' ');
      const k = (c * 7 + p * 5) % words.length;
      out.push(`${[...words.slice(k), ...words.slice(0, k)].join(' ')} Paragraph ${c}.${p}.`);
    }
  }
  return out.join('\n\n');
}

test('language detection: Latin manuscript is English, Hangul manuscript stays Korean', () => {
  assert.equal(detectBookLanguage(englishManuscript(1, 3)), 'en');
  assert.equal(detectBookLanguage('그날 아침, 지하철 2호선은 평소보다 7분 늦게 도착했다. '.repeat(10)), 'ko');
  assert.equal(detectBookLanguage('짧은 글 short'), 'ko');
});

test('hyphenation: dictionary points, 2 letters before and 3 after, punctuation kept', () => {
  assert.deepEqual(hyphenationPoints('uncomfortable'), [2, 5, 9]);
  const pts = hyphenationPoints('"conversation,');
  assert.ok(pts.length > 0 && pts.every((p) => p >= 3 && p <= '"conversation,'.length - 4));
  assert.deepEqual(hyphenationPoints('well-known'), []);
  assert.deepEqual(hyphenationPoints('ISBN979'), []);
});

test('line breaking with hyphens stays lossless', () => {
  const text = PARA.repeat(3);
  const measure = (w) => Array.from(w).length * 5;
  const lines = breakLine(text, { width: 300, measure, spaceWidth: 2.5, hyphenate: hyphenationPoints, hyphenWidth: 3 });
  assert.equal(lines.map((l) => l.words.join('')).join(''), text.replace(/\s+/g, ''));
  assert.ok(lines.some((l) => l.hyphen), 'expected at least one hyphenated line');
  for (let i = 2; i < lines.length; i += 1) assert.ok(!(lines[i].hyphen && lines[i - 1].hyphen && lines[i - 2].hyphen), 'no more than two hyphens in a row');
});

test('smart quotes and price text', () => {
  assert.equal(smartQuotes('"How much?" she asked. It\'s \'fine\'.'), '“How much?” she asked. It’s ‘fine’.');
  assert.equal(priceText('en', '$16.99'), '$16.99');
  assert.equal(priceText('ko', '18,000'), '18,000원');
  assert.equal(kdpMinimumGutterMm(120), 9.6);
  assert.equal(kdpMinimumGutterMm(320), 15.9);
});

test('English chapter labels keep their word space; Korean labels stay compact', () => {
  const en = parseBookStructure('Chapter 3 Rehearsing Generosity\n\nText.');
  assert.equal(en.chapters[0].label, 'Chapter 3');
  const ko = parseBookStructure('제 3 장 아침의 질문\n\n본문.');
  assert.equal(ko.chapters[0].label, '제3장');
});

test('KDP 6x9 English package: lossless, Latin fonts, KDP geometry and checks pass', async () => {
  const res = await buildPrintPackage({
    title: 'The Money Interview',
    author: 'Eungyu Park',
    manuscript: englishManuscript(),
    printSpec: { trimWidthMm: 152.4, trimHeightMm: 228.6, bleedMm: 3 },
    options: { publisher: 'Papyrus Solution', price: '$16.99', firstEdition: '2027', target: 'kdp', kdpPaper: 'white' },
    fonts: FONTS,
    generatedAt: '2026-12-05T00:00:00.000Z'
  });
  const r = res.report;
  assert.equal(r.status, 'PRINT_CANDIDATE', JSON.stringify(r.blockers));
  assert.equal(r.book.language, 'en');
  assert.equal(r.interior.completeness.match, true);
  assert.equal(r.interior.missingGlyphs.length, 0);
  assert.equal(r.interior.layout.bleedMm, 0);
  assert.equal(r.interior.pageCount % 2, 0);
  assert.ok(r.interior.layout.fonts.body.includes('EBGaramond'));
  assert.ok(r.interior.layout.fonts.fallback, 'Hangul in an English book uses the Korean fallback face');
  assert.ok(r.interior.stats.splitWords > 0, 'hyphenation used');
  // Latin lines justify on word gaps; letter-spacing is capped at an invisible 0.004 em.
  assert.ok(r.interior.stats.maxLetterSpacingEm <= 0.0041, String(r.interior.stats.maxLetterSpacingEm));
  for (const key of ['kdpPageCount', 'kdpGutter', 'kdpOutside', 'kdpInteriorBleed', 'kdpCoverBleed']) {
    assert.ok(r.checks.find((c) => c.key === key)?.passed, key);
  }
  const g = r.cover.geometry;
  assert.equal(g.bleedMm, 3.175);
  assert.equal(g.spineMm, Math.round(r.interior.pageCount * 0.0572 * 10) / 10);
  assert.ok(res.files.includes('licenses/OFL-EBGaramond.txt'));
  assert.ok(!r.warnings.some((w) => w.startsWith('정가가 비어')));
});

test('English package without Latin fonts fails clearly', async () => {
  const { latinRegular, latinBold, latinExtraBold, ...koreanOnly } = FONTS;
  await assert.rejects(() => buildPrintPackage({
    title: 'The Money Interview', author: 'Eungyu Park', manuscript: englishManuscript(1, 4),
    options: { language: 'en' }, fonts: koreanOnly
  }), /영문 서체/);
});
