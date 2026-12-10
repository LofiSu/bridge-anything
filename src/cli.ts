#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { nativeKinds } from './archive/native.ts'
import { ExportService } from './archive/export.ts'
import { ExportV2Service } from './archive/export-v2.ts'
import { planMagpieRegistrations } from './adapters/magpie.ts'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { cliKinds, cliPreset } from './adapters/cli-presets.ts'
import { TelegramChannel, telegramBotApi } from './channels/telegram.ts'
import { Bridge } from './core/bridge.ts'
import { createOAuthResource } from './mcp/oauth.ts'
import { startHttp } from './mcp/http.ts'
import { createMcpServer } from './mcp/server.ts'
import { SoftwareService, type SoftwareSpec, type BackendBinding } from './software/service.ts'
import { recoverTasks, runNext } from './tasks/runner.ts'
import { acquireWorkerLock } from './tasks/worker-lock.ts'

import { setTimeout as delay } from 'node:timers/promises'

const configSchema = z.object({
  database: z.string().min(1),
  software: z.object({
    outputRoot: z.string().optional(),
    specs: z.array(z.object({
      id: z.string(), revision: z.string(), title: z.string(),
      operations: z.array(z.object({
        id: z.string(), description: z.string(), effect: z.enum(['read', 'write']),
        input: z.record(z.string(), z.discriminatedUnion('type', [
          z.object({ type: z.literal('string'), maxBytes: z.number().int() }),
          z.object({ type: z.literal('integer'), min: z.number().int(), max: z.number().int() }),
          z.object({ type: z.literal('boolean') }),
        ])),
        args: z.array(z.union([z.object({ literal: z.string() }), z.object({ field: z.string() })])),
        stdinField: z.string().optional(), output: z.enum(['text', 'base64']),
      })),
    })),
    bindings: z.array(z.object({
      id: z.string(), project: z.string(), software: z.string(), revision: z.string(),
      command: z.string().refine(isAbsolute), cwd: z.string(), operations: z.array(z.string()),
      timeoutMs: z.number().int(), outputBytes: z.number().int(), inheritEnv: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
    })),
  }).optional(),
  archive: z.object({
    root: z.string().min(1),
    sources: z.record(z.string().min(1).max(256), z.union([
      z.object({ project: z.string().min(1).max(256), kind: z.enum([...nativeKinds,'cline-classic','cline-sdk']), root: z.string().min(1), gooseFormat: z.enum(['sqlite', 'session-json', 'legacy-jsonl']).optional(), databaseName: z.string().min(1).max(255).refine(value => value !== '.' && value !== '..' && !/[/\\\x00-\x1f]/.test(value) && Buffer.byteLength(value) <= 255).optional() }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('gemini-cli'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('omp'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('grok-app-local'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('grok-build'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('kimi-code'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('qwen-code'), root: z.string().min(1), workspace: z.string().min(1).max(4096) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('copilot-cli'), root: z.string().min(1), workspace: z.string().min(1).max(4096) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('crush-show-json'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('vibe-legacy-folder'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('vibe-unified-generation'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('vibe-unified-log'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('crush-sqlite-snapshot'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('cursor-editor-jsonl'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('cursor-cli-sqlite'), root: z.string().min(1) }),
      z.object({ project: z.string().min(1).max(256), kind: z.literal('cursor-editor-sqlite'), root: z.string().min(1) }),
      z.object({
        project: z.string().min(1).max(256), kind: z.enum(['grok-chat', 'grok-bot']),
        account: z.string().min(1).max(256), cookieEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
      }),
    ])),
  }).optional(),
  telegram: z.object({
    tokenEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    chatId: z.number().int(),
    userIds: z.array(z.number().int().positive()).min(1),
    identity: z.string().min(1),
    project: z.string().min(1),
    target: z.string().min(1),
  }).optional(),
  http: z.object({
    port: z.number().int().min(1).max(65535),
    webhooks: z.record(z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), z.object({
      sender: z.string().min(1), project: z.string().min(1), target: z.string().min(1).optional(),
      secretEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    })).default({}),
    oauth: z.object({
      issuer: z.string().url(),
      resource: z.string().url(),
      introspectionUrl: z.string().url(),
      clientId: z.string().min(1),
      clientSecretEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
      principalBySubject: z.record(z.string().min(1), z.string().min(1)),
    }).optional(),
    tokenEnvByPrincipal: z.record(z.string().min(1), z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default({}),
  }).optional(),
  commands: z.record(z.string().min(1), z.object({
    command: z.string().refine(isAbsolute, 'command must be an absolute path'),
    preset: z.enum(cliKinds).optional(),
    args: z.array(z.string()).optional(),
    cwd: z.string().min(1),
    timeoutMs: z.number().int().min(1).max(600_000).default(120_000),
    stopGraceMs: z.number().int().min(1).max(15_000).optional(),
    inheritEnv: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/)).default([]),
    recoveryArgs: z.array(z.string()).min(1).optional(),
    acpAuthMethod: z.string().trim().min(1).max(128).optional(),
    acpMcpServers: z.array(z.object({
      name: z.string().trim().min(1),
      command: z.string().refine(isAbsolute, 'MCP command must be an absolute path'),
      args: z.array(z.string()).default([]),
      env: z.array(z.object({
        name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
        value: z.string(),
      })).default([]),
    })).optional(),
    promptMode: z.enum(['stdin', 'argument', 'acp']).optional(),
  }).refine(entry => !entry.preset || (!entry.args && !entry.promptMode),
    'preset cannot be combined with args or promptMode')
    .refine(entry => entry.recoveryArgs === undefined || entry.promptMode !== 'acp',
      'recoveryArgs cannot be combined with ACP mode')
    .refine(entry => entry.acpAuthMethod === undefined || entry.promptMode === 'acp',
      'acpAuthMethod requires ACP mode')
    .refine(entry => entry.acpMcpServers === undefined || entry.promptMode === 'acp',
      'acpMcpServers requires ACP mode')).default({}),
  routes: z.array(z.object({
    project: z.string().min(1),
    principal: z.string().min(1).optional(),
    target: z.string().min(1),
  })).default([]),
  taskTargets: z.array(z.string().min(1)).default([]),
  grants: z.record(z.string().min(1), z.array(z.string().min(1))),
})

async function main(args: string[]): Promise<void> {
  const [command, configPath, principal, ...rest] = args
  if (command === '--help' || command === undefined) {
    console.log('Usage: bridge-anything mcp <config.json> <principal> | tools <config.json> <principal> | call <config.json> <principal> <tool> [json|-] | attachment-download <config.json> <principal> <json> > file | worker <config.json> [--once] | serve <config.json> | telegram <config.json> [--once] | audit <config.json> [after-sequence] | magpie-plan <config.json> <agent=principal>...')
    return
  }
  const isMcp = command === 'mcp' && !!principal
  const isTools = command === 'tools' && !!principal
  const isCall = command === 'call' && !!principal && rest.length >= 1 && rest.length <= 2
  const isDownload = command === 'attachment-download' && !!principal && rest.length === 1
  const isWorker = command === 'worker' && (!principal || principal === '--once')
  const isHttp = command === 'serve' && principal === undefined
  const isTelegram = command === 'telegram' && (!principal || principal === '--once')
  const isAudit = command === 'audit' && (principal === undefined || /^\d+$/.test(principal))
  if (command === 'magpie-plan' && configPath) {
    const config = configSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')))
    const plan = planMagpieRegistrations(
      args.slice(2), config.grants, process.execPath, fileURLToPath(import.meta.url), resolve(configPath),
    )
    console.log(JSON.stringify(plan, null, 2))
    return
  }
  if ((!isMcp && !isTools && !isCall && !isDownload && !isWorker && !isHttp && !isTelegram && !isAudit) || !configPath || (!isCall && !isDownload && rest.length)) throw new Error('invalid arguments; use --help')

  const config = configSchema.parse(JSON.parse(readFileSync(configPath, 'utf8')))
  if ((isMcp || isTools || isCall || isDownload) && !Object.hasOwn(config.grants, principal)) throw new Error('unknown configured identity')
  const base = dirname(configPath)
  const commands = new Map(Object.entries(config.commands).map(([id, entry]) => {
    const env: Record<string, string> = Object.create(null)
    for (const key of entry.inheritEnv) {
      const value = process.env[key]
      if (value !== undefined) env[key] = value
    }
    const preset = entry.preset ? cliPreset(entry.preset) : undefined
    const args = preset?.args ?? entry.args ?? []
    const promptMode = preset?.promptMode ?? entry.promptMode ?? 'stdin'
    const promptFlag = preset?.promptFlag
    return [id, { ...entry, args, promptMode, promptFlag, cwd: resolve(base, entry.cwd), env }]
  }))
  const archive = config.archive && (isMcp || isTools || isCall || isDownload || isHttp)
    ? new ExportService(resolve(base, config.archive.root), config.grants,
      Object.fromEntries(Object.entries(config.archive.sources).map(([id, source]) => [id, 'root' in source ? { ...source, root: resolve(base, source.root) } : source])))
    : undefined
  const archiveV2 = archive && config.archive
    ? new ExportV2Service(resolve(base, config.archive.root), archive, config.grants)
    : undefined
  const software = config.software && (isMcp || isTools || isCall || isHttp)
    ? new SoftwareService(config.software.specs as SoftwareSpec[], config.software.bindings.map(entry => {
      const env: Record<string, string> = Object.create(null)
      for (const key of entry.inheritEnv) if (process.env[key] !== undefined) env[key] = process.env[key]!
      return { ...entry, cwd: resolve(base, entry.cwd), env }
    }) as BackendBinding[], config.grants, config.software.outputRoot && resolve(base, config.software.outputRoot))
    : undefined
  const database = resolve(base, config.database)
  const bridge = new Bridge(database, config.grants, [...config.taskTargets, ...commands.keys()], config.routes)
  if(isDownload){
    try{
      if(!archiveV2)throw new Error('archive is not configured')
      const request=z.object({project:z.string().min(1).max(256),source:z.string().min(1).max(256),conversation:z.string().min(1).max(4096),message:z.string().min(1).max(4096),index:z.number().int().min(0).max(127)}).strict().parse(JSON.parse(rest[0]!))
      const bytes=await archiveV2.attachmentBytes(principal!,request.project,request.source,request.conversation,request.message,request.index)
      await new Promise<void>((resolve,reject)=>process.stdout.write(bytes,error=>error?reject(error):resolve()))
    }finally{bridge.close()}
    return
  }
  if (isTools || isCall) {
    const client = new Client({ name: 'bridge-anything-cli', version: '1' })
    const server = createMcpServer(bridge, principal!, archive, archiveV2, software)
    const [local, remote] = InMemoryTransport.createLinkedPair()
    const cancellation = new AbortController()
    const stop = () => cancellation.abort()
    if (isCall) {
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
    }
    try {
      await server.connect(remote)
      await client.connect(local)
      if (isTools) {
        console.log(JSON.stringify(await client.listTools()))
        return
      }
      const [name, input = '{}'] = rest
      let json = input
      if (input === '-') {
        json = ''
        process.stdin.setEncoding('utf8')
        const stopRead = () => process.stdin.destroy()
        cancellation.signal.addEventListener('abort', stopRead, { once: true })
        try { for await (const chunk of process.stdin) json += chunk }
        finally { cancellation.signal.removeEventListener('abort', stopRead) }
        if (cancellation.signal.aborted) throw new Error('Bridge call cancelled')
      }
      const args = z.record(z.string(), z.unknown()).parse(JSON.parse(json))
      const result = CallToolResultSchema.parse(await client.callTool({ name, arguments: args }, CallToolResultSchema, { signal: cancellation.signal, timeout: name === 'export_run' || name === 'export_v2_run' ? 86_400_000 : name === 'software_run' ? 620_000 : 60_000 }))
      if (result.isError) {
        const detail = result.content.find(item => item.type === 'text')
        throw new Error(detail?.text ?? 'Bridge tool call failed')
      }
      console.log(JSON.stringify(result.structuredContent))
    } finally {
      process.off('SIGINT', stop)
      process.off('SIGTERM', stop)
      try {
        await Promise.allSettled([client.close(), server.close()])
      } finally {
        bridge.close()
      }
    }
    return
  }
  if (isAudit) {
    try {
      console.log(JSON.stringify(bridge.audit(100, Number(principal ?? 0)), null, 2))
    } finally {
      bridge.close()
    }
    return
  }
  if (isWorker) {
    let release: (() => void) | undefined
    try {
      if (!commands.size) throw new Error('no commands are configured')
      release = acquireWorkerLock(database)
      await recoverTasks(bridge.tasks, commands)
      let stopping = false
      const stop = () => { stopping = true }
      process.once('SIGINT', stop)
      process.once('SIGTERM', stop)
      try {
        do {
          const ran = await runNext(bridge.tasks, commands)
          if (!ran && principal !== '--once' && !stopping) await delay(500)
        } while (principal !== '--once' && !stopping)
      } finally {
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
      }
    } finally {
      try {
        bridge.close()
      } finally {
        release?.()
      }
    }
    return
  }
  if (isTelegram) {
    try {
      const settings = config.telegram
      if (!settings) throw new Error('Telegram configuration is required')
      const token = process.env[settings.tokenEnv]
      if (!token || !/^\d+:[A-Za-z0-9_-]+$/.test(token)) throw new Error('invalid Telegram bot token')
      const targets = bridge.targets(settings.identity, settings.project)
      if (!targets.some(target => target.id === settings.target) || settings.target === settings.identity) {
        throw new Error('invalid Telegram target')
      }
      const channel = new TelegramChannel(bridge, settings, telegramBotApi(token))
      if (principal === '--once') {
        await channel.tick()
      } else {
        const controller = new AbortController()
        const stop = () => controller.abort()
        process.once('SIGINT', stop)
        process.once('SIGTERM', stop)
        try {
          while (!controller.signal.aborted) {
            try {
              await channel.tick()
            } catch {
              console.error('Telegram polling or delivery failed. Retrying.')
            }
            if (!controller.signal.aborted) {
              try {
                await delay(1000, undefined, { signal: controller.signal })
              } catch (error) {
                if (!controller.signal.aborted) throw error
              }
            }
          }
        } finally {
          process.off('SIGINT', stop)
          process.off('SIGTERM', stop)
        }
      }
    } finally {
      bridge.close()
    }
    return
  }
  if (isHttp) {
    try {
      if (!config.http) throw new Error('HTTP configuration is required')
      const credentials = new Map<string, string>()
      for (const [identity, variable] of Object.entries(config.http.tokenEnvByPrincipal)) {
        const token = process.env[variable]
        if (!Object.hasOwn(config.grants, identity) || !token || !/^[A-Za-z0-9_-]{32,256}$/.test(token) || credentials.has(token)) {
          throw new Error('invalid or duplicate HTTP credential configuration')
        }
        credentials.set(token, identity)
      }
      const oauthConfig = config.http.oauth
      let oauth
      if (oauthConfig) {
        const clientSecret = process.env[oauthConfig.clientSecretEnv]
        const principalBySubject = new Map(Object.entries(oauthConfig.principalBySubject))
        if (!clientSecret || !principalBySubject.size ||
            [...principalBySubject.values()].some(identity => !Object.hasOwn(config.grants, identity))) {
          throw new Error('invalid OAuth introspection credentials or identity mapping')
        }
        oauth = createOAuthResource({ ...oauthConfig, clientSecret, principalBySubject })
      }
      if (!credentials.size && !oauth) throw new Error('at least one HTTP authentication method is required')
      const webhookSenders = new Set<string>()
      const webhookSecrets = new Set(credentials.keys())
      const webhooks = new Map(Object.entries(config.http.webhooks).map(([name, route]) => {
        const secret = process.env[route.secretEnv]
        if (!secret || !/^[A-Za-z0-9_-]{32,256}$/.test(secret) || webhookSenders.has(route.sender) || webhookSecrets.has(secret)) {
          throw new Error('invalid webhook secret or reused sender')
        }
        const targets = bridge.targets(route.sender, route.project)
        if (route.target && !targets.some(target => target.id === route.target)) throw new Error('invalid webhook target')
        webhookSenders.add(route.sender)
        webhookSecrets.add(secret)
        return [name, { ...route, secret }] as const
      }))
      const http = await startHttp(bridge, credentials, config.http.port, webhooks, oauth, archive, archiveV2, software)
      console.error(`Bridge Anything listening on http://127.0.0.1:${http.port}/mcp`)
      await new Promise<void>(resolve => {
        process.once('SIGINT', resolve)
        process.once('SIGTERM', resolve)
      })
      await http.close()
    } finally {
      bridge.close()
    }
    return
  }
  const server = createMcpServer(bridge, principal!, archive, archiveV2, software)
  server.server.onclose = () => bridge.close()
  await server.connect(new StdioServerTransport())
}

main(process.argv.slice(2)).catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
