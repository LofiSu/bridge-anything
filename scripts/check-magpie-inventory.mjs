import { readFileSync } from 'node:fs'

const [registryPath, targetsPath] = process.argv.slice(2)
if (!registryPath || !targetsPath || process.argv.length !== 4) {
  throw new Error('Usage: node scripts/check-magpie-inventory.mjs <Magpie internal/agent/agents.go> <Magpie internal/library/targets.go>')
}

const inventory = JSON.parse(readFileSync(new URL('../docs/inventory/magpie-agents.json', import.meta.url), 'utf8'))
const registry = readFileSync(registryPath, 'utf8')
const targetFile = readFileSync(targetsPath, 'utf8')
const builtinBody = registry.split('func onMachineAll(home, cfg string) []*Agent {')[1]?.split('\n}')[0]
const targetsBody = targetFile.split('switch a.ID {')[1]?.split('\n\tdefault:')[0]
if (!builtinBody || !targetsBody) throw new Error('Magpie registry layout changed; update the inventory check')

const constructors = [...builtinBody.matchAll(/^\t\t([a-zA-Z][a-zA-Z0-9]*)\([\w, ]*\),$/gm)]
  .map(match => match[1])
const cases = targetsBody.split(/^\tcase (.*):\s*$/m)
const literalTargets = []
const assignsMcp = /\bt\.MCP\s*=\s*&mcpFile/
const ompHelper = targetFile.split('func setOmpTarget(t *Target, a *agent.Agent) {')[1]?.split('\n}')[0]
for (let index = 1; index < cases.length; index += 2) {
  const body = cases[index + 1]
  const usesOmpHelper = /\bsetOmpTarget\(t, a\)/.test(body) && assignsMcp.test(ompHelper ?? '')
  if (!assignsMcp.test(body) && !usesOmpHelper) continue
  literalTargets.push(...[...cases[index].matchAll(/"([^"]+)"/g)].map(match => match[1]))
}

let matches = true
function compare(label, expected, actual) {
  if (new Set(expected).size !== expected.length || new Set(actual).size !== actual.length) {
    console.error(`${label}: duplicate IDs`)
    matches = false
    return
  }
  const missing = actual.filter(value => !expected.includes(value))
  const removed = expected.filter(value => !actual.includes(value))
  if (missing.length || removed.length) {
    console.error(`${label}: missing from inventory [${missing.join(', ')}]; removed upstream [${removed.join(', ')}]`)
    matches = false
  }
}

compare('Magpie built-in constructors', inventory.builtins.map(entry => entry.constructor), constructors)
compare('Magpie literal MCP targets', inventory.libraryMcpTargets.literalIds, literalTargets)
if (matches) console.log(`Verified ${constructors.length} built-in constructors and ${literalTargets.length} literal MCP mappings`)
else process.exitCode = 1
