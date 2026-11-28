export const cliKinds = ['claude-code', 'codex', 'hermes', 'pi', 'grok-build'] as const
type CliKind = typeof cliKinds[number]

export function cliPreset(kind: CliKind): {
  args: string[]
  promptMode: 'stdin' | 'argument'
  promptFlag?: string
} {
  switch (kind) {
    case 'claude-code':
      return { args: ['--print', '--tools', '', '--output-format', 'text'], promptMode: 'stdin' }
    case 'codex':
      return {
        args: ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '--ephemeral', '-'],
        promptMode: 'stdin',
      }
    case 'hermes':
      return { args: ['chat', '--quiet', '--safe-mode', '--max-turns', '1'], promptMode: 'argument', promptFlag: '--query=' }
    case 'grok-build':
      return {
        args: ['--no-auto-update', '--output-format', 'plain'],
        promptMode: 'argument',
        promptFlag: '--single=',
      }
    case 'pi':
      return { args: ['--print', '--no-tools', '--no-extensions'], promptMode: 'stdin' }
  }
}
