import assert from 'node:assert/strict'
import test from 'node:test'
import { cliPreset } from '../src/adapters/cli-presets.ts'

test('built-in CLI presets choose explicit one-shot invocation and prompt transport', () => {
  assert.deepEqual(cliPreset('claude-code'), {
    args: ['--print', '--tools', '', '--output-format', 'text'], promptMode: 'stdin',
  })
  const codex = cliPreset('codex')
  assert.equal(codex.args.at(-1), '-')
  assert.ok(codex.args.includes('read-only'))
  assert.equal(cliPreset('hermes').promptFlag, '--query=')
  assert.equal(cliPreset('hermes').promptMode, 'argument')
  assert.ok(cliPreset('hermes').args.includes('--ignore-rules'))
  assert.ok(!cliPreset('hermes').args.includes('--safe-mode'))
  assert.deepEqual(cliPreset('pi'), { args: ['--print', '--no-tools', '--no-extensions'], promptMode: 'stdin' })
})

test('Grok Build preset supplies a single prompt and disables update checks', () => {
  assert.deepEqual(cliPreset('grok-build'), {
    args: ['--no-auto-update', '--output-format', 'plain'],
    promptMode: 'argument',
    promptFlag: '--single=',
  })
})

test('OpenCode and DeepSeek Harness presets keep prompts out of option parsing', () => {
  assert.deepEqual(cliPreset('opencode'), { args: ['run', '--'], promptMode: 'argument' })
  assert.deepEqual(cliPreset('deepseek-harness'), { args: ['--profile', 'headless', '-'], promptMode: 'stdin' })
})

test('Cursor preset uses the CLI ask mode and passes one positional task', () => {
  assert.deepEqual(cliPreset('cursor'), {
    args: ['--print', '--mode', 'ask', '--output-format', 'text', '--'], promptMode: 'argument',
  })
})

test('CodeBuddy Code preset reads a one-shot task from stdin', () => {
  assert.deepEqual(cliPreset('codebuddy'), {
    args: ['--print', '--tools', '', '--output-format', 'text'], promptMode: 'stdin',
  })
})

test('Gemini, Qwen and Goose presets send prompts over stdin', () => {
  for (const kind of ['gemini', 'qwen'] as const) {
    assert.deepEqual(cliPreset(kind), { args: ['--output-format', 'text'], promptMode: 'stdin' })
  }
  assert.deepEqual(cliPreset('goose'), {
    args: ['run', '--quiet', '--no-session', '--instructions', '-'], promptMode: 'stdin',
  })
})

test('Cline preset uses plan mode and one positional task', () => {
  assert.deepEqual(cliPreset('cline'), { args: ['--plan', '--'], promptMode: 'argument' })
})

test('Kimi Code uses the current CLI single-prompt option without approval overrides', () => {
  assert.deepEqual(cliPreset('kimi'), {
    args: ['--output-format', 'text'], promptMode: 'argument', promptFlag: '--prompt=',
  })
})

test('Crush preset runs one quiet turn and protects positional prompts', () => {
  assert.deepEqual(cliPreset('crush'), {
    args: ['run', '--quiet', '--'], promptMode: 'argument',
  })
})

test('ZCode preset binds the prompt value and uses plan mode', () => {
  assert.deepEqual(cliPreset('zcode'), {
    args: ['--mode', 'plan', '--no-color'], promptMode: 'argument', promptFlag: '--prompt=',
  })
})

test('Vibe preset uses the configured approval policy and binds the prompt value', () => {
  assert.deepEqual(cliPreset('vibe'), {
    args: [], promptMode: 'argument', promptFlag: '--prompt=',
  })
})

test('OpenClaw preset runs an isolated turn with a JSON result', () => {
  assert.deepEqual(cliPreset('openclaw'), {
    args: ['agent', 'exec', '--json', '--'], promptMode: 'argument',
  })
})

test('JCode preset runs one quiet JSON turn with base tools disabled', () => {
  assert.deepEqual(cliPreset('jcode'), {
    args: ['--no-update', '--quiet', '--disable-base-tools', 'run', '--json', '--'],
    promptMode: 'argument',
  })
})

test('Muse Code preset sends one literal prompt without shell or write tools', () => {
  assert.deepEqual(cliPreset('muse-code'), {
    args: ['exec', '--no-foreign-personal-context', '--no-session-log', '--disable-write', '--disable-shell', '--'],
    promptMode: 'argument',
  })
})

