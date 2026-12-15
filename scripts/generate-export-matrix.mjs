import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const inventoryPath = join(root, 'docs/inventory/magpie-agents.json')
const coveragePath = join(root, 'docs/EXPORT_COVERAGE.md')
const nativeVerificationPath = join(root, 'docs/inventory/native-local-verification.json')
const jsonPath = join(root, 'docs/EXPORT_MATRIX.json')
const markdownPath = join(root, 'docs/EXPORT_MATRIX.md')
const check = process.argv.includes('--check')

const inventory = JSON.parse(readFileSync(inventoryPath, 'utf8'))
const coverage = readFileSync(coveragePath, 'utf8')
const nativeVerification = JSON.parse(readFileSync(nativeVerificationPath, 'utf8'))
const section = coverage.split('## Per-registration status\n')[1]?.split('\n## ')[0]
if (!section) throw new Error('Per-registration status section is missing')

const rows = [...section.matchAll(/^\| `([^`]+)` \| (.*?) \| (.*?) \|$/gm)]
  .map(([, constructor, reader, verification]) => ({ constructor, reader, verification }))
const builtins = inventory.builtins.map(({ constructor, bridgeVerification }) => ({ constructor, bridgeVerification }))
const duplicates = values => [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]
const coverageNames = rows.map(row => row.constructor)
const inventoryNames = builtins.map(row => row.constructor)
const nativeByAgent = new Map(nativeVerification.entries.map(entry => [entry.agent, entry]))
const allowedNativeStatuses = new Set(['native-local', 'installation-only', 'pending-owner-input', 'unavailable'])
const nativeNames = nativeVerification.entries.map(entry => entry.agent)
const duplicateNativeEntries = duplicates(nativeNames)
const unknownNativeEntries = nativeNames.filter(name => !inventoryNames.includes(name))
const invalidNativeStatuses = nativeVerification.entries.filter(entry => !allowedNativeStatuses.has(entry.status)).map(entry => `${entry.agent}:${entry.status}`)
if (duplicateNativeEntries.length || unknownNativeEntries.length || invalidNativeStatuses.length) {
  throw new Error(JSON.stringify({ duplicateNativeEntries, unknownNativeEntries, invalidNativeStatuses }))
}

const duplicateCoverage = duplicates(coverageNames)
const duplicateInventory = duplicates(inventoryNames)
const missingFromCoverage = inventoryNames.filter(name => !coverageNames.includes(name))
const missingFromInventory = coverageNames.filter(name => !inventoryNames.includes(name))
if (duplicateCoverage.length || duplicateInventory.length || missingFromCoverage.length || missingFromInventory.length) {
  throw new Error(JSON.stringify({ duplicateCoverage, duplicateInventory, missingFromCoverage, missingFromInventory }))
}

const evidence = (reader, native) => reader.startsWith('Pending source interface investigation')
  ? 'none'
  : native?.status === 'native-local' ? 'native-local-capture' : 'pinned-fixture-or-schema'
const matrix = rows.map(row => ({
  ...row,
  bridgeVerification: builtins.find(item => item.constructor === row.constructor).bridgeVerification,
  exportReader: row.reader.startsWith('Pending source interface investigation') ? 'none' : 'implemented',
  evidence: evidence(row.reader, nativeByAgent.get(row.constructor)),
  nativeVerification: nativeByAgent.get(row.constructor)?.status === 'native-local' ? 'native-local' : 'pending',
}))
const summary = {
  registrations: matrix.length,
  readersImplemented: matrix.filter(row => row.exportReader === 'implemented').length,
  readersPending: matrix.filter(row => row.exportReader === 'none').length,
  nativeLocalVerified: matrix.filter(row => row.nativeVerification === 'native-local').length,
  nativeVerificationPending: matrix.filter(row => row.nativeVerification === 'pending').length,
}
const output = { generatedFrom: ['docs/inventory/magpie-agents.json', 'docs/EXPORT_COVERAGE.md', 'docs/inventory/native-local-verification.json'], summary, entries: matrix }
const json = `${JSON.stringify(output, null, 2)}\n`
const markdown = [
  '# Native Export Matrix',
  '',
  'Generated from the registry inventory and the per-registration coverage table. Run `pnpm export:matrix` after changing either source.',
  '',
  `| Metric | Count |`,
  `|---|---:|`,
  `| Registered agents | ${summary.registrations} |`,
  `| Native readers implemented | ${summary.readersImplemented} |`,
  `| Native readers pending investigation | ${summary.readersPending} |`,
  `| Native-local verified | ${summary.nativeLocalVerified} |`,
  `| Native installation verification pending | ${summary.nativeVerificationPending} |`,
  '',
  '| Registered agent | Reader | Reader evidence | Native verification | Bridge verification |',
  '|---|---|---|---|---|',
  ...matrix.map(row => `| \`${row.constructor}\` | ${row.exportReader} | ${row.evidence} | ${row.nativeVerification} | ${row.bridgeVerification} |`),
  '',
].join('\n')

if (check) {
  if (readFileSync(jsonPath, 'utf8') !== json || readFileSync(markdownPath, 'utf8') !== markdown) {
    throw new Error('Export matrix is stale; run pnpm export:matrix')
  }
} else {
  writeFileSync(jsonPath, json)
  writeFileSync(markdownPath, markdown)
}
