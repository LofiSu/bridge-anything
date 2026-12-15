import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'docs/EXPORT_REGRESSION_MATRIX.json'), 'utf8'))
const inventory = JSON.parse(readFileSync(join(root, 'docs/inventory/magpie-agents.json'), 'utf8'))
const registered = new Set(inventory.builtins.map(entry => entry.constructor))
const failures = []

for (const scenario of manifest.scenarios) {
  if (!registered.has(scenario.agent)) failures.push(`${scenario.agent}: not in magpie registry inventory`)
  if (!scenario.sourceKinds.length) failures.push(`${scenario.agent}: no source kinds`)
  if (!scenario.tests.length) failures.push(`${scenario.agent}: no tests`)
  for (const path of scenario.tests) {
    const absolute = join(root, path)
    if (!existsSync(absolute)) failures.push(`${scenario.agent}: missing test ${path}`)
    else if (!/\b(?:test|it)\s*\(/.test(readFileSync(absolute, 'utf8'))) failures.push(`${scenario.agent}: no node:test case in ${path}`)
  }
}
if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
} else {
  console.log(`Verified ${manifest.scenarios.length} mainstream regression scenarios and ${manifest.scenarios.reduce((count, scenario) => count + scenario.tests.length, 0)} test-file links`)
}
