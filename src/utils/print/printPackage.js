// Print production package: interior PDF + wrap cover PDF + cover guide + printer order sheet + preflight + manifest.
import { createStoredZip } from '../epubBuilder';
import { validateIsbn13 } from '../preflight';
import { buildInteriorPdf } from './interiorPdf';
import { buildCoverPdf, calculateSpineMm } from './coverPdf';
import { deriveCoverGenome } from './coverGenome';
import { inspectGeneratedPdf, evaluatePrintPackage } from './printPreflight';
import { DEFAULT_PRINT_OPTIONS } from './presets';
import { resolveBookLanguage, KDP_COVER_BLEED_MM, KDP_SPINE_MM_PER_PAGE, kdpMinimumGutterMm, KDP_MIN_OUTSIDE_MM, KDP_PAGE_RANGE } from './language';
import { analyzeForDesign } from './designAnalysis';
import { DESIGN_PROFILES, profileUsesSans } from './designProfiles';

export { DEFAULT_PRINT_OPTIONS };

export const PRINT_FONT_FILES = {
  regular: '/fonts/NanumMyeongjo-Regular.ttf',
  bold: '/fonts/NanumMyeongjo-Bold.ttf',
  extraBold: '/fonts/NanumMyeongjo-ExtraBold.ttf',
  license: '/fonts/OFL-NanumMyeongjo.txt',
  fallback: '/fonts/ooOSFallbackSerif-Regular.ttf',
  fallbackLicense: '/fonts/OFL-ooOSFallbackSerif.txt',
  sansRegular: '/fonts/NanumGothic-Regular.ttf',
  sansBold: '/fonts/NanumGothic-Bold.ttf',
  sansExtraBold: '/fonts/NanumGothic-ExtraBold.ttf',
  sansLicense: '/fonts/OFL-NanumGothic.txt',
  latinRegular: '/fonts/EBGaramond-Regular.ttf',
  latinBold: '/fonts/EBGaramond-SemiBold.ttf',
  latinExtraBold: '/fonts/EBGaramond-Bold.ttf',
  latinLicense: '/fonts/OFL-EBGaramond.txt'
};



// Characters outside Hangul/Latin/common punctuation (e.g. hanja) need the fallback face (≈4.9MB).
const PRIMARY_RANGE_RE = /[^\u0000-\u024f\u1100-\u11ff\u2000-\u206f\u2100-\u21ff\u2460-\u24ff\u3000-\u303f\u3130-\u318f\uac00-\ud7a3\uff00-\uffef\s]/;

export function needsFallbackFont(text) {
  return PRIMARY_RANGE_RE.test(String(text || '').normalize('NFC'));
}

export async function loadPrintFonts({ includeFallback = false, includeSans = false, includeLatin = false, fetcher = (url) => fetch(url) } = {}) {
  const load = async (url) => {
    const res = await fetcher(url);
    if (!res.ok) throw new Error(`서체 파일을 불러오지 못했습니다: ${url}`);
    return new Uint8Array(await res.arrayBuffer());
  };
  const [regular, bold, extraBold, license, fallback, fallbackLicense] = await Promise.all([
    load(PRINT_FONT_FILES.regular),
    load(PRINT_FONT_FILES.bold),
    load(PRINT_FONT_FILES.extraBold),
    load(PRINT_FONT_FILES.license),
    includeFallback ? load(PRINT_FONT_FILES.fallback) : Promise.resolve(null),
    includeFallback ? load(PRINT_FONT_FILES.fallbackLicense) : Promise.resolve(null)
  ]);
  const sans = includeSans
    ? await Promise.all([PRINT_FONT_FILES.sansRegular, PRINT_FONT_FILES.sansBold, PRINT_FONT_FILES.sansExtraBold, PRINT_FONT_FILES.sansLicense].map(load))
    : null;
  const latin = includeLatin
    ? await Promise.all([PRINT_FONT_FILES.latinRegular, PRINT_FONT_FILES.latinBold, PRINT_FONT_FILES.latinExtraBold, PRINT_FONT_FILES.latinLicense].map(load))
    : null;
  return {
    regular, bold, extraBold, license,
    ...(latin ? { latinRegular: latin[0], latinBold: latin[1], latinExtraBold: latin[2], latinLicense: latin[3] } : {}),
    ...(fallback ? { fallback, fallbackLicense } : {}),
    ...(sans ? { sansRegular: sans[0], sansBold: sans[1], sansExtraBold: sans[2], sansLicense: sans[3] } : {})
  };
}

