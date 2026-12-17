import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LiteRequest, LiteResponse, parseBody, runHandler } from '../src/express-lite';
import { clientRegistrationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/register.js';
import { metadataHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/metadata.js';
import { revocationHandler } from '@modelcontextprotocol/sdk/server/auth/handlers/revoke.js';

async function run(handler: unknown, url: string, init: RequestInit): Promise<Response> {
  const raw = new Request(url, init);
  const req = new LiteRequest(raw, new URL(raw.url));
  req.url = '/';
  req.body = await parseBody(raw);
  return runHandler(handler as never, req, new LiteResponse());
}

test('DCR: POST /register returns 201 with client_id through the adapter', async () => {
  const clients: unknown[] = [];
  const store = {
    async registerClient(client: unknown) {
      clients.push(client);
      return client;
    },
    async getClient() {
      return undefined;
    },
  };
  const res = await run(
    clientRegistrationHandler({ clientsStore: store as never, rateLimit: false }),
    'https://x.test/register',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'claude-web',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'none',
      }),
    },
  );
  assert.equal(res.status, 201);
  const body = (await res.json()) as { client_id?: string; client_name?: string };
  assert.ok(body.client_id, 'client_id present');
  assert.equal(body.client_name, 'claude-web');
  assert.equal(clients.length, 1);
});

test('DCR: register whose clientsStore settles after a macrotask still responds (prod race)', async () => {
  const store = {
    async registerClient(client: unknown) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return client;
    },
    async getClient() {
      return undefined;
    },
  };
  const res = await run(
    clientRegistrationHandler({ clientsStore: store as never, rateLimit: false }),
    'https://x.test/register',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'slow-store',
        redirect_uris: ['https://claude.ai/api/mcp/auth_callback'],
        token_endpoint_auth_method: 'none',
      }),
    },
  );
  assert.equal(res.status, 201);
  const body = (await res.json()) as { client_id?: string };
  assert.ok(body.client_id, 'client_id present');
});

test('metadata: well-known endpoints return the JSON document through the adapter', async () => {
  const res = await run(
    metadataHandler({
      issuer: 'https://x.test/',
      authorization_endpoint: 'https://x.test/authorize',
      token_endpoint: 'https://x.test/token',
      response_types_supported: ['code'],
    } as never),
    'https://x.test/.well-known/oauth-authorization-server',
    { method: 'GET' },
  );
  assert.equal(res.status, 200);
  const body = (await res.json()) as { issuer?: string };
  assert.equal(body.issuer, 'https://x.test/');
});

test('revoke: POST /revoke reaches the provider through the adapter', async () => {
  let revoked = '';
  const provider = {
    clientsStore: {
      async getClient(clientId: string) {
        return clientId === 'pub-1'
          ? {
              client_id: 'pub-1',
              redirect_uris: ['https://claude.ai/cb'],
              token_endpoint_auth_method: 'none',
            }
          : undefined;
      },
    },
    async revokeToken(_client: unknown, request: { token: string }) {
      revoked = request.token;
    },
  };
  const res = await run(
    revocationHandler({ provider: provider as never, rateLimit: false }),
    'https://x.test/revoke',
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'token=tok-123&client_id=pub-1',
    },
  );
  assert.equal(res.status, 200);
  assert.equal(revoked, 'tok-123');
});

test('the Worker serves protected-resource discovery at the MCP path and the original URL', async () => {
  const { oauthApp } = await import('../src/oauth');
  const origin = 'https://scopeprofit.test';
  const app = oauthApp();
  const env = {
    PUBLIC_API_URL: origin,
    DATABASE_URL: '',
    ENCRYPTION_KEY: '',
  };
  for (const path of [
    '/.well-known/oauth-protected-resource/api/mcp',
    '/.well-known/oauth-protected-resource',
  ]) {
    const response = await app.request(`${origin}${path}`, {}, env);
    assert.equal(response.status, 200, path);
    const metadata = (await response.json()) as {
      resource: string;
      authorization_servers: string[];
    };
    assert.equal(metadata.resource, `${origin}/api/mcp`);
    assert.deepEqual(metadata.authorization_servers, [`${origin}/`]);
  }
});
