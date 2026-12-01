import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseJsonStream, serializeJsonTokens, cleanJsonTokens } from '../src/archive/json-stream.ts'
async function* bytes(s: string) { for (const b of Buffer.from(s)) yield Uint8Array.of(b) }
async function output(s: string, redact = false) { const parts = []; for await (const b of serializeJsonTokens(redact ? cleanJsonTokens(parseJsonStream(bytes(s))) : parseJsonStream(bytes(s)))) parts.push(b); return Buffer.concat(parts).toString() }
test('stream syntax, Unicode, exact numbers and redaction', async () => {
 const s = '{"a":[true,false,null,-0,1234567890123456789012345e+20,"é😀\\ud800"],"apiKey":{"secret":"CANARY"},"apiKey":2}'
 assert.deepEqual(JSON.parse(await output(s)), JSON.parse(s))
 assert.match(await output(s), /1234567890123456789012345e\+20/)
 assert.deepEqual(JSON.parse(await output(s,true)), {a:[true,false,null,-0,1234567890123456789012345e+20,'é😀\ud800'],apiKey:'[REDACTED]'})
})
test('reject malformed input', async () => { for (const s of ['', '[1,]', '{"x":}', '01', 'true false', '"\\u123"', '{"x" 1}', '\ufeffnull', '"\n"']) await assert.rejects(output(s), s) })

