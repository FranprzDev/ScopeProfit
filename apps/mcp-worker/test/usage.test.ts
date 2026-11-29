import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordUsage } from '../src/usage';
import type { Container } from '../src/container';

function fakeContainer() {
  const calls = { create: 0, upsert: 0 };
  const container = {
    db: {
      usageEvent: {
        create: async () => {
          calls.create += 1;
          return {};
        },
      },
      usageConversion: {
        upsert: async () => {
          calls.upsert += 1;
          return {};
        },
      },
    },
  } as unknown as Container;
  return { container, calls };
}

function fakeCtx() {
  const pending: Promise<unknown>[] = [];
  return {
    pending,
    ctx: {
      waitUntil(promise: Promise<unknown>) {
        pending.push(promise);
      },
    },
  };
}

const req = new Request('https://mcp.example/api/mcp', {
  headers: { 'user-agent': 'curl/8.0' },
});

test('recordUsage skips anonymous traffic (bots, monitors, 401s) without touching the DB', async () => {
  const { container, calls } = fakeContainer();
  const { ctx, pending } = fakeCtx();
  recordUsage(container, ctx, req, { ok: false });
  assert.equal(pending.length, 0);
  await Promise.all(pending);
  assert.equal(calls.create, 0);
  assert.equal(calls.upsert, 0);
});

test('recordUsage writes one event for keyed traffic', async () => {
  const { container, calls } = fakeContainer();
  const { ctx, pending } = fakeCtx();
  recordUsage(container, ctx, req, {
    ok: true,
    apiKeyId: 'key-123',
    method: 'tools/call',
    tool: 'list_projects',
  });
  assert.equal(pending.length, 1);
  await Promise.all(pending);
  assert.equal(calls.create, 1);
});
