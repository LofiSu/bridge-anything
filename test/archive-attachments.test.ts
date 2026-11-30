import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { downloadAttachment } from '../src/archive/attachments.ts'

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'bridge-attachment-')); chmodSync(root, 0o700)
  return { root, close: () => rmSync(root, { recursive: true, force: true }) }
}
const data = Buffer.from('abcdefgh')
const read = async (offset: number, length: number) => ({ totalSize: data.length, bytes: data.subarray(offset, Math.min(offset + length, offset + 4, data.length)) })

test('attachment resumes a checkpointed partial file, revalidates its prefix, then publishes a verified private file', async () => {
  const f = fixture()
  try {
    await assert.rejects(downloadAttachment(f.root, '../../remote/file', async (offset, length) => {
      if (offset >= 4) throw new Error('interrupted')
      return read(offset, length)
    }), /interrupted/)
    const files = readdirSync(join(f.root, 'attachments'))
    assert.ok(files.some(name => name.endsWith('.partial')))
    const offsets: number[] = []
    const result = await downloadAttachment(f.root, '../../remote/file', async (offset, length) => { offsets.push(offset); return read(offset, length) })
    assert.deepEqual(readFileSync(join(f.root, result.path)), data)
    assert.equal(result.sha256, createHash('sha256').update(data).digest('hex'))
    assert.equal(result.size, data.length)
    assert.ok(offsets.includes(4)); assert.ok(offsets.filter(x => x === 0).length >= 2)
    assert.equal(statSync(join(f.root, result.path)).mode & 0o777, 0o600)
    assert.ok(readdirSync(join(f.root, 'attachments')).every(name => !name.endsWith('.partial')))
  } finally { f.close() }
})

test('attachment mismatched source prefix or invalid ranges cannot publish corrupt bytes', async () => {
  const f = fixture()
  try {
    await assert.rejects(downloadAttachment(f.root, 'file', async (offset, length) => {
      if (offset >= 4) throw new Error('interrupted')
      return read(offset, length)
    }))
    await assert.rejects(downloadAttachment(f.root, 'file', async (offset, length) => ({ totalSize: 8, bytes: Buffer.from('xxxxxxxx').subarray(offset, Math.min(offset + length, offset + 4)) })), /changed/)
    assert.ok(!readdirSync(join(f.root, 'attachments')).some(name => name.endsWith('.bin')))
    await assert.rejects(downloadAttachment(f.root, 'too-large', async () => ({ totalSize: 3 * 1024 ** 3, bytes: Buffer.from('a') })), /limit/)
  } finally { f.close() }
})

test('attachment writer rejects symlinked partial files and keeps an existing good file on a failed refresh', async () => {
  const f = fixture()
  try {
    const good = await downloadAttachment(f.root, 'file', read)
    await assert.rejects(downloadAttachment(f.root, 'file', async (offset, length) => {
      if (offset >= 4) throw new Error('interrupted')
      return read(offset, length)
    }))
    assert.deepEqual(readFileSync(join(f.root, good.path)), data)
    const partial = readdirSync(join(f.root, 'attachments')).find(name => name.endsWith('.partial'))!
    const target = join(f.root, 'untouched'); writeFileSync(target, 'private')
    rmSync(join(f.root, 'attachments', partial)); symlinkSync(target, join(f.root, 'attachments', partial))
    await assert.rejects(downloadAttachment(f.root, 'file', read), /unsafe/)
    assert.equal(readFileSync(target, 'utf8'), 'private')
  } finally { f.close() }
})

test('empty attachments are archived with the empty-content hash and zero byte length', async () => {
  const f = fixture()
  try {
    const result = await downloadAttachment(f.root, 'empty', async () => ({ totalSize: 0, bytes: Buffer.alloc(0) }))
    assert.equal(result.size, 0)
    assert.equal(result.sha256, createHash('sha256').update('').digest('hex'))
    assert.equal(readFileSync(join(f.root, result.path)).length, 0)
  } finally { f.close() }
})