import { clean, isCredentialField } from '../src/archive/credential-fields.ts'
import { spawnSync } from 'node:child_process'
async function collect<T>(input: AsyncIterable<T>) { const result: T[] = []; for await (const t of input) result.push(t); return result }
async function* tokens(values: any[]) { yield* values }
test('every byte split, escapes, scalars and grammar failures', async () => {
 for (const s of ['null','false','0','-0','1e-123','""','"é😀\\ud800\\udfff\\b\\f\\n\\r\\t\\/\\\\\\\""','{"":[],"x":{}}']) {
  const b = Buffer.from(s)
  for (let i=0;i<=b.length;i++) {
   async function* split() { yield b.subarray(0,i); yield b.subarray(i) }
   const result = await collect(serializeJsonTokens(parseJsonStream(split(),{maxStringChunkChars:1}),{maxStringChunkChars:1,maxOutputChunkBytes:1}))
   assert.deepEqual(JSON.parse(Buffer.concat(result).toString()), JSON.parse(s))
  }
 }
 for (const s of ['[','{','"','"\\','"\\u12','[true,]','{"x":1,}','{"x":1 "y":2}','[1 2]','+1','.1','1.','1e','--1','nul','true\u00a0','[}', '{1:2}']) await assert.rejects(output(s))
 for (const b of [[0xc0,0xaf],[0xed,0xa0,0x80],[0xf0,0x9f]]) await assert.rejects(collect(parseJsonStream(tokens([Uint8Array.from(b)]))))
})
test('exact unchanged credential policy, literals and duplicate keys', async () => {
 for (const k of ['authorization','Cookie','myPassword','apiKey','access.token','refresh-token',' authToken ','idToken','sso_rw','oauth_token','privateKey','agent_key','credentialStuff']) assert.equal(isCredentialField(k),true,k)
 for (const k of ['tokens','tokenCount','input_tokens','cost','session_count','content']) assert.equal(isCredentialField(k),false,k)
 const data = {messages:[{content:'{"apiKey":"literal"}',raw:{apiKey:[{x:'CANARY'}],tokenCount:7}}]}
 assert.deepEqual(JSON.parse(await output(JSON.stringify(data),true)),clean(data))
 const result = await output('{"apiKey":{"x":"CANARY"},"apiKey":[1,2],"safe":"ok"}',true)
 assert.equal((result.match(/REDACTED/g)||[]).length,2); assert.ok(!result.includes('CANARY'))
})
test('budgets validated eagerly and enforced at boundaries', async () => {
 for (const option of ['maxInputChunkBytes','maxOutputChunkBytes','maxStringChunkChars','maxKeyChars','maxNumberChars','maxDepth']) for (const n of [null,0,-1,1.5,Infinity,Number.MAX_SAFE_INTEGER]) {
  for (const fn of [parseJsonStream,serializeJsonTokens,cleanJsonTokens]) assert.throws(()=>fn(tokens([]) as any,{[option]:n}))
 }
 await assert.rejects(collect(parseJsonStream(tokens([Buffer.from('null')]),{maxInputChunkBytes:3})))
 for (const [s,o] of [['{"ab":0}',{maxKeyChars:1}],['123',{maxNumberChars:2}],['[[]]',{maxDepth:1}]] as const) await assert.rejects(collect(parseJsonStream(bytes(s),o)))
 assert.equal((await collect(parseJsonStream(bytes('{"a":12}'),{maxKeyChars:1,maxNumberChars:2,maxDepth:1}))).length,4)
})
test('direct token grammar and discarded credential subtrees are validated', async () => {
 const bad = [[],[{kind:'key',value:'x'}],[{kind:'array-start'},{kind:'object-end'}],[{kind:'number',lexeme:'01'}],[{kind:'string-start'}],[{kind:'literal',value:1}],[{kind:'object-start'},{kind:'key',value:'apiKey'},{kind:'array-start'},{kind:'key',value:'invalid'}]]
 for (const seq of bad) for (const fn of [serializeJsonTokens,cleanJsonTokens]) await assert.rejects(collect<unknown>(fn(tokens(seq))))
 const p = cleanJsonTokens(parseJsonStream(bytes('{"secret":[1,2]}'),{maxStringChunkChars:1}),{maxStringChunkChars:1})
 assert.equal(Buffer.concat(await collect(serializeJsonTokens(p,{maxStringChunkChars:1}))).toString(),'{"secret":"[REDACTED]"}')
})
test('backpressure, early return, errors and abort release upstream', async () => {
 let pulls=0, closed=0
 async function* source() { try { pulls++; yield Buffer.from('["a",'); pulls++; yield Buffer.from('1]') } finally {closed++} }
 const iter = parseJsonStream(source())[Symbol.asyncIterator]()
 assert.equal(pulls,0); await iter.next(); assert.equal(pulls,1); await iter.return?.(); assert.equal(closed,1)
 const controller = new AbortController(); closed=0; pulls=0
 const iter2 = parseJsonStream(source(),{signal:controller.signal})[Symbol.asyncIterator]()
 await iter2.next(); controller.abort(); await assert.rejects(iter2.next()); assert.equal(closed,1); assert.equal(pulls,1)
 closed=0
 async function* malformed() { try {yield Buffer.from('[');yield Buffer.from('!')} finally {closed++} }
 await assert.rejects(collect(parseJsonStream(malformed()))); assert.equal(closed,1)
 for (const fn of [serializeJsonTokens,cleanJsonTokens]) {
  closed=0
  async function* ts() {try {yield {kind:'array-start'} as const; yield {kind:'array-end'} as const} finally {closed++} }
  const it=fn(ts(),{maxOutputChunkBytes:1})[Symbol.asyncIterator](); await it.next(); await it.return?.(); assert.equal(closed,1)
 }
})
test('bounded child streams >54 MiB and a many-MiB individual escaped string', {timeout:120000}, () => {
 const child=spawnSync(process.execPath,['--max-old-space-size=48','test/helpers/json-stream-memory.ts'],{cwd:process.cwd(),encoding:'utf8',timeout:110000})
 assert.equal(child.status,0,child.stderr + child.stdout)
 const evidence=JSON.parse(child.stdout)
 assert.ok(evidence.inputBytes>54*1024*1024); assert.equal(evidence.actualBytes,evidence.expectedBytes); assert.equal(evidence.actualDigest,evidence.expectedDigest)
 console.log('memory evidence', evidence)
})
