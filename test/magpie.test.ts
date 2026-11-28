import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
    assert.throws(() => call('cursor=alice', 'Cursor=bob'), /duplicate/)
    assert.throws(() => call('claude=unknown'), /unknown configured identity/)
    assert.equal(existsSync(join(dir, 'bridge.sqlite')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Magpie keeps each pinned target and profile registration bound to its own principal', () => {
  const inventory = JSON.parse(readFileSync(new URL('../docs/inventory/magpie-agents.json', import.meta.url), 'utf8'))
  const profile = 'hermes#fixture'
  const hashLikeId = createHash('sha256').update(profile).digest('hex').slice(0, 24)
  const agents: string[] = [...inventory.libraryMcpTargets.literalIds, profile, hashLikeId]
  const mappings = agents.map((agent, index) => [agent, 'identity-' + index])
  const dir = mkdtempSync(join(tmpdir(), 'bridge-magpie-plan-'))
  try {
    const config = join(dir, 'bridge config.json')
    const grants = Object.fromEntries(mappings.map(([, principal]) => [principal, ['demo']]))
    writeFileSync(config, JSON.stringify({ database: 'bridge.sqlite', grants }))
    const plan: { agent: string; principal: string; argv: string[] }[] = JSON.parse(execFileSync(process.execPath,
      ['src/cli.ts', 'magpie-plan', config, ...mappings.map(pair => pair.join('='))], { encoding: 'utf8' }))
    assert.deepEqual(plan.map(({ agent, principal }) => [agent, principal]), mappings)
    assert.equal(new Set(plan.map(({ argv }) => argv[4])).size, mappings.length)
    for (const { agent, argv, principal } of plan) {
      assert.deepEqual(argv.slice(5, 8), ['agents=' + agent, '--local', '--'])
      assert.deepEqual(argv.slice(-3), ['mcp', config, principal])
    }
    assert.equal(existsSync(join(dir, 'bridge.sqlite')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
