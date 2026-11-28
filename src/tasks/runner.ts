import { spawn } from 'node:child_process'
import type { Task, Tasks } from './tasks.ts'

export interface CommandTarget {
  command: string
  args: readonly string[]
  cwd: string
  timeoutMs: number
  env?: Record<string, string>
  promptMode?: 'stdin' | 'argument'
  promptFlag?: string
}

const maxOutput = 262_144

function execute(task: Task, target: CommandTarget): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = target.promptMode === 'argument' ? [...target.args, (target.promptFlag ?? '') + task.prompt] : target.args
    const child = spawn(target.command, args, {
      cwd: target.cwd,
      env: target.env ?? {},
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const output: Buffer[] = []
    let bytes = 0
    let failure: Error | undefined
    function stop(error: Error) {
      failure ??= error
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop(new Error('agent timed out')), target.timeoutMs)
    function collect(chunk: Buffer, keep: boolean) {
      bytes += chunk.length
      if (bytes > maxOutput) stop(new Error('agent output limit exceeded'))
      else if (keep) output.push(chunk)
    }
    child.stdout.on('data', chunk => collect(chunk, true))
    child.stderr.on('data', chunk => collect(chunk, false))
    child.stdin.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') stop(error)
    })
    child.on('error', error => { failure ??= error })
    child.once('close', code => {
      clearTimeout(timer)
      if (failure) reject(failure)
      else if (code !== 0) reject(new Error(`agent exited with code ${code}`))
      else resolve(Buffer.concat(output).toString('utf8'))
    })
    child.stdin.end(target.promptMode === 'argument' ? undefined : task.prompt)
  })
}

export async function runNext(tasks: Tasks, targets: ReadonlyMap<string, CommandTarget>): Promise<boolean> {
  const task = tasks.claim([...targets.keys()])
  if (!task) return false

  let status: 'succeeded' | 'failed' = 'succeeded'
  let result: string
  try {
    result = await execute(task, targets.get(task.target)!)
    if (Buffer.byteLength(result) > maxOutput) throw new Error('agent output limit exceeded')
  } catch (error) {
    status = 'failed'
    result = error instanceof Error ? error.message : 'agent execution failed'
  }
  tasks.finish(task.id, status, result)
  return true
}
