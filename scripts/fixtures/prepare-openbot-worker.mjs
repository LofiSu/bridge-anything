import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [checkout] = process.argv.slice(2)
assert.ok(checkout, 'Pass the pinned OpenBot source checkout')
const scripts = join(checkout, 'scripts')
const upstream = readFileSync(join(scripts, 'automation-cli-e2e.ts'), 'utf8')
const boundary = upstream.indexOf('let restarted:')
assert.ok(boundary >= 0, 'OpenBot automation fixture changed')
const source = upstream.slice(0, boundary).replace('  sendMessage: (input) => {', `  sendMessage: (input) => {
    assert.equal(input.text, "Bridge delegated task from stdin");
    assert.equal(input.agentId, "agent-ada");`)
assert.notEqual(source, upstream.slice(0, boundary))
writeFileSync(join(scripts, 'bridge-native-worker.ts'), source + `
let restarted: Promise<void> | null = null;
const restart = () => Promise.reject(new Error("unexpected restart"));
try {
  await Effect.runPromise(server.sync());
  const child = Bun.spawn(["node", process.env.BRIDGE_WORKER_FIXTURE!, root, CLI], {
    stdout: "inherit", stderr: "inherit",
  });
  assert.equal(await child.exited, 0);
  assert.equal(deliveries.size, 1);
} finally {
  await Effect.runPromise(server.stop());
  rmSync(root, { recursive: true, force: true });
}
`, { flag: 'wx' })
