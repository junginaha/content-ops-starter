// Accessibility domain gate. Trusted host must run Ace/EPUBCheck and authenticate review.
const hash = v => typeof v === 'string' && /^[a-f0-9]{64}$/i.test(v);
export function assessAccessibleEdition(job) {
  const errors = [];
  if (!job?.id || !job?.tenantId) errors.push('Missing identity');
  if (!hash(job?.sourceHash) || !hash(job?.editionHash)) errors.push('Missing file hashes');
  for (const tool of ['ace','epubcheck']) {
    const r = job?.reports?.[tool];
    if (!r || r.editionHash !== job?.editionHash || !r.version || r.status !== 'passed' || r.unresolvedErrors !== 0) errors.push(tool + ': verified report required');
  }
  const comparison = job?.comparison;
  if (!comparison || comparison.sourceHash !== job?.sourceHash || comparison.editionHash !== job?.editionHash || comparison.textPreserved !== true || comparison.numbersPreserved !== true) errors.push('Source comparison required');
  const review = job?.review;
  if (!review?.actorId || review.editionHash !== job?.editionHash || review.status !== 'approved' || review.altText !== true || review.readingOrder !== true || review.navigation !== true || review.manualChecksComplete !== true) errors.push('Manual review required');
  return {ok: errors.length === 0, errors, certification: false};
}
export function nextAccessibilityStep(job, maxAttempts = 2) {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 0 || !Number.isInteger(job?.attempts) || job.attempts < 0) return 'manual_review';
  const result = assessAccessibleEdition(job);
  if (result.ok) return 'ready_for_release_approval';
  if (job.attempts >= maxAttempts || result.errors.includes('Source comparison required')) return 'manual_review';
  return 'inspect_and_repair';
}
