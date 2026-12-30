process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY || Buffer.alloc(32, 7).toString('base64');
const runId = Date.now();
const ownerEmail = `mcp-owner-${runId}@scopeprofit.test`;
process.env.PUBLIC_API_URL = process.env.PUBLIC_API_URL || 'https://api.scopeprofit.test';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, Server } from 'node:http';
import { createHmac } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import express from 'express';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { xmcpAdapter } from '../src/modules/mcp/xmcp-adapter';
import { scopeToolContext } from '../src/modules/mcp/tool-context';
import { Prisma, ProjectStatus } from '@prisma/client';
import type { User } from '@prisma/client';
import { HttpException } from '@nestjs/common';

const storageRoot = mkdtemp(join(tmpdir(), 'scopeprofit-mcp-'));

import { PrismaService } from '../src/prisma.service';
import { AuthService } from '../src/modules/auth/auth.service';
import { ProjectsService } from '../src/modules/projects/projects.service';
import { DocumentsService } from '../src/modules/documents/documents.service';
import { AgentService } from '../src/modules/agent/agent.service';
import { StorageService } from '../src/modules/storage/storage.service';
import { ChangeRequestsService } from '../src/modules/projects/change-requests.service';
import { RateCardsService } from '../src/modules/pricing/rate-cards.service';
import { QuotesService } from '../src/modules/pricing/quotes.service';
import { ApiKeysService } from '../src/modules/mcp/api-keys.service';
import { ScopeToolsService } from '../src/modules/mcp/scope-tools.service';
import {
  exportUrl,
  verifyExportToken,
  verifyExportTokenDetailed,
} from '../src/modules/mcp/export-links';
import { fetchImage, isPublicAddress } from '../src/modules/mcp/image-fetch';
import { signConsent, verifyConsent } from '../src/modules/mcp/oauth-consent';
import { isMcpRoute } from '../src/modules/mcp/mcp-http';
import {
  ANON_TTL_MS,
  ANON_MAX_PROJECTS,
  anonymousEmail,
  purgeExpiredAnonymous,
  resolveAnonymousUser,
  sessionIdFrom,
} from '../src/modules/mcp/anonymous';
import { ScopeProfitOAuthProvider } from '../src/modules/mcp/oauth.provider';

const skip = !process.env.DATABASE_URL;
const dbOnly = { skip: skip ? 'DATABASE_URL not set' : false };

let db: PrismaService;
let keys: ApiKeysService;
let documents: DocumentsService;
let tools: ScopeToolsService;
let owner: User;
let client: Client;
let imageServer: Server;
let mcpServer: Server;
let imageBase: string;

type ToolOutput = {
  isError?: boolean;
  structuredContent?: Record<string, unknown>;
  content: unknown;
};

async function call(name: string, args: Record<string, unknown>) {
  return (await client.callTool({ name, arguments: args })) as ToolOutput;
}
async function data<T = Record<string, unknown>>(name: string, args: Record<string, unknown>) {
  const result = await call(name, args);
  assert.ok(!result.isError, `${name} failed: ${JSON.stringify(result.content)}`);
  return result.structuredContent as T;
}
async function errorCode(name: string, args: Record<string, unknown>) {
  const result = await call(name, args);
  assert.equal(result.isError, true, `${name} should fail`);
  return (result.structuredContent as { error: { code: string } }).error.code;
}

const withMessage = (code: string, fragment: RegExp) => (error: unknown) => {
  const body = (error as { getResponse?: () => unknown }).getResponse?.() as
    { code?: string; message?: string } | undefined;
  assert.equal(body?.code, code, `expected ${code}`);
  assert.match(String(body?.message), fragment);
  return true;
};

const withCode = (code: string) => (error: unknown) =>
  error instanceof HttpException && (error.getResponse() as { code?: string }).code === code;

test('export token verification distinguishes expired from invalid links', () => {
  const good = exportUrl('6f7c1d1e-6c4f-4f39-9d1c-2d2a7a1d0c11', 1, 'pdf').url.split('/').pop()!;
  assert.equal(verifyExportTokenDetailed(good).status, 'ok');
  assert.equal(verifyExportTokenDetailed(`${good}x`).status, 'invalid');
  assert.equal(verifyExportTokenDetailed('garbage').status, 'invalid');
  const expired = verifyExportTokenDetailed(good.replace(/\.[A-Za-z0-9_-]+$/, ''));
  assert.equal(expired.status, 'invalid'); // unsigned payload
  const claim = verifyExportToken(good)!;
  const expiredPayload = Buffer.from(JSON.stringify({ ...claim, exp: Date.now() - 1000 })).toString(
    'base64url',
  );
  const sig = createHmac('sha256', Buffer.alloc(32, 7))
    .update(`document-export:${expiredPayload}`)
    .digest('base64url');
  assert.equal(verifyExportTokenDetailed(`${expiredPayload}.${sig}`).status, 'expired');
});

test('private and loopback addresses are never fetched as client images', async () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '169.254.169.254',
    '192.168.1.1',
    '::1',
    'fd00::1',
    '::ffff:127.0.0.1',
  ])
    assert.equal(isPublicAddress(address), false, address);
  assert.equal(isPublicAddress('8.8.8.8'), true);
  assert.equal(isPublicAddress('2606:4700:4700::1111'), true);
  await assert.rejects(fetchImage('http://127.0.0.1/a.png'), withCode('INVALID_IMAGE_URL'));
  await assert.rejects(fetchImage('https://127.0.0.1/a.png'), withCode('INVALID_IMAGE_URL'));
  await assert.rejects(fetchImage('https://[::1]/a.png'), withCode('INVALID_IMAGE_URL'));
  await assert.rejects(fetchImage('file:///etc/passwd'), withCode('INVALID_IMAGE_URL'));
});

