import type { Counts, Manifest, State } from './catalog-types.ts'
import { integer, rowBudget } from './catalog-types.ts'
import type { Row } from './catalog-sql.ts'
export const recoveryPhases=['scan','messages','facts','copy-scan','copy-messages','restore','finalizing','copy-facts'] as const
export interface Recovery {phase:typeof recoveryPhases[number];ordinal:number;kind:'failure'|'missing';seq:number}
export interface Job {
 rev:number;nonce:string;owner:string;base:number|null;state:State;fingerprint:string;adapter:string;checkpoint:number;position:string;manifest:Manifest;counts:Counts;complete:'unknown'|'complete'|'partial';resume_hash:string;checkpoint_counts:Counts;recovery:Recovery|null;control:number;lease:string
}
export const jobCellNames=['rev','nonce','owner','base','state','fingerprint','adapter','checkpoint','position','manifest','counts','complete','resume_hash','checkpoint_counts','recovery','control','lease'] as const
const packedCounts=(c:Counts)=>JSON.stringify([1,c.conversations,c.messages,c.failures,c.missing])
const packedManifest=(m:Manifest)=>JSON.stringify([1,(m.history?1:0)|(m.raw?2:0)|(m.attachments?4:0)])
const packedRecovery=(r:Recovery|null)=>JSON.stringify(r===null?null:[1,recoveryPhases.indexOf(r.phase),r.ordinal,r.kind==='failure'?0:1,r.seq])
/** Storage and read budget use precisely this same seventeen-cell shape. Native
 * IDs never enter it. Versioned tuples replace only fixed structural overhead. */
export function jobCells(j:Job){
 return [j.rev,j.nonce,j.owner,j.base,j.state,j.fingerprint,j.adapter,j.checkpoint,j.position,packedManifest(j.manifest),packedCounts(j.counts),j.complete,j.resume_hash,packedCounts(j.checkpoint_counts),packedRecovery(j.recovery),j.control,j.lease]
}
export function jobReadCells(row:Row){return jobCellNames.map(k=>typeof row[k]==='bigint'?integer(row[k]):row[k])}
/** Preserve the original admission policy; compact storage must not expand the
 * accepted variable payload beyond the proven structural reserve. */
export function admitJob(j:Job){rowBudget(j)}
