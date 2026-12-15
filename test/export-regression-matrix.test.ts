import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import test from 'node:test'

test('mainstream export regression matrix stays linked to registered agents and tests', () => {
  const output = execFileSync(process.execPath, ['scripts/check-export-regressions.mjs'], { encoding: 'utf8' })
  assert.match(output, /Verified [1-9][0-9]* mainstream regression scenarios and [1-9][0-9]* test-file links/)
})