test('export links and OAuth consent requests are signed and tamper-proof', () => {
  const link = exportUrl('6f7c1d1e-6c4f-4f39-9d1c-2d2a7a1d0c11', 3, 'pdf');
  assert.match(link.url, /^https:\/\/api\.scopeprofit\.test\/api\/exports\//);
  const raw = link.url.split('/').pop()!;
  assert.deepEqual(
    { ...verifyExportToken(raw), exp: 0 },
    {
      projectId: '6f7c1d1e-6c4f-4f39-9d1c-2d2a7a1d0c11',
      version: 3,
      format: 'pdf',
      exp: 0,
      artifact: 'document',
    },
  );
  const quoteLink = exportUrl('6f7c1d1e-6c4f-4f39-9d1c-2d2a7a1d0c11', 0, 'pdf', 'quote');
  assert.equal(verifyExportToken(quoteLink.url.split('/').pop()!)?.artifact, 'quote');
  // A legacy payload without artifact still verifies as a document link.
  const legacyPayload = Buffer.from(
    JSON.stringify({
      projectId: '6f7c1d1e-6c4f-4f39-9d1c-2d2a7a1d0c11',
      version: 3,
      format: 'pdf',
      exp: Date.now() + 60_000,
    }),
  ).toString('base64url');
  const legacySignature = createHmac('sha256', Buffer.alloc(32, 7))
    .update(`document-export:${legacyPayload}`)
    .digest('base64url');
  assert.equal(verifyExportToken(`${legacyPayload}.${legacySignature}`)?.artifact, 'document');
  const badArtifact = Buffer.from(
    JSON.stringify({
      projectId: '6f7c1d1e-6c4f-4f39-9d1c-2d2a7a1d0c11',
      version: 3,
      format: 'pdf',
      exp: Date.now() + 60_000,
      artifact: 'other',
    }),
  ).toString('base64url');
  const badSignature = createHmac('sha256', Buffer.alloc(32, 7))
    .update(`document-export:${badArtifact}`)
    .digest('base64url');
  assert.equal(verifyExportToken(`${badArtifact}.${badSignature}`), null);
  const [payload, signature] = raw.split('.');
  const forged = Buffer.from(
    JSON.stringify({ projectId: 'x', version: 1, format: 'pdf', exp: Date.now() + 1e6 }),
  ).toString('base64url');
  assert.equal(verifyExportToken(`${forged}.${signature}`), null);
  assert.ok(payload);

  const consent = signConsent({
    clientId: 'c1',
    redirectUri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    codeChallenge: 'abc',
    scopes: ['scope'],
    exp: Date.now() + 60_000,
  });
  assert.equal(verifyConsent(consent)?.clientId, 'c1');
  assert.equal(verifyConsent(`${consent}x`), null);
  assert.equal(
    verifyConsent(
      signConsent({ clientId: 'c1', redirectUri: 'x', codeChallenge: 'a', scopes: [], exp: 1 }),
    ),
    null,
  );
});

before(async () => {
  if (skip) return;
  process.env.STORAGE_ROOT = await storageRoot;
  db = new PrismaService();
  await db.$connect();
  const auth = new AuthService(db);
  const storage = new StorageService();
  documents = new DocumentsService(db, storage);
  const agent = new AgentService(db, documents, storage);
  const projects = new ProjectsService(db, auth);
  const changes = new ChangeRequestsService(db, auth);
  const rateCards = new RateCardsService(db, auth);
  const quotes = new QuotesService(db, auth, rateCards);
  keys = new ApiKeysService(db, auth);
  tools = new ScopeToolsService(db, auth, projects, documents, agent, storage, changes, quotes);
  owner = await auth.professionalUser(ownerEmail);

  const png = await sharp({
    create: { width: 8, height: 8, channels: 3, background: { r: 200, g: 30, b: 30 } },
  })
    .png()
    .toBuffer();
  imageServer = createServer((req, res) => {
    if (req.url === '/sketch.png') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png);
    } else if (req.url === '/redirect') {
      res.writeHead(302, { location: '/sketch.png' });
      res.end();
    } else {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html></html>');
    }
  });
  await new Promise<void>((resolve) => imageServer.listen(0, '127.0.0.1', resolve));
  imageBase = `http://127.0.0.1:${(imageServer.address() as AddressInfo).port}`;

  const http = express();
  const adapter = new xmcpAdapter.XmcpService();
  http.use(express.json());
  http.post('/api/mcp', (req, res) =>
    scopeToolContext.provider({ tools, user: owner }, () => adapter.handleRequest(req, res)),
  );
  mcpServer = http.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => mcpServer.once('listening', resolve));
  const address = mcpServer.address() as AddressInfo;
  client = new Client({ name: 'mcp-test', version: '1.0.0' });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${address.port}/api/mcp`)),
  );
});

after(async () => {
  if (skip) return;
  await client.close();
  imageServer.close();
  await new Promise<void>((resolve) => mcpServer.close(() => resolve()));
  await db.$disconnect();
  await rm(await storageRoot, { recursive: true, force: true });
});

test(
  'the server advertises every scope tool with a description and an object input schema',
  dbOnly,
  async () => {
    const { tools: listed } = await client.listTools();
    const names = listed.map((tool) => tool.name).sort();
    assert.deepEqual(names, [
      'add_client_input',
      'answer_question',
      'approve_scope',
      'archive_project',
      'create_project',
      'decide_quote',
      'export_document',
      'export_quote',
      'get_conversation',
      'get_input_image',
      'get_project',
      'get_quote',
      'get_scope_document',
      'get_tldr',
      'list_change_requests',
      'list_pending_questions',
      'list_projects',
      'log_change_request',
      'save_quote',
      'update_scope_section',
    ]);
    for (const tool of listed) {
      assert.ok((tool.description ?? '').length > 40, `${tool.name} needs a real description`);
      assert.equal(tool.inputSchema.type, 'object');
    }
    const readOnly = listed.filter((tool) => tool.annotations?.readOnlyHint).map((t) => t.name);
    assert.ok(readOnly.includes('get_tldr') && !readOnly.includes('approve_scope'));
    assert.match(client.getInstructions() ?? '', /template 7\.1/);
  },
);

test(
  'API keys are stored hashed, resolve to their professional and stop working once revoked',
  dbOnly,
  async () => {
    const created = await keys.create(owner, 'test');
    assert.match(created.key, /^sp_live_/);
    const stored = await db.apiKey.findUniqueOrThrow({ where: { id: created.id } });
    assert.notEqual(stored.keyHash, created.key);
    assert.equal((await keys.verify(created.key)).user.id, owner.id);
    await keys.revoke(created.id);
    await assert.rejects(keys.verify(created.key), withCode('INVALID_API_KEY'));
    await assert.rejects(keys.verify('sp_live_unknown'), withCode('INVALID_API_KEY'));
    const emailOnly = await db.user.create({
      data: { email: `client-${Date.now()}@scopeprofit.test` },
    });
    assert.equal(emailOnly.role, 'client');
    await assert.rejects(keys.create(emailOnly, 'not-provisioned'), withCode('FORBIDDEN'));
    const provisioned = await keys.createForEmail(
      `new-owner-${Date.now()}@scopeprofit.test`,
      'cli',
    );
    assert.equal((await keys.verify(provisioned.key)).user.role, 'professional');
    await assert.rejects(keys.createForEmail('invalid-email', 'cli'), withCode('INVALID_EMAIL'));
    const professional = (await keys.verify(provisioned.key)).user;
    await db.user.update({ where: { id: professional.id }, data: { role: 'client' } });
    await assert.rejects(keys.verify(provisioned.key), withCode('INVALID_API_KEY'));
  },
);

test('a full scoping flow runs end to end through MCP tools', dbOnly, async () => {
  process.env.MCP_ALLOW_HTTP_IMAGE_URLS = 'true';
  process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS = 'true';
  try {
    const created = await data<{ projectId: string }>('create_project', {
      name: 'Turnos para veterinaria',
      client_name: 'Veterinaria de ejemplo',
      client_email: 'cliente@example.com',
    });
    const projectId = created.projectId;

    const clientText =
      'Quiero que los clientes reserven turnos online y reciban un recordatorio por WhatsApp.';
    const added = await data<{ added: { messageId: string; kind: string }[]; agentStatus: string }>(
      'add_client_input',
      {
        project_id: projectId,
        text: clientText,
        image_urls: [`${imageBase}/redirect`],
      },
    );
    assert.equal(added.agentStatus, 'idle');
    assert.deepEqual(
      added.added.map((m) => m.kind),
      ['text', 'image'],
    );
    assert.equal(
      await errorCode('add_client_input', {
        project_id: projectId,
        image_urls: [`${imageBase}/page`],
      }),
      'INVALID_IMAGE',
    );
    assert.equal(await errorCode('add_client_input', { project_id: projectId }), 'EMPTY_INPUT');

    const conversation = await data<{ messages: { messageId: string; content: string }[] }>(
      'get_conversation',
      { project_id: projectId },
    );
    const source = conversation.messages.find((m) => m.content === clientText)!;
    assert.ok(source);

    let version: number = (
      await data<{ briefVersion: number }>('get_scope_document', { project_id: projectId })
    ).briefVersion;
    assert.equal(version, 0);

    assert.equal(
      await errorCode('update_scope_section', {
        project_id: projectId,
        expected_version: version,
        section: 'requirements',
        value: [
          {
            id: 'RF-01',
            description: 'Reserva online',
            type: 'functional',
            priority: 'must',
            source: 'una frase que el cliente nunca dijo',
            sourceMessageId: source.messageId,
            systemNote: '',
          },
        ],
      }),
      'INVALID_REQUIREMENT_SOURCE',
    );
    assert.equal(
      await errorCode('update_scope_section', {
        project_id: projectId,
        expected_version: version,
        section: 'estimates',
        value: [{ module: 'x', minHours: 'diez', maxHours: 2, uncertainty: '' }],
      }),
      'INVALID_SECTION_VALUE',
    );

    const sections: [string, unknown][] = [
      ['summary', 'Sistema de turnos online con recordatorios por WhatsApp.'],
      [
        'requirements',
        [
          {
            id: 'RF-01',
            description: 'Los clientes reservan turnos online',
            type: 'functional',
            priority: 'must',
            source: 'reserven turnos online',
            sourceMessageId: source.messageId,
            systemNote: 'Actor: cliente final',
          },
        ],
      ],
      [
        'questions',
        [
          {
            id: 'Q1',
            question: '¿Cuántas sucursales hay?',
            reason: 'Define agendas',
            blocksEstimate: true,
          },
        ],
      ],
      [
        'risks',
        [
          {
            id: 'R1',
            description: 'API de WhatsApp con costo por mensaje',
            impact: 'Costo operativo',
            mitigation: 'El cliente contrata su cuenta de WhatsApp Business',
            severity: 'red',
          },
        ],
      ],
      ['included', ['Reserva de turnos', 'Recordatorio por WhatsApp']],
      ['excluded', ['Pagos online']],
      ['assumptions', ['Una sola sucursal en v1']],
      ['acceptanceCriteria', ['Un cliente reserva un turno en menos de 2 minutos']],
      ['estimates', [{ module: 'Turnos', minHours: 40, maxHours: 60, uncertainty: 'media' }]],
      ['nextSteps', ['Validar cantidad de sucursales']],
    ];
    for (const [section, value] of sections) {
      const saved: { briefVersion: number; documentVersion: number } = await data(
        'update_scope_section',
        { project_id: projectId, expected_version: version, section, value },
      );
      assert.equal(saved.briefVersion, version + 1);
      version = saved.briefVersion;
    }
    assert.equal(
      await errorCode('update_scope_section', {
        project_id: projectId,
        expected_version: version - 1,
        section: 'summary',
        value: 'stale write',
      }),
      'VERSION_CONFLICT',
    );

    const pending = await data<{ questions: { id: string }[] }>('list_pending_questions', {
      project_id: projectId,
      blocking_only: true,
    });
    assert.deepEqual(
      pending.questions.map((q) => q.id),
      ['Q1'],
    );
    let status = await data<{ document: { version: number; upToDate: boolean } }>('get_project', {
      project_id: projectId,
    });
    assert.equal(status.document.upToDate, true);
    assert.equal(
      await errorCode('approve_scope', {
        project_id: projectId,
        document_version: status.document.version,
      }),
      'ESTIMATE_BLOCKED',
    );

    const answered = await data<{ briefVersion: number; reviewRequired: { sections: string[] } }>(
      'answer_question',
      {
        project_id: projectId,
        question_id: 'Q1',
        answer: 'Una sola sucursal.',
        expected_version: version,
      },
    );
    assert.equal(answered.briefVersion, version + 1);
    assert.ok(answered.reviewRequired.sections.includes('summary'));
    assert.ok(answered.reviewRequired.sections.includes('acceptanceCriteria'));

    const tldr = await data<{
      blockingQuestions: number;
      estimateHours: { min: number; max: number };
    }>('get_tldr', { project_id: projectId });
    assert.equal(tldr.blockingQuestions, 0);
    assert.deepEqual(tldr.estimateHours, { min: 40, max: 60 });

    const doc = await data<{ markdown: string; template: string }>('get_scope_document', {
      project_id: projectId,
    });
    assert.equal(doc.template, '7.1');
    assert.ok(doc.markdown.includes('Cliente: Veterinaria de ejemplo'));
    for (const heading of [
      '## 1. Resumen ejecutivo',
      '## 2. Alcance',
      '## 3. Requerimientos identificados',
      '## 4. Riesgos y ambigüedades',
      '## 5. Estimación orientativa en horas',
      '## 6. Próximos pasos',
    ])
      assert.ok(doc.markdown.includes(heading), heading);
    assert.ok(doc.markdown.includes('- Los clientes reservan turnos online'));
    assert.ok(!doc.markdown.includes('Fuente:'));

    const draftVersions = await db.documentVersion.findMany({
      where: { document: { projectId } },
      orderBy: { version: 'desc' },
    });
    assert.ok(draftVersions.length >= sections.length);
    assert.ok(draftVersions.every((draft) => Object.keys(draft.artifacts as object).length === 0));
    const currentDraft = draftVersions[0];
    const historical = draftVersions.at(-1)!;
    const mdOnly = await documents.download(projectId, historical.version, 'md');
    assert.ok(mdOnly.buffer.toString().includes('## 2. Alcance'));
    const historicalSaved = await db.documentVersion.findUniqueOrThrow({
      where: { id: historical.id },
    });
    assert.deepEqual(Object.keys(historicalSaved.artifacts as object), ['md']);
    const concurrent = await Promise.all([
      documents.download(projectId, historical.version, 'pdf'),
      documents.download(projectId, historical.version, 'docx'),
    ]);
    assert.equal(concurrent[0].buffer.subarray(0, 4).toString(), '%PDF');
    assert.equal(concurrent[1].buffer.subarray(0, 2).toString(), 'PK');
    assert.equal(
      (historicalSaved.data as { brief: { summary: string } }).brief.summary,
      (historical.data as { brief: { summary: string } }).brief.summary,
    );
    const root = await storageRoot;
    await rename(root, `${root}-saved`);
    await writeFile(root, 'temporary storage obstruction');
    try {
      const failed = await call('export_document', { project_id: projectId, format: 'pdf' });
      assert.equal(failed.isError, true);
      const unchanged = await db.documentVersion.findUniqueOrThrow({
        where: { id: currentDraft.id },
      });
      assert.deepEqual(unchanged.artifacts, {});
      assert.equal(unchanged.briefVersion, answered.briefVersion);
    } finally {
      await rm(root);
      await rename(`${root}-saved`, root);
    }
    await data('approve_scope', {
      project_id: projectId,
      document_version: currentDraft.version,
    });
    const approvedDraft = await db.documentVersion.findUniqueOrThrow({
      where: { id: currentDraft.id },
    });
    assert.equal(approvedDraft.status, 'approved');
    assert.equal(approvedDraft.deliveredAt, null);
    assert.deepEqual(approvedDraft.artifacts, {});
    const exported = await data<{ url: string; version: number }>('export_document', {
      project_id: projectId,
      format: 'pdf',
    });
    assert.equal(exported.version, currentDraft.version);
    const materialized = await db.documentVersion.findUniqueOrThrow({
      where: { id: currentDraft.id },
    });
    assert.deepEqual(Object.keys(materialized.artifacts as object).sort(), ['docx', 'md', 'pdf']);
    const repeated = await data<{ version: number }>('export_document', {
      project_id: projectId,
      format: 'docx',
    });
    assert.equal(repeated.version, currentDraft.version);
    assert.equal(
      await db.documentVersion.count({ where: { document: { projectId } } }),
      draftVersions.length,
    );
    const claim = verifyExportToken(exported.url.split('/').pop()!)!;
    const pdf = await documents.download(claim.projectId, claim.version, claim.format);
    assert.equal(pdf.buffer.subarray(0, 4).toString(), '%PDF');

    status = await data('get_project', { project_id: projectId });
    const approved = await data<{
      status: string;
      downloads: { docx: { url: string } };
    }>('approve_scope', {
      project_id: projectId,
      document_version: status.document.version,
    });
    assert.equal(approved.status, 'approved');
    assert.match(approved.downloads.docx.url, /\/api\/exports\//);
    assert.equal(
      await errorCode('update_scope_section', {
        project_id: projectId,
        expected_version: version + 1,
        section: 'summary',
        value: 'after approval',
      }),
      'PROJECT_LOCKED',
    );

    const change = await data<{ classification: string }>('log_change_request', {
      project_id: projectId,
      request: 'Agregar pagos online',
    });
    assert.equal(change.classification, 'out_of_scope');
    const changes = await data<{ changeRequests: unknown[] }>('list_change_requests', {
      project_id: projectId,
    });
    assert.equal(changes.changeRequests.length, 1);

    const quote = await data<{ status: string; totalMin: number; totalMax: number }>('save_quote', {
      project_id: projectId,
      from_estimates: true,
      rate_card: { hourly_rate: 50, currency: 'USD', margin_percent: 0 },
    });
    assert.equal(quote.status, 'draft');
    assert.equal(quote.totalMin, 2000);
    assert.equal(quote.totalMax, 3000);
    assert.equal(
      (await data<{ status: string }>('get_project', { project_id: projectId })).status,
      'approved',
    );

    await data('archive_project', { project_id: projectId });
    assert.equal(
      await errorCode('save_quote', {
        project_id: projectId,
        terms: 'No changes after archiving.',
      }),
      'PROJECT_LOCKED',
    );
    const listed = await data<{ projects: { projectId: string }[] }>('list_projects', {
      limit: 100,
    });
    assert.ok(!listed.projects.some((p) => p.projectId === projectId));
    const archived = await data<{ projects: { projectId: string }[] }>('list_projects', {
      status: 'archived',
      limit: 100,
    });
    assert.ok(archived.projects.some((p) => p.projectId === projectId));
  } finally {
    delete process.env.MCP_ALLOW_HTTP_IMAGE_URLS;
    delete process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS;
  }
});

test('list_projects projects the brief summary and blocking question count', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Projection audit' });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 0,
    section: 'summary',
    value: 'Portal de turnos con recordatorios',
  });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 1,
    section: 'questions',
    value: [
      {
        id: 'Q1',
        question: 'Cuantas sedes?',
        reason: 'Multiplica ambientes',
        blocksEstimate: true,
      },
      { id: 'Q2', question: 'Logo listo?', reason: '', blocksEstimate: false },
    ],
  });
  const listed = await data<{
    projects: { projectId: string; tldr: string | null; blockingQuestions: number }[];
  }>('list_projects', { limit: 100 });
  const row = listed.projects.find((project) => project.projectId === created.projectId);
  assert.equal(row?.tldr, 'Portal de turnos con recordatorios');
  assert.equal(row?.blockingQuestions, 1);
});

test('list_projects tolerates a legacy brief without a questions array', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Legacy brief projection' });
  await db.brief.update({
    where: { projectId: created.projectId },
    data: { data: { summary: 'Solo resumen' } },
  });
  const listed = await data<{
    projects: { projectId: string; tldr: string | null; blockingQuestions: number }[];
  }>('list_projects', { limit: 100 });
  const row = listed.projects.find((project) => project.projectId === created.projectId);
  assert.equal(row?.tldr, 'Solo resumen');
  assert.equal(row?.blockingQuestions, 0);
  await db.project.delete({ where: { id: created.projectId } });
});

test('access token verification carries the already-loaded user', dbOnly, async () => {
  const created = await keys.create(owner, 'principal-user-check');
  const provider = new ScopeProfitOAuthProvider(db, keys);
  const auth = await provider.verifyAccessToken(created.key);
  const principal = auth.extra as { userId: string; apiKeyId: string; user: { id: string } };
  assert.equal(principal.userId, owner.id);
  assert.equal(principal.user.id, owner.id);
  await keys.revoke(created.id);
  await assert.rejects(() => provider.verifyAccessToken(created.key));
});

test('MCP and OAuth routes skip the cookie CSRF check, the REST API does not', () => {
  for (const path of ['/api/mcp', '/authorize', '/token', '/register', '/revoke', '/oauth/consent'])
    assert.equal(isMcpRoute(path), true, path);
  for (const path of ['/api/projects', '/api/auth/login', '/api/mcp/extra', '/tokens'])
    assert.equal(isMcpRoute(path), false, path);
});

test(
  'conversation pages retain old source evidence and reject cross-project cursors',
  dbOnly,
  async () => {
    const project = await tools.createProject(owner, { name: 'Dispatch audit pagination' });
    const other = await tools.createProject(owner, { name: 'Separate dispatch audit' });
    const entries = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        db.message.create({
          data: {
            projectId: project.projectId,
            threadId: project.projectId,
            authorId: owner.id,
            authorRole: 'client',
            content: `Dispatch source ${index}`,
            createdAt: new Date(1_700_000_000_000),
          },
        }),
      ),
    );
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await data<{
        messages: { messageId: string }[];
        hasMore: boolean;
        nextCursor: string | null;
      }>('get_conversation', {
        project_id: project.projectId,
        limit: 2,
        ...(cursor ? { before_message_id: cursor } : {}),
      });
      assert.equal(page.hasMore, page.nextCursor !== null);
      ids.push(...page.messages.map((message) => message.messageId));
      cursor = page.nextCursor ?? undefined;
      if (ids.length > entries.length) assert.fail('Conversation cursor did not advance');
    } while (cursor);
    assert.deepEqual(ids.sort(), entries.map((entry) => entry.id).sort());
    assert.equal(
      await errorCode('get_conversation', {
        project_id: other.projectId,
        before_message_id: entries[0].id,
      }),
      'INVALID_CURSOR',
    );
  },
);

test(
  'MCP rejects duplicate questions and refuses approval of legacy blank sections',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Education admissions integrity' });
    const question = { id: 'Q1', question: 'Seat count?', reason: '', blocksEstimate: true };
    assert.equal(
      await errorCode('update_scope_section', {
        project_id: created.projectId,
        expected_version: 0,
        section: 'questions',
        value: [question, { ...question, question: 'Age range?' }],
      }),
      'INVALID_SECTION_VALUE',
    );
    assert.equal((await tools.getProject(owner, created.projectId)).briefVersion, 0);
    const input = await tools.addClientInput(owner, {
      projectId: created.projectId,
      text: 'Appointments',
    });
    const { emptyBrief } = await import('@scopeprofit/contracts');
    const legacy = {
      ...emptyBrief(),
      summary: 'Appointments',
      requirements: [
        {
          id: 'R1',
          description: 'Appointments',
          type: 'functional',
          priority: 'must',
          source: 'Appointments',
          sourceMessageId: input.added[0].messageId,
          systemNote: '',
        },
      ],
      included: [' '],
      excluded: [' '],
      assumptions: [' '],
      acceptanceCriteria: [' '],
      nextSteps: [' '],
      estimates: [{ module: 'Booking', minHours: 1, maxHours: 2, uncertainty: '' }],
    };
    await db.brief.update({
      where: { projectId: created.projectId },
      data: { data: legacy as unknown as Prisma.InputJsonValue },
    });
    const document = await db.$transaction((tx) =>
      documents.saveDraft(tx, created.projectId, owner.id),
    );
    await assert.rejects(
      documents.approve(created.projectId, owner.id, document.version),
      withCode('INVALID_BRIEF'),
    );
    assert.equal(
      (await db.project.findUniqueOrThrow({ where: { id: created.projectId } })).status,
      ProjectStatus.in_review,
    );
  },
);

test('approval names the sections that are still empty', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Aprobacion incompleta' });
  const document = await db.$transaction((tx) =>
    documents.saveDraft(tx, created.projectId, owner.id),
  );
  await assert.rejects(
    documents.approve(created.projectId, owner.id, document.version),
    (error: unknown) => {
      assert.ok(error instanceof HttpException);
      const body = error.getResponse() as { code?: string; message?: string };
      assert.equal(body.code, 'DOCUMENT_INCOMPLETE');
      for (const section of ['summary', 'requirements', 'estimates', 'nextSteps'])
        assert.match(body.message ?? '', new RegExp(section));
      return true;
    },
  );
});

test(
  'conflicting answers persist only the committed evidence and expose a retryable conflict',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Health retention race' });
    await tools.updateScopeSection(owner, {
      projectId: created.projectId,
      expectedVersion: 0,
      section: 'questions',
      value: [{ id: 'Q1', question: 'Retention period?', reason: 'Policy', blocksEstimate: true }],
    });
    const results = await Promise.allSettled(
      ['30 days', '365 days'].map((answer) =>
        tools.answerQuestion(owner, {
          projectId: created.projectId,
          questionId: 'Q1',
          answer,
          expectedVersion: 1,
        }),
      ),
    );
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(await db.message.count({ where: { projectId: created.projectId } }), 1);
    assert.equal((await tools.getProject(owner, created.projectId)).briefVersion, 2);
    assert.equal(
      (await tools.listPendingQuestions(owner, { projectId: created.projectId })).questions.length,
      0,
    );
  },
);

test('mixed inputs are atomic and recheck project lock after image downloads', dbOnly, async () => {
  process.env.MCP_ALLOW_HTTP_IMAGE_URLS = 'true';
  process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS = 'true';
  const invalid = await tools.createProject(owner, { name: 'Restaurant floorplan integrity' });
  let release: (() => void) | undefined;
  let reached: (() => void) | undefined;
  const waiting = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#ff0000' } })
    .png()
    .toBuffer();
  const server = createServer(async (req, res) => {
    if (req.url === '/delayed') {
      reached!();
      await gate;
    }
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(req.url === '/invalid' ? Buffer.from('not an image') : png);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await assert.rejects(
      tools.addClientInput(owner, {
        projectId: invalid.projectId,
        text: '40 seats',
        imageUrls: [base + '/invalid'],
      }),
      withCode('INVALID_IMAGE'),
    );
    assert.equal(await db.message.count({ where: { projectId: invalid.projectId } }), 0);
    const locked = await tools.createProject(owner, { name: 'Factory archive during download' });
    const adding = tools.addClientInput(owner, {
      projectId: locked.projectId,
      text: 'Late evidence',
      imageUrls: [base + '/delayed'],
    });
    await waiting;
    await tools.archiveProject(owner, locked.projectId);
    release!();
    await assert.rejects(adding, withCode('PROJECT_LOCKED'));
    assert.equal(await db.message.count({ where: { projectId: locked.projectId } }), 0);
    assert.equal(await db.file.count({ where: { projectId: locked.projectId } }), 0);
  } finally {
    release!();
    delete process.env.MCP_ALLOW_HTTP_IMAGE_URLS;
    delete process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('TLDR prioritizes blocking questions over optional questions', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Insurance compliance priorities' });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 0,
    section: 'questions',
    value: [
      ...Array.from({ length: 3 }, (_, index) => ({
        id: `Q${index}`,
        question: 'Optional detail',
        reason: '',
        blocksEstimate: false,
      })),
      {
        id: 'BLOCK',
        question: 'May health data leave the country?',
        reason: 'Compliance',
        blocksEstimate: true,
      },
    ],
  });
  const summary = await tools.getTldr(owner, created.projectId);
  assert.equal(summary.blockingQuestions, 1);
  assert.equal(summary.topQuestions[0].id, 'BLOCK');
  assert.equal(summary.topQuestions[0].blocksEstimate, true);
});

test('logging a client change refreshes the project activity timestamp', dbOnly, async () => {
  const created = await tools.createProject(owner, {
    name: 'Property maintenance change activity',
  });
  const old = new Date('2020-01-01T00:00:00Z');
  await db.project.update({ where: { id: created.projectId }, data: { updatedAt: old } });
  await tools.logChangeRequest(owner, {
    projectId: created.projectId,
    request: 'Add an emergency repair approval flow',
  });
  const project = await tools.getProject(owner, created.projectId);
  assert.ok(new Date(project.updatedAt).getTime() > old.getTime());
});
test(
  'scope preview keeps project-owner attribution when another professional reads it',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Consulting attribution' });
    await tools.updateScopeSection(owner, {
      projectId: created.projectId,
      expectedVersion: 0,
      section: 'summary',
      value: 'Consulting scope',
    });
    const reviewer = await db.user.create({
      data: { email: `reviewer-${Date.now()}@scopeprofit.test`, role: 'professional' },
    });
    const preview = await tools.getScopeDocument(reviewer, created.projectId);
    const exported = await documents.download(created.projectId, 1, 'md');
    assert.ok(preview.markdown.includes(`Autor: ${owner.email}`));
    assert.ok(!preview.markdown.includes(`Autor: ${reviewer.email}`));
    assert.ok(exported.buffer.toString().includes(`Autor: ${owner.email}`));
  },
);

test('the optional analysis worker never claims archived queued projects', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Archived manufacturing job' });
  const storage = new StorageService();
  const worker = new AgentService(db, documents, storage);
  await worker.enqueue(created.projectId);
  await tools.archiveProject(owner, created.projectId);
  await worker.process(created.projectId);
  const project = await db.project.findUniqueOrThrow({ where: { id: created.projectId } });
  assert.equal(project.agentStartedAt, null);
  assert.equal(project.status, ProjectStatus.archived);
});

test('scope preview matches the saved version after client identity binding', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Municipal accessibility audit' });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 0,
    section: 'summary',
    value: 'Accessible public-service forms',
  });
  const saved = await documents.download(created.projectId, 1, 'md');
  const preview = await tools.getScopeDocument(owner, created.projectId);
  assert.equal(preview.markdown, saved.buffer.toString());
});

test(
  'conversation results budget payloads and retain exact long-message retrieval',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Insurance policy text budget' });
    const text = 'Policy clause "quoted" \\ newline\n'.repeat(3000) + 'END';
    const added = await tools.addClientInput(owner, { projectId: created.projectId, text });
    await tools.addClientInput(owner, { projectId: created.projectId, text });
    const page = await call('get_conversation', { project_id: created.projectId });
    assert.ok(!page.isError);
    assert.ok(JSON.stringify(page).length < 150_000);
    let offset = 0;
    let reconstructed = '';
    do {
      const part = await tools.getConversation(owner, {
        projectId: created.projectId,
        messageId: added.added[0].messageId,
        contentOffset: offset,
      });
      assert.equal(part.messages.length, 1);
      reconstructed += part.messages[0].content;
      const next = part.messages[0].nextContentOffset;
      if (next === null) break;
      assert.ok(next > offset);
      offset = next;
    } while (offset <= text.length);
    assert.equal(reconstructed, text);
    const other = await tools.createProject(owner, { name: 'Different policy project' });
    await assert.rejects(
      tools.getConversation(owner, {
        projectId: other.projectId,
        messageId: added.added[0].messageId,
      }),
      withCode('MESSAGE_NOT_FOUND'),
    );
  },
);

test('conversation budget accounts for JSON-escaped control characters', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Imported helpdesk transcript' });
  const text = '\u0001'.repeat(100_000);
  await tools.addClientInput(owner, { projectId: created.projectId, text });
  await tools.addClientInput(owner, { projectId: created.projectId, text });
  const page = await call('get_conversation', { project_id: created.projectId });
  assert.ok(!page.isError);
  assert.ok(JSON.stringify(page).length < 150_000);
  const messages = page.structuredContent!.messages as {
    contentComplete: boolean;
    nextContentOffset: number;
  }[];
  assert.equal(messages[0].contentComplete, false);
  assert.equal(messages[0].nextContentOffset, 10_000);
});
test(
  'client evidence preserves whitespace used in code and configuration quotes',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Configuration evidence' });
    const original = '    required: true\n    retention: 30\n';
    await tools.addClientInput(owner, { projectId: created.projectId, text: original });
    const conversation = await tools.getConversation(owner, { projectId: created.projectId });
    assert.equal(conversation.messages[0].content, original);
    await tools.updateScopeSection(owner, {
      projectId: created.projectId,
      expectedVersion: 0,
      section: 'questions',
      value: [{ id: 'Q1', question: 'Paste configuration', reason: '', blocksEstimate: true }],
    });
    const answered = await tools.answerQuestion(owner, {
      projectId: created.projectId,
      questionId: 'Q1',
      expectedVersion: 1,
      answer: original,
    });
    const saved = await db.message.findUniqueOrThrow({ where: { id: answered.messageId } });
    assert.ok(saved.content.endsWith(original));
  },
);

test(
  'stable project traversal retains unseen projects after activity updates',
  dbOnly,
  async () => {
    const created = [];
    for (let i = 0; i < 3; i++)
      created.push(await tools.createProject(owner, { name: `Stable activity ${i}` }));
    const first = await data<{
      projects: { projectId: string }[];
      nextCursor: string | null;
      order: string;
    }>('list_projects', { order: 'created', limit: 1 });
    assert.equal(first.order, 'created');
    assert.equal(first.projects[0].projectId, created[2].projectId);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await tools.addClientInput(owner, {
      projectId: created[0].projectId,
      text: 'Later client clarification',
    });
    const second = await tools.listProjects(owner, {
      order: 'created',
      limit: 1,
      cursor: first.nextCursor!,
    });
    const third = await tools.listProjects(owner, {
      order: 'created',
      limit: 1,
      cursor: second.nextCursor!,
    });
    assert.deepEqual(
      [second.projects[0].projectId, third.projects[0].projectId],
      [created[1].projectId, created[0].projectId],
    );
    const live = await tools.listProjects(owner, { limit: 1 });
    assert.equal(live.order, 'activity');
  },
);

test('answering a stale question version does not answer its replacement', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Medical retention discovery' });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 0,
    section: 'questions',
    value: [{ id: 'Q1', question: 'Retention days?', reason: '', blocksEstimate: true }],
  });
  const seen = await tools.listPendingQuestions(owner, { projectId: created.projectId });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 1,
    section: 'questions',
    value: [
      { id: 'Q1', question: 'May records be sent abroad?', reason: '', blocksEstimate: true },
    ],
  });
  const before = await db.message.count({ where: { projectId: created.projectId } });
  const result = await call('answer_question', {
    project_id: created.projectId,
    question_id: 'Q1',
    answer: '30',
    expected_version: seen.briefVersion,
  });
  assert.equal(result.isError, true);
  assert.equal(
    (result.structuredContent as { error: { code: string } }).error.code,
    'VERSION_CONFLICT',
  );
  assert.equal(await db.message.count({ where: { projectId: created.projectId } }), before);
  assert.equal(
    (await tools.listPendingQuestions(owner, { projectId: created.projectId })).questions[0]
      .question,
    'May records be sent abroad?',
  );
});

test('concurrent MCP workers initialize checkpoint migrations safely', dbOnly, async () => {
  const databaseName = `checkpoint_startup_${Date.now()}`;
  const originalUrl = process.env.DATABASE_URL!;
  const isolatedUrl = new URL(originalUrl);
  isolatedUrl.pathname = `/${databaseName}`;
  await db.$executeRawUnsafe(`CREATE DATABASE ${databaseName}`);
  const workers = Array.from({ length: 6 }, () => {
    const connection = new PrismaService({ datasources: { db: { url: isolatedUrl.href } } });
    const storage = new StorageService();
    return {
      connection,
      worker: new AgentService(connection, new DocumentsService(connection, storage), storage),
    };
  });
  try {
    process.env.DATABASE_URL = isolatedUrl.href;
    const results = await Promise.allSettled(workers.map(({ worker }) => worker.onModuleInit()));
    assert.deepEqual(
      results.map((result) => result.status),
      Array(6).fill('fulfilled'),
    );
  } finally {
    process.env.DATABASE_URL = originalUrl;
    await Promise.all(
      workers.map(async ({ worker, connection }) => {
        await worker.onModuleDestroy();
        await connection.$disconnect();
      }),
    );
    await db.$executeRawUnsafe(`DROP DATABASE ${databaseName}`);
  }
});

test('archiving an approved scope blocks later approval or delivery attempts', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Archived legal engagement' });
  const added = await tools.addClientInput(owner, {
    projectId: created.projectId,
    text: 'Review the service contract',
  });
  const sections: [Parameters<typeof tools.updateScopeSection>[1]['section'], unknown][] = [
    ['summary', 'Review the service contract'],
    [
      'requirements',
      [
        {
          id: 'R1',
          description: 'Contract review',
          type: 'functional',
          priority: 'must',
          source: 'Review the service contract',
          sourceMessageId: added.added[0].messageId,
          systemNote: '',
        },
      ],
    ],
    ['included', ['Contract review']],
    ['excluded', ['Litigation']],
    ['assumptions', ['One contract']],
    ['acceptanceCriteria', ['Review delivered']],
    ['nextSteps', ['Review scope']],
    ['estimates', [{ module: 'Review', minHours: 2, maxHours: 4, uncertainty: '' }]],
  ];
  let version = 0;
  for (const [section, value] of sections) {
    const saved = await tools.updateScopeSection(owner, {
      projectId: created.projectId,
      expectedVersion: version,
      section,
      value,
    });
    version = saved.briefVersion;
  }
  await tools.approveScope(owner, { projectId: created.projectId, documentVersion: version });
  await tools.archiveProject(owner, created.projectId);
  await assert.rejects(
    tools.approveScope(owner, { projectId: created.projectId, documentVersion: version }),
    withCode('PROJECT_LOCKED'),
  );
  assert.equal((await tools.getProject(owner, created.projectId)).status, ProjectStatus.archived);
});

test('carried manual terms require explicit review after brief changes', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Archived legal engagement' });
  const added = await tools.addClientInput(owner, {
    projectId: created.projectId,
    text: 'Review the service contract',
  });
  const sections: [Parameters<typeof tools.updateScopeSection>[1]['section'], unknown][] = [
    ['summary', 'Review the service contract'],
    [
      'requirements',
      [
        {
          id: 'R1',
          description: 'Contract review',
          type: 'functional',
          priority: 'must',
          source: 'Review the service contract',
          sourceMessageId: added.added[0].messageId,
          systemNote: '',
        },
      ],
    ],
    ['included', ['Contract review']],
    ['excluded', ['Litigation']],
    ['assumptions', ['One contract']],
    ['acceptanceCriteria', ['Review delivered']],
    ['nextSteps', ['Review scope']],
    ['estimates', [{ module: 'Review', minHours: 2, maxHours: 4, uncertainty: '' }]],
  ];
  let version = 0;
  for (const [section, value] of sections) {
    const saved = await tools.updateScopeSection(owner, {
      projectId: created.projectId,
      expectedVersion: version,
      section,
      value,
    });
    version = saved.briefVersion;
  }
  const editor = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Five floors must be covered' }] },
    ],
  };
  const edited = await documents.generate(created.projectId, owner.id, editor, version);
  const updated = await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: version,
    section: 'summary',
    value: 'One floor only',
  });
  const preview = await tools.getScopeDocument(owner, created.projectId);
  assert.equal(preview.documentMatchesBriefVersion, true);
  assert.equal(preview.manualEditsRequireReview, true);
  assert.ok(preview.markdown.includes('Five floors must be covered'));
  const regenerated = await documents.generate(created.projectId, owner.id);
  assert.equal(
    (regenerated.data as { manualEditsRequireReview?: boolean }).manualEditsRequireReview,
    true,
  );
  await assert.rejects(
    tools.approveScope(owner, {
      projectId: created.projectId,
      documentVersion: regenerated.version,
    }),
    withCode('MANUAL_EDITS_REVIEW_REQUIRED'),
  );
  assert.ok(edited.version < updated.documentVersion);
  const approved = await tools.approveScope(owner, {
    projectId: created.projectId,
    documentVersion: regenerated.version,
    manualEditsReviewed: true,
  });
  assert.equal(approved.status, 'approved');
});

test('stored input screenshots are readable as native MCP images', dbOnly, async () => {
  process.env.MCP_ALLOW_HTTP_IMAGE_URLS = 'true';
  process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS = 'true';
  try {
    const created = await tools.createProject(owner, { name: 'Design studio sketch evidence' });
    const added = await tools.addClientInput(owner, {
      projectId: created.projectId,
      imageUrls: [`${imageBase}/sketch.png`],
    });
    const result = await call('get_input_image', {
      project_id: created.projectId,
      file_id: added.added[0].fileId,
    });
    assert.ok(!result.isError);
    const content = result.content as { type: string; data?: string; mimeType?: string }[];
    const image = content.find((item) => item.type === 'image')!;
    assert.equal(image.mimeType, 'image/png');
    const decoded = Buffer.from(image.data!, 'base64');
    assert.equal((await sharp(decoded).metadata()).width, 8);
    assert.ok(!JSON.stringify(result.structuredContent).includes(image.data!));
    const other = await tools.createProject(owner, { name: 'Different studio project' });
    assert.equal(
      await errorCode('get_input_image', {
        project_id: other.projectId,
        file_id: added.added[0].fileId,
      }),
      'IMAGE_NOT_FOUND',
    );
  } finally {
    delete process.env.MCP_ALLOW_HTTP_IMAGE_URLS;
    delete process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS;
  }
});

test('large screenshot reads return a labeled bounded preview', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Detailed design preview' });
  const { randomBytes } = await import('node:crypto');
  const original = await sharp(randomBytes(1000 * 1000 * 3), {
    raw: { width: 1000, height: 1000, channels: 3 },
  })
    .png()
    .toBuffer();
  assert.ok(original.length > 2 * 1024 * 1024);
  const stored = await new StorageService().write(
    `${created.projectId}/uploads/preview-test.png`,
    original,
  );
  const message = await db.message.create({
    data: {
      projectId: created.projectId,
      threadId: created.projectId,
      authorRole: 'client',
      content: '[imagen]',
    },
  });
  const file = await db.file.create({
    data: {
      projectId: created.projectId,
      messageId: message.id,
      name: 'preview-test.png',
      mimeType: 'image/png',
      ...stored,
    },
  });
  const result = await tools.getInputImage(owner, {
    projectId: created.projectId,
    fileId: file.id,
  });
  assert.equal(result.preview, true);
  assert.equal(result.mimeType, 'image/jpeg');
  assert.ok(Buffer.from(result.data, 'base64').length < 2 * 1024 * 1024);
  assert.equal(result.originalBytes, original.length);
});

test('an image trickle cannot extend the request deadline indefinitely', dbOnly, async () => {
  process.env.MCP_ALLOW_HTTP_IMAGE_URLS = 'true';
  process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS = 'true';
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'image/png' });
    res.write(Buffer.from([137]));
    const pulse = setInterval(() => res.write(Buffer.from([0])), 500);
    const finish = setTimeout(() => res.end(), 18_000);
    res.on('close', () => {
      clearInterval(pulse);
      clearTimeout(finish);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const started = Date.now();
  try {
    await assert.rejects(
      fetchImage(`http://127.0.0.1:${(server.address() as AddressInfo).port}/trickle`),
      withCode('IMAGE_FETCH_FAILED'),
    );
    assert.ok(Date.now() - started < 18_000);
  } finally {
    delete process.env.MCP_ALLOW_HTTP_IMAGE_URLS;
    delete process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS;
    server.close();
  }
});

