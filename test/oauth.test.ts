import assert from 'node:assert/strict'
import test from 'node:test'
import { createOAuthResource } from '../src/mcp/oauth.ts'

test('OAuth validates audience, issuer, expiry, scope and maps the verified subject', async () => {
  const issuer = 'https://id.example'
  const resource = 'https://bridge.example/mcp'
  const baseline = { active: true, iss: issuer, aud: [resource], scope: 'bridge:access', sub: 'alice-id', exp: 2000 }
  let response: Record<string, unknown> = baseline
  const oauth = createOAuthResource({
    issuer, resource, introspectionUrl: issuer + '/introspect',
    clientId: 'bridge-introspector', clientSecret: 'fixture-secret',
    principalBySubject: new Map([['alice-id', 'alice']]),
  }, async (url, request) => {
    assert.equal(String(url), issuer + '/introspect')
    assert.equal(new URLSearchParams(String(request?.body)).get('token'), 'fixture-token')
    return Response.json(response)
  }, () => 1000)

  assert.equal(await oauth.resolve('fixture-token'), 'alice')
  for (const change of [
    { active: false }, { aud: ['https://elsewhere.example/mcp'] }, { exp: 1000 },
    { iss: 'https://other.example' }, { sub: 'unknown' }, { scope: 'unrelated' },
  ]) {
    response = { ...baseline, ...change }
    assert.equal(await oauth.resolve('fixture-token'), undefined)
  }
  assert.equal(oauth.metadataUrl, 'https://bridge.example/.well-known/oauth-protected-resource/mcp')
})
