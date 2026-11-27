// Domain gate only: host must authenticate approvals, verify hashes and preflight evidence.
export function preparePrintDispatch(job) {
  const errors=[];
  if (!job?.id || !job?.tenantId) errors.push('Missing job identity');
  for (const kind of ['cover','interior']) {
    const file=job?.files?.[kind];
    const approval=job?.approvals?.[kind];
    if (!file?.sha256 || !/^[a-f0-9]{64}$/i.test(file.sha256)) errors.push(kind+': missing file hash');
    if (!approval?.actorId || approval.status!=='approved' || approval.sha256!==file?.sha256) errors.push(kind+': approval required');
    if (file?.preflight?.status!=='passed' || file?.preflight?.sha256!==file?.sha256 || file?.preflight?.profileId!==job?.printer?.profileId) errors.push(kind+': preflight required');
  }
  if (!job?.printer?.id || !job?.printer?.profileId || !job?.printer?.recipient) errors.push('Printer profile required');
  if (!job?.spec?.version || !job?.spec?.quantity || !Number.isInteger(job.spec.quantity) || job.spec.quantity<1) errors.push('Production specification required');
  const authorization=job?.dispatchAuthorization;
  if (!authorization?.actorId || authorization.status!=='approved' || authorization.printerId!==job?.printer?.id || authorization.recipient!==job?.printer?.recipient || authorization.profileId!==job?.printer?.profileId || authorization.specVersion!==job?.spec?.version || authorization.coverHash!==job?.files?.cover?.sha256 || authorization.interiorHash!==job?.files?.interior?.sha256) errors.push('Dispatch authorization required');
  if (errors.length) return {ok:false,errors};
  return {ok:true,manifest:{jobId:job.id,tenantId:job.tenantId,printerId:job.printer.id,recipient:job.printer.recipient,specVersion:job.spec.version,coverHash:job.files.cover.sha256,interiorHash:job.files.interior.sha256}};
}