test('archived projects do not accept new change-request activity', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Archived restaurant refit' });
  const proposed = await tools.logChangeRequest(owner, {
    projectId: created.projectId,
    request: 'Move entrance',
  });
  await tools.archiveProject(owner, created.projectId);
  const changes = new ChangeRequestsService(db, new AuthService(db));
  const { ChangeRequestStatus } = await import('@prisma/client');
  await assert.rejects(
    changes.decide(
      created.projectId,
      proposed.changeRequestId,
      ChangeRequestStatus.accepted,
      owner,
    ),
    withCode('PROJECT_LOCKED'),
  );
  await assert.rejects(
    tools.logChangeRequest(owner, {
      projectId: created.projectId,
      request: 'Add a second dining area',
    }),
    withCode('PROJECT_LOCKED'),
  );
  assert.equal(await db.changeRequest.count({ where: { projectId: created.projectId } }), 1);
});

test('competing initial MCP exports clean failed generation artifacts', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Concurrent engineering export' });
  const results = await Promise.allSettled([
    tools.exportDocument(owner, { projectId: created.projectId, format: 'md' }),
    tools.exportDocument(owner, { projectId: created.projectId, format: 'md' }),
  ]);
  assert.ok(results.some((result) => result.status === 'fulfilled'));
  const { readdir } = await import('node:fs/promises');
  const files = await readdir(join(await storageRoot, created.projectId, 'documents', '1'));
  const saved = await documents.latest(created.projectId);
  const artifacts = saved!.artifacts as Record<string, { path: string }>;
  assert.deepEqual(
    files.sort(),
    Object.values(artifacts)
      .map((artifact) => artifact.path.split('/').pop())
      .sort(),
  );
});

