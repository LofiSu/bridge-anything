export const cliKinds = ['claude-code', 'codex', 'hermes', 'pi', 'grok-build', 'opencode', 'deepseek-harness', 'cursor', 'codebuddy', 'gemini', 'qwen', 'goose', 'cline', 'kimi', 'crush', 'zcode', 'vibe', 'openclaw', 'jcode', 'muse-code', 'omp', 'command-code', 'reasonix', 'nanobot', 'minimax-code', 'fx', 'kiro-crew', 'devin', 'stepcode', 'mimocode', 'prime-agent', 'kigi', 'craft-agents', 'atomcode', 'ocr', 'miniq', 'codely', 'empryo', 'paimon', 'ante'] as const
type CliKind = typeof cliKinds[number]

export function cliPreset(kind: CliKind): {
  args: string[]
  promptMode: 'stdin' | 'argument'
  promptFlag?: string
} {
  switch (kind) {
    case 'claude-code':
    case 'codebuddy':
      return { args: ['--print', '--tools', '', '--output-format', 'text'], promptMode: 'stdin' }
    case 'codex':
      return {
        args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-'],
        promptMode: 'stdin',
      }
    case 'hermes':
      return { args: ['chat', '--quiet', '--ignore-rules', '--max-turns', '1'], promptMode: 'argument', promptFlag: '--query=' }
    case 'empryo':
      return { args: ['--headless', '--quiet'], promptMode: 'stdin' }
    case 'codely':
      return {
        args: ['--approval-mode', 'default', '--output-format', 'text'],
        promptMode: 'argument', promptFlag: '--prompt=',
      }
    case 'ante':
      return { args: ['--permission-mode', 'strict', '--no-session-save'], promptMode: 'argument', promptFlag: '--prompt=' }
    case 'paimon':
      return { args: ['--mode', 'read', '--no-web-search', '--no-code-mode', '-p'], promptMode: 'argument' }
    case 'miniq':
      return { args: ['exec', '-'], promptMode: 'stdin' }
    case 'ocr':
      return {
        args: ['review', '--audience', 'agent', '--format', 'json'],
        promptMode: 'argument', promptFlag: '--background=',
      }
    case 'atomcode':
      return {
        args: ['--dev', '--no-telemetry', '--ephemeral', '--no-tools', '--no-review', '--output-format', 'text'],
        promptMode: 'argument', promptFlag: '--prompt=',
      }
    case 'craft-agents':
      return {
        args: ['run', '--stdin', '--workspace-dir', '.', '--mode', 'safe', '--output-format', 'text'],
        promptMode: 'stdin',
      }
    case 'kigi':
      return { args: ['--output-format', 'plain'], promptMode: 'argument', promptFlag: '--single=' }
    case 'grok-build':
      return {
        args: ['--no-auto-update', '--output-format', 'plain'],
        promptMode: 'argument',
        promptFlag: '--single=',
      }
    case 'gemini':
    case 'qwen':
      return { args: ['--output-format', 'text'], promptMode: 'stdin' }
    case 'goose':
      return { args: ['run', '--quiet', '--no-session', '--instructions', '-'], promptMode: 'stdin' }
    case 'kimi':
      return { args: ['--output-format', 'text'], promptMode: 'argument', promptFlag: '--prompt=' }
    case 'vibe':
      return { args: [], promptMode: 'argument', promptFlag: '--prompt=' }
    case 'zcode':
      return { args: ['--mode', 'plan', '--no-color'], promptMode: 'argument', promptFlag: '--prompt=' }
    case 'crush':
      return { args: ['run', '--quiet', '--'], promptMode: 'argument' }
    case 'cline':
      return { args: ['--plan', '--'], promptMode: 'argument' }
    case 'cursor':
      return { args: ['--print', '--mode', 'ask', '--output-format', 'text', '--'], promptMode: 'argument' }
    case 'jcode':
      return { args: ['--no-update', '--quiet', '--disable-base-tools', 'run', '--json', '--'], promptMode: 'argument' }
    case 'prime-agent':
      return { args: ['--print', '--no-session', '--'], promptMode: 'argument' }
    case 'stepcode':
      return { args: ['--print', '--no-session', '--no-tools'], promptMode: 'stdin' }
    case 'devin':
      return { args: ['--print', '--'], promptMode: 'argument' }
    case 'kiro-crew':
      return { args: ['spawn', 'run', '--'], promptMode: 'argument' }
    case 'fx':
      return { args: ['ask', '--no-save'], promptMode: 'stdin' }
    case 'minimax-code':
      return { args: ['exec', '--input', '-', '--permission', 'smart', '--output-format', 'text'], promptMode: 'stdin' }
    case 'nanobot':
      return { args: ['agent', '--no-markdown'], promptMode: 'argument', promptFlag: '--message=' }
    case 'reasonix':
      return {
        args: ['run', '--print', '--permission-mode', 'read-only', '--output-format', 'text', '--'],
        promptMode: 'argument',
      }
    case 'command-code':
      return {
        args: ['--print', '--plan', '--no-session', '--skip-onboarding', '--output-format', 'text'],
        promptMode: 'stdin',
      }
    case 'omp':
      return { args: ['--print', '--no-session', '--no-tools', '--offline', '--'], promptMode: 'argument' }
    case 'muse-code':
      return {
        args: ['exec', '--no-foreign-personal-context', '--no-session-log', '--disable-write', '--disable-shell', '--'],
        promptMode: 'argument',
      }
    case 'openclaw':
      return { args: ['agent', 'exec', '--json', '--'], promptMode: 'argument' }
    case 'mimocode':
    case 'opencode':
      return { args: ['run', '--'], promptMode: 'argument' }
    case 'deepseek-harness':
      return { args: ['--profile', 'headless', '-'], promptMode: 'stdin' }
    case 'pi':
      return { args: ['--print', '--no-tools', '--no-extensions'], promptMode: 'stdin' }
  }
}
