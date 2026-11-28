import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('Magpie plan emits separate local registrations without opening SQLite', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bridge-magpie-plan-'))
  try {
    const config = join(dir, 'bridge config.json')
    writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants: { alice: ['demo'], bob: ['demo'] } }))
    const call = (...pairs: string[]) => execFileSync(process.execPath,
      ['src/cli.ts', 'magpie-plan', config, ...pairs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const plan = JSON.parse(call('claude=alice', 'codex=bob'))
    assert.deepEqual(plan.map((row: { agent: string; principal: string }) => [row.agent, row.principal]),
      [['claude', 'alice'], ['codex', 'bob']])
    for (const row of plan) {
      assert.deepEqual(row.argv.slice(0, 8),
        ['magpie', 'library', 'mcp', 'add', 'bridge-' + row.agent, 'agents=' + row.agent, '--local', '--'])
      assert.deepEqual(row.argv.slice(-3), ['mcp', config, row.principal])
    }
    const [profile] = JSON.parse(call('hermes#profile-name=alice'))
    assert.equal(profile.argv[5], 'agents=hermes#profile-name')
    assert.match(profile.argv[4], /^bridge-[a-f0-9]{24}$/)
    assert.throws(() => call('claude=alice', 'codex=alice'), /duplicate/)
    assert.throws(() => call('claude=unknown'), /unknown configured identity/)
    assert.equal(existsSync(join(dir, 'bridge.sqlite')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
