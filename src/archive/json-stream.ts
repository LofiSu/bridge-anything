import { isCredentialField } from './credential-fields.ts'

export type JsonToken =
  | { kind: 'object-start' | 'object-end' | 'array-start' | 'array-end' | 'string-start' | 'string-end' }
  | { kind: 'key'; value: string }
  | { kind: 'string-chunk'; value: string }
  | { kind: 'number'; lexeme: string }
  | { kind: 'literal'; value: boolean | null }
export interface JsonStreamOptions {
  signal?: AbortSignal
  /** Default 65536; ceiling 1048576. Oversized producer chunks are rejected. */
  maxInputChunkBytes?: number
  /** Default 65536; ceiling 1048576. Byte chunks may split UTF-8 sequences. */
  maxOutputChunkBytes?: number
  /** Default 16384 UTF-16 code units; ceiling 262144. */
  maxStringChunkChars?: number
  /** Default 4096 UTF-16 code units; ceiling 65536. */
  maxKeyChars?: number
  /** Default 4096 ASCII characters; ceiling 65536. */
  maxNumberChars?: number
  /** Default 128 open containers; ceiling 1024. */
  maxDepth?: number
}
// Conservative ceilings bound every producer-controlled allocation and stack.
function settings(o: JsonStreamOptions = {}) {
  const defaults = { maxInputChunkBytes: 65536, maxOutputChunkBytes: 65536, maxStringChunkChars: 16384, maxKeyChars: 4096, maxNumberChars: 4096, maxDepth: 128 }
  const ceilings = { maxInputChunkBytes: 1048576, maxOutputChunkBytes: 1048576, maxStringChunkChars: 262144, maxKeyChars: 65536, maxNumberChars: 65536, maxDepth: 1024 }
  for (const k of Object.keys(defaults) as (keyof typeof defaults)[]) {
    const v = o[k] === undefined ? defaults[k] : o[k]
    if (!Number.isSafeInteger(v) || v < 1 || v > ceilings[k]) throw new Error(`invalid ${k}`)
    defaults[k] = v
  }
  return { ...defaults, signal: o.signal }
}
type Budgets = ReturnType<typeof settings>
function check(o: Budgets) { o.signal?.throwIfAborted() }
async function* guarded<T>(source: AsyncIterable<T>, o: Budgets): AsyncGenerator<T> {
  const iterator = source[Symbol.asyncIterator]()
  try {
    while (true) { check(o); const next = await iterator.next(); check(o); if (next.done) return; yield next.value }
  } finally { await iterator.return?.() }
}
const numberPattern = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/
function invalid(): never { throw new Error('invalid JSON stream') }
type Frame = { object: boolean; state: 'key' | 'key-required' | 'colon' | 'value' | 'value-required' | 'comma' }

