// Appended to the pinned Copilot stdioServer.test.ts by CI.
it("round trips a Bridge message over Copilot stdio", async () => {
  const cli = process.env.BRIDGE_CLI;
  if (!cli) throw new Error("BRIDGE_CLI is required");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bridge-obsidian-"));
  const config = path.join(dir, "bridge.json");
  const clients: StdioServer[] = [];
  async function connect(principal: string) {
    const server = new StdioServer({
      command: process.execPath, args: [cli!, "mcp", config, principal], cwd: dir, env: {},
    }, jest.fn());
    clients.push(server);
    await server.start();
    const list = await server.request("tools/list", {});
    expect(list.tools).toEqual(expect.arrayContaining(
      ["send_message", "inbox_list", "reply"].map(name => expect.objectContaining({ name }))
    ));
    return server;
  }
  async function call(client: StdioServer, name: string, args: object) {
    const result = await client.request("tools/call", { name, arguments: args });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toBeDefined();
    return result.structuredContent as Record<string, unknown>;
  }
  try {
    fs.writeFileSync(config, JSON.stringify({
      database: "bridge.sqlite", grants: { obsidian: ["smoke"], peer: ["smoke"] },
    }), { mode: 0o600 });
    const obsidian = await connect("obsidian");
    const peer = await connect("peer");
    const sent = await call(obsidian, "send_message", {
      project: "smoke", recipient: "peer", body: "Obsidian message", key: "send",
    });
    expect(await call(peer, "inbox_list", { project: "smoke" })).toMatchObject({
      messages: [expect.objectContaining({ id: sent.id, sender: "obsidian" })],
    });
    const reply = await call(peer, "reply", { id: sent.id, body: "Obsidian reply", key: "reply" });
    expect(await call(obsidian, "inbox_list", { project: "smoke" })).toMatchObject({
      messages: [expect.objectContaining({ id: reply.id, conversation: sent.conversation, body: "Obsidian reply" })],
    });
  } finally {
    await Promise.allSettled(clients.map(client => client.stop()));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