const encoder = new TextEncoder();

async function sha256Hex(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : encoder.encode(String(bytes ?? ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map((v) => v.toString(16).padStart(2, '0')).join('');
}

function safeName(value = 'book') {
  return String(value || 'book').trim().replace(/[^0-9a-zA-Z가-힣_-]+/g, '_').replace(/^_+|_+$/g, '') || 'book';
}

// Detect JPEG colour model from SOF component count (1=Gray, 3=RGB/YCbCr, 4=CMYK).
export function sniffImage(bytes) {
  if (!bytes || bytes.length < 8) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50) {
    const colorType = bytes[25];
    return { type: 'png', colorSpace: colorType === 0 || colorType === 4 ? 'Gray' : 'RGB' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i < bytes.length - 9) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      const len = (bytes[i + 2] << 8) + bytes[i + 3];
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xcb && marker !== 0xc8) || (marker >= 0xcd && marker <= 0xcf)) {
        const comps = bytes[i + 9];
        return { type: 'jpg', colorSpace: comps === 4 ? 'CMYK' : comps === 1 ? 'Gray' : 'RGB' };
      }
      i += 2 + len;
    }
    return { type: 'jpg', colorSpace: 'unknown' };
  }
  return null;
}

function orderSheet({ title, author, publisher, isbn, interior, cover, options, files, generatedAt }) {
  const L = interior.layout;
  const rows = [
    '[인쇄 지시서] ooOS 자동 생성 — 인쇄소 확정 전 초안',
    '',
    `도서명        ${title || '제목 없음'}`,
    `저자          ${author || '-'}`,
    `출판사        ${publisher || '-'}`,
    `ISBN          ${isbn || '미입력'}`,
    '',
    '■ 판형·내지',
    `재단 크기      ${L.trimWidthMm} × ${L.trimHeightMm}mm`,
    `작업 크기      ${L.pdfWidthMm} × ${L.pdfHeightMm}mm (사방 도련 ${L.bleedMm}mm)`,
    `총 쪽수        ${interior.pageCount}쪽 (${L.pageMultiple}의 배수)`,
    `내지 도수      ${L.color}`,
    `내지 용지      ${options.interiorPaper || '[인쇄소 협의]'}`,
    `편집디자인    ${interior.design.label} (${interior.design.summary})`,
    `본문 서체      ${interior.design.language === 'en' ? 'EB Garamond' : '나눔명조'} ${L.bodySizePt}pt / 행간 ${L.leadingPt}pt / 쪽당 ${L.linesPerPage}행 / 제목 ${interior.design.headingFont}`,
    '',
    '■ 표지',
    `펼침 크기      ${cover.geometry.totalWidthMm} × ${cover.geometry.totalHeightMm}mm (도련 ${cover.geometry.bleedMm}mm 포함)`,
    `책등           ${cover.geometry.spineMm}mm (종이 두께 ${options.paperCaliperMm}mm/장 + 여유 ${options.coverAllowanceMm}mm로 계산 — 인쇄소 확정 필요)`,
    `날개           ${cover.geometry.flapMm ? `${cover.geometry.flapMm}mm` : '없음'}`,
    `표지 용지      ${options.coverPaper || '[인쇄소 협의]'}`,
    `제본           ${options.binding || '무선제본'}`,
    '',
    '■ 파일',
    ...files.map((name) => `- ${name}`),
    '',
    '■ 확인 필요(인쇄소)',
    '- PDF/X 규격 요구 여부와 색상 프로파일',
    '- 책등 폭 확정값 (확정 후 ooOS에서 표지 재생성)',
    '- 내지 도련 처리 기준, 제본 여백',
    '- 부수·납기·후가공(코팅, 박 등)',
    '',
    `생성 시각 ${generatedAt}`
  ];
  return rows.join('\n');
}

