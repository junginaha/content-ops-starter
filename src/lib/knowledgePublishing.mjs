// Pure domain core. Authentication and persistence must be enforced by the host.
export function validatePublication(project) {
  const errors = [];
  if (!project || typeof project !== 'object') return ['Invalid project'];
  if (!project.tenantId || !project.id) errors.push('Missing project identity');
  if (project.consent !== true) errors.push('Source consent required');
  const sources = Array.isArray(project.sources) ? project.sources : [];
  const claims = Array.isArray(project.claims) ? project.claims : [];
  if (!claims.length) errors.push('No claims');
  const ids = new Set();
  for (const claim of claims) {
    if (!claim?.id || ids.has(claim.id)) errors.push('Missing or duplicate claim ID');
    ids.add(claim?.id);
    if (typeof claim?.text !== 'string' || !claim.text.trim()) errors.push('Empty claim');
    const refs = Array.isArray(claim?.sourceIds) ? claim.sourceIds : [];
    if (!refs.length || refs.some(id => !sources.some(s => s?.id === id && s.tenantId === project.tenantId && s.projectId === project.id && typeof s.text === 'string' && s.text.trim()))) errors.push('Missing or out-of-scope evidence: ' + claim?.id);
    if (claim?.reviewStatus !== 'approved' || !claim.reviewerId || claim.reviewedText !== claim.text || JSON.stringify(claim.reviewedSourceIds) !== JSON.stringify(refs)) errors.push('Claim review required: ' + claim?.id);
  }
  return errors;
}
export function buildApprovedManuscript(project) {
  const errors = validatePublication(project);
  if (errors.length) return {ok:false, errors};
  return {ok:true, text:project.claims.map(c => c.text).join('\n\n')};
}