test('change-request classifications expose the brief version they describe', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Changing delivery integration' });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 0,
    section: 'included',
    value: ['Online payments'],
  });
  await tools.logChangeRequest(owner, {
    projectId: created.projectId,
    request: 'Online payments with card checkout',
  });
  await tools.updateScopeSection(owner, {
    projectId: created.projectId,
    expectedVersion: 1,
    section: 'included',
    value: ['Cash only'],
  });
  const result = await call('list_change_requests', { project_id: created.projectId });
  const listed = result.structuredContent as {
    briefVersion: number;
    changeRequests: { baseBriefVersion: number; classificationCurrent: boolean }[];
  };
  assert.equal(listed.briefVersion, 2);
  assert.equal(listed.changeRequests[0].baseBriefVersion, 1);
  assert.equal(listed.changeRequests[0].classificationCurrent, false);
});

test(
  'question wording is not misattributed as verbatim client answer evidence',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Synthetic data-residency scope' });
    const updated = await tools.updateScopeSection(owner, {
      projectId: created.projectId,
      expectedVersion: 0,
      section: 'questions',
      value: [
        {
          id: 'Q1',
          question: 'May records be sent abroad?',
          reason: 'Data residency',
          blocksEstimate: true,
        },
      ],
    });
    const answer = await tools.answerQuestion(owner, {
      projectId: created.projectId,
      questionId: 'Q1',
      answer: 'No, keep all records local.',
      expectedVersion: updated.briefVersion,
    });
    const message = await db.message.findUniqueOrThrow({ where: { id: answer.messageId } });
    assert.equal(message.authorRole, 'client');
    assert.equal(message.content, 'No, keep all records local.');
  },
);

