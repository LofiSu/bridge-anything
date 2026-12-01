import { ArchiveChunkStore } from '../../src/archive/chunk-store.ts'
const root=process.argv[2]!
const scope={principal:'owner',project:'project',source:'source'}
await new ArchiveChunkStore(root,{authorize:()=>true}).putText(scope,(async function*(){
 for(let i=0;i<40;i++)yield 'x'.repeat(16384)
 process.send?.('staged')
 await new Promise(()=>{})
})())
