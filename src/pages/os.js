import Head from 'next/head';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  analyzeManuscript,
  buildPrintProofHtml,
  buildProductionReport,
  safeAutoFix
} from '../utils/onedaybooksEngine';
import { extractDocx } from '../utils/docxReader';
import { buildEpub } from '../utils/epubBuilder';
import { buildReleaseBundle } from '../utils/releaseBuilder';
import {
  deleteSnapshot,
  getSnapshot,
  listProjectLibrary,
  listSnapshots,
  saveSnapshot
} from '../utils/projectStore';
import { evaluateReleaseReadiness } from '../utils/preflight';
import { evaluatePrintPdf, inspectPdfBytes, inspectPdfFile } from '../utils/pdfPreflight';
import { DEFAULT_PRINT_OPTIONS, PRINT_HUMAN_GATES, TRIM_PRESETS } from '../utils/print/presets';
import { analyzeForDesign } from '../utils/print/designAnalysis';
import { parseBookStructure } from '../utils/print/bookStructure';
import { ACCENT_COLORS, ACCENT_STYLES, DENSITY_OPTIONS, DESIGN_PROFILES, REFERENCE_ACCENT_PRESETS, profileUsesSans } from '../utils/print/designProfiles';
import { COVER_LAYOUTS, COVER_PALETTES } from '../utils/print/coverGenome';
import { createPrintJobTicket } from '../utils/printJobTicket';
import { curatedCollections, curatedReferencesFor, recommendDesignProfiles } from '../data/designReferences';

const STAGES = [
  { key: 'intake', label: '원고 접수', note: '원고와 저자 정보' },
  { key: 'scope', label: '출판 설정', note: '제작 범위와 권리' },
  { key: 'production', label: '제작', note: '교정과 디자인' },
  { key: 'qa', label: '품질 검수', note: '출력과 권리 확인' },
  { key: 'approval', label: '최종 승인', note: '저자 확인' },
  { key: 'release', label: '출간', note: '인쇄와 유통' },
  { key: 'measure', label: '성과 분석', note: '시간과 비용' }
];

const QA_GATES = [
  { key: 'editorial', label: 'Editorial', note: '문장·구조·편집 기준 통과' },
  { key: 'rights', label: 'Rights', note: '텍스트·이미지·폰트 권리 확인' },
  { key: 'preflight', label: 'Preflight', note: '출력·전자책 파일 사전검사' },
  { key: 'version', label: 'Version', note: '최종 승인본과 배포본 버전 일치' }
];

const EMPTY_PROJECT = {
  projectId: '',
  title: '',
  author: '',
  objective: '전자책',
  isbn: '',
  printSpec: {
    expectedPages: '',
    trimWidthMm: 140,
    trimHeightMm: 210,
    bleedMm: 3
  },
  printOptions: { ...DEFAULT_PRINT_OPTIONS },
  printGates: {
    printerSpec: false,
    proofApproved: false,
    coverApproved: false,
    colophon: false
  },
  stageIndex: 0,
  startedAt: null,
  internalCompletedAt: null,
  humanMinutes: 0,
  interventionCount: 0,
  qa: {
    editorial: false,
    rights: false,
    preflight: false,
    version: false
  },
  notes: '',
  approval: null,
  fileName: '',
  charCount: 0
};

