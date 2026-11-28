import { createHash } from 'node:crypto'

export function planMagpieRegistrations(
  mappings: readonly string[],
  grants: Readonly<Record<string, readonly string[]>>,
  node: string,
  cli: string,
  config: string,
) {
  if (!mappings.length) throw new Error('at least one agent=principal mapping is required')
  const agents = new Set<string>()
  const identities = new Set<string>()
  return mappings.map(mapping => {
    const match = /^([a-zA-Z0-9][a-zA-Z0-9_.:#-]{0,127})=([^=]+)$/.exec(mapping)
    if (!match) throw new Error('invalid agent=principal mapping')
    const [, agent, principal] = match
    if (['all', 'none'].includes(agent.toLowerCase())) throw new Error('use a single Magpie agent ID')
    const plainName = /^[a-z0-9][a-z0-9_-]{0,23}$/.test(agent) && !/^[a-f0-9]{24}$/.test(agent)
    const name = plainName
      ? `bridge-${agent}`
      : `bridge-${createHash('sha256').update(agent).digest('hex').slice(0, 24)}`
    if (!Object.hasOwn(grants, principal)) throw new Error('unknown configured identity')
    const agentKey = /^[a-zA-Z0-9_-]+$/.test(agent) ? agent.toLowerCase() : agent
    if (agents.has(agentKey) || identities.has(principal)) throw new Error('duplicate agent or principal mapping')
    agents.add(agentKey)
    identities.add(principal)
    return {
      agent,
      principal,
      argv: [
        'magpie', 'library', 'mcp', 'add', name,
        `agents=${agent}`, '--local', '--', node, cli, 'mcp', config, principal,
      ],
    }
  })
}