test('omp preset uses an ephemeral non-interactive turn with a literal prompt', () => {
  assert.deepEqual(cliPreset('omp'), {
    args: ['--print', '--no-session', '--no-tools', '--offline', '--'], promptMode: 'argument',
  })
})

test('Command Code preset uses non-interactive plan mode and reads the prompt from stdin', () => {
  assert.deepEqual(cliPreset('command-code'), {
    args: ['--print', '--plan', '--no-session', '--skip-onboarding', '--output-format', 'text'],
    promptMode: 'stdin',
  })
})

test('Reasonix preset uses one read-only print turn and a literal prompt argument', () => {
  assert.deepEqual(cliPreset('reasonix'), {
    args: ['run', '--print', '--permission-mode', 'read-only', '--output-format', 'text', '--'],
    promptMode: 'argument',
  })
})

test('nanobot preset uses a single CLI turn and keeps option-like prompts literal', () => {
  assert.deepEqual(cliPreset('nanobot'), {
    args: ['agent', '--no-markdown'],
    promptMode: 'argument',
    promptFlag: '--message=',
  })
})

test('MiniMax Code preset sends prompts through stdin with smart permissions', () => {
  assert.deepEqual(cliPreset('minimax-code'), {
    args: ['exec', '--input', '-', '--permission', 'smart', '--output-format', 'text'],
    promptMode: 'stdin',
  })
})

test('fx preset sends a one-shot prompt through stdin without persisting a session', () => {
  assert.deepEqual(cliPreset('fx'), { args: ['ask', '--no-save'], promptMode: 'stdin' })
})

test('Kiro Crew preset waits for the result and passes the prompt as a positional argument', () => {
  assert.deepEqual(cliPreset('kiro-crew'), { args: ['spawn', 'run', '--'], promptMode: 'argument' })
})

test('Devin preset selects print mode and terminates option parsing before the prompt', () => {
  assert.deepEqual(cliPreset('devin'), { args: ['--print', '--'], promptMode: 'argument' })
})

test('Step Code preset reads a one-shot prompt from stdin with tools disabled', () => {
  assert.deepEqual(cliPreset('stepcode'), {
    args: ['--print', '--no-session', '--no-tools'], promptMode: 'stdin',
  })
})

test('MiMo Code preset passes the prompt after the option separator', () => {
  assert.deepEqual(cliPreset('mimocode'), { args: ['run', '--'], promptMode: 'argument' })
})

test('Prime Agent preset passes the prompt literally to ephemeral print mode', () => {
  assert.deepEqual(cliPreset('prime-agent'), {
    args: ['--print', '--no-session', '--'], promptMode: 'argument',
  })
})

test('Kigi preset keeps a literal leading dash in the single prompt', () => {
  assert.deepEqual(cliPreset('kigi'), {
    args: ['--output-format', 'plain'], promptMode: 'argument', promptFlag: '--single=',
  })
})

test('Craft Agents preset uses the configured workspace and keeps prompts out of CLI options', () => {
  assert.deepEqual(cliPreset('craft-agents'), {
    args: ['run', '--stdin', '--workspace-dir', '.', '--mode', 'safe', '--output-format', 'text'],
    promptMode: 'stdin',
  })
})

test('AtomCode preset uses ephemeral tool-free headless mode and binds the prompt value', () => {
  assert.deepEqual(cliPreset('atomcode'), {
    args: ['--dev', '--no-telemetry', '--ephemeral', '--no-tools', '--no-review', '--output-format', 'text'],
    promptMode: 'argument', promptFlag: '--prompt=',
  })
})

test('Open Code Review binds delegated context to its background option', () => {
  assert.deepEqual(cliPreset('ocr'), {
    args: ['review', '--audience', 'agent', '--format', 'json'],
    promptMode: 'argument', promptFlag: '--background=',
  })
})

test('miniQ runs the delegated prompt over stdin with default unattended permissions', () => {
  assert.deepEqual(cliPreset('miniq'), { args: ['exec', '-'], promptMode: 'stdin' })
})

test('Codely uses one literal prompt and retains normal tool approvals', () => {
  assert.deepEqual(cliPreset('codely'), {
    args: ['--approval-mode', 'default', '--output-format', 'text'],
    promptMode: 'argument', promptFlag: '--prompt=',
  })
})

test('Empryo reads one headless task from stdin', () => {
  assert.deepEqual(cliPreset('empryo'), { args: ['--headless', '--quiet'], promptMode: 'stdin' })
})
