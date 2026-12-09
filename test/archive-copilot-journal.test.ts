import assert from 'node:assert/strict'
import test from 'node:test'
import {readCopilotJournal} from '../src/archive/copilot-journal.ts'

const session = 'session-a'
const workspace = '/workspace/project'
const event = (id: string, type: string, data: unknown, extra = {}) =>
  ({id, type, data, timestamp: '2026-12-08T00:00:00Z', parentId: null, ...extra})
const start = event('start', 'session.start', {sessionId: session, context: {cwd: workspace}})
const link = (previousFile: string) => event('link', 'session.journal_link',
  {previousFile, sessionId: session, version: 1})
const encode = (events: unknown[]) => Buffer.from(events.map(row => JSON.stringify(row)).join('\n'))

test('Copilot linked journals exclude checkpoints and retain selectively withdrawn raw history', async () => {
  const journals = new Map([
    ['events.1.jsonl', encode([start,
      event('user', 'user.message', {content: 'question'}),
      event('removed', 'assistant.message', {content: 'withdrawn', messageId: 'reply'}),
      event('agent', 'assistant.message', {content: 'kept subagent', messageId: 'child'}, {agentId: 'child'})])],
    ['events.jsonl', encode([link('events.1.jsonl'), {...start, checkpoint: true},
      event('rewind', 'session.snapshot_rewind', {upToEventId: 'removed', eventsRemoved: 1, eventIds: ['removed']}),
      event('later', 'assistant.message', {content: 'replacement', messageId: 'later'})])],
  ])
  const result = await readCopilotJournal(session, workspace, async name => journals.get(name))
  assert.deepEqual(result.events.map(row => [row.event.id, row.active]),
    [['start', true], ['user', true], ['removed', false], ['agent', true], ['rewind', true], ['later', true]])
  assert.equal(result.missingHistory, false)
  assert.deepEqual(result.physical.map(row => row.event.id),
    ['start', 'user', 'removed', 'agent', 'link', 'start', 'rewind', 'later'])
})

test('Copilot suffix rewind preserves raw records and marks the removed suffix inactive', async () => {
  const result = await readCopilotJournal(session, workspace, async () => encode([start,
    event('u', 'user.message', {content: 'question'}),
    event('a', 'assistant.message', {content: 'answer'}),
    event('r', 'session.snapshot_rewind', {upToEventId: 'u', eventsRemoved: 2})]))
  assert.deepEqual(result.events.map(row => row.active), [true, false, false, true])
})

test('Copilot validates workspace before exposing records', async () => {
  await assert.rejects(readCopilotJournal(session, workspace + '-other', async () => encode([start])), /workspace/)
  await assert.rejects(readCopilotJournal('another-session', workspace, async () => encode([start])), /session/)
})

test('Copilot rejects unsafe, cyclic and conflicting journal chains', async () => {
  const readNames: string[] = []
  await assert.rejects(readCopilotJournal(session, workspace, async name => {
    readNames.push(name)
    return encode([link('../other/events.jsonl'), {...start, checkpoint: true}])
  }), /link/)
  assert.deepEqual(readNames, ['events.jsonl'])
  await assert.rejects(readCopilotJournal(session, workspace, async () =>
    encode([link('events.1.jsonl'), {...start, checkpoint: true}])), /cycle/)
  await assert.rejects(readCopilotJournal(session, workspace, async () => encode([start,
    event('same', 'user.message', {content: 'first'}),
    event('same', 'user.message', {content: 'changed'})])), /conflicting/)
})

test('Copilot reports deleted predecessor history and propagates storage errors', async () => {
  const result = await readCopilotJournal(session, workspace, async name => name === 'events.jsonl'
    ? encode([link('events.2.jsonl'), {...start, checkpoint: true}, event('new', 'user.message', {content: 'recent'})])
    : undefined)
  assert.equal(result.missingHistory, true)
  assert.deepEqual(result.events.map(row => row.event.id), ['new'])
  await assert.rejects(readCopilotJournal(session, workspace, async () => {throw new Error('disk failed')}), /disk failed/)
})