test(
  'quote tools create, price, read and export a draft quote from scope estimates',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Quote flow' });
    const { emptyBrief } = await import('@scopeprofit/contracts');
    await db.brief.update({
      where: { projectId: created.projectId },
      data: {
        data: {
          ...emptyBrief(),
          estimates: [{ module: 'Booking', minHours: 10, maxHours: 20, uncertainty: 'media' }],
        } as unknown as Prisma.InputJsonValue,
      },
    });

    const saved = (await tools.saveQuote(owner, {
      projectId: created.projectId,
      fromEstimates: true,
      rateCard: { hourlyRate: 40, currency: 'USD', marginPercent: 25 },
    })) as unknown as Record<string, unknown>;
    assert.equal(saved.status, 'draft');
    assert.equal(saved.currency, 'USD');
    const lines = saved.lines as Array<Record<string, unknown>>;
    assert.equal(lines.length, 1);
    assert.equal(lines[0].hourlyRate, 50);
    assert.equal(saved.totalMin, 500);
    assert.equal(saved.totalMax, 1000);
    assert.match(String(saved.pricingNote), /never suggests prices/);

    const read = (await tools.getQuote(owner, created.projectId)) as unknown as Record<
      string,
      unknown
    >;
    assert.equal(read.totalMin, 500);

    const exported = (await tools.exportQuote(owner, {
      projectId: created.projectId,
      format: 'pdf',
    })) as { url: string };
    assert.match(exported.url, /^https:\/\/api\.scopeprofit\.test\/api\/exports\//);
    const claim = verifyExportToken(exported.url.split('/').pop()!);
    assert.equal(claim?.artifact, 'quote');
    assert.equal(claim?.projectId, created.projectId);

    await db.quote.update({
      where: { projectId: created.projectId },
      data: { status: 'sent' },
    });
    await assert.rejects(
      tools.saveQuote(owner, { projectId: created.projectId, terms: 'changed' }),
      withCode('QUOTE_NOT_DRAFT'),
    );
  },
);