export function parseJsonStream(input: AsyncIterable<Uint8Array>, options?: JsonStreamOptions): AsyncIterable<JsonToken> {
  const o = settings(options)
  return guarded((async function* () {
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const stack: Frame[] = []
    let root = false, mode: 'plain' | 'string' | 'number' | 'literal' = 'plain'
    let key = false, text = '', escape = false, unicode: string | undefined
    function value() {
      const f = stack.at(-1)
      if (f) { if (f.state !== 'value' && f.state !== 'value-required') invalid(); f.state = 'comma' }
      else { if (root) invalid(); root = true }
    }
    function* feed(chunk: string): Generator<JsonToken> {
      for (let i = 0; i < chunk.length; i++) {
        check(o)
        const c = chunk[i]!
        if (mode === 'string') {
          let decoded: string | undefined
          if (unicode !== undefined) {
            if (!/[0-9a-fA-F]/.test(c)) invalid()
            unicode += c
            if (unicode.length === 4) { decoded = String.fromCharCode(parseInt(unicode, 16)); unicode = undefined }
          } else if (escape) {
            escape = false
            if (c === 'u') unicode = ''
            else { const escapes: Record<string,string> = { '"':'"', '\\':'\\', '/':'/', b:'\b', f:'\f', n:'\n', r:'\r', t:'\t' }; decoded = escapes[c]; if (decoded === undefined) invalid() }
          } else if (c === '\\') escape = true
          else if (c === '"') {
            if (key) { yield {kind:'key',value:text}; stack.at(-1)!.state = 'colon' }
            else { if (text) yield {kind:'string-chunk',value:text}; yield {kind:'string-end'} }
            text = ''; mode = 'plain'
          } else { if (c.charCodeAt(0) < 32) invalid(); decoded = c }
          if (decoded !== undefined) {
            text += decoded
            if (key && text.length > o.maxKeyChars) throw new Error('key limit exceeded')
            if (!key && text.length >= o.maxStringChunkChars) { yield {kind:'string-chunk',value:text}; text = '' }
          }
          continue
        }
        if (mode === 'number' || mode === 'literal') {
          if (/[\s,\]}]/.test(c)) {
            if (mode === 'number') { if (!numberPattern.test(text)) invalid(); yield {kind:'number',lexeme:text} }
            else { if (!['true','false','null'].includes(text)) invalid(); yield {kind:'literal',value:text === 'null' ? null : text === 'true'} }
            text = ''; mode = 'plain'; i--; continue
          }
          text += c
          if (text.length > (mode === 'number' ? o.maxNumberChars : 5)) throw new Error('scalar limit exceeded')
          continue
        }
        if (c === ' ' || c === '\t' || c === '\n' || c === '\r') continue
        const f = stack.at(-1)
        if (c === '}' || c === ']') {
          if (!f || f.object !== (c === '}') || !(f.state === 'comma' || (f.object ? f.state === 'key' : f.state === 'value'))) invalid()
          stack.pop(); yield {kind:c === '}' ? 'object-end' : 'array-end'}; continue
        }
        if (c === ':') { if (!f || f.state !== 'colon') invalid(); f.state = 'value'; continue }
        if (c === ',') { if (!f || f.state !== 'comma') invalid(); f.state = f.object ? 'key-required' : 'value-required'; continue }
        if (c === '"' && f?.object && (f.state === 'key' || f.state === 'key-required')) { key = true; mode = 'string'; continue }
        value()
        if (c === '{' || c === '[') {
          if (stack.length >= o.maxDepth) throw new Error('depth limit exceeded')
          stack.push({object:c === '{',state:c === '{' ? 'key' : 'value'}); yield {kind:c === '{' ? 'object-start' : 'array-start'}
        } else if (c === '"') { key = false; mode = 'string'; yield {kind:'string-start'} }
        else if (c === '-' || /[0-9]/.test(c)) { mode = 'number'; text = c }
        else if (/[tfn]/.test(c)) { mode = 'literal'; text = c }
        else invalid()
      }
    }
    check(o)
    for await (const chunk of guarded(input, o)) {
      check(o)
      if (!(chunk instanceof Uint8Array) || chunk.byteLength > o.maxInputChunkBytes) throw new Error('input chunk limit exceeded')
      yield* feed(decoder.decode(chunk, {stream:true}))
    }
    yield* feed(decoder.decode())
    // Delimiter finalizes scalars, but cannot close strings/containers.
    yield* feed(' ')
    if (mode !== 'plain' || stack.length || !root) invalid()
    check(o)
  })(), o)
}

