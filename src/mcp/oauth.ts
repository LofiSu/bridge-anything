import { z } from 'zod'

interface OAuthConfig {
  issuer: string
  resource: string
  introspectionUrl: string
  clientId: string
  clientSecret: string
  principalBySubject: ReadonlyMap<string, string>
}

const scope = 'bridge:access'
const tokenSchema = z.object({
  active: z.literal(true),
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  sub: z.string(),
  exp: z.number().int(),
  nbf: z.number().int().optional(),
  scope: z.string(),
})

function httpsUrl(value: string): URL {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search) {
    throw new Error('OAuth URLs must be HTTPS URLs without credentials, queries or fragments')
  }
  return url
}

export function createOAuthResource(
  config: OAuthConfig,
  request: typeof fetch = fetch,
  clock = () => Math.floor(Date.now() / 1000),
) {
  const resource = httpsUrl(config.resource)
  httpsUrl(config.issuer)
  const introspectionUrl = httpsUrl(config.introspectionUrl)
  if (resource.pathname !== '/mcp') throw new Error('OAuth resource URL must end in /mcp')
  const metadataUrl = new URL('/.well-known/oauth-protected-resource/mcp', resource)
  return {
    metadataUrl: metadataUrl.href,
    metadataPath: metadataUrl.pathname,
    origin: resource.origin,
    metadata: {
      resource: config.resource,
      authorization_servers: [config.issuer],
      scopes_supported: [scope],
      bearer_methods_supported: ['header'],
    },
    async resolve(token: string): Promise<string | undefined> {
      if (!token || token.length > 8192) return
      const params = new URLSearchParams({
        token, token_type_hint: 'access_token',
        client_id: config.clientId, client_secret: config.clientSecret,
      })
      try {
        const response = await request(introspectionUrl, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: params.toString(),
        })
        if (!response.ok) return
        const result = tokenSchema.safeParse(await response.json())
        if (!result.success) return
        const claims = result.data
        const now = clock()
        if (claims.iss !== config.issuer || ![claims.aud].flat().includes(config.resource) ||
            claims.exp <= now || (claims.nbf ?? 0) > now ||
            !claims.scope.split(/\s+/).includes(scope)) return
        return config.principalBySubject.get(claims.sub)
      } catch {
        return undefined
      }
    },
  }
}

export type OAuthResource = ReturnType<typeof createOAuthResource>
