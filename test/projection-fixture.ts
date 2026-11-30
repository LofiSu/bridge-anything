import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ArchiveStore, type ArchiveConversation } from '../src/archive/store.ts'

// Real persistence and every derived view, with no account or model access.
export function assertFilteredArchive(conversation: ArchiveConversation, canaries: string[], plain: string): void {
  for (const message of conversation.messages) for (const canary of canaries) assert.ok(!message.content.includes(canary), `normalized content leaked ${canary}`)
  const root = mkdtempSync(join(tmpdir(), 'bridge-projection-'))
  try {
    const store = new ArchiveStore(root, { owner: ['project'] })
    store.save('owner', 'project', 'source', conversation)
    const read = store.read('owner', 'project', 'source', conversation.id)
    assert.deepEqual(read.messages.map(({ id, content }) => ({ id, content })), conversation.messages.map(({ id, content }) => ({ id, content })))
    assert.ok(read.messages.some(message => message.content.includes(plain)))
    assert.equal(store.search('owner', 'project', 'source', plain).matches.length, 1)
    for (const canary of canaries) {
      assert.equal(store.search('owner', 'project', 'source', canary).matches.length, 0)
      assert.ok(!JSON.stringify(read).includes(canary))
    }
    const views = new Set<string>()
    const walk = (path: string) => {
      for (const entry of readdirSync(path, { withFileTypes: true })) {
        const file = join(path, entry.name)
        if (entry.isDirectory()) walk(file)
        else {
          const text = readFileSync(file, 'utf8')
          if (entry.name === 'archive.json') views.add('archive')
          else if (/^[a-f0-9]{64}\.(md|jsonl|json)$/.test(entry.name)) views.add(entry.name.split('.').at(-1)!)
          if (entry.name === 'archive.json' || /^[a-f0-9]{64}\.(md|jsonl)$/.test(entry.name)) {
            const rendered = entry.name.endsWith('.md') ? plain : JSON.stringify(plain).slice(1, -1)
            assert.ok(text.includes(rendered), `${entry.name} lost the plain control`)
          }
          for (const canary of canaries) assert.ok(!text.includes(canary), `${entry.name} leaked ${canary}`)
          if (entry.name.endsWith('.json') || entry.name.endsWith('.jsonl')) {
            const inspect = (value: unknown): void => {
              if (!value || typeof value !== 'object') return
              for (const [key, item] of Object.entries(value)) {
                if (key === 'body' && typeof item === 'string') {
                  const decoded = Buffer.from(item, 'base64').toString('utf8')
                  for (const canary of canaries) assert.ok(!decoded.includes(canary), `encoded body leaked ${canary}`)
                }
                inspect(item)
              }
            }
            for (const line of text.split('\n').filter(Boolean)) inspect(JSON.parse(line))
          }
        }
      }
    }
    walk(root)
    assert.deepEqual([...views].sort(), ['archive', 'json', 'jsonl', 'md'])
  } finally { rmSync(root, { recursive: true, force: true }) }
}