// Grammar validation is independent of the parser, including for discarded tokens.
class Grammar {
  private stack: {object:boolean; key:boolean; count:number}[] = []
  private root = false
  private string = false
  private o: Budgets
  constructor(o: Budgets) { this.o = o }
  accept(t: JsonToken): string {
    check(this.o)
    // Escape each bounded chunk independently: split surrogate pairs retain their
    // exact UTF-16 semantics through escaped lone surrogates.
    if (t.kind === 'string-chunk') { if (!this.string || typeof t.value !== 'string' || t.value.length > this.o.maxStringChunkChars) invalid(); return JSON.stringify(t.value).slice(1,-1) }
    if (t.kind === 'string-end') { if (!this.string) invalid(); this.string = false; return '"' }
    if (this.string) invalid()
    const f = this.stack.at(-1)
    if (t.kind === 'key') {
      if (!f?.object || !f.key || typeof t.value !== 'string' || t.value.length > this.o.maxKeyChars) invalid()
      f.key = false; return (f.count ? ',' : '') + JSON.stringify(t.value) + ':'
    }
    if (t.kind === 'object-end' || t.kind === 'array-end') {
      if (!f || f.object !== (t.kind === 'object-end') || (f.object && !f.key)) invalid()
      this.stack.pop(); return f.object ? '}' : ']'
    }
    let prefix = ''
    if (f) { if (f.object && f.key) invalid(); if (!f.object && f.count) prefix = ','; f.count++; if (f.object) f.key = true }
    else { if (this.root) invalid(); this.root = true }
    switch (t.kind) {
      case 'object-start': case 'array-start':
        if (this.stack.length >= this.o.maxDepth) throw new Error('depth limit exceeded')
        this.stack.push({object:t.kind === 'object-start',key:true,count:0}); return prefix + (t.kind === 'object-start' ? '{' : '[')
      case 'string-start': this.string = true; return prefix + '"'
      case 'number': if (typeof t.lexeme !== 'string' || t.lexeme.length > this.o.maxNumberChars || !numberPattern.test(t.lexeme)) invalid(); return prefix + t.lexeme
      case 'literal': if (t.value !== null && typeof t.value !== 'boolean') invalid(); return prefix + String(t.value)
      default: return invalid()
    }
  }
  finish() { check(this.o); if (!this.root || this.string || this.stack.length) invalid() }
}

export function serializeJsonTokens(tokens: AsyncIterable<JsonToken>, options?: JsonStreamOptions): AsyncIterable<Uint8Array> {
  const o = settings(options)
  return (async function* () {
    const grammar = new Grammar(o), encoder = new TextEncoder()
    let buffer = new Uint8Array(o.maxOutputChunkBytes), used = 0
    check(o)
    for await (const token of guarded(tokens, o)) {
      const bytes = encoder.encode(grammar.accept(token))
      for (let offset = 0; offset < bytes.length;) {
        check(o)
        const n = Math.min(bytes.length-offset, buffer.length-used)
        buffer.set(bytes.subarray(offset,offset+n),used); offset += n; used += n
        if (used === buffer.length) { yield buffer; buffer = new Uint8Array(o.maxOutputChunkBytes); used = 0 }
      }
    }
    grammar.finish()
    if (used) { check(o); yield buffer.subarray(0,used) }
  })()
}

export function cleanJsonTokens(tokens: AsyncIterable<JsonToken>, options?: JsonStreamOptions): AsyncIterable<JsonToken> {
  const o = settings(options)
  return (async function* () {
    const grammar = new Grammar(o)
    let pending = false, skip = 0
    check(o)
    for await (const token of guarded(tokens, o)) {
      grammar.accept(token)
      if (skip) {
        if (token.kind === 'object-start' || token.kind === 'array-start' || token.kind === 'string-start') skip++
        if (token.kind === 'object-end' || token.kind === 'array-end' || token.kind === 'string-end') skip--
        continue
      }
      if (pending) {
        pending = false
        if (token.kind === 'object-start' || token.kind === 'array-start' || token.kind === 'string-start') skip = 1
        yield {kind:'string-start'}
        for (let i = 0; i < 10; i += o.maxStringChunkChars) { check(o); yield {kind:'string-chunk',value:'[REDACTED]'.slice(i,i+o.maxStringChunkChars)} }
        check(o); yield {kind:'string-end'}
        continue
      }
      if (token.kind === 'key') pending = isCredentialField(token.value)
      check(o); yield token
    }
    grammar.finish()
  })()
}
