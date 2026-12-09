import {copilotInventory, copilotRecords, copilotAdapterVersion} from './catalog-copilot-producer.ts'
import { ArchiveCatalog, type Query, type Replies, type Receipt } from './catalog.ts'
import { realpathSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { ArchiveChunkStore, type ChunkScope } from './chunk-store.ts'
import { piInventory, piRecords, type PiInventory } from './catalog-native-producer.ts'
import { geminiInventory, geminiRecords, geminiAdapterVersion, type GeminiInventory } from './catalog-gemini-producer.ts'
import { ArchiveStore } from './store.ts'
import { CatalogAttachmentStore } from './catalog-attachments.ts'
import { legacyAdapterVersion, legacyRecords } from './catalog-legacy-producer.ts'
import { clineInventory, clineRecords, type ClineKind } from './catalog-cline-producer.ts'
import {gooseV2Inventory,type GooseV2Inventory} from './goose.ts'
import {gooseAdapterVersion,gooseRecords} from './catalog-goose-producer.ts'
import {grokAppInventory,grokAppRecords,grokAppAdapterVersion} from './catalog-grok-app-producer.ts'
import { CatalogProjection } from './catalog-projection.ts'
import {ompInventory,ompRecords,ompAdapterVersion} from './catalog-omp-producer.ts'
import {grokBuildInventory,grokBuildRecords,grokBuildAdapterVersion} from './catalog-grok-build-producer.ts'
import {crushShowInventory,crushShowRecords,crushShowAdapterVersion} from './catalog-crush-show-producer.ts'
import {vibeInventory,vibeRecords,vibeAdapterVersion} from './catalog-vibe-producer.ts'
import {vibeUnifiedInventory,vibeUnifiedLogInventory,vibeUnifiedRecords,vibeUnifiedAdapterVersion,vibeUnifiedLogAdapterVersion} from './catalog-vibe-unified-producer.ts'
import {crushSqliteInventory,crushSqliteRecords,crushSqliteAdapterVersion} from './catalog-crush-sqlite-producer.ts'
import {cursorTranscriptInventory,cursorTranscriptRecords,cursorTranscriptAdapterVersion} from './catalog-cursor-transcript-producer.ts'
import {cursorCliInventory,cursorCliRecords,cursorCliAdapterVersion} from './catalog-cursor-cli-producer.ts'
import {cursorEditorInventory,cursorEditorRecords,cursorEditorAdapterVersion} from './catalog-cursor-editor-producer.ts'
import {claudeInventory,claudeRecords,claudeAdapterVersion} from './catalog-claude-producer.ts'
import {codexInventory,codexRecords,codexAdapterVersion} from './catalog-codex-producer.ts'
import {kimiCodeInventory,kimiCodeRecords,kimiCodeAdapterVersion} from './catalog-kimi-code-producer.ts'
import {qwenCodeInventory,qwenCodePage,qwenCodeRecords,qwenCodeAdapterVersion} from './catalog-qwen-code-producer.ts'
import type { ExportService } from './export.ts'

const adapterVersion = 'pi-jsonl-v2-normalized-1'
export class ExportV2Service {
  readonly catalog: ArchiveCatalog
  readonly chunks: ArchiveChunkStore
  readonly attachments: CatalogAttachmentStore
  readonly projections: CatalogProjection
  private readonly legacy: ExportService
  private readonly legacyStore: ArchiveStore
  private readonly grants: Readonly<Record<string, readonly string[]>>
  constructor(root: string, legacy: ExportService, grants: Readonly<Record<string, readonly string[]>>) {
    this.legacy = legacy
    this.grants = grants
    const authorize = (scope: Readonly<ChunkScope>) => this.grants[scope.principal]?.includes(scope.project) === true &&
      this.legacy.permitsCatalogScope(scope.principal, scope.project, scope.source)
    const canonicalRoot = realpathSync(root)
    this.legacyStore = new ArchiveStore(canonicalRoot, grants)
    this.chunks = new ArchiveChunkStore(canonicalRoot, { authorize })
    this.attachments = new CatalogAttachmentStore(canonicalRoot, authorize)
    this.catalog = new ArchiveCatalog(canonicalRoot, { authorize, chunks: this.chunks,
      verifyAttachment:(scope,attachment)=>this.attachments.verify(scope,attachment) })
    this.projections = new CatalogProjection(canonicalRoot,this.catalog,this.attachments,authorize)
  }
  private configured(principal: string, project: string, id: string) {
    if (this.grants[principal]?.includes(project) !== true) throw new Error('forbidden')
    const resolved = this.legacy.configuredSource(principal, project, id)
    return {source:resolved.source,scope:{principal,project,source:resolved.key}}
  }
  private source(principal: string, project: string, id: string) {
    const resolved = this.configured(principal,project,id)
    if (!('root' in resolved.source) || !['pi','gemini-cli','cline-classic','cline-sdk','goose','grok-app-local','omp','grok-build','kimi-code','qwen-code','copilot-cli','crush-show-json','vibe-legacy-folder','vibe-unified-generation','vibe-unified-log','crush-sqlite-snapshot','cursor-editor-jsonl','cursor-cli-sqlite','cursor-editor-sqlite','claude','codex'].includes(resolved.source.kind)) throw new Error('v2 source format unavailable')
    if(resolved.source.kind==='goose'&&!['session-json','legacy-jsonl'].includes(resolved.source.gooseFormat??''))throw new Error('Goose v2 requires explicit file format')
    if(resolved.source.kind==='qwen-code'||resolved.source.kind==='copilot-cli')return {root:resolved.source.root,kind:resolved.source.kind,workspace:resolved.source.workspace,scope:resolved.scope}
    return { root: resolved.source.root, kind:resolved.source.kind as 'pi'|'gemini-cli'|'goose'|'grok-app-local'|'omp'|'grok-build'|'kimi-code'|'crush-show-json'|'vibe-legacy-folder'|'vibe-unified-generation'|'vibe-unified-log'|'crush-sqlite-snapshot'|'cursor-editor-jsonl'|'cursor-cli-sqlite'|'cursor-editor-sqlite'|'claude'|'codex'|ClineKind, gooseFormat:resolved.source.kind==='goose'?resolved.source.gooseFormat:undefined, scope: resolved.scope }
  }
  sources(principal: string, project: string, limit = 20, cursor?: string) {
    if (this.grants[principal]?.includes(project) !== true) throw new Error('forbidden')
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error('invalid v2 source limit')
    const sources = this.legacy.sources(principal, project).filter(source => {
      if(['pi','gemini-cli','cline-classic','cline-sdk','grok-app-local','omp','grok-build','kimi-code','qwen-code','copilot-cli','crush-show-json','vibe-legacy-folder','vibe-unified-generation','vibe-unified-log','crush-sqlite-snapshot','cursor-editor-jsonl','cursor-cli-sqlite','cursor-editor-sqlite','claude','codex'].includes(source.kind))return true
      if(source.kind!=='goose')return false
      const configured=this.legacy.configuredSource(principal,project,source.id).source
      return 'root' in configured&&configured.kind==='goose'&&['session-json','legacy-jsonl'].includes(configured.gooseFormat??'')
    })
      .map(source => source.kind==='pi'?({id:source.id,kind:'pi',format:'pi-v3-jsonl',verification:'native-format-fixture',
        history:true,raw:'normalized-credential-filtered',attachments:false,maxFileBytes:1024*1024}):source.kind==='gemini-cli'?
        ({id:source.id,kind:'gemini-cli',format:'legacy-json-and-jsonl',verification:'pinned-official-fixture',
          history:true,raw:'physical-events-normalized-credential-filtered',attachments:'declared-inline-only',maxFileBytes:128*1024*1024}):source.kind==='goose'?
        ({id:source.id,kind:'goose',format:'explicit-native-file',verification:'pinned-first-party-fixture',
          history:true,raw:'normalized-credential-filtered',attachments:false,maxFileBytes:32*1024*1024}):
        source.kind==='omp'?({id:source.id,kind:'omp',format:'omp-v19-v3-physical-jsonl',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'normalized-credential-filtered',attachments:false,maxFileBytes:8*1024*1024}):
        source.kind==='grok-app-local'?({id:source.id,kind:'grok-app-local',format:'v0.2.51-index-and-journal',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'normalized-credential-filtered',attachments:false,maxFileBytes:8*1024*1024}):
        source.kind==='grok-build'?({id:source.id,kind:'grok-build',format:'summary-and-physical-updates',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'physical-events-normalized-credential-filtered',attachments:false,maxFileBytes:8*1024*1024}):
        source.kind==='copilot-cli'?({id:source.id,kind:'copilot-cli',format:'linked-event-journals',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'physical-events-normalized-credential-filtered',attachments:'inline-and-binary-assets',maxFileBytes:32*1024*1024}):
        source.kind==='qwen-code'?({id:source.id,kind:'qwen-code',format:'local-chat-record-jsonl',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'physical-events-normalized-credential-filtered',attachments:'inline-base64-only',maxFileBytes:32*1024*1024}):
        source.kind==='kimi-code'?({id:source.id,kind:'kimi-code',format:'wire-1.5-physical-jsonl',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'physical-events-normalized-credential-filtered',attachments:'blobref-and-inline-data',maxFileBytes:32*1024*1024}):
        source.kind==='crush-show-json'?({id:source.id,kind:'crush-show-json',format:'session-show-json',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'lossy-json-projection-credential-filtered',attachments:false,maxFileBytes:8*1024*1024}):
        source.kind==='vibe-legacy-folder'?({id:source.id,kind:'vibe-legacy-folder',format:'vibe-2x-legacy-meta-and-jsonl',verification:'pinned-first-party-legacy-importer-synthetic-fixture',
          history:true,raw:'physical-rows-normalized-credential-filtered',attachments:'inline-and-session-images',maxFileBytes:16*1024*1024}):
        source.kind==='vibe-unified-generation'?({id:source.id,kind:'vibe-unified-generation',format:'vibe-3x-unified-generation',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'public-projection-normalized-credential-filtered',attachments:false,maxFileBytes:16*1024*1024}):
        source.kind==='vibe-unified-log'?({id:source.id,kind:'vibe-unified-log',format:'vibe-3x-unified-log',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'public-projection-normalized-credential-filtered',attachments:false,maxFileBytes:64*1024*1024}):
        source.kind==='crush-sqlite-snapshot'?({id:source.id,kind:'crush-sqlite-snapshot',format:'native-sessions-messages-parts',verification:'pinned-first-party-schema-synthetic-snapshot',
          history:true,raw:'native-rows-normalized-credential-filtered',attachments:'embedded-binary-only',maxFileBytes:64*1024*1024}):
        source.kind==='cursor-editor-jsonl'?({id:source.id,kind:'cursor-editor-jsonl',format:'project-agent-transcripts-jsonl',verification:'pinned-independent-reader-synthetic-fixture',
          history:true,raw:'physical-rows-normalized-credential-filtered',attachments:false,maxFileBytes:8*1024*1024}):
        source.kind==='cursor-cli-sqlite'?({id:source.id,kind:'cursor-cli-sqlite',format:'cursor-cli-store-sqlite-protobuf',verification:'pinned-independent-reader-synthetic-fixture',
          history:true,raw:'message-blobs-normalized-credential-filtered',attachments:false,maxFileBytes:64*1024*1024}):
        source.kind==='cursor-editor-sqlite'?({id:source.id,kind:'cursor-editor-sqlite',format:'cursor-editor-state-vscdb',verification:'pinned-independent-reader-synthetic-fixture',
          history:true,raw:'composer-and-bubbles-normalized-credential-filtered',attachments:false,maxFileBytes:8*1024*1024*1024}):
        source.kind==='claude'?({id:source.id,kind:'claude',format:'claude-code-physical-jsonl',verification:'pinned-official-sdk-schema-synthetic-fixture',
          history:true,raw:'physical-rows-normalized-credential-filtered',attachments:'inline-base64-only',maxFileBytes:32*1024*1024}):
        source.kind==='codex'?({id:source.id,kind:'codex',format:'codex-rollout-physical-jsonl',verification:'pinned-first-party-schema-synthetic-fixture',
          history:true,raw:'physical-rows-normalized-credential-filtered',attachments:'inline-data-url-only',maxFileBytes:1024*1024*1024}):
        ({id:source.id,kind:source.kind,format:source.kind==='cline-sdk'?'cline-sdk-v1':'cline-classic-json',verification:'native-format-fixture',
          history:true,raw:'normalized-credential-filtered',attachments:true,maxFileBytes:8*1024*1024}))
      .sort((a,b)=>a.id.localeCompare(b.id))
    const binding=createHash('sha256').update(JSON.stringify([principal,project,sources.map(source=>source.id)])).digest('hex')
    let offset=0
    if (cursor !== undefined) {
      try {
        if (cursor.length > 2048 || !/^[A-Za-z0-9_-]+$/.test(cursor)) throw new Error()
        const decoded=JSON.parse(Buffer.from(cursor,'base64url').toString()) as {binding?:unknown;offset?:unknown}
        if (decoded.binding !== binding || !Number.isSafeInteger(decoded.offset) || (decoded.offset as number) < 1 || (decoded.offset as number) >= sources.length ||
            Buffer.from(JSON.stringify(decoded)).toString('base64url') !== cursor) throw new Error()
        offset=decoded.offset as number
      } catch { throw new Error('invalid v2 source cursor') }
    }
    const next=offset+limit
    return {sources:sources.slice(offset,next),nextCursor:next<sources.length?Buffer.from(JSON.stringify({binding,offset:next})).toString('base64url'):null}
  }
  async query<Q extends Query>(principal: string, project: string, source: string, query: Q): Promise<Replies[Q['type']]> {
    const resolved = this.configured(principal, project, source)
    return this.catalog.query(resolved.scope, query)
  }
  /** Read a verified page of bytes from an attachment in the current published head. */
  async attachment(principal:string,project:string,source:string,conversation:string,message:string,index:number,cursor?:string,maxDataBytes=32768,signal?:AbortSignal){
    if(!Number.isSafeInteger(maxDataBytes)||maxDataBytes<1||maxDataBytes>32768)throw new Error('invalid attachment page size')
    const scope=this.configured(principal,project,source).scope
    const current=await this.catalog.publishedAttachment(scope,conversation,message,index)
    const identity=createHash('sha256').update(JSON.stringify([principal,project,scope.source,conversation,message,index])).digest('hex')
    const descriptor=createHash('sha256').update(JSON.stringify(current.attachment)).digest('hex')
    let offset=0
    if(cursor!==undefined){
      try{
        if(cursor.length>4096)throw new Error()
        const value=JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')) as {identity:unknown;revision:unknown;descriptor:unknown;offset:unknown}
        if(value.identity!==identity||!Number.isSafeInteger(value.offset)||(value.offset as number)<1||(value.offset as number)>=current.attachment.size||Buffer.from(JSON.stringify(value)).toString('base64url')!==cursor)throw new Error()
        if(value.revision!==current.revision||value.descriptor!==descriptor)throw new Error('stale attachment cursor')
        offset=value.offset as number
      }catch(error){if((error as Error).message==='stale attachment cursor')throw error;throw new Error('invalid attachment cursor')}
    }
    const end=Math.min(current.attachment.size,offset+maxDataBytes)
    const data=this.attachments.readRange(scope,current.attachment,offset,end-offset,signal)
    const after=await this.catalog.publishedAttachment(scope,conversation,message,index)
    if(after.revision!==current.revision||createHash('sha256').update(JSON.stringify(after.attachment)).digest('hex')!==descriptor)throw new Error('stale attachment cursor')
    return {revision:current.revision,sha256:current.attachment.sha256,size:current.attachment.size,offset,data:data.toString('base64'),nextCursor:end<current.attachment.size?Buffer.from(JSON.stringify({identity,revision:current.revision,descriptor,offset:end})).toString('base64url'):null}
  }
  /** CLI full-file download: verify all bytes before returning anything to stdout. */
  async attachmentBytes(principal:string,project:string,source:string,conversation:string,message:string,index:number,signal?:AbortSignal):Promise<Buffer>{
    const scope=this.configured(principal,project,source).scope
    const current=await this.catalog.publishedAttachment(scope,conversation,message,index)
    const parts:Buffer[]=[]
    for await(const part of this.attachments.read(scope,current.attachment,signal))parts.push(Buffer.from(part))
    const after=await this.catalog.publishedAttachment(scope,conversation,message,index)
    if(after.revision!==current.revision||JSON.stringify(after.attachment)!==JSON.stringify(current.attachment))throw new Error('stale attachment cursor')
    return Buffer.concat(parts,current.attachment.size)
  }
  async control(principal: string, project: string, source: string, type: 'cancel'|'resume-token', job: string) {
    const resolved = this.configured(principal, project, source)
    return this.catalog.command(resolved.scope, { type, job })
  }
  /** Generate portable files only for the owner's current published revision. */
  async project(principal:string,project:string,source:string,job:string,signal?:AbortSignal){
    const resolved=this.configured(principal,project,source)
    return this.projections.write(resolved.scope,job,signal)
  }
  /** Explicit v1 migration; a published v2 head is never silently overwritten. */
  async convert(principal:string,project:string,source:string,limit=1,job?:string,token?:string,signal?:AbortSignal) {
    if(!Number.isSafeInteger(limit)||limit<1||limit>10||(job===undefined&&token!==undefined))throw new Error('invalid legacy conversion request')
    const configured=this.configured(principal,project,source),scope=configured.scope
    const snapshot=this.legacyStore.snapshot(principal,project,scope.source)
    const current=await this.catalog.query(scope,{type:'list',limit:1})
    if(current.revision!==null){
      if(job!==undefined){
        const receipt=this.catalog.publishedReceipt(scope,job,snapshot.fingerprint,legacyAdapterVersion)
        if(receipt)return {status:receipt,nextPosition:null,provenance:'v1-parsed-json' as const}
      }
      throw new Error('v2 source already published; explicit replacement unsupported')
    }
    if(job!==undefined&&token===undefined)throw new Error('invalid legacy conversion request')
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,
        sourceFingerprint:snapshot.fingerprint,adapterVersion:legacyAdapterVersion},{signal})
      receipt=resumed.status
      const position=resumed.checkpoint?.position
      if(position==='done')start=snapshot.archive.conversations.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid legacy conversion checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>snapshot.archive.conversations.length)throw new Error('invalid legacy conversion checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:snapshot.fingerprint,
        adapterVersion:legacyAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
      if(receipt.state==='preparing'){
        const resumed=await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,
          sourceFingerprint:snapshot.fingerprint,adapterVersion:legacyAdapterVersion},{signal})
        receipt=resumed.status
      }
    }
    const end=Math.min(snapshot.archive.conversations.length,start+limit)
    if(start<end||(snapshot.archive.conversations.length===0&&receipt.checkpoint===0)){
      receipt=await this.catalog.stage(scope,receipt.job,
        legacyRecords(snapshot,start,end,this.legacyStore,principal,project,scope.source,scope,this.chunks,this.attachments,signal),{signal})
    }
    const after=this.legacyStore.snapshot(principal,project,scope.source)
    if(after.fingerprint!==snapshot.fingerprint)throw new Error('legacy archive changed during conversion')
    if(end===snapshot.archive.conversations.length){
      if(!receipt.checkpoint)throw new Error('legacy conversion has no durable checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:'partial',
        sourceFingerprint:snapshot.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null,provenance:'v1-parsed-json' as const}
    }
    return {status:receipt,nextPosition:end,provenance:'v1-parsed-json' as const}
  }
  async run(principal: string, project: string, source: string, limit = 1, job?: string, token?: string, signal?: AbortSignal): Promise<{status:Receipt;nextPosition:number|null}> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10 || (job === undefined) !== (token === undefined)) throw new Error('invalid v2 export request')
    const resolved = this.source(principal, project, source)
    if(resolved.kind==='cline-classic'||resolved.kind==='cline-sdk')return this.runCline(resolved.root,resolved.kind,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='goose')return this.runGoose(resolved.root,resolved.gooseFormat as GooseV2Inventory['format'],resolved.scope,limit,job,token,signal)
    if(resolved.kind==='omp')return this.runOmp(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='grok-app-local')return this.runGrokApp(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='grok-build')return this.runGrokBuild(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='kimi-code')return this.runKimiCode(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='copilot-cli')return this.runCopilot(resolved.root,resolved.workspace,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='qwen-code')return this.runQwenCode(resolved.root,resolved.workspace,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='crush-show-json')return this.runCrushShow(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='vibe-legacy-folder')return this.runVibe(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='vibe-unified-generation')return this.runVibeUnified(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='vibe-unified-log')return this.runVibeUnified(resolved.root,resolved.scope,limit,job,token,signal,'log')
    if(resolved.kind==='crush-sqlite-snapshot')return this.runCrushSqlite(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='cursor-editor-jsonl')return this.runCursorTranscript(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='cursor-cli-sqlite')return this.runCursorCli(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='cursor-editor-sqlite')return this.runCursorEditor(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='claude')return this.runClaude(resolved.root,resolved.scope,limit,job,token,signal)
    if(resolved.kind==='codex')return this.runCodex(resolved.root,resolved.scope,limit,job,token,signal)
    let inventory: PiInventory|GeminiInventory
    try { inventory = resolved.kind==='pi'?piInventory(resolved.root):geminiInventory(resolved.root) }
    catch { throw new Error('v2 source inventory unavailable or unsafe') }
    const version=resolved.kind==='pi'?adapterVersion:geminiAdapterVersion
    const scope = resolved.scope
    let receipt: Receipt, start = 0
    if (job !== undefined) {
      const resumed = await this.catalog.command(scope, { type:'resume', job, token:token!, sourceFingerprint:inventory.fingerprint, adapterVersion:version }, { signal })
      receipt = resumed.status
      const position = resumed.checkpoint?.position
      if (position === 'done') start = inventory.files.length
      else if (position !== undefined && /^\d+$/.test(position)) start = Number(position)
      else throw new Error('invalid v2 producer checkpoint')
      if (!Number.isSafeInteger(start) || start < 0 || start > inventory.files.length) throw new Error('invalid v2 producer checkpoint')
    } else {
      receipt = await this.catalog.command(scope, { type:'begin', sourceFingerprint:inventory.fingerprint,
        adapterVersion:version, startPosition:'0', manifest:{history:true,raw:true,attachments:true} }, { signal })
      if (receipt.state === 'preparing') {
        const resumed = await this.catalog.command(scope, { type:'resume', job:receipt.job, token:receipt.resume!, sourceFingerprint:inventory.fingerprint, adapterVersion:version }, { signal })
        receipt = resumed.status
      }
    }
    const end = Math.min(inventory.files.length, start + limit)
    if (start < end || (inventory.files.length === 0 && receipt.checkpoint === 0)) {
      receipt = await this.catalog.stage(scope, receipt.job,
        resolved.kind==='pi'?piRecords(resolved.root, inventory as PiInventory, start, end, scope, this.chunks, signal):
          geminiRecords(resolved.root, inventory as GeminiInventory, start, end, scope, this.chunks, this.attachments, signal), { signal })
    }
    if (end === inventory.files.length) {
      if (!receipt.checkpoint) throw new Error('v2 inventory has no durable checkpoint')
      receipt = await this.catalog.command(scope, { type:'publish', job:receipt.job,
        completeness: receipt.counts.failures || receipt.counts.missing ? 'partial' : 'complete',
        sourceFingerprint:inventory.fingerprint, inventoryComplete:true }, { signal })
      return { status:receipt, nextPosition:null }
    }
    return { status:receipt, nextPosition:end }
  }
  private async runGoose(root:string,format:GooseV2Inventory['format'],scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=gooseV2Inventory(root,format),version=gooseAdapterVersion
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Goose checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid Goose checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:version,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,gooseRecords(root,inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.files.length){
      if(gooseV2Inventory(root,format).fingerprint!==inventory.fingerprint)throw new Error('Goose source changed during export')
      if(!receipt.checkpoint)throw new Error('Goose inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runOmp(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=ompInventory(root),version=ompAdapterVersion
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid OMP checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid OMP checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:version,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,ompRecords(root,inventory,start,end,scope,this.chunks,signal),{signal})
    if(ompInventory(root).fingerprint!==inventory.fingerprint)throw new Error('OMP source changed during export')
    if(end===inventory.files.length){
      if(!receipt.checkpoint)throw new Error('OMP inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runGrokApp(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=grokAppInventory(root)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:grokAppAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.entries.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Grok App checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.entries.length)throw new Error('invalid Grok App checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:grokAppAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:grokAppAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.entries.length,start+limit)
    if(start<end||(!inventory.entries.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,grokAppRecords(root,inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.entries.length){
      if(grokAppInventory(root).fingerprint!==inventory.fingerprint)throw new Error('Grok App source changed during export')
      if(!receipt.checkpoint)throw new Error('Grok App inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runGrokBuild(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=grokBuildInventory(root)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:grokBuildAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.sessions.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Grok Build checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.sessions.length)throw new Error('invalid Grok Build checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:grokBuildAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:grokBuildAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.sessions.length,start+limit)
    if(start<end||(!inventory.sessions.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,grokBuildRecords(root,inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.sessions.length){
      if(grokBuildInventory(root).fingerprint!==inventory.fingerprint)throw new Error('Grok Build source changed during export')
      if(!receipt.checkpoint)throw new Error('Grok Build inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runVibe(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=vibeInventory(root)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:vibeAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Vibe checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid Vibe checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:vibeAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:vibeAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,vibeRecords(inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
    if(end===inventory.files.length){
      if(vibeInventory(root).fingerprint!==inventory.fingerprint)throw new Error('Vibe source changed during export')
      if(!receipt.checkpoint)throw new Error('Vibe inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runVibeUnified(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal,layout:'generation'|'log'='generation'):Promise<{status:Receipt;nextPosition:number|null}>{
    const inspect=layout==='log'?vibeUnifiedLogInventory:vibeUnifiedInventory,version=layout==='log'?vibeUnifiedLogAdapterVersion:vibeUnifiedAdapterVersion
    const inventory=inspect(root)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.sessions.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Vibe Unified checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.sessions.length)throw new Error('invalid Vibe Unified checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:version,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})).status
    }
    const end=Math.min(inventory.sessions.length,start+limit)
    if(start<end||(!inventory.sessions.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,vibeUnifiedRecords(inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.sessions.length){
      if(inspect(root).fingerprint!==inventory.fingerprint)throw new Error('Vibe Unified source changed during export')
      if(!receipt.checkpoint)throw new Error('Vibe Unified inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:'partial',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runCrushShow(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=crushShowInventory(root)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:crushShowAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Crush show checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid Crush show checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:crushShowAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:crushShowAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,crushShowRecords(root,inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.files.length){
      if(crushShowInventory(root).fingerprint!==inventory.fingerprint)throw new Error('Crush show source changed during export')
      if(!receipt.checkpoint)throw new Error('Crush show inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runCrushSqlite(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=await crushSqliteInventory(root,signal)
    try{
      let receipt:Receipt,start=0
      if(job!==undefined){
        const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:crushSqliteAdapterVersion},{signal})
        receipt=resumed.status;const position=resumed.checkpoint?.position
        if(position==='done')start=inventory.ids.length
        else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
        else throw new Error('invalid Crush SQLite checkpoint')
        if(!Number.isSafeInteger(start)||start<0||start>inventory.ids.length)throw new Error('invalid Crush SQLite checkpoint')
      }else{
        receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:crushSqliteAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
        if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:crushSqliteAdapterVersion},{signal})).status
      }
      const end=Math.min(inventory.ids.length,start+limit)
      if(start<end||(!inventory.ids.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,crushSqliteRecords(inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
      if(end===inventory.ids.length){
        const fresh=await crushSqliteInventory(root,signal)
        try{if(fresh.fingerprint!==inventory.fingerprint)throw new Error('Crush SQLite source changed during export')}finally{await fresh.close()}
        if(!receipt.checkpoint)throw new Error('Crush SQLite inventory has no checkpoint')
        receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
        return {status:receipt,nextPosition:null}
      }
      return {status:receipt,nextPosition:end}
    }finally{await inventory.close()}
  }
  private async runCline(root:string,kind:ClineKind,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}> {
    const inventory=clineInventory(root,kind),version=`${kind}-v1-bounded-1`
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.entries.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Cline checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.entries.length)throw new Error('invalid Cline checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:version,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:version},{signal})).status
    }
    const end=Math.min(inventory.entries.length,start+limit)
    if(start<end||(!inventory.entries.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,clineRecords(root,inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
    if(end===inventory.entries.length){
      if(!receipt.checkpoint)throw new Error('Cline inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runCursorTranscript(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=cursorTranscriptInventory(root,signal)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:cursorTranscriptAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Cursor transcript checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid Cursor transcript checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:cursorTranscriptAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:cursorTranscriptAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,cursorTranscriptRecords(inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.files.length){
      if(cursorTranscriptInventory(root,signal).fingerprint!==inventory.fingerprint)throw new Error('Cursor transcript source changed during export')
      if(!receipt.checkpoint)throw new Error('Cursor transcript inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:'partial',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runCursorCli(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=cursorCliInventory(root,signal)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:cursorCliAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.entries.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Cursor CLI checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.entries.length)throw new Error('invalid Cursor CLI checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:cursorCliAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:cursorCliAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.entries.length,start+limit)
    if(start<end||(!inventory.entries.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,cursorCliRecords(inventory,start,end,scope,this.chunks,signal),{signal})
    if(end===inventory.entries.length){
      if(cursorCliInventory(root,signal).fingerprint!==inventory.fingerprint)throw new Error('Cursor CLI source changed during export')
      if(!receipt.checkpoint)throw new Error('Cursor CLI inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runCursorEditor(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=await cursorEditorInventory(root,signal)
    try{
      let receipt:Receipt,start=0
      if(job!==undefined){
        const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:cursorEditorAdapterVersion},{signal})
        receipt=resumed.status;const position=resumed.checkpoint?.position
        if(position==='done')start=inventory.entries.length
        else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
        else throw new Error('invalid Cursor editor checkpoint')
        if(!Number.isSafeInteger(start)||start<0||start>inventory.entries.length)throw new Error('invalid Cursor editor checkpoint')
      }else{
        receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:cursorEditorAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:false}},{signal})
        if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:cursorEditorAdapterVersion},{signal})).status
      }
      const end=Math.min(inventory.entries.length,start+limit)
      if(start<end||(!inventory.entries.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,cursorEditorRecords(inventory,start,end,scope,this.chunks,signal),{signal})
      if(end===inventory.entries.length){
        await inventory.close()
        const fresh=await cursorEditorInventory(root,signal)
        try{if(fresh.fingerprint!==inventory.fingerprint)throw new Error('Cursor editor source changed during export')}finally{await fresh.close()}
        if(!receipt.checkpoint)throw new Error('Cursor editor inventory has no checkpoint')
        receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
        return {status:receipt,nextPosition:null}
      }
      return {status:receipt,nextPosition:end}
    }finally{await inventory.close()}
  }
  private async runClaude(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=claudeInventory(root,signal)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:claudeAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Claude checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid Claude checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:claudeAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:claudeAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,claudeRecords(inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
    if(end===inventory.files.length){
      if(claudeInventory(root,signal).fingerprint!==inventory.fingerprint)throw new Error('Claude source changed during export')
      if(!receipt.checkpoint)throw new Error('Claude inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private async runKimiCode(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=kimiCodeInventory(root,signal)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:kimiCodeAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.agents.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Kimi Code checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.agents.length)throw new Error('invalid Kimi Code checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:kimiCodeAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:kimiCodeAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.agents.length,start+limit)
    if(start<end||(!inventory.agents.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,kimiCodeRecords(inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
    if(end===inventory.agents.length){
      if(kimiCodeInventory(root,signal).fingerprint!==inventory.fingerprint)throw new Error('Kimi Code source changed during export')
      if(!receipt.checkpoint)throw new Error('Kimi Code inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
  private readonly copilotExports = new Set<string>()
  private async runCopilot(root: string, workspace: string, scope: ChunkScope, limit: number,
    job?: string, token?: string, signal?: AbortSignal): Promise<{status: Receipt; nextPosition: number | null}> {
    if (job !== undefined) this.catalog.checkResumeToken(scope, job, token!, signal)
    const activeKey = JSON.stringify([scope.principal, scope.project, scope.source])
    if (this.copilotExports.has(activeKey)) throw new Error('Copilot export already running')
    this.copilotExports.add(activeKey)
    try {
      const inventory = await copilotInventory(root, workspace, signal)
      let receipt: Receipt, start = 0
      if (job !== undefined) {
        const resumed = await this.catalog.command(scope, {type: 'resume', job, token: token!,
          sourceFingerprint: inventory.fingerprint, adapterVersion: copilotAdapterVersion}, {signal})
        receipt = resumed.status
        start = Number(resumed.checkpoint?.position ?? '0')
        if (!Number.isSafeInteger(start) || start < 0 || start > inventory.sessions.length) throw new Error('invalid Copilot checkpoint')
      } else {
        receipt = await this.catalog.command(scope, {type: 'begin', sourceFingerprint: inventory.fingerprint,
          adapterVersion: copilotAdapterVersion, startPosition: '0', manifest: {history: true, raw: true, attachments: true}}, {signal})
        if (receipt.state === 'preparing') receipt = (await this.catalog.command(scope, {type: 'resume', job: receipt.job,
          token: receipt.resume!, sourceFingerprint: inventory.fingerprint, adapterVersion: copilotAdapterVersion}, {signal})).status
      }
      const end = Math.min(inventory.sessions.length, start + limit)
      if (start < end || !inventory.sessions.length && receipt.checkpoint === 0) {
        receipt = await this.catalog.stage(scope, receipt.job,
          copilotRecords(inventory, start, end, scope, this.chunks, this.attachments, signal), {signal})
      }
      if (end === inventory.sessions.length) {
        if ((await copilotInventory(root, workspace, signal)).fingerprint !== inventory.fingerprint) throw new Error('Copilot source changed during export')
        receipt = await this.catalog.command(scope, {type: 'publish', job: receipt.job,
          completeness: receipt.counts.failures || receipt.counts.missing ? 'partial' : 'complete',
          sourceFingerprint: inventory.fingerprint, inventoryComplete: true}, {signal})
        return {status: receipt, nextPosition: null}
      }
      return {status: receipt, nextPosition: end}
    } finally {this.copilotExports.delete(activeKey)}
  }
  private readonly qwenExports=new Set<string>()
  private async runQwenCode(root:string,workspace:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    if(job!==undefined)this.catalog.checkResumeToken(scope,job,token!,signal)
    const activeKey=JSON.stringify([scope.principal,scope.project,scope.source])
    if(this.qwenExports.has(activeKey))throw new Error('Qwen Code export already running')
    this.qwenExports.add(activeKey)
    try{
      const scan=await qwenCodeInventory(root,workspace,signal)
      let receipt:Receipt,inventory:Awaited<ReturnType<typeof qwenCodePage>>
      if(job!==undefined){
        const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:scan.fingerprint,adapterVersion:qwenCodeAdapterVersion},{signal})
        receipt=resumed.status
        inventory=await qwenCodePage(scan,resumed.checkpoint?.position,signal)
      }else{
        inventory=await qwenCodePage(scan,undefined,signal)
        receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:qwenCodeAdapterVersion,startPosition:inventory.position(0),manifest:{history:true,raw:true,attachments:true}},{signal})
        if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:qwenCodeAdapterVersion},{signal})).status
      }
      const start=inventory.start
      const end=Math.min(inventory.files.length,start+limit)
      if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,qwenCodeRecords(inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
      if(end===inventory.files.length){
        if((await qwenCodeInventory(root,workspace,signal)).fingerprint!==inventory.fingerprint)throw new Error('Qwen Code source changed during export')
        if(!receipt.checkpoint)throw new Error('Qwen Code inventory has no checkpoint')
        receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
        return {status:receipt,nextPosition:null}
      }
      return {status:receipt,nextPosition:end}
    }finally{this.qwenExports.delete(activeKey)}
  }
  private async runCodex(root:string,scope:ChunkScope,limit:number,job?:string,token?:string,signal?:AbortSignal):Promise<{status:Receipt;nextPosition:number|null}>{
    const inventory=codexInventory(root,signal)
    let receipt:Receipt,start=0
    if(job!==undefined){
      const resumed=await this.catalog.command(scope,{type:'resume',job,token:token!,sourceFingerprint:inventory.fingerprint,adapterVersion:codexAdapterVersion},{signal})
      receipt=resumed.status;const position=resumed.checkpoint?.position
      if(position==='done')start=inventory.files.length
      else if(position!==undefined&&/^\d+$/.test(position))start=Number(position)
      else throw new Error('invalid Codex checkpoint')
      if(!Number.isSafeInteger(start)||start<0||start>inventory.files.length)throw new Error('invalid Codex checkpoint')
    }else{
      receipt=await this.catalog.command(scope,{type:'begin',sourceFingerprint:inventory.fingerprint,adapterVersion:codexAdapterVersion,startPosition:'0',manifest:{history:true,raw:true,attachments:true}},{signal})
      if(receipt.state==='preparing')receipt=(await this.catalog.command(scope,{type:'resume',job:receipt.job,token:receipt.resume!,sourceFingerprint:inventory.fingerprint,adapterVersion:codexAdapterVersion},{signal})).status
    }
    const end=Math.min(inventory.files.length,start+limit)
    if(start<end||(!inventory.files.length&&receipt.checkpoint===0))receipt=await this.catalog.stage(scope,receipt.job,codexRecords(inventory,start,end,scope,this.chunks,this.attachments,signal),{signal})
    if(end===inventory.files.length){
      if(codexInventory(root,signal).fingerprint!==inventory.fingerprint)throw new Error('Codex source changed during export')
      if(!receipt.checkpoint)throw new Error('Codex inventory has no checkpoint')
      receipt=await this.catalog.command(scope,{type:'publish',job:receipt.job,completeness:receipt.counts.failures||receipt.counts.missing?'partial':'complete',sourceFingerprint:inventory.fingerprint,inventoryComplete:true},{signal})
      return {status:receipt,nextPosition:null}
    }
    return {status:receipt,nextPosition:end}
  }
}
