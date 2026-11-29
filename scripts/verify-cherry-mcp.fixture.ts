// Appended to Cherry Studio's ExternalMcpConnection.test.ts by native CI.
it('round trips a Bridge message using the real Cherry Studio stdio connection', async () => {
  const cli = process.env.BRIDGE_CLI
  if (!cli) throw new Error('Set BRIDGE_CLI to the built Bridge CLI')
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-cherry-'))
  const config = path.join(dir, 'bridge.json')
  const connections: Awaited<ReturnType<typeof createExternalMcpConnection>>[] = []
  const connect = async (principal: string) => {
    const connection = await createExternalMcpConnection({
      server: {
        id: principal, name: principal, type: 'stdio', isActive: true,
        command: process.execPath, args: [cli, 'mcp', config, principal]
      } as McpServer,
      appVersion: '1.0.0', events, log: createLog(), connectTimeoutMs: 10_000
    })
    connections.push(connection)
    expect((await connection.listTools()).map(tool => tool.name)).toEqual(
      expect.arrayContaining(['send_message', 'inbox_list', 'reply'])
    )
    return connection
  }
  const call = async (connection: (typeof connections)[number], tool: string, args: object) => {
    const result = await connection.callTool(tool, args, { signal: new AbortController().signal })
    expect(result.isError).not.toBe(true)
    expect(result.structuredContent).toBeDefined()
    return result.structuredContent!
  }
  try {
    await fs.writeFile(config, JSON.stringify({
      database: path.join(dir, 'bridge.sqlite'),
      grants: { 'cherry-studio': ['smoke'], peer: ['smoke'] }
    }), { mode: 0o600 })
    const cherry = await connect('cherry-studio')
    const peer = await connect('peer')
    const message = await call(cherry, 'send_message', {
      project: 'smoke', recipient: 'peer', body: 'Cherry Studio message', key: 'cherry-send'
    })
    expect(await call(peer, 'inbox_list', { project: 'smoke' })).toMatchObject({
      messages: [expect.objectContaining({ id: message.id, sender: 'cherry-studio' })]
    })
    const reply = await call(peer, 'reply', { id: message.id, body: 'Cherry Studio reply', key: 'cherry-reply' })
    expect(await call(cherry, 'inbox_list', { project: 'smoke' })).toMatchObject({
      messages: [expect.objectContaining({ id: reply.id, conversation: message.conversation, body: 'Cherry Studio reply' })]
    })
  } finally {
    await Promise.allSettled(connections.map(connection => connection.close()))
    await fs.rm(dir, { recursive: true, force: true })
  }
}, 30_000)
