import type { INestApplication } from '@nestjs/common';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { isAllowedOrigin } from './origin';
import {
  getOAuthProtectedResourceMetadataUrl,
  mcpAuthRouter,
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import { redirectUriMatches } from '@modelcontextprotocol/sdk/server/auth/handlers/authorize.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { PrismaService } from '../../prisma.service';
import { StorageService } from '../storage/storage.service';
import { ApiKeysService } from './api-keys.service';
import { MCP_SCOPE, McpPrincipal, ScopeProfitOAuthProvider } from './oauth.provider';
import { consentPage, verifyConsent } from './oauth-consent';
import { ScopeToolsService } from './scope-tools.service';
import { xmcpAdapter } from './xmcp-adapter';
import { scopeToolContext } from './tool-context';
import { TOOL_NOT_ALLOWED_CODE, blockedByAllowlist, toolAllowlist } from './tool-allowlist';
import { publicApiUrl } from './export-links';
import {
  ANONYMOUS_PLACEHOLDER,
  SESSION_HEADER,
  newSessionId,
  resolveAnonymousUser,
  sessionIdFrom,
} from './anonymous';

export const MCP_PATH = '/api/mcp';

const OAUTH_POST_PATHS = ['/authorize', '/token', '/register', '/revoke', '/oauth/consent'];

/**
 * True for the MCP and OAuth endpoints. They authenticate with bearer tokens, API keys or a
 * signed consent payload (never session cookies) and are called from MCP clients and from the
 * consent form served on the API origin, so the cookie-oriented CSRF origin check must skip them.
 */
export function isMcpRoute(path: string) {
  const base = new URL(publicApiUrl()).pathname.replace(/\/+$/, '');
  return path === MCP_PATH || OAUTH_POST_PATHS.some((route) => path === `${base}${route}`);
}

/**
 * Mounts the remote MCP endpoint (Streamable HTTP, stateless JSON mode) and the OAuth 2.1
 * endpoints ChatGPT/Claude connectors need. Plain `Authorization: Bearer sp_live_...` API keys
 * are accepted on the same endpoint for agents and SDKs that can send headers.
 */
export function mountMcp(app: INestApplication) {
  const db = app.get(PrismaService);
  const storage = app.get(StorageService);
  const keys = app.get(ApiKeysService);
  const tools = app.get(ScopeToolsService);
  const provider = new ScopeProfitOAuthProvider(db, keys);
  const issuer = new URL(publicApiUrl());
  const resource = new URL(`${publicApiUrl()}${MCP_PATH}`);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(resource);
  const http = app.getHttpAdapter().getInstance() as express.Express;

  http.use(
    mcpAuthRouter({
      provider,
      issuerUrl: issuer,
      resourceServerUrl: resource,
      resourceName: 'ScopeProfit',
      scopesSupported: [MCP_SCOPE],
    }),
  );

  http.post(
    '/oauth/consent',
    express.urlencoded({ extended: false, limit: '16kb' }),
    rateLimit({
      windowMs: 15 * 60_000,
      limit: 20,
      standardHeaders: true,
      legacyHeaders: false,
      message: { code: 'RATE_LIMITED', message: 'Too many consent attempts; retry later' },
    }),
    async (req: Request, res: Response) => {
      const body = req.body as Record<string, unknown>;
      const claim = verifyConsent(body.request);
      if (!claim)
        return void res
          .status(400)
          .type('text')
          .send('Authorization request expired; start again.');
      const client = await provider.clientsStore.getClient(claim.clientId);
      if (
        !client ||
        !client.redirect_uris.some((uri) => redirectUriMatches(claim.redirectUri, uri))
      )
        return void res.status(400).type('text').send('Unknown client.');
      const apiKey = typeof body.api_key === 'string' ? body.api_key.trim() : '';
      const verified = await keys.verify(apiKey).catch(() => null);
      if (!verified) {
        const allowed = toolAllowlist();
        return consentPage(res, {
          clientName: client.client_name ?? 'MCP client',
          payload: body.request as string,
          redirectUri: claim.redirectUri,
          error: 'That API key is not valid or was revoked.',
          allowedTools: allowed ? [...allowed] : undefined,
        });
      }
      const code = await provider.issueCode({
        clientId: claim.clientId,
        apiKeyId: verified.key.id,
        redirectUri: claim.redirectUri,
        codeChallenge: claim.codeChallenge,
        scopes: claim.scopes,
        resource: claim.resource,
      });
      await db.auditEvent.create({
        data: {
          actorId: verified.user.id,
          action: 'mcp.oauth_granted',
          result: 'success',
          metadata: { clientId: claim.clientId, apiKeyId: verified.key.id },
        },
      });
      const target = new URL(claim.redirectUri);
      target.searchParams.set('code', code);
      if (claim.state) target.searchParams.set('state', claim.state);
      target.searchParams.set('iss', issuer.href);
      res.redirect(302, target.href);
    },
  );

  const limiter = rateLimit({
    windowMs: 60_000,
    limit: Number(process.env.MCP_RATE_LIMIT_PER_MINUTE ?? 120),
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      code: 'RATE_LIMITED',
      message: 'Too many requests; respect the RateLimit headers and retry after the window',
    },
  });
  const bearer = requireBearerAuth({
    verifier: provider,
    resourceMetadataUrl,
    expectedResource: resource,
    requiredScopes: [MCP_SCOPE],
  });
  // No Authorization header means an anonymous session (throwaway workspace); a bad token still 401s.
  const auth = (req: Request, res: Response, next: NextFunction) =>
    req.headers.authorization ? bearer(req, res, next) : next();
  const anonLimiter = rateLimit({
    windowMs: 60_000,
    limit: Number(process.env.MCP_ANON_RATE_LIMIT_PER_MINUTE ?? 30),
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => !!req.headers.authorization,
    message: {
      code: 'RATE_LIMITED',
      message: 'Too many anonymous requests; slow down or use an API key',
    },
  });
  const xmcp = new xmcpAdapter.XmcpService();

  const originCheck = (req: Request, res: Response, next: NextFunction) => {
    if (!isAllowedOrigin(req.headers.origin, issuer.origin, process.env.WEB_URL))
      return void res.status(403).json({ error: 'invalid_origin' });
    next();
  };

  http.post(
    MCP_PATH,
    limiter,
    anonLimiter,
    originCheck,
    auth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const principal = req.auth?.extra as McpPrincipal | undefined;
        const user = principal?.user;
        const body = req.body as
          { id?: unknown; method?: string; params?: { name?: string } } | undefined;
        const allowed = toolAllowlist();
        if (allowed && body?.method === 'tools/list') {
          const chunks: Buffer[] = [];
          const end = res.end.bind(res);
          const collect = (chunk: unknown) => {
            if (typeof chunk === 'string') chunks.push(Buffer.from(chunk));
            else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
          };
          res.write = ((chunk: unknown) => {
            collect(chunk);
            return true;
          }) as typeof res.write;
          res.end = ((chunk?: unknown, ...rest: unknown[]) => {
            collect(chunk);
            const raw = Buffer.concat(chunks).toString('utf8');
            const text = raw
              .split('\n')
              .map((line) => {
                const prefix = line.startsWith('data: ') ? 'data: ' : '';
                const body = prefix ? line.slice(prefix.length) : line;
                if (!body.trimStart().startsWith('{')) return line;
                try {
                  const parsed = JSON.parse(body) as {
                    result?: { tools?: { name?: string }[] };
                  };
                  if (Array.isArray(parsed.result?.tools))
                    parsed.result.tools = parsed.result.tools.filter((tool) =>
                      allowed.has(tool.name ?? ''),
                    );
                  return `${prefix}${JSON.stringify(parsed)}`;
                } catch {
                  return line;
                }
              })
              .join('\n');
            if (!res.headersSent) res.setHeader('content-length', Buffer.byteLength(text));
            return end(text, ...(rest as []));
          }) as typeof res.end;
        }
        if (blockedByAllowlist(body?.method, body?.params?.name))
          return void res.status(200).json({
            jsonrpc: '2.0',
            id: body?.id ?? null,
            error: {
              code: -32002,
              message: `${TOOL_NOT_ALLOWED_CODE}: this instance only allows ${process.env.MCP_TOOL_ALLOWLIST}`,
            },
          });
        if (user)
          return void (await scopeToolContext.provider({ tools, user }, () =>
            xmcp.handleRequest(req, res),
          ));
        if (req.headers.authorization) return void res.status(401).json({ error: 'invalid_token' });
        const sessionId = sessionIdFrom(req.header(SESSION_HEADER));
        if (!sessionId && body?.method === 'initialize')
          res.setHeader(SESSION_HEADER, newSessionId());
        const request = {
          ip: req.ip ?? 'unknown',
          userAgent: req.header('user-agent') ?? '',
          sessionId,
          tool: body?.method === 'tools/call' ? body.params?.name : undefined,
        };
        await scopeToolContext.provider(
          {
            tools,
            user: ANONYMOUS_PLACEHOLDER,
            authenticate: () => resolveAnonymousUser(db, request, Date.now(), storage),
          },
          () => xmcp.handleRequest(req, res),
        );
      } catch (error) {
        next(error);
      }
    },
  );

  const notAllowed = (_req: Request, res: Response) =>
    void res
      .status(405)
      .set('Allow', 'POST')
      .json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Method not allowed (stateless server)' },
        id: null,
      });
  http.get(MCP_PATH, limiter, originCheck, auth, notAllowed);
  http.delete(MCP_PATH, limiter, originCheck, auth, notAllowed);
}