test(
  'save_quote creates a draft from explicit lines and export_quote guards missing quotes',
  dbOnly,
  async () => {
    const validUntil = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
    const created = await tools.createProject(owner, { name: 'Explicit lines quote' });
    const saved = (await tools.saveQuote(owner, {
      projectId: created.projectId,
      rateCard: { hourlyRate: 100, currency: 'ARS', marginPercent: 0 },
      lines: [{ module: 'CRM', minHours: 5, maxHours: 8 }],
      milestones: [
        { name: 'Anticipo', percent: 50 },
        { name: 'Entrega', percent: 50 },
      ],
      terms: 'Pago a 7 días de cada hito.',
      validUntil,
    })) as unknown as Record<string, unknown>;
    assert.equal(saved.status, 'draft');
    assert.equal(saved.currency, 'ARS');
    assert.equal(saved.totalMin, 500);
    assert.equal(saved.totalMax, 800);
    assert.ok(saved.validUntil);
    assert.equal((saved.milestones as unknown[]).length, 2);

    const missing = await tools.createProject(owner, { name: 'No quote yet' });
    await assert.rejects(
      tools.exportQuote(owner, { projectId: missing.projectId, format: 'pdf' }),
      withCode('QUOTE_NOT_FOUND'),
    );
    await assert.rejects(
      tools.saveQuote(owner, { projectId: missing.projectId, terms: 'x' }),
      withCode('QUOTE_NOT_FOUND'),
    );
  },
);

