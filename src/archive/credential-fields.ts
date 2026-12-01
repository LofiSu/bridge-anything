export function isCredentialField(key: string): boolean {
  const normalized = key.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[.\-]/g, '_')
  return /(?:authorization|cookie|password|secret|api[_-]?key|credential)|^(?:(?:access|refresh|auth|bearer|session|id)[_-]?)?token$|^sso(?:[_-]?rw)?$/i.test(normalized) || /^(?:api_token|oauth_token|private_key|agent_key)$/i.test(normalized)
}

export function clean(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(clean)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, isCredentialField(key) ? '[REDACTED]' : clean(entry)]))
  return value
}
