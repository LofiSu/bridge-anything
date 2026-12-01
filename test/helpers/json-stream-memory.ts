import { createHash } from 'node:crypto'
import { parseJsonStream, cleanJsonTokens, serializeJsonTokens } from '../../src/archive/json-stream.ts'
const repeats = 1000, block = 'x'.repeat(60000), escaped = '\\u0061'.repeat(10000)
let inputBytes=0, expectedBytes=0, actualBytes=0, maxExternal=0, maxArrayBuffers=0
function sample() { const m=process.memoryUsage(); maxExternal=Math.max(maxExternal,m.external); maxArrayBuffers=Math.max(maxArrayBuffers,m.arrayBuffers) }
const expected=createHash('sha256'), actual=createHash('sha256')
function expect(s:string) { expected.update(s); expectedBytes+=Buffer.byteLength(s) }
async function* source() {
 async function* piece(s:string) { const b=Buffer.from(s); inputBytes+=b.length; sample(); yield b }
 yield* piece('{"huge":"'); expect('{"huge":"')
 for(let i=0;i<repeats;i++) {yield* piece(block); expect(block)}
 for(let i=0;i<100;i++) {yield* piece(escaped); expect('a'.repeat(10000))}
 yield* piece('","api'); yield* piece('Key":{"nested":["CANARY","Q0FOQVJZ"]},"tail":"sentinel"}')
 expect('","apiKey":"[REDACTED]","tail":"sentinel"}')
}
for await(const b of serializeJsonTokens(cleanJsonTokens(parseJsonStream(source())))) {actual.update(b);actualBytes+=b.length;sample()}
console.log(JSON.stringify({inputBytes,expectedBytes,actualBytes,expectedDigest:expected.digest('hex'),actualDigest:actual.digest('hex'),heapUsed:process.memoryUsage().heapUsed,maxExternal,maxArrayBuffers,maxRSSKiB:process.resourceUsage().maxRSS}))