test('quote validations explain what to fix', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Quote validation messages' });
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: created.projectId,
      lines: [{ module: 'CRM', minHours: 10, maxHours: 5 }],
    }),
    withMessage('INVALID_QUOTE_LINE', /CRM.*max_hours \(5\) is below min_hours \(10\)/),
  );
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: created.projectId,
      lines: [{ module: 'CRM', minHours: 5, maxHours: 10 }],
      milestones: [
        { name: 'Anticipo', percent: 40 },
        { name: 'Entrega', percent: 40 },
      ],
    }),
    withMessage('INVALID_MILESTONES', /must sum 100; they sum 80/),
  );
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: created.projectId,
      lines: [{ module: 'CRM', minHours: 5, maxHours: 10 }],
      milestones: [{ name: 'Anticipo', percent: 50, amount: 500 }],
    }),
    withMessage('INVALID_MILESTONES', /percent or amount, not both/),
  );
  await tools.saveQuote(owner, {
    projectId: created.projectId,
    lines: [{ module: 'CRM', minHours: 5, maxHours: 10 }],
  });
  await assert.rejects(
    tools.saveQuote(owner, { projectId: created.projectId, validUntil: 'no-es-fecha' }),
    withMessage('INVALID_QUOTE_INPUT', /valid_until is not a valid ISO 8601 date/),
  );
  await assert.rejects(
    tools.saveQuote(owner, { projectId: created.projectId, validUntil: '2020-01-01' }),
    withMessage('INVALID_QUOTE_INPUT', /valid_until is in the past/),
  );
});

test('a rejected save_quote does not change the default rate card', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Rate card atomicity' });
  await tools.saveQuote(owner, {
    projectId: created.projectId,
    rateCard: { hourlyRate: 100, currency: 'USD', marginPercent: 0 },
    lines: [{ module: 'CRM', minHours: 5, maxHours: 8 }],
  });
  const rateCard = () =>
    db.rateCard.findFirstOrThrow({ where: { ownerId: owner.id, isDefault: true } });
  assert.equal(Number((await rateCard()).hourlyRate), 100);
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: created.projectId,
      rateCard: { hourlyRate: 777, currency: 'USD', marginPercent: 0 },
      lines: [{ module: 'CRM', minHours: 10, maxHours: 5 }],
    }),
    withCode('INVALID_QUOTE_LINE'),
  );
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: created.projectId,
      rateCard: { hourlyRate: 888, currency: 'USD', marginPercent: 0 },
      milestones: [{ name: 'Anticipo', percent: 40 }],
    }),
    withCode('INVALID_MILESTONES'),
  );
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: created.projectId,
      rateCard: { hourlyRate: 999, currency: 'USD', marginPercent: 0 },
      validUntil: '2020-01-01',
    }),
    withCode('INVALID_QUOTE_INPUT'),
  );
  const partial = await tools.createProject(owner, { name: 'No partial quote' });
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: partial.projectId,
      lines: [{ module: 'CRM', minHours: 5, maxHours: 10 }],
      milestones: [{ name: 'Anticipo', percent: 40 }],
    }),
    withCode('INVALID_MILESTONES'),
  );
  assert.equal(await db.quote.count({ where: { projectId: partial.projectId } }), 0);
  const empty = await tools.createProject(owner, { name: 'No estimates rate card' });
  await assert.rejects(
    tools.saveQuote(owner, {
      projectId: empty.projectId,
      rateCard: { hourlyRate: 555, currency: 'USD', marginPercent: 0 },
      fromEstimates: true,
    }),
    withCode('BRIEF_NO_ESTIMATES'),
  );
  assert.equal(Number((await rateCard()).hourlyRate), 100);
});

test(
  'save_quote prices explicit lines with the rate card passed in the same call',
  dbOnly,
  async () => {
    const created = await tools.createProject(owner, { name: 'Rate card repricing' });
    const first = (await tools.saveQuote(owner, {
      projectId: created.projectId,
      rateCard: { hourlyRate: 100, currency: 'USD', marginPercent: 0 },
      lines: [{ module: 'CRM', minHours: 5, maxHours: 8 }],
    })) as unknown as Record<string, unknown>;
    assert.equal(first.totalMin, 500);
    assert.equal(first.totalMax, 800);
    const updated = (await tools.saveQuote(owner, {
      projectId: created.projectId,
      rateCard: { hourlyRate: 200, currency: 'USD', marginPercent: 10 },
      lines: [{ module: 'CRM', minHours: 5, maxHours: 8 }],
    })) as unknown as Record<string, unknown>;
    const lines = updated.lines as Array<Record<string, unknown>>;
    assert.equal(lines[0].hourlyRate, 220);
    assert.equal(updated.totalMin, 1100);
    assert.equal(updated.totalMax, 1760);
    const snapshot = updated.rateCardSnapshot as { hourlyRate: number; marginPercent: number };
    assert.equal(snapshot.hourlyRate, 200);
    assert.equal(snapshot.marginPercent, 10);
  },
);

test('decide_quote and export_quote point to save_quote when no quote exists', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Missing quote guidance' });
  await assert.rejects(
    tools.decideQuote(owner, { projectId: created.projectId, decision: 'accepted' }),
    withMessage('QUOTE_NOT_FOUND', /save_quote/),
  );
  await assert.rejects(
    tools.exportQuote(owner, { projectId: created.projectId, format: 'pdf' }),
    withMessage('QUOTE_NOT_FOUND', /save_quote/),
  );
});