/**
 * Build the complete print package.
 * @param {object} input
 * @param {{regular:Uint8Array,bold:Uint8Array,extraBold:Uint8Array,license?:Uint8Array}} input.fonts
 */
export async function buildPrintPackage({
  title = '',
  author = '',
  isbn = '',
  manuscript = '',
  printSpec = {},
  options = {},
  fonts: sourceFonts,
  frontImage = null,
  photoAssets = [],
  generatedAt = new Date().toISOString()
} = {}) {
  const opts = { ...DEFAULT_PRINT_OPTIONS, ...options };
  const language = resolveBookLanguage(opts.language, `${title}\n${manuscript}`);
  const kdp = opts.target === 'kdp';
  if (kdp) {
    // Amazon KDP paperback: single interior pages at trim size (text-only books need no bleed),
    // 0.125" cover bleed, spine = page count × paper thickness, even page count (no signature padding).
    const paper = opts.kdpPaper === 'cream' ? 'cream' : 'white';
    opts.kdpPaper = paper;
    opts.paperCaliperMm = KDP_SPINE_MM_PER_PAGE[paper] * 2;
    opts.coverAllowanceMm = 0;
    if (options.pageMultiple === undefined) opts.pageMultiple = 2;
    opts.binding = opts.binding === '무선제본' ? 'KDP Paperback (perfect bound)' : opts.binding;
  }
  let fonts = sourceFonts;
  if (language === 'en') {
    if (!sourceFonts?.latinRegular || !sourceFonts?.latinBold || !sourceFonts?.latinExtraBold) {
      throw new Error('영문 책 조판에는 영문 서체(EB Garamond)가 필요합니다. 서체를 다시 불러와 주세요.');
    }
    // Latin faces take the serif roles; Nanum Myeongjo stays as the per-glyph fallback for any Hangul.
    fonts = {
      ...sourceFonts,
      regular: sourceFonts.latinRegular,
      bold: sourceFonts.latinBold,
      extraBold: sourceFonts.latinExtraBold,
      license: sourceFonts.latinLicense,
      fallback: sourceFonts.regular,
      fallbackLicense: sourceFonts.license
    };
  }
  // Fail closed on invalid production dimensions: never silently replace invalid values
  // with default dimensions, because the resulting PDFs could be printed incorrectly.
  const rawWidth = printSpec.trimWidthMm ?? 140;
  const rawHeight = printSpec.trimHeightMm ?? 210;
  const rawBleed = kdp ? 0 : (printSpec.bleedMm ?? 3);
  const rawMultiple = opts.pageMultiple ?? 4;
  const trimWidthMm = Number(rawWidth);
  const trimHeightMm = Number(rawHeight);
  const bleedMm = Number(rawBleed);
  const pageMultiple = Number(rawMultiple);
  if (!Number.isFinite(trimWidthMm) || trimWidthMm < 80 || trimWidthMm > 400 ||
      !Number.isFinite(trimHeightMm) || trimHeightMm < 80 || trimHeightMm > 400) {
    throw new Error('재단 크기는 가로·세로 각각 80~400mm 범위로 설정하세요.');
  }
  if (!Number.isFinite(bleedMm) || bleedMm < 0 || bleedMm > 15) {
    throw new Error('도련은 0~15mm 범위로 설정하세요. 인쇄소 규격을 우선 확인하세요.');
  }
  if (!Number.isInteger(pageMultiple) || pageMultiple < 2 || pageMultiple > 64) {
    throw new Error('제본 쪽수 배수는 2~64 사이의 정수로 설정하세요.');
  }
  if (!String(manuscript || '').trim()) {
    throw new Error('인쇄할 원고가 없습니다.');
  }
  const isbnCheck = validateIsbn13(isbn);
  const isbnText = isbnCheck.valid ? String(isbn || '').trim() : '';

  const analysis = analyzeForDesign(manuscript, { title });
  const designProfile = DESIGN_PROFILES[opts.designProfile] ? opts.designProfile : analysis.genre;
  const designSource = DESIGN_PROFILES[opts.designProfile] ? 'manual' : 'analysis';
  if (profileUsesSans(designProfile) && !fonts.sansBold) {
    throw new Error('이 편집디자인은 고딕 제목 서체가 필요합니다. 서체를 다시 불러와 주세요.');
  }

  const interior = await buildInteriorPdf({
    title,
    author,
    designProfile,
    density: opts.density || 'standard',
    optimize: opts.optimize !== false,
    publisher: opts.publisher,
    manuscript,
    isbn: isbnText,
    price: opts.price,
    firstEdition: opts.firstEdition,
    registration: opts.registration,
    contact: opts.contact,
    trimWidthMm,
    trimHeightMm,
    bleedMm,
    pageMultiple,
    language,
    fonts,
    generatedAt
  });

  const spineMm = calculateSpineMm({
    pageCount: interior.pageCount,
    paperCaliperMm: opts.paperCaliperMm,
    coverAllowanceMm: opts.coverAllowanceMm
  });

  let image = null;
  if (frontImage?.bytes) {
    const sniff = sniffImage(frontImage.bytes);
    if (!sniff) throw new Error('앞표지 이미지는 JPG 또는 PNG만 사용할 수 있습니다.');
    image = { bytes: frontImage.bytes, type: sniff.type, colorSpace: sniff.colorSpace };
  }

  const coverBleedMm = kdp ? KDP_COVER_BLEED_MM : bleedMm;
  const coverInput = {
    title,
    subtitle: opts.subtitle,
    author,
    publisher: opts.publisher,
    isbn: isbnText,
    price: opts.price,
    trimWidthMm,
    trimHeightMm,
    bleedMm: coverBleedMm,
    spineMm,
    flapMm: Number(opts.flapMm) || 0,
    frontImage: image,
    fonts,
    language,
    style: DESIGN_PROFILES[designProfile].cover,
    genome: opts.coverGenome === false ? null : deriveCoverGenome({
      manuscript,
      title,
      analysis,
      genre: designProfile,
      layout: opts.coverLayout,
      palette: opts.coverPalette
    }),
    generatedAt
  };
  const cover = await buildCoverPdf(coverInput);
  const coverGuide = await buildCoverPdf({ ...coverInput, guide: true });

  const interiorCheck = await inspectGeneratedPdf(interior.bytes, { trimWidthMm, trimHeightMm, bleedMm });
  const coverCheck = await inspectGeneratedPdf(cover.bytes, {
    trimWidthMm: cover.geometry.trimWidthMm,
    trimHeightMm: cover.geometry.trimHeightMm,
    bleedMm: coverBleedMm
  });

  const evaluation = evaluatePrintPackage({ interior, interiorCheck, cover, coverCheck, isbnCheck, pageMultiple });
  if (kdp) {
    // KDP-specific rules, checked against the generated layout (not assumed).
    const m = interior.layout.marginsMm;
    const minGutter = kdpMinimumGutterMm(interior.pageCount);
    const kdpChecks = [
      { key: 'kdpPageCount', label: 'KDP 쪽수 범위', severity: 'blocker', passed: interior.pageCount >= KDP_PAGE_RANGE.min && interior.pageCount <= KDP_PAGE_RANGE.max && interior.pageCount % 2 === 0, detail: `${interior.pageCount}쪽 (KDP ${KDP_PAGE_RANGE.min}~${KDP_PAGE_RANGE.max}쪽, 짝수)` },
      { key: 'kdpGutter', label: 'KDP 안쪽 여백', severity: 'blocker', passed: m.inner >= minGutter, detail: `${m.inner}mm ≥ ${minGutter}mm (${interior.pageCount}쪽 기준)` },
      { key: 'kdpOutside', label: 'KDP 바깥·위·아래 여백', severity: 'blocker', passed: Math.min(m.outer, m.top, m.bottom) >= KDP_MIN_OUTSIDE_MM, detail: `최소 ${Math.min(m.outer, m.top, m.bottom)}mm ≥ ${KDP_MIN_OUTSIDE_MM}mm` },
      { key: 'kdpInteriorBleed', label: 'KDP 내지 판형', severity: 'blocker', passed: interior.layout.bleedMm === 0, detail: `재단 크기 그대로 ${trimWidthMm}×${trimHeightMm}mm, 도련 없음(텍스트 책)` },
      { key: 'kdpCoverBleed', label: 'KDP 표지 도련', severity: 'blocker', passed: Math.abs(cover.geometry.bleedMm - KDP_COVER_BLEED_MM) < 0.06, detail: `${cover.geometry.bleedMm}mm (0.125in)` }
    ];
    evaluation.checks.push(...kdpChecks);
    kdpChecks.filter((c) => !c.passed).forEach((c) => evaluation.blockers.push(`${c.label}: ${c.detail}`));
    if (evaluation.blockers.length && evaluation.status !== 'BLOCKED') {
      evaluation.status = 'BLOCKED';
      evaluation.statusLabel = '자동검사 실패';
    }
  }

  const name = safeName(title || 'book');
  const interiorName = `print/${name}_내지_${trimWidthMm}x${trimHeightMm}_도련${bleedMm}mm_${interior.pageCount}p.pdf`;
  const coverName = `print/${name}_표지_${cover.geometry.totalWidthMm}x${cover.geometry.totalHeightMm}_책등${cover.geometry.spineMm}mm.pdf`;
  const guideName = `print/${name}_표지가이드_작업용.pdf`;

  // Photo assets are bundled with chapter assignments. They are NOT yet inserted into
  // the interior PDF; never mark a photo-containing job as print-ready.
  const photoFiles = [];
  const photoPlan = [];
  for (const [index, asset] of photoAssets.entries()) {
    const sniff = sniffImage(asset.bytes);
    if (!sniff || !['jpg', 'png'].includes(sniff.type)) throw new Error(`사진 ${index + 1}의 JPG/PNG 형식을 확인하지 못했습니다.`);
    const extension = sniff.type === 'jpg' ? 'jpg' : 'png';
    const safeOriginal = safeName(String(asset.name || `photo-${index + 1}`).replace(/\.[^.]+$/, '')).slice(0, 65);
    const fileName = `photos/${String(index + 1).padStart(3, '0')}_${safeOriginal}.${extension}`;
    photoFiles.push({ name: fileName, data: asset.bytes });
    photoPlan.push({
      file: fileName, originalName: asset.name, chapter: asset.chapter || null,
      chapterTitle: asset.chapterTitle || null, caption: asset.caption || '',
      rightsConfirmed: asset.rightsConfirmed === true, colorSpace: sniff.colorSpace,
      placement: 'chapter-assigned; awaiting editorial placement and print-resolution review'
    });
  }
  const report = {
    schema: 'onedaybooks.print-package.v1',
    generatedAt,
    status: photoPlan.length ? 'REVIEW_REQUIRED' : evaluation.status,
    statusLabel: photoPlan.length ? '사진 내지 배치·인쇄 적합성 검수 필요' : evaluation.statusLabel,
    book: { title, author, publisher: opts.publisher, isbn: isbnText || null, language, target: kdp ? 'kdp' : 'press' },
    analysis,
    design: { ...interior.design, source: designSource },
    interior: {
      file: interiorName,
      pageCount: interior.pageCount,
      layout: interior.layout,
      pages: interior.pages,
      chapters: interior.chapters,
      stats: interior.stats,
      completeness: interior.completeness,
      missingGlyphs: interior.missingGlyphs,
      structure: interior.structure.stats,
      pdfCheck: { ...interiorCheck, fonts: interiorCheck.fonts }
    },
    cover: {
      file: coverName,
      guideFile: guideName,
      geometry: cover.geometry,
      barcode: cover.report.barcode,
      image: cover.report.image,
      spineText: cover.report.spineText,
      design: cover.report.genome || null,
      pdfCheck: coverCheck
    },
    checks: evaluation.checks,
    blockers: [...evaluation.blockers, ...(photoPlan.length ? ['사진이 내지 PDF에 아직 삽입되지 않았습니다. 인쇄 발주 전 반드시 실제 페이지에 배치하고 재검수하세요.'] : [])],
    warnings: [...evaluation.warnings, ...photoPlan.filter((photo) => !photo.chapter).map((photo) => `${photo.originalName}: 장 미지정`), ...photoPlan.filter((photo) => !photo.rightsConfirmed).map((photo) => `${photo.originalName}: 사진 사용 권리 미확인`)],
    photos: { count: photoPlan.length, embeddedInInterior: false, plan: photoPlan },
    humanGates: evaluation.humanGates.map((gate) => ({ ...gate, approved: false })),
    options: opts
  };

  const payload = [
    { name: interiorName, data: interior.bytes },
    { name: coverName, data: cover.bytes },
    { name: guideName, data: coverGuide.bytes },
    ...photoFiles,
    ...(photoPlan.length ? [{ name: 'photos/장별_사진배치계획.json', data: JSON.stringify({ schema: 'onedaybooks.photo-plan.v1', warning: '사진 원본은 동봉했지만 내지 PDF에 아직 배치되지 않았습니다. 인쇄 전 편집자 확인 필수.', photos: photoPlan }, null, 2) }] : []),
    { name: 'print/인쇄지시서.txt', data: '' },
    { name: 'reports/print_preflight.json', data: JSON.stringify(report, null, 2) },
    ...(language === 'en'
      ? [{ name: 'licenses/OFL-EBGaramond.txt', data: fonts.license || 'SIL Open Font License 1.1 — EB Garamond' }]
      : [{ name: 'licenses/OFL-NanumMyeongjo.txt', data: fonts.license || 'SIL Open Font License 1.1 — Nanum Myeongjo' }]),
    ...(interior.sansUsed ? [{ name: 'licenses/OFL-NanumGothic.txt', data: fonts.sansLicense || 'SIL Open Font License 1.1 — Nanum Gothic' }] : []),
    ...(interior.layout.fonts.fallback
      ? (language === 'en'
        ? [{ name: 'licenses/OFL-NanumMyeongjo.txt', data: fonts.fallbackLicense || 'SIL Open Font License 1.1 — Nanum Myeongjo' }]
        : [{ name: 'licenses/OFL-ooOSFallbackSerif.txt', data: fonts.fallbackLicense || 'SIL Open Font License 1.1 — ooOS Fallback Serif (subset of Noto Serif KR)' }])
      : [])
  ];
  const orderIndex = payload.findIndex((file) => file.name === 'print/인쇄지시서.txt');
  payload[orderIndex].data = orderSheet({
    title,
    author,
    publisher: opts.publisher,
    isbn: isbnText,
    interior,
    cover,
    options: opts,
    files: [interiorName, coverName, guideName].map((n) => n.replace(/^print\//, '')),
    generatedAt
  });

  const manifestFiles = [];
  for (const file of payload) {
    const bytes = file.data instanceof Uint8Array ? file.data : encoder.encode(String(file.data));
    manifestFiles.push({ path: file.name, bytes: bytes.length, sha256: await sha256Hex(bytes) });
  }
  const manifest = { schema: 'onedaybooks.print-manifest.v1', generatedAt, algorithm: 'SHA-256', files: manifestFiles };
  const files = [...payload, { name: 'manifest/sha256.json', data: JSON.stringify(manifest, null, 2) }];

  return {
    blob: createStoredZip(files, 'application/zip'),
    fileName: `${name}_인쇄패키지.zip`,
    files: files.map((f) => f.name),
    report,
    manifest,
    interiorBytes: interior.bytes,
    interiorFileName: interiorName.replace(/^print\//, ''),
    coverBytes: cover.bytes
  };
}
