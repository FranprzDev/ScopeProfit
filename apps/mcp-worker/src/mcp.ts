/**
 * POST /api/mcp: Streamable HTTP MCP endpoint (stateless JSON mode, like the Nest API).
 * Auth mirrors mcp-http.ts: Bearer OAuth access tokens or raw sp_live_ API keys, verified by
 * the shared ScopeProfitOAuthProvider. Each tool from apps/api's xmcp tool directory is
 * registered on an McpServer and runs inside the same scopeToolContext the API provides.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { scopeToolContext } from '../../api/src/modules/mcp/tool-context';
import { MCP_SCOPE, type McpPrincipal } from '../../api/src/modules/mcp/oauth.provider';
import { publicApiUrl } from '../../api/src/modules/mcp/export-links';
import { TOOLS } from './registry';
import { mcpRateLimiter, anonRateLimiter } from './rate-limit';
import {
  ANONYMOUS_PLACEHOLDER,
  SESSION_HEADER,
  newSessionId,
  resolveAnonymousUser,
  sessionIdFrom,
} from '../../api/src/modules/mcp/anonymous';
import { recordUsage, type WaitUntil } from './usage';
import { isAllowedOrigin } from '../../api/src/modules/mcp/origin';
import {
  TOOL_NOT_ALLOWED_CODE,
  blockedByAllowlist,
  toolAllowlist,
} from '../../api/src/modules/mcp/tool-allowlist';
import type { Container } from './container';

function buildServer(): McpServer {
  const server = new McpServer(
    { name: 'scopeprofit', version: '1.0.0' },
    { instructions: 'ScopeProfit scope-management tools for professionals.' },
  );
  const allowed = toolAllowlist();
  for (const tool of TOOLS) {
    if (allowed && !allowed.has(tool.metadata.name)) continue;
    server.registerTool(
      tool.metadata.name,
      {
        description: tool.metadata.description,
        inputSchema: tool.schema as never,
        annotations: tool.metadata.annotations as never,
      },
      tool.handler as never,
    );
  }
  return server;
}

const unauthorized = (resourceMetadataUrl: string, message = 'invalid_token') =>
  new Response(JSON.stringify({ error: message }), {
    status: 401,
    headers: {
      'content-type': 'application/json',
      'www-authenticate': `Bearer resource_metadata="${resourceMetadataUrl}", scope="${MCP_SCOPE}"`,
    },
  });

interface Peeked {
  id?: string | number;
  method?: string;
  params?: { name?: string; clientInfo?: { name?: string } };
}

export async function handleMcp(
  request: Request,
  container: Container,
  ctx: WaitUntil,
): Promise<Response> {
  const issuer = publicApiUrl();
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(new URL('/api/mcp', issuer));

  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  const rate = mcpRateLimiter().check(ip);
  if (!rate.allowed) {
    recordUsage(container, ctx, request, { ok: false });
    return new Response(
      JSON.stringify({
        code: 'RATE_LIMITED',
        message: 'Too many requests; respect the RateLimit headers and retry after the window',
      }),
      {
        status: 429,
        headers: {
          'content-type': 'application/json',
          'retry-after': String(rate.retryAfterSeconds),
          'ratelimit-limit': String(rate.limit),
          'ratelimit-remaining': '0',
          'ratelimit-reset': String(rate.retryAfterSeconds),
        },
      },
    );
  }

  const origin = request.headers.get('origin');
  const webUrl = process.env.WEB_URL;
  if (!isAllowedOrigin(origin, new URL(issuer).origin, webUrl)) {
    recordUsage(container, ctx, request, { ok: false });
    return new Response(JSON.stringify({ error: 'invalid_origin' }), {
      status: 403,
      headers: { 'content-type': 'application/json' },
    });
  }

  // Peek at the JSON-RPC envelope for usage labels; the transport re-reads the clone.
  const peeked = (await request
    .clone()
    .json()
    .catch(() => null)) as Peeked | null;
  const label =
    peeked?.method === 'tools/call' ? `tools/call ${peeked.params?.name ?? '?'}` : peeked?.method;
  const details = () => ({
    method: peeked?.method,
    tool: peeked?.method === 'tools/call' ? peeked.params?.name : undefined,
    clientName: peeked?.method === 'initialize' ? peeked?.params?.clientInfo?.name : undefined,
  });

  const header = request.headers.get('authorization') ?? '';
  const match = /^Bearer (.+)$/.exec(header);
  let principal: McpPrincipal | undefined;
  if (header) {
    // A presented credential must be valid; only a missing one means an anonymous session.
    try {
      const info = match ? await container.provider.verifyAccessToken(match[1]) : undefined;
      principal = info?.extra as McpPrincipal | undefined;
    } catch {
      principal = undefined;
    }
    if (!principal?.user) {
      recordUsage(container, ctx, request, { ...details(), ok: false });
      return unauthorized(resourceMetadataUrl);
    }
  } else {
    const anon = anonRateLimiter().check(ip);
    if (!anon.allowed) {
      return new Response(
        JSON.stringify({
          code: 'RATE_LIMITED',
          message: 'Too many anonymous requests; slow down or use an API key',
        }),
        {
          status: 429,
          headers: {
            'content-type': 'application/json',
            'retry-after': String(anon.retryAfterSeconds),
          },
        },
      );
    }
  }

  if (request.method !== 'POST') {
    recordUsage(container, ctx, request, {
      ...details(),
      apiKeyId: principal?.apiKeyId,
      userEmail: principal?.user.email,
      ok: false,
    });
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed (stateless server)' },
        id: null,
      }),
      { status: 405, headers: { 'content-type': 'application/json', allow: 'POST' } },
    );
  }

  if (
    blockedByAllowlist(
      peeked?.method,
      peeked?.method === 'tools/call' ? peeked.params?.name : undefined,
    )
  )
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: peeked?.id ?? 0,
        error: {
          code: -32002,
          message: `${TOOL_NOT_ALLOWED_CODE}: this instance only allows ${process.env.MCP_TOOL_ALLOWLIST}`,
        },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined, // stateless JSON mode
    enableJsonResponse: true,
  });
  const server = buildServer();
  await server.connect(transport);
  try {
    const sessionId = sessionIdFrom(request.headers.get(SESSION_HEADER));
    const anonymous = {
      ip,
      userAgent: request.headers.get('user-agent') ?? '',
      sessionId,
      tool: peeked?.method === 'tools/call' ? peeked.params?.name : undefined,
    };
    const context = principal
      ? { tools: container.tools, user: principal.user }
      : {
          tools: container.tools,
          user: ANONYMOUS_PLACEHOLDER,
          authenticate: () =>
            resolveAnonymousUser(container.db, anonymous, Date.now(), container.storage),
        };
    const response = (await scopeToolContext.provider(context, () =>
      transport.handleRequest(request),
    )) as Response;
    recordUsage(container, ctx, request, {
      ...details(),
      apiKeyId: principal?.apiKeyId,
      userEmail: principal?.user.email,
      ok: response.ok,
    });
    if (!principal && !sessionId && peeked?.method === 'initialize') {
      const headers = new Headers(response.headers);
      headers.set(SESSION_HEADER, newSessionId());
      return new Response(response.body, { status: response.status, headers });
    }
    return response;
  } catch (error) {
    // Uncaught failures otherwise surface only as Cloudflare 1101s with no context in tail logs.
    console.error(
      `scopeprofit-mcp: request failed${label ? ` (${label})` : ''}: ${
        error instanceof Error ? (error.stack ?? error.message) : String(error)
      }`,
    );
    throw error;
  } finally {
    await transport.close().catch(() => undefined);
  }
}