test('answer_question version conflicts report the current brief version', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Answer version conflict' });
  const { emptyBrief } = await import('@scopeprofit/contracts');
  await db.brief.update({
    where: { projectId: created.projectId },
    data: {
      version: 3,
      data: {
        ...emptyBrief(),
        questions: [
          { id: 'Q1', question: 'Budget?', reason: 'sizes the work', blocksEstimate: true },
        ],
      } as unknown as Prisma.InputJsonValue,
    },
  });
  await assert.rejects(
    tools.answerQuestion(owner, {
      projectId: created.projectId,
      questionId: 'Q1',
      answer: 'Around 10k',
      expectedVersion: 1,
    }),
    withMessage('VERSION_CONFLICT', /version 3, not 1.*list_pending_questions/),
  );
});

test('project outputs expose the quote state', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Quote visibility' });
  const before = (await tools.getProject(owner, created.projectId)) as unknown as Record<
    string,
    unknown
  >;
  assert.equal(before.quote, null);
  await tools.saveQuote(owner, {
    projectId: created.projectId,
    rateCard: { hourlyRate: 50, currency: 'USD', marginPercent: 0 },
    lines: [{ module: 'CRM', minHours: 4, maxHours: 6 }],
  });
  const after = (await tools.getProject(owner, created.projectId)) as unknown as Record<
    string,
    unknown
  >;
  assert.deepEqual(after.quote, { status: 'draft', totalMin: 200, totalMax: 300, currency: 'USD' });
  const tldr = (await tools.getTldr(owner, created.projectId)) as unknown as Record<
    string,
    unknown
  >;
  assert.equal(tldr.quote, 'draft');
  const list = (await tools.listProjects(owner, {})) as unknown as {
    projects: Array<Record<string, unknown>>;
  };
  const row = list.projects.find((entry) => entry.projectId === created.projectId)!;
  assert.deepEqual(row.quote, { status: 'draft', totalMin: 200, totalMax: 300, currency: 'USD' });
});

test('export_document rejects unknown versions listing the available ones', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Version listing' });
  await assert.rejects(
    tools.exportDocument(owner, { projectId: created.projectId, format: 'pdf', version: 9 }),
    withMessage('VERSION_NOT_FOUND', /no version 9/),
  );
});

test('decide_quote records the client decision once and marks drafts as sent', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Quote decision flow' });
  await tools.saveQuote(owner, {
    projectId: created.projectId,
    rateCard: { hourlyRate: 100, currency: 'ARS', marginPercent: 0 },
    lines: [{ module: 'CRM', minHours: 5, maxHours: 8 }],
  });
  const decided = await tools.decideQuote(owner, {
    projectId: created.projectId,
    decision: 'accepted',
  });
  assert.equal(decided.status, 'accepted');
  assert.ok(decided.decidedAt);
  const stored = await db.quote.findUniqueOrThrow({ where: { projectId: created.projectId } });
  assert.ok(stored.sentAt, 'deciding a draft marks it sent');
  await assert.rejects(
    tools.decideQuote(owner, { projectId: created.projectId, decision: 'rejected' }),
    withCode('QUOTE_NOT_SENDABLE'),
  );
  const other = await tools.createProject(owner, { name: 'Quote rejection flow' });
  await tools.saveQuote(owner, {
    projectId: other.projectId,
    lines: [{ module: 'API', minHours: 3, maxHours: 4 }],
  });
  const rejected = await tools.decideQuote(owner, {
    projectId: other.projectId,
    decision: 'rejected',
  });
  assert.equal(rejected.status, 'rejected');
});

test('decide_quote respects the archived project lock', dbOnly, async () => {
  const created = await tools.createProject(owner, { name: 'Archived quote decision' });
  await tools.saveQuote(owner, {
    projectId: created.projectId,
    rateCard: { hourlyRate: 100, currency: 'USD', marginPercent: 0 },
    lines: [{ module: 'CRM', minHours: 4, maxHours: 6 }],
  });
  await tools.archiveProject(owner, created.projectId);
  await assert.rejects(
    tools.decideQuote(owner, { projectId: created.projectId, decision: 'accepted' }),
    withCode('PROJECT_LOCKED'),
  );
  const stored = await db.quote.findUniqueOrThrow({ where: { projectId: created.projectId } });
  assert.equal(stored.status, 'draft');
  assert.equal(stored.decidedAt, null);
});

test('anonymous sessions get isolated throwaway workspaces that expire', dbOnly, async () => {
  const ip = `203.0.113.${runId % 250}`;
  const a = await resolveAnonymousUser(db, { ip, userAgent: 'x', sessionId: 'a'.repeat(32) });
  const b = await resolveAnonymousUser(db, { ip, userAgent: 'x', sessionId: 'b'.repeat(32) });
  assert.notEqual(a.id, b.id);
  assert.equal(a.email, anonymousEmail(ip, 'a'.repeat(32)));
  const again = await resolveAnonymousUser(db, { ip, userAgent: 'x', sessionId: 'a'.repeat(32) });
  assert.equal(again.id, a.id);
  await tools.createProject(a, { name: 'Anonymous project' });
  assert.equal((await tools.listProjects(b, {})).projects.length, 0);
  const ownerProject = await tools.createProject(owner, { name: 'Real client project' });
  assert.ok(
    !(await tools.listProjects(a, {})).projects.some((p) => p.projectId === ownerProject.projectId),
  );
  await assert.rejects(tools.getTldr(a, ownerProject.projectId), withCode('PROJECT_ACCESS_DENIED'));
  await assert.rejects(
    tools.getTldr(b, (await tools.listProjects(a, {})).projects[0].projectId),
    withCode('PROJECT_ACCESS_DENIED'),
  );
  for (let i = 1; i < ANON_MAX_PROJECTS; i++) await tools.createProject(a, { name: `P${i}` });
  await assert.rejects(
    resolveAnonymousUser(db, {
      ip,
      userAgent: 'x',
      sessionId: 'a'.repeat(32),
      tool: 'create_project',
    }),
    withCode('ANONYMOUS_PROJECT_LIMIT'),
  );
  const later = Date.now() + ANON_TTL_MS + 60_000;
  assert.ok((await purgeExpiredAnonymous(db, later)) >= 2);
  assert.equal(await db.user.count({ where: { id: a.id } }), 0);
  assert.equal(await db.project.count({ where: { ownerId: a.id } }), 0);
  assert.equal(await db.user.count({ where: { id: owner.id } }), 1);
});

test(
  'purging an expired anonymous workspace removes its stored files and audit events',
  dbOnly,
  async () => {
    process.env.MCP_ALLOW_HTTP_IMAGE_URLS = 'true';
    process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS = 'true';
    try {
      const ip = `192.0.2.${runId % 250}`;
      const anon = await resolveAnonymousUser(db, {
        ip,
        userAgent: 'purge-test',
        sessionId: 'd'.repeat(32),
      });
      const created = await tools.createProject(anon, { name: 'Anonymous file cleanup' });
      await tools.addClientInput(anon, {
        projectId: created.projectId,
        text: 'El cliente pide una tienda con catálogo.',
        imageUrls: [`${imageBase}/sketch.png`],
      });
      await tools.exportDocument(anon, { projectId: created.projectId, format: 'pdf' });
      const files = await db.file.findMany({
        where: { projectId: created.projectId },
        select: { path: true },
      });
      const versions = await db.documentVersion.findMany({
        where: { document: { projectId: created.projectId } },
        select: { artifacts: true },
      });
      const stored = [
        ...files.map((file) => file.path),
        ...versions.flatMap((version) =>
          Object.values(version.artifacts as Record<string, { path?: string }>).flatMap(
            (artifact) => (artifact?.path ? [artifact.path] : []),
          ),
        ),
      ];
      assert.ok(stored.length >= 4, `expected upload and export files, got ${stored.length}`);
      const root = await storageRoot;
      for (const path of stored) assert.ok(existsSync(join(root, path)), `${path} missing`);
      const storage = new StorageService();
      const later = Date.now() + ANON_TTL_MS + 60_000;
      assert.ok((await purgeExpiredAnonymous(db, later, storage)) >= 1);
      assert.equal(await db.project.count({ where: { ownerId: anon.id } }), 0);
      for (const path of stored)
        assert.equal(existsSync(join(root, path)), false, `${path} left on disk`);
      assert.equal(await db.auditEvent.count({ where: { projectId: created.projectId } }), 0);
    } finally {
      delete process.env.MCP_ALLOW_HTTP_IMAGE_URLS;
      delete process.env.MCP_ALLOW_PRIVATE_IMAGE_URLS;
    }
  },
);

test('anonymous session ids are only accepted in the server-issued format', () => {
  assert.equal(sessionIdFrom('a'.repeat(32)), 'a'.repeat(32));
  assert.equal(sessionIdFrom('nope'), undefined);
  assert.equal(sessionIdFrom(undefined), undefined);
});
