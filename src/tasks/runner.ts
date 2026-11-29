import { createHash } from 'node:crypto'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { McpServerStdio } from '@agentclientprotocol/sdk'
import { runAcpTurn } from '../adapters/acp.ts'
import type { Task, Tasks } from './tasks.ts'

export interface CommandTarget {
  command: string
  args: readonly string[]
  cwd: string
  timeoutMs: number
  stopGraceMs?: number
  env?: Record<string, string>
  promptMode?: 'stdin' | 'argument' | 'acp'
  promptFlag?: string
  recoveryArgs?: readonly string[]
  acpAuthMethod?: string
  acpMcpServers?: readonly McpServerStdio[]
}

const maxOutput = 262_144

class TaskCancelled extends Error {}

function execute(task: Task, target: CommandTarget, isCancellationRequested: () => boolean,
  onHandle?: (handle: string) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const args = target.promptMode === 'argument' ? [...target.args, (target.promptFlag ?? '') + task.prompt] : target.args
    const child = spawn(target.command, args, {
      cwd: target.cwd,
      env: target.env ?? {},
      shell: false,
      stdio: onHandle ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'],
    }) as ChildProcessWithoutNullStreams
    const output: Buffer[] = []
    let bytes = 0
    let failure: Error | undefined
    let sentCancel = false
    let forceStop: ReturnType<typeof setTimeout> | undefined
    let acpResult: string | undefined
    function terminate() {
      if (forceStop) return true
      if (!target.stopGraceMs) return child.kill('SIGKILL')
      const sent = child.kill('SIGTERM')
      if (sent) forceStop = setTimeout(() => child.kill('SIGKILL'), target.stopGraceMs)
      return sent
    }
    function stop(error: Error) {
      failure ??= error
      terminate()
    }
    function checkCancellation() {
      if (failure || sentCancel || child.exitCode !== null || child.signalCode !== null) return
      try {
        if (isCancellationRequested()) sentCancel = terminate()
      } catch (error) {
        stop(error instanceof Error ? error : new Error('cancellation check failed'))
      }
    }
    const cancellation = setInterval(checkCancellation, 100)
    const timer = setTimeout(() => stop(new Error('agent timed out')), target.timeoutMs)
    function collect(chunk: Buffer, keep: boolean) {
      bytes += chunk.length
      if (bytes > maxOutput) stop(new Error('agent output limit exceeded'))
      else if (keep) output.push(chunk)
    }
    if (target.promptMode !== 'acp') child.stdout.on('data', chunk => collect(chunk, true))
    child.stderr.on('data', chunk => collect(chunk, false))
    child.stdin.on('error', error => {
      if ((error as NodeJS.ErrnoException).code !== 'EPIPE') stop(error)
    })
    if (onHandle) child.on('message', message => {
      if (!message || typeof message !== 'object' || !('sessionId' in message) ||
          typeof message.sessionId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(message.sessionId)) return
      try {
        onHandle(message.sessionId)
      } catch (error) {
        stop(error instanceof Error ? error : new Error('failed to persist task handle'))
      }
    })
    child.on('error', error => { failure ??= error })
    child.once('close', code => {
      clearInterval(cancellation)
      clearTimeout(timer)
      clearTimeout(forceStop)
      if (sentCancel) reject(new TaskCancelled('agent process terminated'))
      else if (failure) reject(failure)
      else if (target.promptMode === 'acp') {
        if (acpResult === undefined) reject(new Error('ACP agent exited before completing the turn'))
        else resolve(acpResult)
      } else if (code !== 0) reject(new Error(`agent exited with code ${code}`))
      else resolve(Buffer.concat(output).toString('utf8'))
    })
    checkCancellation()
    if (target.promptMode === 'acp') {
      runAcpTurn(child, target.cwd, task.prompt, maxOutput, target.acpAuthMethod, target.acpMcpServers).then(result => {
        acpResult = result
        child.kill('SIGTERM')
      }, error => {
        stop(error instanceof Error ? error : new Error('ACP task failed'))
      })
    } else {
      child.stdin.end(target.promptMode === 'argument' ? undefined : task.prompt)
    }
  })
}

function targetSignature(target: CommandTarget): string {
  return createHash('sha256').update(JSON.stringify([
    target.command, target.cwd, target.args, target.recoveryArgs,
    target.promptMode, target.promptFlag, Object.entries(target.env ?? {}).sort(),
  ])).digest('hex')
}

export async function recoverTasks(tasks: Tasks, targets: ReadonlyMap<string, CommandTarget>): Promise<void> {
  for (const { task, handle, signature } of tasks.recoverable()) {
    const target = targets.get(task.target)
    if (!target?.recoveryArgs || targetSignature(target) !== signature ||
        tasks.cancellationRequested(task.id)) continue
    let result: string
    try {
      result = await execute({ ...task, prompt: '' }, {
        ...target, promptMode: 'stdin', args: [...target.recoveryArgs, handle],
      }, () => tasks.cancellationRequested(task.id))
    } catch {
      tasks.finish(task.id, 'interrupted', 'Could not confirm the external task result')
      continue
    }
    tasks.finish(task.id, 'succeeded', result)
  }
  tasks.recover()
}

export async function runNext(tasks: Tasks, targets: ReadonlyMap<string, CommandTarget>): Promise<boolean> {
  const task = tasks.claim([...targets.keys()])
  if (!task) return false

  let status: 'succeeded' | 'failed' | 'cancelled' = 'succeeded'
  let result: string
  try {
    const target = targets.get(task.target)!
    result = await execute(task, target, () => tasks.cancellationRequested(task.id),
      target.recoveryArgs ? handle => tasks.saveHandle(task.id, handle, targetSignature(target)) : undefined)
    if (Buffer.byteLength(result) > maxOutput) throw new Error('agent output limit exceeded')
  } catch (error) {
    status = error instanceof TaskCancelled ? 'cancelled' : 'failed'
    result = error instanceof Error ? error.message : 'agent execution failed'
  }
  tasks.finish(task.id, status, result)
  return true
}