function createProjectId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return `project-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function fmtSnapshotTime(value) {
  if (!value) return '';
  return new Date(value).toLocaleString('ko-KR', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function fmtDuration(ms) {
  if (!ms || ms < 0) return '0분';
  const min = Math.floor(ms / 60000);
  const sec = Math.floor((ms % 60000) / 1000);
  if (min >= 60) return `${Math.floor(min / 60)}시간 ${min % 60}분`;
  return `${min}분 ${sec}초`;
}

function splitTextIntoChunks(text, maxChars = 8500) {
  const input = String(text || '');
  if (!input) return [];
  const chunks = [];
  let start = 0;

  while (start < input.length) {
    const limit = Math.min(start + maxChars, input.length);
    if (limit === input.length) {
      chunks.push(input.slice(start));
      break;
    }

    const slice = input.slice(start, limit);
    // Preserve every original character, including blank lines and whitespace.
    const paragraphBoundary = slice.lastIndexOf('\n\n');
    const lineBoundary = slice.lastIndexOf('\n');
    const boundary = paragraphBoundary >= Math.floor(maxChars / 3)
      ? paragraphBoundary + 2
      : lineBoundary >= Math.floor(maxChars / 3) ? lineBoundary + 1 : maxChars;

    chunks.push(input.slice(start, start + boundary));
    start += boundary;
  }

  return chunks;
}

export default function OneDayBooksOS() {
  const [project, setProject] = useState(EMPTY_PROJECT);
  const [approverName, setApproverName] = useState('');
  const [approvalError, setApprovalError] = useState('');
  const [approvalHash, setApprovalHash] = useState({ source: '', digest: '' });
  const [now, setNow] = useState(Date.now());
  const [loaded, setLoaded] = useState(false);
  const [manuscript, setManuscript] = useState('');
  const [processedManuscript, setProcessedManuscript] = useState('');
  const [engineAnalysis, setEngineAnalysis] = useState(null);
  const [engineRunAt, setEngineRunAt] = useState(null);
  const [fileError, setFileError] = useState('');
  const [uploadStatus, setUploadStatus] = useState('idle');
  const [pasteDraft, setPasteDraft] = useState('');
  const [showPaste, setShowPaste] = useState(false);
  const manuscriptInputRef = useRef(null);
  const [aiAccessKey, setAiAccessKey] = useState('');
  const [aiMode, setAiMode] = useState('proofread');
  const [aiStatus, setAiStatus] = useState('idle');
  const [aiProgress, setAiProgress] = useState({ current: 0, total: 0 });
  const [aiDraft, setAiDraft] = useState('');
  const [aiChanges, setAiChanges] = useState([]);
  const [aiWarnings, setAiWarnings] = useState([]);
  const [aiError, setAiError] = useState('');
  const [aiHealth, setAiHealth] = useState({ status: 'checking', gatewayAuthAvailable: null, model: '' });
  const [printPdfReport, setPrintPdfReport] = useState(null);
  const [printPdfError, setPrintPdfError] = useState('');
  const [epubResult, setEpubResult] = useState(null);
  const [epubError, setEpubError] = useState('');
  const [releaseResult, setReleaseResult] = useState(null);
  const [releaseError, setReleaseError] = useState('');
  const [releaseBuilding, setReleaseBuilding] = useState(false);
  const [printPkg, setPrintPkg] = useState(null);
  const [printPkgError, setPrintPkgError] = useState('');
  const [printPkgBuilding, setPrintPkgBuilding] = useState(false);
  const [coverImageFile, setCoverImageFile] = useState(null);
  const [photoAssets, setPhotoAssets] = useState([]);
  const [photoError, setPhotoError] = useState('');
  const [snapshots, setSnapshots] = useState([]);
  const [projectLibrary, setProjectLibrary] = useState([]);
  const [libraryError, setLibraryError] = useState('');
  const [snapshotError, setSnapshotError] = useState('');
  const [snapshotSaving, setSnapshotSaving] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const autoRestoreRef = useRef(false);
  const photoAssetsRef = useRef([]);
  useEffect(() => { photoAssetsRef.current = photoAssets; }, [photoAssets]);
  useEffect(() => () => { photoAssetsRef.current.forEach((asset) => URL.revokeObjectURL(asset.previewUrl)); }, []);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('onedaybooks-os-project');
      if (saved) {
        const parsed = { ...EMPTY_PROJECT, ...JSON.parse(saved) };
        if (!parsed.projectId) parsed.projectId = createProjectId();
        setProject(parsed);
      } else {
        setProject({ ...EMPTY_PROJECT, projectId: createProjectId() });
      }
      const sessionKey = window.sessionStorage.getItem('onedaybooks-os-access-key');
      if (sessionKey) setAiAccessKey(sessionKey);
    } catch (_) {
      setProject({ ...EMPTY_PROJECT, projectId: createProjectId() });
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    window.localStorage.setItem('onedaybooks-os-project', JSON.stringify(project));
  }, [project, loaded]);

  useEffect(() => {
    if (!loaded) return;
    try {
      if (aiAccessKey) window.sessionStorage.setItem('onedaybooks-os-access-key', aiAccessKey);
      else window.sessionStorage.removeItem('onedaybooks-os-access-key');
    } catch (_) {}
  }, [aiAccessKey, loaded]);

  useEffect(() => {
    let cancelled = false;

    fetch('/api/editorial-ai')
      .then((response) => response.json())
      .then((payload) => {
        if (cancelled) return;
        setAiHealth({
          status: payload?.ok ? 'ready' : 'error',
          gatewayAuthAvailable: !!payload?.gatewayAuthAvailable,
          model: payload?.model || ''
        });
      })
      .catch(() => {
        if (!cancelled) {
          setAiHealth({ status: 'error', gatewayAuthAvailable: null, model: '' });
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!loaded || !project.projectId || autoRestoreRef.current) return;

    let cancelled = false;
    listSnapshots(project.projectId, 12)
      .then((rows) => {
        if (cancelled) return;
        setSnapshots(rows);
        const latest = rows[0];
        if (latest && !manuscript) {
          setProject({ ...EMPTY_PROJECT, ...(latest.project || {}), projectId: latest.projectId });
          setManuscript(latest.manuscript || '');
          setProcessedManuscript(latest.processedManuscript || '');
          setAiDraft('');
          setEngineAnalysis(latest.engineAnalysis || analyzeManuscript(latest.processedManuscript || latest.manuscript || ''));
          setEngineRunAt(latest.processedManuscript ? latest.createdAt : null);
        }
        autoRestoreRef.current = true;
      })
      .catch((error) => {
        if (!cancelled) setSnapshotError(error?.message || '버전 기록을 불러오지 못했습니다.');
        autoRestoreRef.current = true;
      });

    return () => {
      cancelled = true;
    };
  }, [loaded, project.projectId]);

  useEffect(() => {
    if (!loaded) return;
    listProjectLibrary()
      .then(setProjectLibrary)
      .catch((error) => setLibraryError(error?.message || '저장된 책을 확인하지 못했습니다.'));
  }, [loaded, snapshots, project.projectId]);

  async function openSavedProject(item) {
    if (!item?.snapshotId) return;
    try {
      setLibraryError('');
      // Save the current work before switching. Failure blocks the switch.
      if (manuscript || processedManuscript || project.title) {
        await saveSnapshot({
          projectId: project.projectId || createProjectId(),
          label: '다른 책으로 전환하기 전 자동 저장',
          project,
          manuscript,
          processedManuscript,
          aiDraft,
          engineAnalysis
        });
      }
      const snapshot = await getSnapshot(item.snapshotId);
      if (!snapshot) throw new Error('저장된 원고를 찾지 못했습니다.');
      autoRestoreRef.current = true;
      restoreVersion(snapshot);
      setSnapshots(await listSnapshots(snapshot.projectId, 12));
      setPhotoAssets((old) => { old.forEach((asset) => URL.revokeObjectURL(asset.previewUrl)); return []; });
      setPrintPdfReport(null);
      setPrintPkg(null);
      setPrintPkgError('');
      setLibraryError('');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (error) {
      setLibraryError(error?.message || '책을 열지 못했습니다.');
    }
  }

  async function startNewBook() {
    try {
      setLibraryError('');
      if (manuscript || processedManuscript || project.title) {
        await saveSnapshot({
          projectId: project.projectId || createProjectId(),
          label: '새 책 만들기 전 자동 저장',
          project,
          manuscript,
          processedManuscript,
          aiDraft,
          engineAnalysis
        });
      }
      // resetProject confirms the intent and does not delete historical snapshots.
      resetProject();
    } catch (error) {
      setLibraryError('기존 원고를 저장하지 못해 새 책 시작을 중단했습니다: ' + (error?.message || '저장 오류'));
    }
  }

  function goToWorkspace() {
    document.getElementById('ooos-manuscript-intake')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const internalElapsed = useMemo(() => {
    if (!project.startedAt) return 0;
    const end = project.internalCompletedAt || now;
    return Math.max(0, end - project.startedAt);
  }, [project.startedAt, project.internalCompletedAt, now]);

  const qaCount = Object.values(project.qa).filter(Boolean).length;
  const printPdfEvaluation = useMemo(
    () => evaluatePrintPdf(printPdfReport, project.printSpec || EMPTY_PROJECT.printSpec),
    [printPdfReport, project.printSpec]
  );
  const printJobTicket = useMemo(() => createPrintJobTicket({
    title: project.title,
    author: project.author,
    isbn: project.isbn,
    pages: project.printSpec?.expectedPages,
    trimWidthMm: project.printSpec?.trimWidthMm,
    trimHeightMm: project.printSpec?.trimHeightMm,
    bleedMm: project.printSpec?.bleedMm
  }), [project.title, project.author, project.isbn, project.printSpec]);
  const releaseReadiness = useMemo(() => evaluateReleaseReadiness({
    project,
    manuscript,
    processedManuscript,
    engineAnalysis,
    aiStatus,
    aiWarnings,
    epubResult,
    releaseResult,
    printPdfEvaluation
  }), [
    project,
    manuscript,
    processedManuscript,
    engineAnalysis,
    aiStatus,
    aiWarnings,
    epubResult,
    releaseResult,
    printPdfEvaluation
  ]);
  const publicationReady =
    project.stageIndex >= 4 &&
    qaCount === QA_GATES.length &&
    releaseReadiness.ready;
  const withinTarget = internalElapsed > 0 && internalElapsed <= 60 * 60 * 1000;

  function addPhotoFiles(files) {
    setPhotoError('');
    const chosen = Array.from(files || []);
    if (!chosen.length) return;
    const accepted = [];
    const skipped = [];
    for (const file of chosen) {
      if (!['image/jpeg', 'image/png'].includes(file.type) || file.size > 20 * 1024 * 1024) {
        skipped.push(file.name);
        continue;
      }
      const match = file.name.match(/(?:제?\s*(\d{1,2})\s*장|ch(?:apter)?[_ -]?(\d{1,2}))/i);
      const proposedChapter = match ? String(Number(match[1] || match[2])) : '';
      accepted.push({
        id: createProjectId(), file, name: file.name,
        previewUrl: URL.createObjectURL(file),
        chapter: photoChapters.some((ch) => ch.id === proposedChapter) ? proposedChapter : '',
        caption: '', rightsConfirmed: false
      });
    }
    setPhotoAssets((previous) => [...previous, ...accepted]);
    if (skipped.length) setPhotoError(`JPG/PNG 또는 20MB 이하가 아닌 파일 ${skipped.length}개를 제외했습니다.`);
  }

  function updatePhoto(id, field, value) {
    setPhotoAssets((assets) => assets.map((asset) => asset.id === id ? { ...asset, [field]: value } : asset));
  }

  function removePhoto(id) {
    setPhotoAssets((assets) => assets.filter((asset) => {
      if (asset.id === id) URL.revokeObjectURL(asset.previewUrl);
      return asset.id !== id;
    }));
  }

  function updateField(key, value) {
    setProject((p) => ({ ...p, [key]: value }));
  }

  function updatePrintSpec(key, value) {
    setProject((p) => ({
      ...p,
      printSpec: {
        ...(p.printSpec || EMPTY_PROJECT.printSpec),
        [key]: value
      }
    }));
  }

  const printOptions = { ...DEFAULT_PRINT_OPTIONS, ...(project.printOptions || {}) };
  const printGates = { ...EMPTY_PROJECT.printGates, ...(project.printGates || {}) };
  const printGatesPassed = PRINT_HUMAN_GATES.every((gate) => printGates[gate.key]);
  // A signed production approval applies only to this exact local work state.
  // Any edit to manuscript, project metadata, gates or generated package invalidates it.
  const approvalScope = JSON.stringify({
    projectId: project.projectId,
    title: project.title,
    author: project.author,
    isbn: project.isbn,
    objective: project.objective,
    printSpec: project.printSpec,
    printOptions: project.printOptions,
    manuscript,
    processedManuscript,
    qa: project.qa,
    printGates,
    packageGeneratedAt: printPkg?.report?.generatedAt || null,
    packageStatus: printPkg?.report?.status || null
  });
  // Store only a SHA-256 digest; never copy the full manuscript into localStorage.
  useEffect(() => {
    let cancelled = false;
    if (!globalThis.crypto?.subtle) return undefined;
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(approvalScope))
      .then((buffer) => {
        if (cancelled) return;
        const digest = Array.from(new Uint8Array(buffer), (v) => v.toString(16).padStart(2, '0')).join('');
        setApprovalHash({ source: approvalScope, digest });
      })
      .catch(() => { if (!cancelled) setApprovalHash({ source: '', digest: '' }); });
    return () => { cancelled = true; };
  }, [approvalScope]);
  const currentApprovalDigest = approvalHash.source === approvalScope ? approvalHash.digest : '';
  const signedApproval = currentApprovalDigest && project.approval?.scope === currentApprovalDigest ? project.approval : null;
  const paperProduction = /종이책/.test(project.objective || '');
  const approvalBlockers = [
    ...(!manuscript?.trim() ? ['원고 미등록'] : []),
    ...(!project.title?.trim() || !project.author?.trim() ? ['책 제목·저자 확인 필요'] : []),
    ...(qaCount !== QA_GATES.length ? ['출간 검수 4항목 승인 필요'] : []),
    ...(paperProduction && (!printPkg?.report || printPkg.report.status !== 'PRINT_CANDIDATE') ? ['인쇄 패키지 자동검수 통과 필요'] : []),
    ...(paperProduction && !printGatesPassed ? ['인쇄 전 사람 승인 완료 필요'] : []),
    ...(!paperProduction && !releaseReadiness.ready ? ['전자책 출간 검사 통과 필요'] : [])
  ];

  const designAnalysis = useMemo(() => {
    const source = processedManuscript || manuscript;
    return source ? analyzeForDesign(source, { title: project.title }) : null;
  }, [processedManuscript, manuscript, project.title]);
  const designProfiles = useMemo(
    () => recommendDesignProfiles(engineAnalysis || {}, { genre: designAnalysis?.genre }),
    [engineAnalysis, designAnalysis?.genre]
  );
  const curatedReferences = useMemo(
    () => curatedReferencesFor(designAnalysis?.genre),
    [designAnalysis?.genre]
  );
  const photoChapters = useMemo(() => {
    const text = processedManuscript || manuscript;
    if (!text) return [];
    return parseBookStructure(text, { title: project.title }).chapters.map((ch, index) => ({
      id: String(index + 1),
      title: ch.title || ch.label || `${index + 1}장`
    }));
  }, [processedManuscript, manuscript, project.title]);
  const chosenProfile = DESIGN_PROFILES[printOptions.designProfile]
    ? printOptions.designProfile
    : designAnalysis?.genre || 'humanities';
  const trimPresetKey = (TRIM_PRESETS.find((preset) =>
    Number(project.printSpec?.trimWidthMm) === preset.widthMm &&
    Number(project.printSpec?.trimHeightMm) === preset.heightMm
  ) || {}).key || 'custom';

  function updatePrintOption(key, value) {
    setProject((p) => ({
      ...p,
      printOptions: { ...DEFAULT_PRINT_OPTIONS, ...(p.printOptions || {}), [key]: value }
    }));
  }

  function applyTrimPreset(key) {
    const preset = TRIM_PRESETS.find((item) => item.key === key);
    if (!preset) return;
    setProject((p) => ({
      ...p,
      printSpec: {
        ...(p.printSpec || EMPTY_PROJECT.printSpec),
        trimWidthMm: preset.widthMm,
        trimHeightMm: preset.heightMm
      }
    }));
  }

  function togglePrintGate(key) {
    setProject((p) => ({
      ...p,
      printGates: { ...EMPTY_PROJECT.printGates, ...(p.printGates || {}), [key]: !(p.printGates || {})[key] }
    }));
  }

  function startProject() {
    setProject((p) => ({
      ...p,
      startedAt: p.startedAt || Date.now(),
      stageIndex: Math.max(p.stageIndex, 0)
    }));
  }

  function moveStage(nextIndex) {
    setProject((p) => {
      const internalDone = nextIndex >= 4 && !p.internalCompletedAt
        ? Date.now()
        : p.internalCompletedAt;
      return {
        ...p,
        stageIndex: Math.max(0, Math.min(STAGES.length - 1, nextIndex)),
        internalCompletedAt: internalDone
      };
    });
  }

  function addHumanMinutes(minutes) {
    setProject((p) => ({
      ...p,
      humanMinutes: p.humanMinutes + minutes,
      interventionCount: p.interventionCount + 1
    }));
  }

  function toggleQa(key) {
    setProject((p) => ({
      ...p,
      qa: { ...p.qa, [key]: !p.qa[key] }
    }));
  }


  async function approveProductionHandoff() {
    setApprovalError('');
    if (!approverName.trim()) {
      setApprovalError('승인자 이름을 입력하세요.');
      return;
    }
    if (!currentApprovalDigest) {
      setApprovalError('원고 검증값을 준비하지 못했습니다. 보안 연결에서 다시 시도해 주세요.');
      return;
    }
    if (approvalBlockers.length) {
      setApprovalError('승인을 진행할 수 없습니다: ' + approvalBlockers.join(' · '));
      return;
    }
    const approval = {
      schema: 'ooos.production-approval.v1',
      signedAt: new Date().toISOString(),
      approver: approverName.trim(),
      projectId: project.projectId,
      scope: currentApprovalDigest,
      packageFile: paperProduction ? printPkg?.fileName : releaseResult?.fileName || null,
      mode: paperProduction ? 'print' : 'digital',
      status: 'INTERNAL_SIGNOFF_ONLY'
    };
    // Persist before showing success; IndexedDB failure must not create false approval.
    try {
      await saveSnapshot({
        projectId: project.projectId,
        label: '제작 인계 승인 · ' + approval.approver,
        project: { ...project, approval },
        manuscript,
        processedManuscript,
        aiDraft,
        engineAnalysis
      });
      setProject((current) => ({ ...current, approval }));
      setSnapshots(await listSnapshots(project.projectId, 12));
    } catch (error) {
      setApprovalError('승인 기록 저장에 실패했습니다: ' + (error?.message || '로컬 저장 오류'));
    }
  }

  function downloadProductionHandoff() {
    if (!signedApproval || approvalBlockers.length) {
      setApprovalError('현재 원고와 제작 파일에 유효한 승인 기록이 없습니다. 다시 검수하고 승인하세요.');
      return;
    }
    const payload = {
      schema: 'ooos.production-handoff.v1',
      status: 'INTERNAL_SIGNOFF_ONLY',
      notice: '이 파일은 내부 제작 인계 문서이며 실제 인쇄소 발주나 납품 승인을 의미하지 않습니다.',
      generatedAt: new Date().toISOString(),
      approval: { ...signedApproval, scope: undefined },
      book: { title: project.title, author: project.author, isbn: project.isbn, objective: project.objective },
      printSpec: paperProduction ? project.printSpec : null,
      packageName: signedApproval.packageFile,
      packageStatus: paperProduction ? printPkg?.report?.status : releaseReadiness.ready ? 'CHECKS_PASSED' : 'BLOCKED',
      checks: paperProduction ? printPkg?.report?.checks : releaseReadiness.checks,
      humanGates: { editorial: project.qa, print: paperProduction ? printGates : null },
      warnings: paperProduction ? printPkg?.report?.warnings : releaseReadiness.warnings,
      externalStepsRequired: paperProduction ? ['인쇄소 PDF 사양 재확인', '교정쇄 승인', '실제 발주와 배송'] : ['유통사 EPUB 검증', '유통 계약과 등록']
    };
    const safeTitle = (project.title || 'book').replace(/[^0-9a-zA-Z가-힣_-]+/g, '_');
    downloadText(`${safeTitle}_production_handoff.json`, JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  }

  function resetProject() {
    if (!window.confirm('현재 프로젝트 기록을 초기화할까요?')) return;
    const newProject = { ...EMPTY_PROJECT, projectId: createProjectId() };
    setProject(newProject);
    setManuscript('');
    setPhotoAssets((assets) => { assets.forEach((asset) => URL.revokeObjectURL(asset.previewUrl)); return []; });
    setPhotoError('');
    setProcessedManuscript('');
    setEngineAnalysis(null);
    setEngineRunAt(null);
    setFileError('');
    setAiStatus('idle');
    setAiProgress({ current: 0, total: 0 });
    setPrintPdfReport(null);
    setPrintPdfError('');
    setAiDraft('');
    setAiChanges([]);
    setAiWarnings([]);
    setAiError('');
    setEpubResult(null);
    setEpubError('');
    setReleaseResult(null);
    setReleaseError('');
    setReleaseBuilding(false);
    setSnapshots([]);
    setSnapshotError('');
    setSnapshotSaving(false);
    autoRestoreRef.current = true;
  }

  async function persistVersion(label = '수동 저장', overrides = {}) {
    setSnapshotSaving(true);
    setSnapshotError('');

    try {
      const nextProject = {
        ...(overrides.project || project),
        projectId: (overrides.project || project).projectId || createProjectId()
      };

      if (!project.projectId) setProject(nextProject);

      await saveSnapshot({
        projectId: nextProject.projectId,
        label,
        project: nextProject,
        manuscript: overrides.manuscript ?? manuscript,
        processedManuscript: overrides.processedManuscript ?? processedManuscript,
        aiDraft: overrides.aiDraft ?? aiDraft,
        engineAnalysis: overrides.engineAnalysis ?? engineAnalysis
      });

      const rows = await listSnapshots(nextProject.projectId, 12);
      setSnapshots(rows);
    } catch (error) {
      setSnapshotError(error?.message || '버전 저장에 실패했습니다.');
    } finally {
      setSnapshotSaving(false);
    }
  }

  function restoreVersion(snapshot) {
    if (!snapshot) return;
    setProject({ ...EMPTY_PROJECT, ...(snapshot.project || {}), projectId: snapshot.projectId });
    setManuscript(snapshot.manuscript || '');
    setProcessedManuscript(snapshot.processedManuscript || '');
    setAiDraft('');
    setAiChanges([]);
    setAiWarnings([]);
    setAiError('');
    setEngineAnalysis(snapshot.engineAnalysis || analyzeManuscript(snapshot.processedManuscript || snapshot.manuscript || ''));
    setEngineRunAt(snapshot.processedManuscript ? snapshot.createdAt : null);
    setReleaseResult(null);
    setEpubResult(null);
  }

  async function removeVersion(snapshotId) {
    try {
      await deleteSnapshot(snapshotId);
      setSnapshots((rows) => rows.filter((row) => row.id !== snapshotId));
    } catch (error) {
      setSnapshotError(error?.message || '버전 삭제에 실패했습니다.');
    }
  }

  function downloadBlob(name, blob) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function downloadText(name, content, type = 'text/plain;charset=utf-8') {
    downloadBlob(name, new Blob([content], { type }));
  }

  function runProductionEngine() {
    if (!manuscript) return;
    const result = safeAutoFix(manuscript);
    setProcessedManuscript(result.text);
    setEngineAnalysis(result.analysis);
    setEngineRunAt(Date.now());
    setProject((p) => ({
      ...p,
      stageIndex: Math.max(p.stageIndex, 3),
      notes: p.notes
    }));
  }

  function exportCleanManuscript() {
    if (!processedManuscript) return;
    const safeTitle = (project.title || 'manuscript').replace(/[^0-9a-zA-Z가-힣_-]+/g, '_');
    downloadText(`${safeTitle}_clean.txt`, processedManuscript);
  }

  function exportPrintProof() {
    if (!processedManuscript) return;
    const safeTitle = (project.title || 'book').replace(/[^0-9a-zA-Z가-힣_-]+/g, '_');
    const html = buildPrintProofHtml({
      title: project.title || '제목 없음',
      author: project.author || '',
      manuscript: processedManuscript,
      printSpec: project.printSpec
    });
    downloadText(`${safeTitle}_proof.html`, html, 'text/html;charset=utf-8');
  }

  function exportEpub() {
    const source = processedManuscript || manuscript;
    if (!source) return;
    setEpubError('');

    try {
      const result = buildEpub({
        title: project.title,
        author: project.author,
        manuscript: source,
        isbn: project.isbn,
        publisher: 'OneDayBooks'
      });

      const safeTitle = (project.title || 'book').replace(/[^0-9a-zA-Z가-힣_-]+/g, '_');
      downloadBlob(`${safeTitle}.epub`, result.blob);

      const checksPassed = Object.values(result.technicalChecks).every(Boolean);
      setEpubResult({
        identifier: result.identifier,
        metadata: result.metadata,
        technicalChecks: result.technicalChecks,
        checksPassed,
        generatedAt: Date.now()
      });

      setProject((p) => ({
        ...p,
        stageIndex: Math.max(p.stageIndex, 3)
      }));
    } catch (error) {
      setEpubError(error?.message || 'EPUB 생성 중 오류가 발생했습니다.');
    }
  }

  async function exportReleaseBundle() {
    if (!manuscript) return;

    setReleaseBuilding(true);
    setReleaseError('');

    try {
      const source = processedManuscript || safeAutoFix(manuscript).text;
      const result = await buildReleaseBundle({
        title: project.title,
        author: project.author,
        objective: project.objective,
        isbn: project.isbn,
        originalText: manuscript,
        processedText: source,
        printSpec: project.printSpec
      });

      downloadBlob(result.fileName, result.blob);
      setReleaseResult({
        generatedAt: result.generatedAt,
        files: result.files,
        epubIdentifier: result.epubIdentifier,
        manifest: result.manifest,
        checksPassed: Object.values(result.technicalChecks).every(Boolean)
      });

      setProject((p) => ({
        ...p,
        stageIndex: Math.max(p.stageIndex, 3)
      }));
    } catch (error) {
      setReleaseError(error?.message || '출판 파일 생성 중 오류가 발생했습니다.');
    } finally {
      setReleaseBuilding(false);
    }
  }

  async function buildBookNow() {
    if (!manuscript) return;
    if (/종이책/.test(project.objective || '')) {
      await exportPrintPackage();
    } else {
      await exportReleaseBundle();
    }
  }

  async function exportPrintPackage() {
    if (!manuscript) return;
    setPrintPkgBuilding(true);
    setPrintPkgError('');

    try {
      const source = processedManuscript || safeAutoFix(manuscript).text;
      // Loaded on demand: pdf-lib + fonts are only needed when a print package is built.
      const printModule = await import('../utils/print/printPackage');
      const fonts = await printModule.loadPrintFonts({
        includeFallback: printModule.needsFallbackFont(
          `${source}${project.title}${project.author}${printOptions.publisher}${printOptions.subtitle}`
        ),
        includeSans: profileUsesSans(chosenProfile)
      });
      const frontImage = coverImageFile
        ? { bytes: new Uint8Array(await coverImageFile.arrayBuffer()) }
        : null;
      const result = await printModule.buildPrintPackage({
        title: project.title,
        author: project.author,
        isbn: project.isbn,
        manuscript: source,
        printSpec: project.printSpec || EMPTY_PROJECT.printSpec,
        options: printOptions,
        fonts,
        frontImage,
        photoAssets: await Promise.all(photoAssets.map(async (asset) => ({
          name: asset.name,
          chapter: asset.chapter,
          chapterTitle: photoChapters.find((ch) => ch.id === asset.chapter)?.title || '미지정',
          caption: asset.caption,
          rightsConfirmed: asset.rightsConfirmed,
          bytes: new Uint8Array(await asset.file.arrayBuffer())
        })))
      });

      downloadBlob(result.fileName, result.blob);
      setPrintPkg({
        report: result.report,
        files: result.files,
        fileName: result.fileName
      });
      // The generated interior also runs through the existing print PDF preflight.
      setPrintPdfError('');
      setPrintPdfReport(inspectPdfBytes(result.interiorBytes, result.interiorFileName));
      setProject((p) => ({
        ...p,
        stageIndex: Math.max(p.stageIndex, 3)
      }));
    } catch (error) {
      setPrintPkgError(error?.message || '인쇄 패키지 생성 중 오류가 발생했습니다.');
    } finally {
      setPrintPkgBuilding(false);
    }
  }

  function exportProductionReport() {
    if (!manuscript) return;
    const report = buildProductionReport({
      title: project.title,
      author: project.author,
      objective: project.objective,
      originalText: manuscript,
      processedText: processedManuscript || manuscript
    });
    const safeTitle = (project.title || 'project').replace(/[^0-9a-zA-Z가-힣_-]+/g, '_');
    downloadText(
      `onedaybooks_${safeTitle}_production_report.json`,
      JSON.stringify(report, null, 2),
      'application/json;charset=utf-8'
    );
  }

  function exportJson() {
    const payload = {
      product: 'ooOS Publishing OS',
      measurement_scope: 'internal-production-only',
      external_exclusions: ['ISBN 발급', '서점 검수·등록', '인쇄', '배송'],
      exported_at: new Date().toISOString(),
      project: {
        ...project,
        internalElapsedMs: internalElapsed,
        internalElapsedMinutes: Math.round((internalElapsed / 60000) * 100) / 100,
        qaPassed: qaCount,
        publicationReady
      }
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeTitle = (project.title || 'project').replace(/[^0-9a-zA-Z가-힣_-]+/g, '_');
    a.href = url;
    a.download = `onedaybooks_${safeTitle}_metrics.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function readPrintPdf(file) {
    if (!file) return;
    setPrintPdfError('');

    try {
      const report = await inspectPdfFile(file);
      setPrintPdfReport(report);
    } catch (error) {
      setPrintPdfReport(null);
      setPrintPdfError(error?.message || '인쇄 PDF를 검사하지 못했습니다.');
    }
  }

  async function readManuscriptFile(file) {
    if (!file) return;
    setUploadStatus('reading');
    setFileError('');
    setAiDraft('');
    setAiChanges([]);
    setAiWarnings([]);
    setAiError('');

    try {
      let text = '';
      let metadata = {};

      if (/\.docx$/i.test(file.name || '')) {
        const extracted = await extractDocx(file);
        text = extracted.text;
        metadata = extracted.metadata || {};
      } else if (/\.(txt|md)$/i.test(file.name || '') || /^text\//i.test(file.type || '')) {
        text = await file.text();
      } else {
        throw new Error('현재는 DOCX, TXT, MD 원고를 지원합니다. PDF 원고 입력은 다음 단계에서 추가합니다.');
      }

      if (!text.trim()) {
        throw new Error('원고에서 읽을 수 있는 텍스트를 찾지 못했습니다.');
      }

      const production = safeAutoFix(text);
      const fallbackTitle = String(file.name || '')
        .replace(/\.(docx|txt|md)$/i, '')
        .replace(/[_-]+/g, ' ')
        .trim();

      setManuscript(text);
      setProcessedManuscript(production.text);
      setEngineAnalysis(production.analysis);
      setEngineRunAt(Date.now());
      const nextProject = {
        ...project,
        projectId: project.projectId || createProjectId(),
        title: project.title || metadata.title || fallbackTitle || '제목 없음',
        author: project.author || metadata.creator || '',
        fileName: file.name,
        charCount: text.length,
        startedAt: project.startedAt || Date.now(),
        stageIndex: Math.max(project.stageIndex, 3)
      };
      setProject(nextProject);
      setUploadStatus('ready');
      await persistVersion('원고 접수 · 자동 정리 완료', {
        project: nextProject,
        manuscript: text,
        processedManuscript: production.text,
        aiDraft: '',
        engineAnalysis: production.analysis
      });
    } catch (error) {
      setUploadStatus('error');
      setFileError(error?.message || '원고 파일을 읽지 못했습니다.');
    }
  }

  async function handleManuscriptSelection(event) {
    const file = event.target.files?.[0];
    // Reset immediately so choosing the same file again also triggers onChange.
    event.target.value = '';
    await readManuscriptFile(file);
  }

  async function importPastedManuscript() {
    const text = pasteDraft.trim();
    if (!text) {
      setFileError('붙여넣은 원고가 비어 있습니다.');
      return;
    }
    setFileError('');
    setUploadStatus('reading');
    try {
      const production = safeAutoFix(text);
      const nextProject = {
        ...project,
        projectId: project.projectId || createProjectId(),
        title: project.title || '제목 없음',
        fileName: '직접 입력한 원고',
        charCount: text.length,
        startedAt: project.startedAt || Date.now(),
        stageIndex: Math.max(project.stageIndex, 3)
      };
      setManuscript(text);
      setProcessedManuscript(production.text);
      setEngineAnalysis(production.analysis);
      setEngineRunAt(Date.now());
      setProject(nextProject);
      setUploadStatus('ready');
      setShowPaste(false);
      setPasteDraft('');
      await persistVersion('직접 입력 · 자동 정리 완료', {
        project: nextProject, manuscript: text,
        processedManuscript: production.text,
        aiDraft: '', engineAnalysis: production.analysis
      });
    } catch (error) {
      setUploadStatus('error');
      setFileError(error?.message || '입력 원고를 처리하지 못했습니다.');
    }
  }

  async function runAiEditorial() {
    const baseText = processedManuscript || manuscript;
    if (!baseText) return;

    if (!aiAccessKey.trim()) {
      setAiError('교정을 시작하려면 ooOS 접근키를 입력하세요.');
      return;
    }

    const chunks = splitTextIntoChunks(baseText);
    if (chunks.join('') !== baseText) {
      setAiError('원고 분할 검증에 실패했습니다. 원문은 변경되지 않았습니다.');
      return;
    }
    if (!chunks.length) return;
    if (chunks.length > 24) {
      setAiError('현재 교정 기능은 약 20만 자 이하 원고를 권장합니다. 원고를 분권하거나 나눠 처리해 주세요.');
      return;
    }

    setAiStatus('running');
    setAiError('');
    setAiDraft('');
    setAiChanges([]);
    setAiWarnings([]);
    setAiProgress({ current: 0, total: chunks.length });

    const revisedChunks = [];
    const changes = [];
    const warnings = [];

    try {
      for (let index = 0; index < chunks.length; index += 1) {
        const response = await fetch('/api/editorial-ai', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            accessKey: aiAccessKey.trim(),
            text: chunks[index],
            mode: aiMode
          })
        });

        const payload = await response.json().catch(() => ({}));
        if (!response.ok) {
          throw new Error(payload?.error || `교정 ${index + 1}/${chunks.length} 처리에 실패했습니다.`);
        }

        revisedChunks.push(payload.revised_text || chunks[index]);
        if (Array.isArray(payload.changes)) changes.push(...payload.changes);
        if (Array.isArray(payload.warnings)) warnings.push(...payload.warnings);
        setAiProgress({ current: index + 1, total: chunks.length });
      }

      setAiDraft(revisedChunks.join(''));
      setAiChanges(changes);
      setAiWarnings(warnings);
      setAiStatus('review');
    } catch (error) {
      setAiStatus('error');
      setAiError(error?.message || '교정 중 오류가 발생했습니다.');
    }
  }

  async function applyAiDraft() {
    if (!aiDraft) return;
    const analysis = analyzeManuscript(aiDraft);
    const nextProject = {
      ...project,
      projectId: project.projectId || createProjectId(),
      stageIndex: Math.max(project.stageIndex, 3),
      interventionCount: project.interventionCount + 1
    };

    setProcessedManuscript(aiDraft);
    setEngineAnalysis(analysis);
    setEngineRunAt(Date.now());
    setProject(nextProject);
    setAiStatus('applied');

    await persistVersion('교정 적용', {
      project: nextProject,
      processedManuscript: aiDraft,
      aiDraft: '',
      engineAnalysis: analysis
    });
  }

  function discardAiDraft() {
    setAiDraft('');
    setAiChanges([]);
    setAiWarnings([]);
    setAiError('');
    setAiStatus('idle');
    setAiProgress({ current: 0, total: 0 });
  }

  return (
    <>
      <Head>
        <title>ooOS | Publishing Workspace</title>
        <meta
          name="description"
          content="ooOS · 원고 관리, 교정, 조판, 검수, 출판 파일."
        />
        <meta name="robots" content="noindex,nofollow" />
      </Head>

      <main className="os-shell">
        <header className="hero">
          <nav className="premium-topbar" aria-label="ooOS 탐색">
            <a className="premium-wordmark" href="/os" aria-label="ooOS 홈">oo<span>OS</span><i /></a>
            <span className="premium-topbar-label">Publishing Workspace</span>
            <button type="button" className="premium-text-button" onClick={goToWorkspace}>작업 공간 <span aria-hidden="true">↗</span></button>
          </nav>
          <div className="premium-hero-grid">
            <div className="premium-hero-copy">
              <div className="premium-pill"><span className="premium-signal" /> THE FUTURE OF PUBLISHING</div>
              <h1>당신의 원고가<br /><em>한 권의 책</em>이 되는 곳.</h1>
              <p className="hero-copy">책을 만드는 복잡한 기술은 보이지 않게.<br />당신은 원고를 올리고, 완성된 책을 확인하세요.</p>
              <div className="premium-hero-actions">
                <button type="button" className="premium-main-cta" disabled={uploadStatus === 'reading'} onClick={() => manuscript ? goToWorkspace() : manuscriptInputRef.current?.click()}>
                  {uploadStatus === 'reading' ? '원고를 읽고 있습니다' : manuscript ? '내 책 이어 만들기' : '원고로 책 만들기'} <span aria-hidden="true">↗</span>
                </button>
                <button type="button" className="premium-sub-cta" onClick={goToWorkspace}>제작 과정 살펴보기 <span aria-hidden="true">→</span></button>
              </div>
              <div className="premium-trust-line"><span>01 원고 업로드</span><span>02 편집·제작</span><span>03 완성본 승인</span></div>
            </div>
            <div className="premium-book-stage" aria-hidden="true">
              <div className="premium-orbit orbit-one" /><div className="premium-orbit orbit-two" />
              <div className="premium-book-shadow" />
              <div className="premium-book">
                <div className="premium-book-spine" />
                <div className="premium-book-front">
                  <div className="premium-book-imprint">ooOS / EDITION NO. 001</div>
                  <div className="premium-book-motif"><span /><span /><span /></div>
                  <div className="premium-book-title">YOUR<br />STORY,<br /><i>IN PRINT.</i></div>
                  <div className="premium-book-bottom">EVERY STORY DESERVES A BOOK</div>
                </div>
              </div>
              <div className="premium-floating-label"><span className="premium-label-dot" /> MADE INTO A BOOK <strong>ooOS</strong></div>
            </div>
          </div>
        </header>


        <section className="home-dashboard" aria-label="내 출판 프로젝트">
          <div className="home-heading">
            <div>
              <div className="kicker">YOUR LIBRARY / 01</div>
              <h2>나의 책, 하나의 작업 공간.</h2>
              <p className="muted">진행 중인 책과 다음 작업을 한눈에 확인하세요.</p>
            </div>
            <div className="home-actions">
              <button type="button" className="primary" onClick={startNewBook}>새 책 만들기</button>
              <button type="button" className="secondary" onClick={goToWorkspace}>작업 공간 열기</button>
            </div>
          </div>
          <div className="home-current">
            <div className="home-current-top">
              <div>
                <span className="home-overline">IN PROGRESS · CURRENT EDITION</span>
                <h3>{project.title || (manuscript ? '제목 없는 책' : '새로운 책')}</h3>
                <p className="muted">{manuscript ? `${project.author || '저자 미입력'} · ${project.objective || '출간 방식 미정'}` : '원고를 올리면 이곳에서 제작 현황을 볼 수 있습니다.'}</p>
              </div>
              <span className="status-pill">{STAGES[project.stageIndex || 0]?.label || '원고 접수'}</span>
            </div>
            <div className="home-progress" role="progressbar" aria-valuemin={0} aria-valuemax={7} aria-valuenow={Math.min(7, (project.stageIndex || 0) + (manuscript ? 1 : 0))} aria-label="제작 진행 단계">
              <span style={{ width: `${Math.min(100, ((project.stageIndex || 0) + (manuscript ? 1 : 0)) / STAGES.length * 100)}%` }} />
            </div>
            <div className="home-current-bottom">
              <span>다음 단계 · {manuscript ? (project.stageIndex >= 4 ? '완성본 검수 및 승인' : '원고와 제작 시안 확인') : '첫 번째 원고 업로드'}</span>
              <button type="button" className="secondary" onClick={goToWorkspace}>{manuscript ? '계속 만들기' : '원고 올리기'}</button>
            </div>
          </div>
          <div className="home-library-heading">
            <h3>내 서재</h3>
            <span className="muted">이 브라우저에 저장된 프로젝트 · {projectLibrary.length}권</span>
          </div>
          {libraryError && <p className="error-box" role="alert">{libraryError}</p>}
          {projectLibrary.length > 0 ? (
            <div className="home-library-grid">
              {projectLibrary.map((item) => (
                <div className="home-book-card" key={item.projectId}>
                  <strong>{item.title}</strong>
                  <span className="muted">{item.author || '저자 미입력'} · {STAGES[item.stageIndex]?.label || '원고 접수'}</span>
                  <span className="muted">저장: {fmtSnapshotTime(item.createdAt)}</span>
                  <button type="button" className="secondary" onClick={() => openSavedProject(item)} disabled={item.projectId === project.projectId}> {item.projectId === project.projectId ? '현재 작업 중' : '이어 작업하기'}</button>
                </div>
              ))}
            </div>
          ) : (
            <p className="muted">아직 저장된 책이 없습니다. 원고를 올리면 이곳에 표시됩니다.</p>
          )}
          <p className="home-storage-note">현재 서재는 이 브라우저의 로컬 저장소를 사용합니다. 다른 기기와 자동으로 동기화되지 않습니다.</p>
        </section>

        {showAdvanced && (
          <section className="metrics">
            <Metric label="제작 시간" value={fmtDuration(internalElapsed)} emphasis={withinTarget} />
            <Metric label="휴먼터치 시간" value={`${project.humanMinutes}분`} />
            <Metric label="휴먼터치" value={`${project.interventionCount}회`} />
            <Metric label="검수 통과" value={`${qaCount}/${QA_GATES.length}`} emphasis={qaCount === QA_GATES.length} />
          </section>
        )}

        <section className="panel" id="ooos-manuscript-intake">
          <div className="section-head">
            <div>
              <div className="kicker">01 · INPUT</div>
              <h2>원고 올리기</h2>
            </div>
            {showAdvanced && <button className="ghost" onClick={resetProject}>초기화</button>}
          </div>

          <div className="form-grid">
            <label>
              <span>책 제목</span>
              <input
                value={project.title}
                onChange={(e) => updateField('title', e.target.value)}
                placeholder="예: 나의 첫 번째 책"
              />
            </label>
            <label>
              <span>저자</span>
              <input
                value={project.author}
                onChange={(e) => updateField('author', e.target.value)}
                placeholder="저자명"
              />
            </label>
            <label>
              <span>출간 목표</span>
              <select value={project.objective} onChange={(e) => updateField('objective', e.target.value)}>
                <option>전자책</option>
                <option>종이책</option>
                <option>전자책 + 종이책</option>
                <option>출판사 투고</option>
              </select>
            </label>
            <label>
              <span>ISBN (선택)</span>
              <input
                value={project.isbn || ''}
                onChange={(e) => updateField('isbn', e.target.value)}
                placeholder="예: 979-11-..."
              />
            </label>
            <div className="manuscript-upload-control">
              <strong>원고 업로드</strong>
              <input
                ref={manuscriptInputRef}
                className="file"
                type="file"
                aria-label="원고 파일 선택"
                accept=".docx,.txt,.md,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown"
                onChange={handleManuscriptSelection}
              />
              <p className="muted">DOCX · TXT · MD 지원 (HWP/HWPX/PDF는 아직 미지원)</p>
              <button type="button" className="secondary" disabled={uploadStatus === 'reading'} onClick={() => manuscriptInputRef.current?.click()}>
                {uploadStatus === 'reading' ? '원고 읽는 중…' : '원고 파일 선택'}
              </button>
              <button type="button" className="ghost" onClick={() => setShowPaste((value) => !value)}>
                파일 선택이 안 되나요? 텍스트 직접 붙여넣기
              </button>
              {showPaste && (
                <div>
                  <textarea aria-label="원고 직접 입력" rows={7} value={pasteDraft} onChange={(e) => setPasteDraft(e.target.value)} placeholder="원고 텍스트를 붙여넣으세요. 기존 프로젝트는 새 원고를 확인한 뒤 변경됩니다." />
                  <button type="button" className="secondary" onClick={importPastedManuscript} disabled={!pasteDraft.trim() || uploadStatus === 'reading'}>붙여넣은 원고 분석하기</button>
                </div>
              )}
              {uploadStatus === 'ready' && <p role="status">원고를 읽었습니다. 아래에서 분석과 제작을 진행할 수 있습니다.</p>}
            </div>
          </div>

          <div className="photo-upload-section">
            <div className="section-head"><div><div className="kicker">PHOTOS · OPTIONAL</div><h3>사진 함께 올리기</h3></div></div>
            <p className="muted">사진을 한 번에 올리고 각 사진의 장만 선택하세요. 파일명에 '1장', '2장'이 있으면 자동 분류를 시도합니다.</p>
            <label className="photo-upload-label">
              <span>사진 추가 (JPG/PNG · 여러 장 선택 가능)</span>
              <input type="file" accept="image/jpeg,image/png,.jpg,.jpeg,.png" multiple onChange={(event) => { addPhotoFiles(event.target.files); event.target.value = ''; }} />
            </label>
            {photoError && <div className="error-box">{photoError}</div>}
            {photoAssets.length > 0 && <p className="muted">{photoAssets.length}장 선택됨 · 이 브라우저 탭에만 임시 보관됩니다. 인쇄 패키지를 내려받아 사진 원본을 보존하세요.</p>}
            <div className="photo-grid">
              {photoAssets.map((asset) => (
                <div className="photo-card" key={asset.id}>
                  <img src={asset.previewUrl} alt={asset.name} className="photo-preview" />
                  <div className="photo-fields">
                    <strong title={asset.name}>{asset.name}</strong>
                    <label>들어갈 장
                      <select value={asset.chapter} onChange={(event) => updatePhoto(asset.id, 'chapter', event.target.value)}>
                        <option value="">미지정 · 확인 필요</option>
                        {photoChapters.map((ch) => <option key={ch.id} value={ch.id}>{ch.id}장 · {ch.title}</option>)}
                      </select>
                    </label>
                    <label>사진 설명 (선택)<input value={asset.caption} onChange={(event) => updatePhoto(asset.id, 'caption', event.target.value)} placeholder="예: 1982년 가족사진" /></label>
                    <label className="photo-rights"><input type="checkbox" checked={asset.rightsConfirmed} onChange={(event) => updatePhoto(asset.id, 'rightsConfirmed', event.target.checked)} /> 사용 권리 확인</label>
                    <button type="button" className="ghost" onClick={() => removePhoto(asset.id)}>사진 제거</button>
                  </div>
                </div>
              ))}
            </div>
            {photoAssets.length > 0 && <p className="muted">현재 인쇄 패키지는 사진 원본과 장별 배치 지시서를 포함합니다. 내지 PDF에 사진이 자동 삽입되지는 않습니다. 최종 인쇄 전 편집 검수가 필요합니다.</p>}
          </div>

          {project.fileName && (
            <div className="file-info">
              {project.fileName} · 약 {project.charCount.toLocaleString()}자 · 분석 완료 · 결과물 생성 가능
            </div>
          )}
          {fileError && <div className="error-box">{fileError}</div>}

          {showAdvanced && (
            <button className="secondary" onClick={startProject} disabled={!!project.startedAt}>
              {project.startedAt ? '제작 시간 측정 중' : '제작 시간 측정'}
            </button>
          )}
        </section>

        <section className="panel quick-build-panel">
          <div className="quick-build-copy">
            <div className="kicker">02 · MAKE</div>
            <h2>{manuscript ? '책을 만들 준비가 됐습니다' : '원고를 올려주세요'}</h2>
            <p className="muted">
              {manuscript
                ? '복잡한 설정 없이 원고 분석·편집디자인·출판 파일 생성을 한 번에 진행합니다.'
                : 'DOCX, TXT, MD 원고를 올리면 자동으로 분석합니다.'}
            </p>
          </div>
          <button
            className="primary quick-build-button"
            onClick={buildBookNow}
            disabled={!manuscript || printPkgBuilding || releaseBuilding}
          >
            {printPkgBuilding || releaseBuilding
              ? '책 만드는 중…'
              : /종이책/.test(project.objective || '') ? '인쇄용 책 만들기' : '전자책 만들기'}
          </button>

          {(printPkg || releaseResult) && (
            <div className="quick-result">
              <strong>완료</strong>
              <span>
                {printPkg
                  ? `${printPkg.fileName} · ${printPkg.files.length}개 파일`
                  : `출간 패키지 ZIP · ${releaseResult.files.length}개 파일`}
              </span>
            </div>
          )}
          {(printPkgError || releaseError) && (
            <div className="error-box">{printPkgError || releaseError}</div>
          )}

          <button className="ghost advanced-toggle" onClick={() => setShowAdvanced((value) => !value)}>
            {showAdvanced ? '세부 설정 닫기' : '세부 설정 보기'}
          </button>
        </section>

        {showAdvanced && (
          <>
        <section className="panel engine-panel">
          <div className="section-head">
            <div>
              <div className="kicker">02 · PRODUCTION ENGINE</div>
              <h2>원고 정리 · 구조 검사</h2>
            </div>
            <span className={`status-pill ${engineRunAt ? 'ready' : ''}`}>
              {engineRunAt ? 'ENGINE RUN' : '대기'}
            </span>
          </div>

          <p className="muted">공백 · 문장부호 · 구조 검사 | 원문 보존</p>

          <div className="engine-actions">
            <button className="primary" onClick={runProductionEngine} disabled={!manuscript}>
              원고 정리
            </button>
            <button className="secondary" onClick={exportCleanManuscript} disabled={!processedManuscript}>
              원고 저장
            </button>
            <button className="secondary" onClick={exportPrintProof} disabled={!processedManuscript}>
              내지 미리보기
            </button>
            <button className="secondary" onClick={exportEpub} disabled={!manuscript}>
              전자책 EPUB 생성
            </button>
            <button className="secondary" onClick={exportProductionReport} disabled={!manuscript}>
              제작 리포트
            </button>
            <button
              className="secondary"
              onClick={exportReleaseBundle}
              disabled={!manuscript || releaseBuilding}
            >
              {releaseBuilding ? '출판 파일 생성 중…' : '출간 패키지 ZIP'}
            </button>
          </div>

          {/종이책/.test(project.objective || '') && (
            <div className="print-preflight-card">
              <div style={{ padding: "12px", marginBottom: "12px", border: "1px solid #d5d5d5", borderRadius: "8px" }}>
                <strong>인쇄 제작지시서 · {printJobTicket.valid ? "규격 확인" : "입력 확인 필요"}</strong>
                <p style={{ fontSize: "13px", margin: "8px 0" }}>규격 확인은 실제 PDF 인쇄 적합성 인증이 아닙니다. 최종 인쇄 승인 전 PDF 프리플라이트와 인쇄소 검수가 필요합니다.</p>
                {printJobTicket.errors.length > 0 && <ul>{printJobTicket.errors.map((error, i) => <li key={i}>{error}</li>)}</ul>}
                <button type="button" disabled={!printJobTicket.valid} onClick={() => downloadText(`${(project.title || "book").replace(/[^a-zA-Z0-9가-힣_-]/g, "_")}_print_ticket.json`, JSON.stringify(printJobTicket.ticket, null, 2), "application/json;charset=utf-8")}>제작지시서 JSON 다운로드</button>
              </div>
              <div className="print-preflight-head">
                <div>
                  <strong>종이책 인쇄 PDF 프리플라이트</strong>
                  <small>쪽수 · 짝수 제본 · 판면/도련 · 암호화 여부를 자동 검사합니다.</small>
                </div>
                <span className={`status-pill ${printPdfEvaluation.ready ? 'ready' : ''}`}>
                  {printPdfEvaluation.ready ? 'PRINT PASS' : '검사 필요'}
                </span>
              </div>

              <div className="print-spec-grid">
                <label>
                  <span>기준 쪽수</span>
                  <input
                    inputMode="numeric"
                    value={project.printSpec?.expectedPages ?? ''}
                    onChange={(e) => updatePrintSpec('expectedPages', e.target.value)}
                    placeholder="예: 168"
                  />
                </label>
                <label>
                  <span>재단 가로 mm</span>
                  <input
                    inputMode="decimal"
                    value={project.printSpec?.trimWidthMm ?? 140}
                    onChange={(e) => updatePrintSpec('trimWidthMm', e.target.value)}
                  />
                </label>
                <label>
                  <span>재단 세로 mm</span>
                  <input
                    inputMode="decimal"
                    value={project.printSpec?.trimHeightMm ?? 210}
                    onChange={(e) => updatePrintSpec('trimHeightMm', e.target.value)}
                  />
                </label>
                <label>
                  <span>도련 mm</span>
                  <input
                    inputMode="decimal"
                    value={project.printSpec?.bleedMm ?? 3}
                    onChange={(e) => updatePrintSpec('bleedMm', e.target.value)}
                  />
                </label>
              </div>

              <div className="print-package">
                <div className="print-preflight-head">
                  <div>
                    <strong>인쇄 출판 패키지</strong>
                    <small>내지 PDF · 표지 펼침면 PDF · 표지 가이드 · 인쇄지시서 · 검수 리포트 · SHA-256</small>
                  </div>
                  <span className={`status-pill ${printPkg?.report?.status === 'PRINT_CANDIDATE' && printGatesPassed ? 'ready' : ''}`}>
                    {!printPkg
                      ? '생성 전'
                      : printPkg.report.status === 'BLOCKED'
                        ? '자동검사 실패'
                        : printGatesPassed ? 'PRINT-READY 후보' : '사람 승인 대기'}
                  </span>
                </div>

                {designAnalysis && (
                  <div className="design-analysis">
                    <div className="design-analysis-head">
                      <strong>원고 분석 · 편집디자인</strong>
                      <small>
                        추천 {designAnalysis.genreLabel} · 판정 {designAnalysis.certainty === 'high' ? '분명' : designAnalysis.certainty === 'medium' ? '보통' : '약함'}
                        {' · '}근거: {designAnalysis.reasons.join(' · ')}
                      </small>
                    </div>
                    <div className="print-spec-grid">
                      <label>
                        <span>편집디자인</span>
                        <select
                          value={DESIGN_PROFILES[printOptions.designProfile] ? printOptions.designProfile : 'auto'}
                          onChange={(e) => updatePrintOption('designProfile', e.target.value)}
                        >
                          <option value="auto">추천 적용 ({designAnalysis.genreLabel})</option>
                          {Object.values(DESIGN_PROFILES).map((profile) => (
                            <option key={profile.key} value={profile.key}>{profile.label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <span>판면 밀도</span>
                        <select value={printOptions.density} onChange={(e) => updatePrintOption('density', e.target.value)}>
                          {DENSITY_OPTIONS.map((option) => (
                            <option key={option.key} value={option.key}>{option.label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <span>포인트 색</span>
                        <select value={printOptions.accentStyle || 'none'} onChange={(e) => updatePrintOption('accentStyle', e.target.value)}>
                          {ACCENT_STYLES.map((option) => (
                            <option key={option.key} value={option.key}>{option.label}</option>
                          ))}
                        </select>
                      </label>
                      {printOptions.accentStyle && printOptions.accentStyle !== 'none' && (
                        <label>
                          <span>별색</span>
                          <select value={printOptions.accentColor || 'red'} onChange={(e) => updatePrintOption('accentColor', e.target.value)}>
                            {ACCENT_COLORS.map((option) => (
                              <option key={option.key} value={option.key}>{option.label}</option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label>
                        <span>표지 구도</span>
                        <select value={COVER_LAYOUTS[printOptions.coverLayout] ? printOptions.coverLayout : 'auto'} onChange={(e) => updatePrintOption('coverLayout', e.target.value)}>
                          <option value="auto">원고 분석으로 결정</option>
                          {Object.entries(COVER_LAYOUTS).map(([key, layout]) => (
                            <option key={key} value={key}>{layout.label}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        <span>표지 색</span>
                        <select
                          value={(COVER_PALETTES[chosenProfile] || []).some((p) => p.key === printOptions.coverPalette) ? printOptions.coverPalette : 'auto'}
                          onChange={(e) => updatePrintOption('coverPalette', e.target.value)}
                        >
                          <option value="auto">원고 분석으로 결정</option>
                          {(COVER_PALETTES[chosenProfile] || []).map((palette) => (
                            <option key={palette.key} value={palette.key}>{palette.label}</option>
                          ))}
                        </select>
                      </label>
                    </div>
                    <div className="file-info">{DESIGN_PROFILES[chosenProfile].label} — {DESIGN_PROFILES[chosenProfile].summary}</div>
                  </div>
                )}

                <div className="print-spec-grid">
                  <label>
                    <span>판형</span>
                    <select value={trimPresetKey} onChange={(e) => applyTrimPreset(e.target.value)}>
                      {TRIM_PRESETS.map((preset) => (
                        <option key={preset.key} value={preset.key}>{preset.label}</option>
                      ))}
                      {trimPresetKey === 'custom' && <option value="custom">직접 입력</option>}
                    </select>
                  </label>
                  <label>
                    <span>출판사</span>
                    <input
                      value={printOptions.publisher}
                      onChange={(e) => updatePrintOption('publisher', e.target.value)}
                      placeholder="예: 19호실출판사"
                    />
                  </label>
                  <label>
                    <span>정가 (원)</span>
                    <input
                      inputMode="numeric"
                      value={printOptions.price}
                      onChange={(e) => updatePrintOption('price', e.target.value)}
                      placeholder="예: 18,000"
                    />
                  </label>
                  <label>
                    <span>펴낸날</span>
                    <input
                      value={printOptions.firstEdition}
                      onChange={(e) => updatePrintOption('firstEdition', e.target.value)}
                      placeholder="예: 2026년 10월 20일"
                    />
                  </label>
                  <label>
                    <span>출판등록</span>
                    <input
                      value={printOptions.registration}
                      onChange={(e) => updatePrintOption('registration', e.target.value)}
                      placeholder="등록번호 · 등록일"
                    />
                  </label>
                  <label>
                    <span>종이 두께 mm/장</span>
                    <input
                      inputMode="decimal"
                      value={printOptions.paperCaliperMm}
                      onChange={(e) => updatePrintOption('paperCaliperMm', e.target.value)}
                    />
                  </label>
                  <label>
                    <span>날개 mm</span>
                    <input
                      inputMode="decimal"
                      value={printOptions.flapMm}
                      onChange={(e) => updatePrintOption('flapMm', e.target.value)}
                      placeholder="없음 0"
                    />
                  </label>
                  <label>
                    <span>쪽수 배수</span>
                    <select
                      value={String(printOptions.pageMultiple)}
                      onChange={(e) => updatePrintOption('pageMultiple', Number(e.target.value))}
                    >
                      <option value="2">2쪽</option>
                      <option value="4">4쪽</option>
                      <option value="8">8쪽</option>
                      <option value="16">16쪽</option>
                    </select>
                  </label>
                </div>

                <label className="print-pdf-input">
                  <span>앞표지 이미지 (선택 · JPG/PNG · 300ppi 이상)</span>
                  <input
                    className="file"
                    type="file"
                    accept=".jpg,.jpeg,.png,image/jpeg,image/png"
                    onChange={(e) => setCoverImageFile(e.target.files?.[0] || null)}
                  />
                </label>

                <button
                  className="primary"
                  onClick={exportPrintPackage}
                  disabled={!manuscript || printPkgBuilding}
                >
                  {printPkgBuilding ? '인쇄 패키지 생성 중…' : '인쇄 패키지 생성'}
                </button>

                {printPkgError && <div className="error-box">{printPkgError}</div>}

                {printPkg && (
                  <>
                    <div className="engine-metrics">
                      <MiniMetric label="내지" value={`${printPkg.report.interior.pageCount}쪽`} />
                      <MiniMetric label="책등" value={`${printPkg.report.cover.geometry.spineMm}mm`} />
                      <MiniMetric
                        label="표지 펼침면"
                        value={`${printPkg.report.cover.geometry.totalWidthMm}×${printPkg.report.cover.geometry.totalHeightMm}mm`}
                      />
                      <MiniMetric label="편집디자인" value={printPkg.report.design.label} />
                      {printPkg.report.cover.design && (
                        <MiniMetric label="표지" value={`${printPkg.report.cover.design.palette} · ${printPkg.report.cover.design.layout}`} />
                      )}
                    </div>
                    {printPkg.report.cover.design && (
                      <div className="file-info">
                        표지 디자인 근거 · {printPkg.report.cover.design.reasons.join(' · ')}
                        {printPkg.report.cover.design.excerpt ? ` · 뒤표지 발췌: “${printPkg.report.cover.design.excerpt}”` : ''}
                      </div>
                    )}

                    <div className="preflight-grid print-check-grid">
                      {printPkg.report.checks.map((check) => (
                        <div className={`preflight-check ${check.passed ? 'passed' : 'blocked'}`} key={check.key}>
                          <span className="preflight-icon">{check.passed ? '✓' : '!'}</span>
                          <span className="preflight-body">
                            <strong>{check.label}</strong>
                            <small>{check.detail}</small>
                          </span>
                        </div>
                      ))}
                    </div>

                    {printPkg.report.warnings.length > 0 && (
                      <div className="warning-list">
                        {printPkg.report.warnings.map((warning, index) => (
                          <div key={`${index}-${warning}`}>참고 · {warning}</div>
                        ))}
                      </div>
                    )}

                    <div className="manual-qa-label">인쇄 전 사람 승인</div>
                    <div className="qa-grid">
                      {PRINT_HUMAN_GATES.map((gate) => (
                        <button
                          key={gate.key}
                          className={`qa-card ${printGates[gate.key] ? 'passed' : ''}`}
                          onClick={() => togglePrintGate(gate.key)}
                        >
                          <span className="qa-check">{printGates[gate.key] ? '✓' : '○'}</span>
                          <span>
                            <strong>{gate.label}</strong>
                            <small>{gate.note}</small>
                          </span>
                        </button>
                      ))}
                    </div>

                    <div className="file-info">
                      {printPkg.fileName} · {printPkg.files.length}개 파일 · 본문 {printPkg.report.interior.layout.bodySizePt}pt / 행간 {printPkg.report.interior.layout.leadingPt}pt / 쪽당 {printPkg.report.interior.layout.linesPerPage}행
                      {printPkg.report.design.candidates?.length > 1 ? ` · 조판 후보 ${printPkg.report.design.candidates.length}개 비교 후 백지·짧은 쪽이 가장 적은 안 선택` : ''}
                      {' · '}생성된 내지 PDF는 아래 프리플라이트에도 자동 반영됩니다.
                    </div>
                  </>
                )}
              </div>

              <label className="print-pdf-input">
                <span>최종 인쇄용 PDF</span>
                <input
                  className="file"
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => readPrintPdf(e.target.files?.[0])}
                />
              </label>

              {printPdfError && <div className="error-box">{printPdfError}</div>}

              {printPdfReport && (
                <>
                  <div className="engine-metrics">
                    <MiniMetric label="실제 PDF 쪽수" value={printPdfReport.pageCount ? `${printPdfReport.pageCount}쪽` : '확인 필요'} />
                    <MiniMetric
                      label="PDF 판면"
                      value={printPdfReport.mediaBox ? `${printPdfReport.mediaBox.widthMm}×${printPdfReport.mediaBox.heightMm}mm` : '확인 필요'}
                    />
                    <MiniMetric label="PDF 버전" value={printPdfReport.pdfVersion || '확인 필요'} />
                    <MiniMetric label="암호화" value={printPdfReport.encrypted ? '있음' : '없음'} />
                  </div>

                  <div className="preflight-grid print-check-grid">
                    {printPdfEvaluation.checks.map((check) => (
                      <div className={`preflight-check ${check.passed ? 'passed' : 'blocked'}`} key={check.key}>
                        <span className="preflight-icon">{check.passed ? '✓' : '!'}</span>
                        <span className="preflight-body">
                          <strong>{check.label}</strong>
                          <small>{check.detail}</small>
                        </span>
                      </div>
                    ))}
                  </div>
                </>
              )}
            </div>
          )}

          {engineAnalysis && (
            <>
              <div className="engine-metrics">
                <MiniMetric label="글자 수" value={engineAnalysis.charCount.toLocaleString()} />
                <MiniMetric label="문단" value={engineAnalysis.paragraphCount.toLocaleString()} />
                <MiniMetric label="감지 목차/장" value={engineAnalysis.headingCount.toLocaleString()} />
                <MiniMetric label="예상 내지 쪽수" value={`약 ${engineAnalysis.estimatedPrintPages}쪽`} />
              </div>

              <div className="issue-list">
                {engineAnalysis.issues.map((issue) => (
                  <div className="issue" key={issue.key}>
                    <span>{issue.label}</span>
                    <strong>{issue.count === 0 ? '통과' : `${issue.count}건`}</strong>
                  </div>
                ))}
              </div>

              <div className="design-recommendation">
                <div className="design-recommendation-head">
                  <strong>편집디자인 추천</strong>
                  <span>원고 분석 기반 자동 추천</span>
                </div>
                <div className="design-profile-grid">
                  {designProfiles.map((profile) => (
                    <div className="design-profile-card" key={profile.id}>
                      <div className="design-profile-id">{profile.id}</div>
                      <strong>{profile.label}</strong>
                      <p>{profile.purpose}</p>
                      <small>{profile.rules.join(' · ')}</small>
                      {profile.references.slice(0, 2).map((ref) => (
                        <a key={ref.id} href={ref.galleryUrl || ref.officialUrl} target="_blank" rel="noopener noreferrer">
                          {ref.title}
                        </a>
                      ))}
                    </div>
                  ))}
                </div>
                {curatedReferences.length > 0 && (
                  <div className="curated-references">
                    <div className="design-recommendation-head">
                      <strong>{curatedCollections['essay-beauty'].label}</strong>
                      <span>표지·내지 직접 확인</span>
                    </div>
                    <div className="reference-grid">
                      {curatedReferences.map((ref) => (
                        <div className="reference-card" key={ref.id}>
                          <div className="reference-meta">{ref.designer}</div>
                          <h3>{ref.title}</h3>
                          <p>{ref.borrow || ref.editorialIdea}</p>
                          <div className="reference-links">
                            <a href={ref.galleryUrl || ref.officialUrl} target="_blank" rel="noopener noreferrer">
                              표지·내지 보기 (View)
                            </a>
                            {REFERENCE_ACCENT_PRESETS[ref.id] && (() => {
                              const preset = REFERENCE_ACCENT_PRESETS[ref.id];
                              const active = printOptions.accentStyle === preset.accentStyle && printOptions.accentColor === preset.accentColor;
                              return (
                                <button
                                  type="button"
                                  className="ghost reference-apply"
                                  aria-pressed={active}
                                  onClick={() => {
                                    updatePrintOption('accentStyle', preset.accentStyle);
                                    updatePrintOption('accentColor', preset.accentColor);
                                  }}
                                >
                                  {active ? '적용됨 (Applied)' : '이 색 쓰기 (Apply)'}
                                </button>
                              );
                            })()}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="human-boundary">
                <strong>최종 승인:</strong>
                저자 의도 · 사실/인용 · 저작권 · 최종 편집디자인 · 최종 출간 승인
              </div>
            </>
          )}

          {epubError && <div className="error-box">{epubError}</div>}

          {epubResult && (
            <div className="epub-result">
              <div className="review-summary">
                <MiniMetric label="EPUB 기술검사" value={epubResult.checksPassed ? '6/6 통과' : '확인 필요'} />
                <MiniMetric label="식별자" value={epubResult.metadata?.isbn ? 'ISBN 적용' : 'UUID 생성'} />
                <MiniMetric label="언어" value={epubResult.metadata?.language || 'ko'} />
              </div>
              <div className="file-info">
                EPUB 3 패키지 생성 완료 · {epubResult.identifier}
              </div>
            </div>
          )}

          {releaseError && <div className="error-box">{releaseError}</div>}

          {releaseResult && (
            <div className="release-result">
              <div className="review-summary">
                <MiniMetric label="출간 묶음" value={`${releaseResult.files.length}개 파일`} />
                <MiniMetric label="SHA-256" value={releaseResult.manifest ? `${releaseResult.manifest.files.length}개 고정` : '확인 필요'} />
                <MiniMetric label="EPUB 검사" value={releaseResult.checksPassed ? '통과' : '확인 필요'} />
              </div>
              <div className="file-info">
                출간 패키지 ZIP 생성 완료 · 원고 + EPUB + 140×210 프루프 + 제작리포트 + 메타데이터 + SHA-256 매니페스트
              </div>
            </div>
          )}
        </section>

        <section className="panel ai-panel">
          <div className="section-head">
            <div>
              <div className="kicker">03 · EDITORIAL</div>
              <h2>교정 · 검토 · 승인</h2>
            </div>
            <span className={`status-pill ${aiStatus === 'review' || aiStatus === 'applied' ? 'ready' : ''}`}>
              {aiStatus === 'running'
                ? `${aiProgress.current}/${aiProgress.total}`
                : aiStatus === 'review'
                  ? '검토 대기'
                  : aiStatus === 'applied'
                    ? '반영 완료'
                    : '대기'}
            </span>
          </div>

          <p className="muted">
            AI는 맞춤법·띄어쓰기·문법·문장부호 교정 초안만 만듭니다.
            원본은 유지됩니다. 교정 실행 시 원고 일부가 외부 처리 서비스로 전송됩니다.
          </p>

          <div className="ai-health">
            <span className={`health-dot ${aiHealth.gatewayAuthAvailable ? 'ready' : aiHealth.status === 'checking' ? 'checking' : 'blocked'}`} />
            <span>
              {aiHealth.status === 'checking'
                ? '편집 엔진 연결 확인 중'
                : aiHealth.gatewayAuthAvailable
                  ? `편집 엔진 준비됨 · ${aiHealth.model || '연결됨'}`
                  : '편집 엔진 연결 확인 필요'}
            </span>
          </div>

          <div className="ai-settings">
            <label>
              <span>OS 접근키</span>
              <input
                type="password"
                value={aiAccessKey}
                onChange={(e) => setAiAccessKey(e.target.value)}
                placeholder="이 브라우저 세션에만 저장"
                autoComplete="off"
              />
            </label>
            <label>
              <span>교정 수준</span>
              <select value={aiMode} onChange={(e) => setAiMode(e.target.value)}>
                <option value="proofread">기본 교정</option>
                <option value="copyedit">문장 다듬기</option>
              </select>
            </label>
          </div>

          <div className="engine-actions">
            <button
              className="primary"
              onClick={runAiEditorial}
              disabled={!manuscript || aiStatus === 'running'}
            >
              {aiStatus === 'running' ? '교정 중…' : '교정 시작'}
            </button>
            <button
              className="secondary"
              onClick={applyAiDraft}
              disabled={!aiDraft || aiStatus === 'running'}
            >
              검토 후 작업본에 반영
            </button>
            <button
              className="secondary"
              onClick={discardAiDraft}
              disabled={!aiDraft && !aiError}
            >
              초안 취소
            </button>
          </div>

          {aiStatus === 'running' && (
            <div className="progress-track" aria-label="교정 진행률">
              <span
                style={{
                  width: aiProgress.total
                    ? `${Math.round((aiProgress.current / aiProgress.total) * 100)}%`
                    : '0%'
                }}
              />
            </div>
          )}

          {aiError && <div className="error-box">{aiError}</div>}

          {aiDraft && (
            <div className="ai-review">
              <div className="review-summary">
                <MiniMetric label="수정 사항" value={aiChanges.length.toLocaleString()} />
                <MiniMetric label="검토 필요" value={aiWarnings.length.toLocaleString()} />
                <MiniMetric label="글자 수" value={aiDraft.length.toLocaleString()} />
              </div>

              {aiChanges.length > 0 && (
                <div className="change-list">
                  {aiChanges.slice(0, 8).map((change, index) => (
                    <div className="change-card" key={`${index}-${change.before}`}>
                      <div><strong>전</strong> {change.before}</div>
                      <div><strong>후</strong> {change.after}</div>
                      <small>{change.reason}</small>
                    </div>
                  ))}
                  {aiChanges.length > 8 && (
                    <div className="more-note">외 {aiChanges.length - 8}건 · 제작 리포트 단계에서 전체 기록 가능</div>
                  )}
                </div>
              )}

              {aiWarnings.length > 0 && (
                <div className="warning-list">
                  {aiWarnings.slice(0, 8).map((warning, index) => (
                    <div key={`${index}-${warning}`}>확인 · {warning}</div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="section-head">
            <div>
              <div className="kicker">04 · CONTROL PLANE</div>
              <h2>제작 워크플로</h2>
            </div>
            <span className="status-pill">{STAGES[project.stageIndex].label}</span>
          </div>

          <div className="stage-list">
            {STAGES.map((stage, index) => {
              const done = index < project.stageIndex;
              const active = index === project.stageIndex;
              return (
                <button
                  key={stage.key}
                  className={`stage ${done ? 'done' : ''} ${active ? 'active' : ''}`}
                  onClick={() => moveStage(index)}
                >
                  <span className="stage-num">{String(index + 1).padStart(2, '0')}</span>
                  <span className="stage-body">
                    <strong>{stage.label}</strong>
                    <small>{stage.note}</small>
                  </span>
                  <span className="stage-state">{done ? '완료' : active ? '진행' : '대기'}</span>
                </button>
              );
            })}
          </div>

          <div className="stage-actions">
            <button
              className="secondary"
              disabled={!project.startedAt || project.stageIndex === 0}
              onClick={() => moveStage(project.stageIndex - 1)}
            >
              이전 단계
            </button>
            <button
              className="primary"
              disabled={!project.startedAt || project.stageIndex === STAGES.length - 1}
              onClick={() => moveStage(project.stageIndex + 1)}
            >
              다음 단계 완료
            </button>
          </div>
        </section>

        <section className="panel">
          <div className="section-head">
            <div>
              <div className="kicker">05 · HUMAN TOUCH</div>
              <h2>휴먼터치</h2>
            </div>
          </div>
          <p className="muted">검토 · 수정 · 승인 · 예외 처리</p>
          <div className="button-row">
            <button className="secondary" onClick={() => addHumanMinutes(1)}>+1분</button>
            <button className="secondary" onClick={() => addHumanMinutes(5)}>+5분</button>
            <button className="secondary" onClick={() => addHumanMinutes(15)}>+15분</button>
          </div>
        </section>

        <section className="panel">
          <div className="section-head">
            <div>
              <div className="kicker">06 · QUALITY GATES</div>
              <h2>출간 검수</h2>
            </div>
            <span className={`status-pill ${publicationReady ? 'ready' : ''}`}>
              {publicationReady ? 'PUBLICATION-READY' : '검수 필요'}
            </span>
          </div>

          <div className="auto-preflight">
            <div className="preflight-head">
              <strong>자동 프리플라이트</strong>
              <span className={`status-pill ${releaseReadiness.ready ? 'ready' : ''}`}>
                {releaseReadiness.ready ? '자동검사 통과' : `${releaseReadiness.blockers.length}개 확인`}
              </span>
            </div>

            <div className="preflight-grid">
              {releaseReadiness.checks.map((check) => (
                <div className={`preflight-check ${check.passed ? 'passed' : 'blocked'}`} key={check.key}>
                  <span className="preflight-icon">{check.passed ? '✓' : '!'}</span>
                  <span className="preflight-body">
                    <strong>{check.label}</strong>
                    <small>{check.detail}</small>
                  </span>
                </div>
              ))}
            </div>

            {releaseReadiness.warnings.length > 0 && (
              <div className="warning-list">
                {releaseReadiness.warnings.map((warning, index) => (
                  <div key={`${index}-${warning}`}>참고 · {warning}</div>
                ))}
              </div>
            )}
          </div>

          <div className="manual-qa-label">사람 승인 게이트</div>

          <div className="qa-grid">
            {QA_GATES.map((gate) => (
              <button
                key={gate.key}
                className={`qa-card ${project.qa[gate.key] ? 'passed' : ''}`}
                onClick={() => toggleQa(gate.key)}
              >
                <span className="qa-check">{project.qa[gate.key] ? '✓' : '○'}</span>
                <span>
                  <strong>{gate.label}</strong>
                  <small>{gate.note}</small>
                </span>
              </button>
            ))}
          </div>

          <div className="production-handoff" aria-label="제작 승인과 인계">
            <div className="section-head">
              <div>
                <div className="kicker">PRODUCTION HANDOFF</div>
                <h3>최종 제작 승인</h3>
              </div>
              <span className={`status-pill ${signedApproval ? 'ready' : ''}`}>{signedApproval ? '내부 승인 기록됨' : '승인 대기'}</span>
            </div>
            <p className="muted">승인은 현재 원고·출판 사양·검수 결과에만 적용됩니다. 내용을 변경하거나 패키지를 다시 생성하면 기존 승인은 무효가 됩니다.</p>
            {approvalBlockers.length > 0 && (
              <div className="warning-list">{approvalBlockers.map((message) => <div key={message}>확인 · {message}</div>)}</div>
            )}
            {signedApproval && <p className="file-info">승인: {signedApproval.approver} · {new Date(signedApproval.signedAt).toLocaleString('ko-KR')} · 내부 인계용</p>}
            <label><span>승인자 이름</span><input value={approverName} onChange={(event) => setApproverName(event.target.value)} placeholder="담당 편집자 또는 제작 책임자" /></label>
            <div className="button-row">
              <button className="primary" type="button" disabled={approvalBlockers.length > 0 || !approverName.trim() || !currentApprovalDigest} onClick={approveProductionHandoff}>현재 제작본 승인</button>
              <button className="secondary" type="button" disabled={!signedApproval || approvalBlockers.length > 0} onClick={downloadProductionHandoff}>제작 인계서 JSON 다운로드</button>
            </div>
            {approvalError && <div className="error-box" role="alert">{approvalError}</div>}
            <p className="muted">실제 인쇄 발주·서버 승인·전자서명·고객 계정 권한은 아직 연결되지 않았습니다.</p>
          </div>

          <label className="notes">
            <span>이슈 · 재작업</span>
            <textarea
              value={project.notes}
              onChange={(e) => updateField('notes', e.target.value)}
              placeholder="오류 · 재작업 · 조치 이력"
              rows={4}
            />
          </label>
        </section>

        <section className="panel version-panel">
          <div className="section-head">
            <div>
              <div className="kicker">07 · VERSION HISTORY</div>
              <h2>버전 관리</h2>
            </div>
            <span className="status-pill">{snapshots.length} versions</span>
          </div>

          <p className="muted">로컬 저장 · 버전 복구</p>

          <div className="engine-actions">
            <button
              className="primary"
              onClick={() => persistVersion('수동 저장')}
              disabled={!manuscript || snapshotSaving}
            >
              {snapshotSaving ? '버전 저장 중…' : '현재 버전 저장'}
            </button>
          </div>

          {snapshotError && <div className="error-box">{snapshotError}</div>}

          {snapshots.length > 0 && (
            <div className="version-list">
              {snapshots.slice(0, 8).map((snapshot) => (
                <div className="version-row" key={snapshot.id}>
                  <div className="version-main">
                    <strong>{snapshot.label || '버전'}</strong>
                    <small>
                      {fmtSnapshotTime(snapshot.createdAt)} · {(snapshot.processedManuscript || snapshot.manuscript || '').length.toLocaleString()}자
                    </small>
                  </div>
                  <div className="version-actions">
                    <button className="secondary compact" onClick={() => restoreVersion(snapshot)}>복구</button>
                    <button className="ghost compact" onClick={() => removeVersion(snapshot.id)}>삭제</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="panel result-panel">
          <div>
            <div className="kicker">08 · EVIDENCE</div>
            <h2>성과 지표</h2>
            <p className="muted">제작 시간 · 휴먼터치 · 검수 · 재작업</p>
          </div>
          <div className="result-actions">
            <button className="primary" onClick={exportJson}>데이터 내보내기</button>
          </div>
        </section>

          </>
        )}

        <footer>
          <strong>OneDayBooks</strong>
          <span>Publishing Operations</span>
        </footer>
      </main>

      <style jsx global>{`
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; background: #f7f7f4; color: #172338; }
        body { font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Noto Sans KR", "Segoe UI", sans-serif; }
        button, input, select, textarea { font: inherit; }
        button { -webkit-tap-highlight-color: transparent; }
      `}</style>

      <style jsx>{`
        .os-shell {
          width: min(100% - 28px, 980px);
          margin: 0 auto;
          padding: 28px 0 72px;
        }
        .hero {
          padding: 34px 4px 28px;
          border-bottom: 1px solid #cfc7b8;
        }
        .eyebrow, .kicker {
          font-size: 12px;
          letter-spacing: .12em;
          font-weight: 800;
          text-transform: uppercase;
          color: #7a321f;
        }
        h1 {
          margin: 14px 0 16px;
          font-family: Georgia, "Times New Roman", serif;
          font-size: clamp(40px, 7vw, 76px);
          line-height: 1.06;
          letter-spacing: -.045em;
          font-weight: 700;
        }
        .hero-copy {
          max-width: 760px;
          margin: 0;
          font-size: clamp(17px, 2.3vw, 22px);
          line-height: 1.62;
        }
        .scope-note { margin: 18px 0 12px; max-width: 650px; color: #51483d; font-size: 15px; line-height: 1.65; }
        .hero-upload-button { min-height: 48px; padding: 10px 24px; }
        .photo-upload-section { margin-top: 22px; border-top: 1px solid #ddd5c9; padding-top: 22px; }
        .photo-upload-label { display: block; padding: 12px; border: 1px dashed #b7a995; border-radius: 10px; }
        .photo-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; margin-top: 14px; }
        .photo-card { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 12px; border: 1px solid #d9d1c5; border-radius: 10px; padding: 10px; }
        .photo-preview { width: 80px; height: 105px; object-fit: cover; border-radius: 5px; }
        .photo-fields { min-width: 0; display: grid; gap: 6px; }
        .photo-fields strong { overflow-wrap: anywhere; font-size: 12px; }
        .photo-fields label { font-size: 12px; }
        .photo-fields input, .photo-fields select { width: 100%; }
        .photo-rights { display: flex; align-items: center; gap: 6px; }
        .photo-rights input { width: auto; }
        .production-handoff { margin: 20px 0; padding: 18px; border: 1px solid #c8bcab; background: #fffaf0; border-radius: 14px; }
        .production-handoff h3 { margin: 5px 0; font-size: 21px; }
        .production-handoff label { display: block; margin: 16px 0; }
        .production-handoff .button-row { display: flex; flex-wrap: wrap; gap: 10px; }
        .production-handoff button { margin-top: 0; }
        .home-dashboard { margin: 18px 0 24px; border: 1px solid #d2c9ba; background: rgba(255,255,255,.68); border-radius: 18px; padding: clamp(16px, 3vw, 24px); min-width: 0; }
        .home-heading, .home-current-top, .home-current-bottom, .home-library-heading { display: flex; justify-content: space-between; gap: 14px; align-items: center; }
        .home-heading { align-items: flex-start; }
        .home-heading h2 { font-size: clamp(22px, 3vw, 31px); margin: 7px 0; letter-spacing: -.03em; }
        .home-heading p { margin: 0; }
        .home-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: flex-end; }
        .home-actions .primary { margin: 0; }
        .home-current { border: 1px solid #d3c8b9; background: #fffaf1; border-radius: 15px; padding: 17px; margin: 18px 0; }
        .home-current h3 { font-size: 21px; margin: 6px 0; overflow-wrap: anywhere; }
        .home-current p { margin: 0; }
        .home-overline { font-size: 10px; font-weight: 800; color: #7a321f; letter-spacing: .1em; }
        .home-progress { height: 7px; background: #e8dfd3; border-radius: 99px; overflow: hidden; margin: 19px 0 14px; }
        .home-progress span { display: block; height: 100%; background: #7a321f; border-radius: inherit; }
        .home-current-bottom { font-size: 13px; }
        .home-library-heading { margin: 18px 0 12px; }
        .home-library-heading h3 { margin: 0; font-size: 18px; }
        .home-library-grid { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(100%,220px),1fr)); gap: 10px; }
        .home-book-card { border: 1px solid #ded5c8; background: #fffdf8; padding: 14px; border-radius: 12px; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; min-width: 0; }
        .home-book-card strong { overflow-wrap: anywhere; }
        .home-book-card .secondary { margin-top: auto; }
        .home-storage-note { color: #716b62; font-size: 12px; line-height: 1.5; margin-top: 15px; }
        @media (max-width: 640px) {
          .home-heading, .home-current-bottom { flex-direction: column; align-items: stretch; }
          .home-actions { display: grid; grid-template-columns: 1fr 1fr; }
          .home-actions button { min-width: 0; }
          .home-current-top { align-items: flex-start; }
          .home-library-heading { flex-direction: column; align-items: flex-start; gap: 2px; }
        }
        .metrics {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 10px;
          margin: 20px 0;
        }
        .quick-build-panel {
          text-align: center;
          padding: 30px 22px;
        }
        .quick-build-copy {
          max-width: 620px;
          margin: 0 auto 20px;
        }
        .quick-build-button {
          width: min(100%, 420px);
          min-height: 58px;
          font-size: 18px;
          font-weight: 800;
        }
        .quick-result {
          width: min(100%, 620px);
          margin: 18px auto 0;
          padding: 14px 16px;
          border: 1px solid #9eaa92;
          border-radius: 12px;
          background: rgba(245,255,242,.72);
          display: flex;
          gap: 10px;
          justify-content: center;
          flex-wrap: wrap;
        }
        .advanced-toggle {
          display: block;
          margin: 18px auto 0;
        }
        .panel {
          background: rgba(255,255,255,.55);
          border: 1px solid #d2c9ba;
          border-radius: 18px;
          padding: 22px;
          margin: 14px 0;
          box-shadow: 0 8px 30px rgba(55,40,22,.04);
        }
        .section-head {
          display: flex;
          gap: 12px;
          align-items: flex-start;
          justify-content: space-between;
          margin-bottom: 18px;
        }
        h2 {
          margin: 5px 0 0;
          font-size: clamp(24px, 3vw, 34px);
          letter-spacing: -.035em;
        }
        .form-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 14px;
        }
        label span {
          display: block;
          margin-bottom: 7px;
          font-size: 13px;
          font-weight: 800;
        }
        input, select, textarea {
          width: 100%;
          border: 1px solid #bdb4a5;
          border-radius: 11px;
          background: #fffdf7;
          padding: 12px 13px;
          color: #171714;
          outline: none;
        }
        input:focus, select:focus, textarea:focus {
          border-color: #7a321f;
          box-shadow: 0 0 0 3px rgba(122,50,31,.08);
        }
        .file { padding: 9px; }
        .file-info {
          margin: 12px 0 0;
          padding: 10px 12px;
          border-radius: 9px;
          background: #eee8dd;
          font-size: 13px;
        }
        .error-box {
          margin-top: 12px;
          padding: 11px 12px;
          border: 1px solid #bb7567;
          border-radius: 10px;
          background: #fff0eb;
          color: #762f24;
          font-size: 13px;
          line-height: 1.5;
        }
        .primary, .secondary, .ghost {
          min-height: 44px;
          border-radius: 10px;
          padding: 10px 15px;
          font-weight: 800;
          cursor: pointer;
        }
        .primary {
          margin-top: 16px;
          border: 1px solid #171714;
          background: #171714;
          color: #fffdf7;
        }
        .secondary {
          border: 1px solid #a99f90;
          background: transparent;
          color: #171714;
        }
        .ghost {
          min-height: auto;
          padding: 7px 9px;
          border: 0;
          background: transparent;
          text-decoration: underline;
        }
        button:disabled { opacity: .42; cursor: not-allowed; }
        .stage-list { display: grid; gap: 8px; }
        .stage {
          width: 100%;
          display: grid;
          grid-template-columns: 38px minmax(0, 1fr) auto;
          gap: 11px;
          align-items: center;
          text-align: left;
          border: 1px solid #d5ccbe;
          border-radius: 12px;
          padding: 12px;
          background: rgba(255,255,255,.35);
          color: inherit;
          cursor: pointer;
        }
        .stage.active { border-color: #7a321f; background: #fff8ed; }
        .stage.done { opacity: .72; }
        .stage-num { font: 700 13px/1 Georgia, serif; color: #7a321f; }
        .stage-body strong, .stage-body small { display: block; }
        .stage-body strong { font-size: 16px; }
        .stage-body small { margin-top: 3px; color: #6d675e; line-height: 1.4; }
        .stage-state { font-size: 12px; font-weight: 800; }
        .stage-actions, .button-row, .engine-actions {
          display: flex;
          gap: 9px;
          flex-wrap: wrap;
          margin-top: 14px;
        }
        .stage-actions .primary, .engine-actions .primary { margin-top: 0; }
        .engine-actions { align-items: stretch; }
        .print-preflight-card {
          margin-top: 18px;
          padding: 15px;
          border: 1px solid #cfc5b6;
          border-radius: 13px;
          background: #fffaf2;
        }
        .print-preflight-head {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 12px;
        }
        .print-preflight-head strong,
        .print-preflight-head small {
          display: block;
        }
        .print-preflight-head small {
          margin-top: 4px;
          color: #6d675e;
          font-size: 12px;
          line-height: 1.45;
        }
        .print-spec-grid {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 9px;
          margin-top: 14px;
        }
        .print-pdf-input {
          display: block;
          margin-top: 12px;
        }
        .print-package {
          margin-top: 16px;
          padding-top: 14px;
          border-top: 1px solid #d7cdbf;
        }
        .print-package .primary {
          margin-top: 12px;
        }
        .design-analysis {
          margin-top: 12px;
          padding: 12px;
          border: 1px solid #d7cdbf;
          border-radius: 12px;
          background: #fbf8f2;
        }
        .design-analysis-head strong,
        .design-analysis-head small {
          display: block;
        }
        .design-analysis-head small {
          margin-top: 4px;
          color: #6d675e;
          font-size: 12px;
          line-height: 1.45;
          overflow-wrap: anywhere;
        }
        .print-check-grid {
          margin-top: 14px;
        }
        .engine-metrics {
          display: grid;
          grid-template-columns: repeat(4, minmax(0, 1fr));
          gap: 9px;
          margin-top: 18px;
        }
        .issue-list {
          display: grid;
          gap: 7px;
          margin-top: 14px;
        }
        .issue {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          border-bottom: 1px solid #ddd4c7;
          padding: 9px 2px;
          font-size: 13px;
        }
        .human-boundary {
          margin-top: 15px;
          padding: 12px;
          border-left: 3px solid #7a321f;
          background: #f6eee5;
          font-size: 13px;
          line-height: 1.55;
        }
        .design-recommendation {
          margin-top: 16px;
          padding: 14px;
          border: 1px solid #d7cdbf;
          border-radius: 13px;
          background: #fffdf7;
        }
        .design-recommendation-head {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          align-items: baseline;
          margin-bottom: 10px;
        }
        .design-recommendation-head span {
          color: #6d675e;
          font-size: 12px;
        }
        .design-profile-grid,
        .reference-grid {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 10px;
        }
        .design-profile-card,
        .reference-card {
          min-width: 0;
          padding: 13px;
          border: 1px solid #d8cfc1;
          border-radius: 12px;
          background: rgba(255,255,255,.66);
        }
        .design-profile-id,
        .reference-meta {
          margin-bottom: 7px;
          color: #7a321f;
          font-size: 10px;
          font-weight: 900;
          letter-spacing: .06em;
          overflow-wrap: anywhere;
        }
        .design-profile-card strong,
        .reference-card h3 {
          display: block;
          margin: 0;
          font-size: 15px;
          line-height: 1.35;
        }
        .design-profile-card p,
        .reference-card p {
          margin: 7px 0;
          color: #4f4a43;
          font-size: 12px;
          line-height: 1.5;
        }
        .design-profile-card small,
        .reference-card small,
        .reference-rights {
          display: block;
          color: #6d675e;
          font-size: 11px;
          line-height: 1.5;
        }
        .design-profile-card a,
        .reference-links a {
          color: #7a321f;
          font-size: 12px;
          font-weight: 800;
          text-decoration: none;
        }
        .design-profile-card a {
          display: inline-block;
          margin-top: 8px;
        }
        .curated-references {
          margin-top: 14px;
        }
        .reference-links {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px 12px;
        }
        .reference-apply {
          padding: 4px 10px;
          font-size: 12px;
        }
        .design-profile-card a {
          display: block;
        }
        .reference-tags {
          display: flex;
          flex-wrap: wrap;
          gap: 5px;
          margin: 9px 0;
        }
        .reference-tags span {
          padding: 4px 6px;
          border-radius: 999px;
          background: #eee8dd;
          font-size: 10px;
        }
        .reference-rights {
          margin-top: 8px;
        }
        .reference-links {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-top: 10px;
        }
        .ai-health {
          display: flex;
          align-items: center;
          gap: 8px;
          margin-top: 12px;
          font-size: 12px;
          color: #6d675e;
        }
        .health-dot {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          background: #a99f90;
          flex: 0 0 auto;
        }
        .health-dot.ready { background: #4f7b56; }
        .health-dot.blocked { background: #a14d3f; }
        .health-dot.checking { background: #a87421; }
        .ai-settings {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(170px, .45fr);
          gap: 12px;
          margin-top: 16px;
        }
        .progress-track {
          height: 8px;
          overflow: hidden;
          margin-top: 14px;
          border-radius: 999px;
          background: #dfd6c8;
        }
        .progress-track span {
          display: block;
          height: 100%;
          background: #171714;
          transition: width .2s ease;
        }
        .ai-review, .epub-result, .release-result { margin-top: 18px; }
        .review-summary {
          display: grid;
          grid-template-columns: repeat(3, minmax(0, 1fr));
          gap: 9px;
        }
        .change-list, .warning-list {
          display: grid;
          gap: 8px;
          margin-top: 14px;
        }
        .change-card {
          padding: 12px;
          border: 1px solid #d7cdbf;
          border-radius: 10px;
          background: #fffdf7;
          font-size: 13px;
          line-height: 1.55;
          overflow-wrap: anywhere;
        }
        .change-card strong {
          display: inline-block;
          min-width: 26px;
          color: #7a321f;
        }
        .change-card small {
          display: block;
          margin-top: 6px;
          color: #6d675e;
        }
        .warning-list > div {
          padding: 9px 11px;
          border-left: 3px solid #a87421;
          background: #fff7df;
          font-size: 13px;
          line-height: 1.5;
        }
        .more-note {
          color: #6d675e;
          font-size: 12px;
        }
        .version-list {
          display: grid;
          gap: 8px;
          margin-top: 16px;
        }
        .version-row {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 11px 0;
          border-bottom: 1px solid #ddd4c7;
        }
        .version-main {
          min-width: 0;
        }
        .version-main strong, .version-main small {
          display: block;
        }
        .version-main small {
          margin-top: 3px;
          color: #6d675e;
          font-size: 12px;
        }
        .version-actions {
          display: flex;
          gap: 7px;
          flex: 0 0 auto;
        }
        .compact {
          min-height: 36px;
          padding: 7px 10px;
          font-size: 12px;
        }
        .status-pill {
          flex: 0 0 auto;
          display: inline-flex;
          align-items: center;
          min-height: 30px;
          border-radius: 999px;
          padding: 6px 10px;
          background: #e8dfd1;
          font-size: 11px;
          font-weight: 900;
          letter-spacing: .04em;
        }
        .status-pill.ready { background: #dce8d7; color: #244a2d; }
        .auto-preflight {
          margin-bottom: 20px;
          padding: 14px;
          border: 1px solid #d7cdbf;
          border-radius: 13px;
          background: #fffaf2;
        }
        .preflight-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          gap: 10px;
          margin-bottom: 12px;
        }
        .preflight-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 8px;
        }
        .preflight-check {
          display: grid;
          grid-template-columns: 24px minmax(0, 1fr);
          gap: 8px;
          align-items: start;
          padding: 10px;
          border-radius: 9px;
          background: rgba(255,255,255,.65);
          border: 1px solid #ded5c8;
        }
        .preflight-check.passed {
          border-color: #a9c1a9;
          background: #f2f7ef;
        }
        .preflight-check.blocked {
          border-color: #d9a497;
          background: #fff3ef;
        }
        .preflight-icon {
          font-weight: 900;
          line-height: 1.25;
        }
        .preflight-body strong, .preflight-body small {
          display: block;
        }
        .preflight-body strong {
          font-size: 13px;
        }
        .preflight-body small {
          margin-top: 3px;
          color: #6d675e;
          font-size: 11px;
          line-height: 1.4;
        }
        .manual-qa-label {
          margin: 4px 0 10px;
          font-size: 12px;
          font-weight: 900;
          letter-spacing: .06em;
          color: #7a321f;
        }
        .qa-grid {
          display: grid;
          grid-template-columns: repeat(2, minmax(0, 1fr));
          gap: 10px;
        }
        .qa-card {
          display: grid;
          grid-template-columns: 26px minmax(0, 1fr);
          gap: 9px;
          text-align: left;
          border: 1px solid #cfc5b6;
          border-radius: 12px;
          padding: 14px;
          background: #fffdf7;
          color: inherit;
          cursor: pointer;
        }
        .qa-card.passed { border-color: #63806a; background: #f0f5ed; }
        .qa-card strong, .qa-card small { display: block; }
        .qa-card small { margin-top: 4px; color: #6d675e; line-height: 1.45; }
        .qa-check { font-size: 18px; font-weight: 900; }
        .notes { display: block; margin-top: 16px; }
        .muted { margin: 0; color: #6d675e; line-height: 1.65; }
        .result-panel {
          display: grid;
          grid-template-columns: minmax(0, 1fr) auto;
          align-items: end;
          gap: 20px;
        }
        .result-actions .primary { white-space: nowrap; }
        footer {
          display: flex;
          justify-content: space-between;
          gap: 12px;
          padding: 24px 4px 0;
          color: #6d675e;
          font-size: 12px;
        }
        @media (max-width: 720px) {
          .design-profile-grid,
          .reference-grid { grid-template-columns: 1fr; }
          .design-recommendation-head { display: block; }
          .design-recommendation-head span { display: block; margin-top: 4px; }
          .os-shell { width: min(100% - 22px, 980px); padding-top: 14px; }
          .hero { padding-top: 22px; }
          .metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .form-grid, .qa-grid, .preflight-grid, .result-panel, .ai-settings { grid-template-columns: 1fr; }
          .print-spec-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .engine-metrics, .review-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); }
          .panel { padding: 17px; border-radius: 15px; }
          .section-head { align-items: flex-start; }
          .stage { grid-template-columns: 32px minmax(0, 1fr); }
          .stage-state { grid-column: 2; }
          .stage-actions { display: grid; grid-template-columns: 1fr 1fr; }
          .stage-actions button, .button-row button, .engine-actions button { width: 100%; }
          .engine-actions { display: grid; grid-template-columns: 1fr 1fr; }
          .button-row { display: grid; grid-template-columns: repeat(3, 1fr); }
          .print-preflight-head { flex-direction: column; }
          .version-row { align-items: flex-start; }
          .version-actions { flex-direction: column; }
          footer { flex-direction: column; }
        }

        /* Shared design tokens: extend the premium entry consistently through production tools. */
        .panel { background: #fff; border: 1px solid #e2e6e9; border-radius: 19px; box-shadow: 0 8px 28px rgba(28,47,67,.035); padding: clamp(18px, 3vw, 27px); }
        .section-head h2, .panel h2 { color: #1a3147; letter-spacing: -.04em; }
        .eyebrow, .kicker { color: #5e8197; }
        .primary { background: #1d3c58; border-color: #1d3c58; color: #fff; }
        .secondary { border-color: #cdd9df; color: #28455d; background: #fff; }
        .secondary:hover { background: #f1f6f8; border-color: #9bb1c0; }
        .ghost { color: #2f576f; }
        input, select, textarea { border-color: #cdd8dd; background: #fff; color: #162c43; }
        input:focus, select:focus, textarea:focus { border-color: #648ba5; box-shadow: 0 0 0 3px rgba(98,139,165,.13); }
        .stage.active { border-color: #7da0b3; background: #f0f6f8; }
        .stage-num { color: #5d8097; }
        .status-pill { color: #345c75; background: #e9f0f4; }
        .status-pill.ready { color: #2d5b44; background: #e0eee4; }
        .file-info { background: #f0f5f7; color: #37576b; }
        .os-shell button { transition: background-color .18s ease, border-color .18s ease; }
        .os-shell button:focus-visible, .os-shell a:focus-visible { outline: 3px solid #739ab3; outline-offset: 3px; }
        @media (prefers-reduced-motion: reduce) { .os-shell button { transition: none; } }
        /* ooOS premium entry: deliberate hierarchy, editorial whitespace, no decorative stock UI. */
        .os-shell { width: min(100% - 36px, 1160px); padding-top: 0; }
        .hero { padding: 0 0 52px; border-bottom: 0; }
        .premium-topbar { display: flex; align-items: center; min-height: 78px; border-bottom: 1px solid #e0e4e7; gap: 22px; }
        .premium-wordmark { display: inline-flex; align-items: baseline; position: relative; font-weight: 850; letter-spacing: -.09em; font-size: 29px; color: #16283e; text-decoration: none; line-height: 1; }
        .premium-wordmark span { font-weight: 350; letter-spacing: -.09em; }
        .premium-wordmark i { width: 6px; height: 6px; border-radius: 50%; background: #5a89a5; position: absolute; right: -11px; top: 1px; }
        .premium-topbar-label { color: #8b9199; font-size: 12px; letter-spacing: .07em; font-weight: 500; }
        .premium-text-button { margin-left: auto; border: 0; background: transparent; padding: 12px 0 12px 12px; color: #233248; font-size: 13px; font-weight: 700; cursor: pointer; }
        .premium-text-button span { margin-left: 6px; }
        .premium-hero-grid { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(300px, .9fr); align-items: center; gap: 20px; min-height: 522px; padding: 45px 0 16px; }
        .premium-hero-copy { position: relative; z-index: 1; min-width: 0; }
        .premium-pill { display: inline-flex; align-items: center; gap: 9px; padding: 8px 12px; border-radius: 99px; background: #eaf0f2; color: #46657a; letter-spacing: .13em; font-size: 10px; font-weight: 750; }
        .premium-signal { width: 6px; height: 6px; background: #618a9b; border-radius: 50%; }
        .hero h1 { font-family: Georgia, "Iowan Old Style", "Noto Serif KR", serif; font-weight: 680; font-size: clamp(43px, 5.2vw, 70px); line-height: 1.31; letter-spacing: -.064em; margin: 23px 0 17px; color: #17283c; word-break: keep-all; }
        .hero h1 em { font-style: normal; color: #607f95; }
        .hero .hero-copy { font-size: clamp(15px, 1.45vw, 18px); line-height: 1.9; color: #596776; letter-spacing: -.028em; font-weight: 450; }
        .premium-hero-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 18px; margin-top: 34px; }
        .premium-main-cta { border: 1px solid #18334f; background: #18334f; color: white; border-radius: 12px; min-height: 56px; padding: 13px 22px; font-size: 15px; font-weight: 750; cursor: pointer; box-shadow: 0 9px 22px rgba(22,49,78,.12); transition: transform .2s ease, box-shadow .2s ease; }
        .premium-main-cta span { margin-left: 23px; font-size: 18px; }
        .premium-main-cta:hover { transform: translateY(-2px); box-shadow: 0 12px 24px rgba(22,49,78,.19); }
        .premium-main-cta:focus-visible, .premium-sub-cta:focus-visible, .premium-text-button:focus-visible { outline: 3px solid #7592a9; outline-offset: 3px; }
        .premium-sub-cta { border: 0; background: transparent; padding: 12px 4px; color: #425c74; font-size: 13px; font-weight: 700; cursor: pointer; }
        .premium-sub-cta span { padding-left: 5px; }
        .premium-trust-line { display: flex; flex-wrap: wrap; gap: 20px; margin-top: 35px; color: #808b96; font-size: 11px; font-weight: 600; }
        .premium-book-stage { position: relative; height: 445px; isolation: isolate; display: grid; place-items: center; overflow: hidden; }
        .premium-book-stage:before { content: ""; position: absolute; width: 350px; height: 350px; border-radius: 50%; background: radial-gradient(circle, #edf0ed 0%, #eef1f1 50%, transparent 72%); }
        .premium-orbit { position: absolute; width: 340px; height: 340px; border: 1px solid #dde4e6; border-radius: 50%; transform: rotate(-18deg) scaleY(.7); }
        .premium-orbit.orbit-two { transform: rotate(32deg) scaleY(.72); width: 390px; height: 390px; opacity: .55; }
        .premium-book-shadow { width: 210px; height: 30px; border-radius: 50%; background: rgba(21,39,52,.14); filter: blur(20px); position: absolute; bottom: 35px; left: calc(50% - 70px); }
        .premium-book { width: 226px; height: 321px; position: relative; transform: perspective(950px) rotateY(-17deg) rotateZ(-5deg); filter: drop-shadow(25px 26px 18px rgba(31,46,59,.21)); transition: transform .5s ease; }
        .premium-book-stage:hover .premium-book { transform: perspective(950px) rotateY(-10deg) rotateZ(-3deg) translateY(-5px); }
        .premium-book-front { position: absolute; inset: 0 0 0 15px; display: flex; flex-direction: column; padding: 22px 22px 19px; background: #203e59; color: #f3f2e9; border-radius: 1px 7px 7px 1px; border-left: 1px solid #879ca8; box-shadow: inset -3px 0 8px rgba(0,0,0,.12), inset 0 0 0 1px rgba(255,255,255,.12); }
        .premium-book-spine { position: absolute; left: 0; top: 0; bottom: 0; width: 16px; background: linear-gradient(90deg, #0f293d, #52708a 75%, #17334d); transform: skewY(-2deg); }
        .premium-book-imprint, .premium-book-bottom { font-size: 8px; letter-spacing: .19em; opacity: .75; font-weight: 600; }
        .premium-book-motif { margin: auto 0 13px; position: relative; width: 80px; height: 58px; border-bottom: 1px solid rgba(220,234,235,.5); }
        .premium-book-motif span { position: absolute; bottom: 0; border: 1px solid #c1d4d7; width: 33px; height: 41px; border-radius: 55% 55% 0 0; transform-origin: bottom; }
        .premium-book-motif span:nth-child(1) { left: 2px; transform: rotate(-30deg); }
        .premium-book-motif span:nth-child(2) { left: 22px; height: 52px; }
        .premium-book-motif span:nth-child(3) { left: 43px; transform: rotate(30deg); }
        .premium-book-title { font-family: Georgia, serif; font-weight: 700; font-size: 26px; line-height: 1.18; letter-spacing: -.04em; margin-bottom: auto; }
        .premium-book-title i { color: #c9e1e1; font-weight: 400; }
        .premium-book-bottom { border-top: 1px solid rgba(255,255,255,.25); padding-top: 12px; margin-top: 18px; }
        .premium-floating-label { position: absolute; right: 14px; bottom: 43px; display: flex; gap: 9px; align-items: center; border: 1px solid #dce5e8; background: rgba(255,255,255,.9); box-shadow: 0 10px 30px rgba(27,46,61,.08); padding: 11px 13px; border-radius: 10px; font-size: 9px; color: #53718a; letter-spacing: .07em; }
        .premium-floating-label strong { color: #203d54; font-size: 12px; letter-spacing: -.02em; }
        .premium-label-dot { width: 6px; height: 6px; background: #6f9b9b; border-radius: 50%; }
        .home-dashboard { border: 1px solid #e1e6e8; background: #fff; border-radius: 22px; padding: clamp(20px, 3vw, 35px); box-shadow: 0 14px 45px rgba(22,43,61,.035); margin-top: 0; }
        .home-dashboard .kicker { color: #618096; letter-spacing: .16em; }
        .home-heading h2 { color: #1e3045; }
        .home-current { background: linear-gradient(118deg, #f5f8f9, #eef3f5); border-color: #e4e9ed; border-radius: 16px; }
        .home-current h3 { color: #203b50; }
        .home-progress { background: #dce6eb; }
        .home-progress span { background: #315d7a; }
        .home-book-card { background: #fff; border: 1px solid #e2e7e9; }
        .panel { border-color: #e1e5e8; }
        @media (max-width: 740px) {
          .os-shell { width: min(100% - 30px, 540px); }
          .premium-topbar { min-height: 66px; gap: 16px; }
          .premium-topbar-label { font-size: 10px; }
          .premium-hero-grid { grid-template-columns: 1fr; gap: 0; min-height: 0; padding: 40px 0 8px; }
          .hero { padding-bottom: 20px; }
          .hero h1 { font-size: clamp(34px, 9.4vw, 48px); line-height: 1.33; margin: 19px 0 13px; letter-spacing: -.065em; }
          .hero .hero-copy { font-size: 15px; line-height: 1.85; }
          .premium-hero-actions { margin-top: 25px; gap: 12px; }
          .premium-main-cta { min-height: 52px; font-size: 14px; padding: 10px 15px; }
          .premium-main-cta span { margin-left: 12px; }
          .premium-trust-line { margin-top: 23px; gap: 12px; font-size: 10px; }
          .premium-book-stage { height: 284px; margin-top: 8px; }
          .premium-book-stage:before { width: 285px; height: 285px; }
          .premium-orbit { width: 260px; height: 260px; }
          .premium-orbit.orbit-two { width: 300px; height: 300px; }
          .premium-book { width: 146px; height: 211px; }
          .premium-book-front { inset: 0 0 0 10px; padding: 13px 12px 12px; }
          .premium-book-spine { width: 10px; }
          .premium-book-title { font-size: 17px; }
          .premium-book-imprint, .premium-book-bottom { font-size: 5px; }
          .premium-book-motif { transform: scale(.65); transform-origin: left bottom; margin-bottom: -2px; }
          .premium-book-shadow { bottom: 15px; }
          .premium-floating-label { bottom: 21px; right: 5px; }
          .home-dashboard { border-radius: 18px; }
        }
        @media (prefers-reduced-motion: reduce) {
          .premium-book, .premium-main-cta { transition: none; }
        }
      `}</style>
    </>
  );
}

function Metric({ label, value, emphasis }) {
  return (
    <div className={`metric ${emphasis ? 'emphasis' : ''}`}>
      <span>{label}</span>
      <strong>{value}</strong>
      <style jsx>{`
        .metric {
          min-width: 0;
          border: 1px solid #d2c9ba;
          background: rgba(255,255,255,.55);
          border-radius: 14px;
          padding: 14px;
        }
        .metric.emphasis { border-color: #63806a; background: #f0f5ed; }
        span {
          display: block;
          color: #6d675e;
          font-size: 11px;
          font-weight: 800;
          line-height: 1.35;
        }
        strong {
          display: block;
          margin-top: 6px;
          font-size: clamp(20px, 3vw, 28px);
          letter-spacing: -.04em;
          overflow-wrap: anywhere;
        }
      `}</style>
    </div>
  );
}


function MiniMetric({ label, value }) {
  return (
    <div className="mini-metric">
      <span>{label}</span>
      <strong>{value}</strong>
      <style jsx>{`
        .mini-metric {
          min-width: 0;
          border: 1px solid #d7cdbf;
          border-radius: 11px;
          padding: 11px;
          background: #fffdf7;
        }
        span {
          display: block;
          font-size: 11px;
          color: #6d675e;
          font-weight: 800;
        }
        strong {
          display: block;
          margin-top: 5px;
          font-size: 18px;
          overflow-wrap: anywhere;
        }
      `}</style>
    </div>
  );
}
