import type { ArchiveConversation } from './store.ts'

export interface ConversationPage {
  conversations: ArchiveConversation[]
  errors: { file: string; code: 'invalid_source' | 'source_limit_exceeded' }[]
  total: number
  nextCursor: string | null
}
export function conversationOffset(binding: string, cursor?: string): number {
  if (cursor === undefined) return 0
  try {
    if (cursor.length > 2048) throw new Error()
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (value.binding !== binding || !Number.isSafeInteger(value.offset) || value.offset < 0) throw new Error()
    return value.offset
  } catch { throw new Error('invalid or stale export cursor') }
}
export function conversationCursor(binding: string, offset: number): string {
  return Buffer.from(JSON.stringify({ binding, offset })).toString('base64url')
}
