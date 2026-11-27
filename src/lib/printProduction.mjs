import {createHash} from 'node:crypto';
import {preparePrintDispatch} from './printWorkflow.mjs';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const kinds = ['cover','interior'];
function check(job, actor, roles) {
  if (!actor?.id || actor.tenantId !== job.tenantId || !roles.includes(actor.role)) throw Error('Forbidden');
}
function kindCheck(kind) { if (!kinds.includes(kind)) throw Error('Invalid file kind'); }
export function replaceProof(job, actor, kind, bytes, storageKey) {
  check(job,actor,['editor']); kindCheck(kind);
  if (!Buffer.isBuffer(bytes) || bytes.subarray(0,5).toString() !== '%PDF-' || !storageKey) throw Error('PDF required');
  const file={sha256:hash(bytes),storageKey,version:(job.files?.[kind]?.version||0)+1};
  return {...job,files:{...job.files,[kind]:file},approvals:{...job.approvals,[kind]:null},dispatchAuthorization:null};
}
export function approveProof(job, actor, kind, expectedHash) {
  check(job,actor,['customer']); kindCheck(kind);
  if (!expectedHash || job.files?.[kind]?.sha256!==expectedHash) throw Error('Stale proof');
  return {...job,approvals:{...job.approvals,[kind]:{actorId:actor.id,status:'approved',sha256:expectedHash}},dispatchAuthorization:null};
}
export function requestRevision(job,actor,kind,expectedHash,note) {
  check(job,actor,['customer']);kindCheck(kind);
  if (!expectedHash || job.files?.[kind]?.sha256!==expectedHash || !note?.trim()) throw Error('Invalid revision');
  return {...job,approvals:{...job.approvals,[kind]:{actorId:actor.id,status:'revision',sha256:expectedHash,note}},dispatchAuthorization:null};
}
export function dryRunDispatch(job,actor,bytesByKind) {
  check(job,actor,['production']);
  const gate=preparePrintDispatch(job);
  if (!gate.ok) return gate;
  for (const kind of kinds) if (!Buffer.isBuffer(bytesByKind?.[kind]) || hash(bytesByKind[kind])!==job.files[kind].sha256) return {ok:false,errors:['File integrity failure: '+kind]};
  return {ok:true,mode:'dry-run',idempotencyKey:hash(JSON.stringify(gate.manifest)),manifest:gate.manifest};
}
// Host must authenticate actor, enforce job-level ACL, persist immutable bytes and
// transitions atomically, and supply trusted preflight reports. No network send.
