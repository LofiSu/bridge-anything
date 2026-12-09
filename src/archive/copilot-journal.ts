import {isAbsolute, resolve} from 'node:path'

export type CopilotEvent = {
  id: string
  type: string
  timestamp: string
  parentId: string | null
  data: Record<string, unknown>
  agentId?: string
  checkpoint?: boolean
  [key: string]: unknown
}
export type CopilotJournalRecord = {
  event: CopilotEvent
  raw: string
  file: string
  line: number
  active: boolean
}

const maxSegmentBytes = 32 * 1024 * 1024
const maxTotalBytes = 128 * 1024 * 1024
const maxEvents = 20000
const identifier = /^[A-Za-z0-9_-]{1,256}$/

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid Copilot event object')
  return value as Record<string, unknown>
}

function parseEvent(line: string): CopilotEvent {
  const row = object(JSON.parse(line))
  if (typeof row.id !== 'string' || !identifier.test(row.id) ||
      typeof row.type !== 'string' || !/^[a-z][a-z0-9_.]{0,127}$/.test(row.type) ||
      typeof row.timestamp !== 'string' || !Number.isFinite(Date.parse(row.timestamp)) ||
      row.timestamp.length > 128 ||
      row.parentId !== null && (typeof row.parentId !== 'string' || !identifier.test(row.parentId)) ||
      row.checkpoint !== undefined && typeof row.checkpoint !== 'boolean' ||
      row.agentId !== undefined && (typeof row.agentId !== 'string' || !identifier.test(row.agentId))) {
    throw new Error('invalid Copilot event envelope')
  }
  object(row.data)
  return row as CopilotEvent
}

// The caller supplies stable, bounded reads from an explicitly authorized
// session directory. This module never resolves paths or opens source files.
export async function readCopilotJournal(session: string, workspace: string,
  read: (name: string) => Promise<Buffer | undefined>, signal?: AbortSignal) {
  if (!identifier.test(session)) throw new Error('invalid Copilot session')
  if (!isAbsolute(workspace) || workspace.includes('\0')) throw new Error('invalid Copilot workspace')
  const segments: CopilotJournalRecord[][] = []
  const physicalSegments: CopilotJournalRecord[][] = []
  const visited = new Set<string>()
  let file: string | undefined = 'events.jsonl'
  let totalBytes = 0
  let totalEvents = 0
  let missingHistory = false
  let bound = false
  while (file !== undefined) {
    signal?.throwIfAborted()
    if (visited.has(file)) throw new Error('Copilot journal cycle')
    if (visited.size >= 64) throw new Error('Copilot segment limit')
    visited.add(file)
    const data = await read(file)
    if (data === undefined) {
      if (file === 'events.jsonl') throw new Error('Copilot head unavailable')
      missingHistory = true
      break
    }
    totalBytes += data.length
    if (data.length > maxSegmentBytes || totalBytes > maxTotalBytes) throw new Error('Copilot journal byte limit')
    const lines = new TextDecoder('utf-8', {fatal: true}).decode(data).split('\n', maxEvents + 2)
    if (lines.length > maxEvents + 1) throw new Error('Copilot event limit')
    const records: CopilotJournalRecord[] = []
    const physicalRecords: CopilotJournalRecord[] = []
    let previous: string | undefined
    let physical = 0
    for (const [index, line] of lines.entries()) {
      signal?.throwIfAborted()
      if (!line.trim()) continue
      if (++totalEvents > maxEvents) throw new Error('Copilot event limit')
      const event = parseEvent(line)
      const record = {event, raw: line, file, line: index + 1, active: true}
      physicalRecords.push(record)
      if (event.type === 'session.journal_link') {
        if (physical !== 0 || event.checkpoint || event.data.sessionId !== session ||
            event.data.version !== 1 || typeof event.data.previousFile !== 'string' ||
            !/^events\.[1-9][0-9]{0,15}\.jsonl$/.test(event.data.previousFile)) {
          throw new Error('invalid Copilot journal link')
        }
        previous = event.data.previousFile
      } else if (event.type === 'session.start') {
        if (event.data.sessionId !== session) throw new Error('Copilot session mismatch')
        const context = object(event.data.context)
        if (typeof context.cwd !== 'string' || !isAbsolute(context.cwd) ||
            context.cwd.includes('\0') || resolve(context.cwd) !== resolve(workspace)) {
          throw new Error('Copilot workspace mismatch')
        }
        bound = true
      }
      if (!event.checkpoint && event.type !== 'session.journal_link') {
        records.push(record)
      }
      physical++
    }
    segments.unshift(records)
    physicalSegments.unshift(physicalRecords)
    file = previous
  }
  if (!bound) throw new Error('unbound Copilot workspace')

  const events: CopilotJournalRecord[] = []
  const identities = new Map<string, string>()
  for (const record of segments.flat()) {
    const {event} = record
    const serialized = JSON.stringify(event)
    const prior = identities.get(event.id)
    if (prior !== undefined) {
      if (prior !== serialized) throw new Error('conflicting Copilot event identity')
      continue
    }
    identities.set(event.id, serialized)
    if (event.type === 'session.snapshot_rewind') {
      const {upToEventId, eventIds, eventsRemoved} = event.data
      if (typeof upToEventId !== 'string' || !identifier.test(upToEventId) ||
          typeof eventsRemoved !== 'number' || !Number.isSafeInteger(eventsRemoved) || eventsRemoved < 0 ||
          eventIds !== undefined && (!Array.isArray(eventIds) || eventIds.length > maxEvents ||
            eventIds.some(id => typeof id !== 'string' || !identifier.test(id)))) {
        throw new Error('invalid Copilot rewind')
      }
      if (Array.isArray(eventIds)) {
        const removed = new Set(eventIds)
        for (const prior of events) if (removed.has(prior.event.id)) prior.active = false
        if (eventIds.some(id => !identities.has(id))) missingHistory = true
      } else {
        const first = events.findIndex(prior => prior.event.id === upToEventId)
        if (first < 0) missingHistory = true
        else for (let index = first; index < events.length; index++) events[index]!.active = false
      }
    }
    events.push(record)
  }
  return {events, physical: physicalSegments.flat(), missingHistory}
}
