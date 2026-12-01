import type { ArchiveChunkStore, ChunkScope } from './chunk-store.ts'
export type ExistingAttachment = {id:string;fileName:string;sha256:string;size:number}
export type Manifest = {history:boolean;raw:boolean;attachments:boolean}
export type Command =
 | {type:'begin';sourceFingerprint:string;adapterVersion:string;startPosition:string;manifest:Manifest}
 | {type:'resume';job:string;token:string;sourceFingerprint:string;adapterVersion:string}
 | {type:'cancel'|'resume-token';job:string}
 | {type:'publish';job:string;completeness:'complete'|'partial';sourceFingerprint:string;inventoryComplete:boolean}
export type RecordInput =
 | {type:'conversation';id:string;title:string;raw?:string}
 | {type:'message';conversation:string;id:string;role:string;timestamp:string|null;content:string;raw?:string;attachments?:readonly ExistingAttachment[];inLatestSource?:boolean}
 | {type:'conversation-end';id:string;semantics?:'delta'|'snapshot-retain'|'snapshot-import'}
 | {type:'failure';code:string;record:string}
 | {type:'missing';capability:'history'|'raw'|'attachments';code:string}
 | {type:'checkpoint';position:string;sourceFingerprint:string;inventoryComplete:boolean}
export type Counts = {conversations:number;messages:number;failures:number;missing:number}
export type State = 'preparing'|'staging'|'paused'|'recovering'|'cancelling'|'cancelled'|'conflict'|'published'|'failed'
export type Status = {job:string;base:number|null;revision:number|null;state:State;checkpoint:number;leaseActive:boolean;counts:Counts;completeness:'unknown'|'complete'|'partial'}
export type Receipt = Status & {resume:string|null}
export type ResumeResult = {status:Receipt;checkpoint:{epoch:number;position:string;sourceFingerprint:string;adapterVersion:string}|null}
export type PageRequest = {cursor?:string;limit?:number;maxBytes?:number}
export type SearchQuery = PageRequest & {type:'search';text:string;scanBudgetBytes?:number}
export type SearchHit = {conversation:string;message:string;content:string;offsetCodeUnits:number;inLatestSource?:boolean}
export type SearchPage = {revision:number|null;items:readonly SearchHit[];nextCursor:string|null;scannedBytes:number;scannedRecords:number}
export type TextQuery = {type:'text';conversation:string;message:string;cursor?:string;maxCodeUnits?:number;maxBytes?:number}
export type RawQuery = {type:'raw';conversation:string;message?:string;cursor?:string;maxDataBytes?:number;maxBytes?:number}
export type TextFragment = {revision:number;content:string;offsetCodeUnits:number;totalCodeUnits:number;nextCursor:string|null}
export type RawFragment = {revision:number;encoding:'base64';data:string;offsetBytes:number;totalBytes:number;nextCursor:string|null}
export type Query = SearchQuery|TextQuery|RawQuery| ({type:'list'}&PageRequest)|({type:'records';conversation:string}&PageRequest)|({type:'facts';job:string;kind:'failure'|'missing'}&PageRequest)|{type:'status';job:string}
export type Conversation = {id:string;title:string;raw?:string;messageCount:number;sourceMessageCount?:number;retainedMessageCount?:number}
export type Message = {id:string;role:string;timestamp:string|null;content:string;raw?:string;attachments:readonly ExistingAttachment[];inLatestSource?:boolean}
export type Page<T> = {revision:number|null;items:readonly T[];nextCursor:string|null}
export type Fact = {code:string;record?:string;capability?:string}
export type Replies = {search:SearchPage;text:TextFragment;raw:RawFragment;list:Page<Conversation>;records:Page<Message>;facts:Page<Fact>;status:Status}
export interface CatalogOptions {
 authorize:(scope:Readonly<ChunkScope>)=>boolean
 chunks:ArchiveChunkStore
 verifyAttachment?:(scope:Readonly<ChunkScope>,attachment:Readonly<ExistingAttachment>)=>boolean
 maxJobRecords?:number
 maxWalValidationBytes?:number
}
export type CatalogErrorCode = 'forbidden'|'invalid_input'|'unsafe_store'|'write_conflict'|'job_not_found'|'invalid_state'|'invalid_token'|'invalid_cursor'|'stale_cursor'|'source_conflict'|'unsupported_update'|'duplicate_record'|'invalid_reference'|'budget_exceeded'|'cancelled'|'storage_failed'|'record_not_found'|'raw_unavailable'
export class CatalogError extends Error {
 readonly code:CatalogErrorCode
 constructor(code:CatalogErrorCode){super(`Archive catalog: ${code}`);this.name='CatalogError';this.code=code}
}
export function fail(code:CatalogErrorCode):never{throw new CatalogError(code)}
export function string(value:unknown,max:number,empty=false):string {
 if(typeof value!=='string'||(!empty&&!value.length)||value.length>max||value.includes('\0')||Buffer.from(value).toString()!==value)fail('invalid_input')
 return value
}
export function integer(value:unknown,min=0):number {
 if(typeof value==='bigint'){if(value<BigInt(min)||value>BigInt(Number.MAX_SAFE_INTEGER))fail('unsafe_store');return Number(value)}
 if(typeof value!=='number'||!Number.isSafeInteger(value)||value<min)fail('unsafe_store')
 return value
}
export function rowBudget(value:unknown):void {
 if(Buffer.byteLength(JSON.stringify(value,(_key,item)=>typeof item==='bigint'?item.toString():item),'utf8')>=65536)fail('budget_exceeded')
}
