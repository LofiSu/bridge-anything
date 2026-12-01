// Shared pure native configuration policy; transcript strings are outside this boundary.
function configurationName(key: string): string {
  return key.trim().replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[.\-]/g, '_').toLowerCase()
}
function sensitiveConfigurationKey(key: string, value: unknown): boolean {
  const name = configurationName(key)
  if (/^token_(count|limit)$/.test(name) && typeof value === 'number' && Number.isFinite(value) && value >= 0) return false
  if (name === 'token_usage' && value && typeof value === 'object' && !Array.isArray(value)) return false
  if (['access_token','refresh_token','agent_key','api_key','apikey','api_token','auth_token','authorization','bearer_token','client_secret','credential','credentials','id_token','oauth_token','private_key','secret_key','session_token','password','secret','token','tokens'].includes(name) || /_(?:api_key|api_token|access_token|auth_token|refresh_token|bearer_token|client_secret|id_token|oauth_token|private_key|session_token|secret_key|password|secret|token|key)$/.test(name)) return true
  if (['env', 'headers', 'extra_headers', 'docker_env', 'docker_extra_args', 'terminal_docker_env', 'terminal_docker_extra_args'].includes(name)) return true
  return /authorization|cookie|password|secret|api_?key|credential|endpoint|base_?url|(^|_)(access|refresh|auth|bearer|session|id)_?token(?:_|$)|^auth(?:_|$)|^token(?:_|$)|^sso(?:_|$)/.test(name)
}
export function configuration(value: unknown, usage = false): unknown {
  if (Array.isArray(value)) return value.map(item => configuration(item, usage))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    sensitiveConfigurationKey(key, item) ? '[REDACTED]' : configuration(item, usage || configurationName(key) === 'token_usage'),
  ]))
  // Usage structures contain counters, never opaque credential-bearing strings.
  if (usage && !(typeof value === 'number' && Number.isFinite(value) && value >= 0)) return '[REDACTED]'
  return value
}
